import { promises as fs } from 'fs';
import path from 'path';
import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { invalidateGatewayCache } from '../../shared/gateway-client';
import { HttpError } from '../../shared/http';
import { MAX_IMAGE_BYTES, StoredImage, storeImage, uploadsDirectory } from '../../shared/storage/image-store';
import { loadRarities } from '../fortcards/fortcards.rarities';
import { KnowledgeImageSource, knowledgeService } from '../knowledge/knowledge.service';
import { assetUsage, clearAsset, moveAsset } from './asset-usage';
import { renderService } from './render.service';

const TIMEOUT_MS = 15_000;

/** Biblioteca de imagens: enviadas, copiadas da base de conhecimento ou montadas no Fabric. É a mesma tabela que os modelos e os conteúdos referenciam. */
class RenderAssetsService {
  async list({ search, page = 1, limit = 40 }: { search?: string; page?: string | number; limit?: string | number }) {
    const term = search?.trim() || null;
    const [size, number] = [Number(limit), Number(page)];
    const filter = 'WHERE $1::text IS NULL OR POSITION(LOWER($1) IN LOWER(a.file_name)) > 0';
    const [total, result] = await Promise.all([
      pool.query(`SELECT COUNT(*)::int AS total FROM bot_engine.tb_render_asset a ${filter}`, [term]),
      pool.query(
        `SELECT a.id_asset AS id, '/uploads/assets/' || a.id_asset AS url, 'asset://' || a.id_asset AS reference, a.file_name AS "fileName",
                a.mime_type AS "mimeType", a.width, a.height, a.size_bytes AS "sizeBytes", a.created_at AS "createdAt", a.origin,
                t.name AS "templateName", a.fk_id_cosmetic AS "cosmeticId", c.name AS "cosmeticName"
         FROM bot_engine.tb_render_asset a
         LEFT JOIN bot_engine.tb_render_template_version v ON v.id_version = a.fk_id_template_version
         LEFT JOIN bot_engine.tb_render_template t ON t.id_template = v.fk_id_template
         LEFT JOIN cosmetics.tb_cosmetic c ON c.id_cosmetic = a.fk_id_cosmetic
         ${filter} ORDER BY a.created_at DESC, a.id_asset LIMIT $2 OFFSET $3`, [term, size, (number - 1) * size]),
    ]);
    return { data: result.rows, pagination: { page: number, limit: size, total: total.rows[0].total } };
  }

  /** Traz uma arte do catálogo para a biblioteca: os modelos só aceitam arquivos próprios. O endereço vem do banco, nunca de quem pede. */
  async fromCosmetic(cosmeticId: number, role: string | undefined, userId: string) {
    const row = (await pool.query(
      `SELECT c.name, CASE WHEN $2::text IS NULL THEN COALESCE(c.featured_url, c.icon_url, c.small_icon_url)
                           ELSE (SELECT i.url FROM cosmetics.tb_cosmetic_image i WHERE i.fk_id_cosmetic = c.id_cosmetic AND i.role = $2) END AS url
       FROM cosmetics.tb_cosmetic c WHERE c.id_cosmetic = $1`, [cosmeticId, role ?? null])).rows[0];
    if (!row) throw new HttpError(404, 'Cosmético não encontrado.');
    return this.download(row.url, row.name, userId, cosmeticId);
  }

  /** O mesmo para modos, temporadas, notícias e estandartes da base de conhecimento. */
  async fromKnowledge(source: KnowledgeImageSource, id: number, userId: string) {
    const row = await knowledgeService.imageFor(source, id);
    return this.download(row.url, row.name, userId);
  }

  private async find(id: string): Promise<StoredImage & { storagePath: string }> {
    const { rows } = await pool.query(
      `SELECT id_asset AS id, '/uploads/assets/' || id_asset AS url, 'asset://' || id_asset AS reference, file_name AS "fileName", mime_type AS "mimeType", width, height,
              size_bytes AS "sizeBytes", storage_path AS "storagePath" FROM bot_engine.tb_render_asset WHERE id_asset = $1`, [id]);
    if (!rows[0]) throw new HttpError(404, 'Esta imagem não está mais na biblioteca.');
    return rows[0];
  }

  async usage(id: string) {
    await this.find(id);
    return assetUsage(id);
  }

