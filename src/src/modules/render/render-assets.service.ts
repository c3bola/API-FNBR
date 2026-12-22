import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../../shared/http';
import { MAX_IMAGE_BYTES, storeImage } from '../../shared/storage/image-store';
import { KnowledgeImageSource, knowledgeService } from '../knowledge/knowledge.service';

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

  private async download(url: string | null, name: string, userId: string, cosmeticId: number | null = null) {
    if (!url || !/^https:\/\//i.test(url)) throw new HttpError(409, 'A origem não tem esta imagem.');
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) }).catch(() => null);
    if (!response?.ok) throw new HttpError(502, 'O site de origem não entregou a imagem. Tente novamente em instantes.');
    if (Number(response.headers.get('content-length')) > MAX_IMAGE_BYTES) throw new HttpError(413, 'A imagem passa de 10 MB.');
    return storeImage(Buffer.from(await response.arrayBuffer()), name, userId, { origin: 'knowledge', cosmeticId });
  }
}

export const renderAssetsService = new RenderAssetsService();
