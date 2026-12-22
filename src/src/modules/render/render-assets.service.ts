import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../../shared/http';
import { MAX_IMAGE_BYTES, storeImage } from '../../shared/storage/image-store';
import { KnowledgeImageSource, knowledgeService } from '../knowledge/knowledge.service';

const TIMEOUT_MS = 15_000;

/** Biblioteca de imagens enviadas. É a mesma tabela que os modelos e os conteúdos referenciam. */
class RenderAssetsService {
  async list({ search, page = 1, limit = 40 }: { search?: string; page?: string | number; limit?: string | number }) {
    const term = search?.trim() || null;
    const [size, number] = [Number(limit), Number(page)];
    const filter = 'WHERE $1::text IS NULL OR POSITION(LOWER($1) IN LOWER(file_name)) > 0';
    const [total, result] = await Promise.all([
      pool.query(`SELECT COUNT(*)::int AS total FROM bot_engine.tb_render_asset ${filter}`, [term]),
      pool.query(
        `SELECT id_asset AS id, '/uploads/assets/' || id_asset AS url, 'asset://' || id_asset AS reference, file_name AS "fileName", mime_type AS "mimeType",
                width, height, size_bytes AS "sizeBytes", created_at AS "createdAt"
         FROM bot_engine.tb_render_asset ${filter} ORDER BY created_at DESC, id_asset LIMIT $2 OFFSET $3`, [term, size, (number - 1) * size]),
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
    return this.download(row.url, row.name, userId);
  }

  /** O mesmo para modos, temporadas, notícias e estandartes da base de conhecimento. */
  async fromKnowledge(source: KnowledgeImageSource, id: number, userId: string) {
    const row = await knowledgeService.imageFor(source, id);
    return this.download(row.url, row.name, userId);
  }

  private async download(url: string | null, name: string, userId: string) {
    if (!url || !/^https:\/\//i.test(url)) throw new HttpError(409, 'A origem não tem esta imagem.');
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) }).catch(() => null);
    if (!response?.ok) throw new HttpError(502, 'O site de origem não entregou a imagem. Tente novamente em instantes.');
    if (Number(response.headers.get('content-length')) > MAX_IMAGE_BYTES) throw new HttpError(413, 'A imagem passa de 10 MB.');
    return storeImage(Buffer.from(await response.arrayBuffer()), name, userId);
  }
}

export const renderAssetsService = new RenderAssetsService();