  /** Só o nome que a equipe vê: o endereço continua o mesmo. */
  async rename(id: string, fileName: string): Promise<StoredImage> {
    const name = fileName.trim();
    if (!name) throw new HttpError(400, 'Escreva o nome da imagem.');
    await pool.query('UPDATE bot_engine.tb_render_asset SET file_name = $2 WHERE id_asset = $1', [id, name]);
    const { storagePath: _path, ...asset } = await this.find(id);
    return asset;
  }

  /**
   * O conteúdo de um endereço nunca muda, porque navegadores e o Telegram o guardam. A imagem nova recebe outro, e todos os lugares passam a apontar para ele.
   * Um modelo publicado ganha uma versão nova: é ela que faz os cards prontos serem desenhados de novo.
   */
  async replace(id: string, data: Buffer, userId: string): Promise<StoredImage> {
    const old = await this.find(id);
    const stored = await storeImage(data, old.fileName, userId);
    if (stored.id === id) throw new HttpError(409, 'Esta já é a imagem que está na biblioteca.');
    const published = await transaction(async (client) => {
      const { rows } = await client.query<{ templateId: string; version: number }>(
        `SELECT t.id_template AS "templateId", v.version FROM bot_engine.tb_render_template t JOIN bot_engine.tb_render_template_version v ON v.id_version = t.fk_id_published_version
         WHERE STRPOS(v.canvas_json::text, $1) > 0`, [id]);
      await moveAsset(client, id, stored.id);
      await client.query('DELETE FROM bot_engine.tb_render_asset WHERE id_asset = $1', [id]);
      return rows;
    });
    for (const { templateId, version } of published) {
      try {
        const { width, height, fabricVersion, canvas } = await renderService.version(templateId, version);
        await renderService.publish(templateId, (await renderService.createVersion(templateId, { width, height, fabricVersion, canvas }, userId)).version);
      } catch (error) {
        console.error(`[Mídias] O modelo ${templateId} já usa a imagem nova, mas os desenhos prontos dele não foram renovados:`, error instanceof Error ? error.message : error);
      }
    }
    await this.settle(old.storagePath);
    return stored;
  }

  /** Em uso, só sai com `force`: o painel antes diz onde. */
  async remove(id: string, force: boolean): Promise<void> {
    const { storagePath } = await this.find(id);
    if (!force) {
      const { total } = await assetUsage(id);
      if (total) throw new HttpError(409, `Esta imagem é usada em ${total} ${total === 1 ? 'lugar' : 'lugares'}. Confira onde antes de excluir.`);
    }
    await transaction(async (client) => {
      if (force) await clearAsset(client, id);
      await client.query('DELETE FROM bot_engine.tb_render_asset WHERE id_asset = $1', [id]);
    });
    await this.settle(storagePath);
  }

  /** O arquivo sai do disco, e o que estava guardado na memória da API e dos bots é lido de novo. */
  private async settle(storagePath: string): Promise<void> {
    // Enviada de novo enquanto saía, a mesma imagem volta a ser usada.
    const isBack = (await pool.query('SELECT 1 FROM bot_engine.tb_render_asset WHERE storage_path = $1', [storagePath])).rowCount;
    if (!isBack) await fs.rm(path.join(uploadsDirectory(), storagePath), { force: true }).catch((error) => console.warn('[Mídias] Arquivo não apagado do disco:', error instanceof Error ? error.message : error));
    await loadRarities();
    await invalidateGatewayCache({ scopes: ['communities', 'commands', 'extras'], syncPermissions: false });
  }

  private async download(url: string | null, name: string, userId: string, cosmeticId: number | null = null) {
    if (!url || !/^https:\/\//i.test(url)) throw new HttpError(409, 'A origem não tem esta imagem.');
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) }).catch(() => null);
    if (!response?.ok) throw new HttpError(502, 'O site de origem não entregou a imagem. Tente novamente em instantes.');
    if (Number(response.headers.get('content-length')) > MAX_IMAGE_BYTES) throw new HttpError(413, 'A imagem passa de 10 MB.');
    return storeImage(Buffer.from(await response.arrayBuffer()), name, userId, { origin: 'knowledge', cosmeticId });
  }
}

export const renderAssetsService = new RenderAssetsService();
