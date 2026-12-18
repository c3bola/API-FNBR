import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { resolveImageField } from '../../shared/storage/image-store';
import { slugify } from './contents.service';

interface NewsInput {
  slug?: string; title: string; summary?: string; body?: string; category: string; imageUrl?: string | null;
  isFeatured?: boolean; isPublished?: boolean; publishedAt?: string | null;
}
interface EventInput { title: string; description?: string; kind: string; startsOn: string; endsOn?: string | null; mysteryCount?: number; elementalIds: number[] }

const NEWS = `
  id_news AS id, slug, title, summary, body, category, image_url AS "imageUrl", is_featured AS "isFeatured", is_published AS "isPublished",
  published_at AS "publishedAt", view_count AS views`;
const EVENT = `
  SELECT id_event AS id, title, description, kind, TO_CHAR(starts_on, 'YYYY-MM-DD') AS "startsOn", TO_CHAR(ends_on, 'YYYY-MM-DD') AS "endsOn", mystery_count AS "mysteryCount",
         ARRAY(SELECT fk_id_sprite FROM gamification.tb_elemental_event_sprite WHERE fk_id_event = id_event ORDER BY fk_id_sprite) AS "elementalIds"
  FROM gamification.tb_elemental_event`;

/** Notícias e calendário do Elementário, escritos no painel. */
class EditorialService {
  async news() {
    return (await pool.query(`SELECT ${NEWS} FROM gamification.tb_elemental_news ORDER BY COALESCE(published_at, created_at) DESC`)).rows;
  }

  async saveNews(id: string | null, input: NewsInput, userId: string) {
    const slug = slugify(input.slug || input.title);
    if (!slug) throw new HttpError(400, 'O título precisa ter letras ou números.');
    const values = [input.title, input.summary ?? '', input.body ?? '', input.category, await resolveImageField(input.imageUrl, userId) ?? null,
      input.isFeatured ?? false, input.isPublished ?? false, input.publishedAt ?? null];
    const result = id === null
      ? await pool.query(
        `INSERT INTO gamification.tb_elemental_news (title, summary, body, category, image_url, is_featured, is_published, published_at, slug, fk_id_created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE($8::timestamptz, CASE WHEN $7 THEN NOW() END), $9, $10) RETURNING ${NEWS}`,
        [...values, await this.freeSlug(slug), userId])
      // Sem um slug novo, o endereço continua o mesmo: links já compartilhados não quebram.
      : await pool.query(
        `UPDATE gamification.tb_elemental_news
         SET title = $1, summary = $2, body = $3, category = $4, image_url = $5, is_featured = $6, is_published = $7,
             published_at = COALESCE($8::timestamptz, published_at, CASE WHEN $7 THEN NOW() END), slug = COALESCE($9, slug), updated_at = NOW()
         WHERE id_news = $10 RETURNING ${NEWS}`, [...values, input.slug ? slug : null, id]);
    if (!result.rows[0]) throw new HttpError(404, 'Notícia não encontrada.');
    return result.rows[0];
  }

  async deleteNews(id: string): Promise<void> {
    const result = await pool.query('DELETE FROM gamification.tb_elemental_news WHERE id_news = $1', [id]);
    if (!result.rowCount) throw new HttpError(404, 'Notícia não encontrada.');
  }

  async events() {
    return (await pool.query(`${EVENT} ORDER BY starts_on DESC, title`)).rows;
  }

  async saveEvent(id: string | null, input: EventInput) {
    if (input.endsOn && input.endsOn < input.startsOn) throw new HttpError(400, 'O fim do evento não pode ser antes do início.');
    return transaction(async (client) => {
      const values = [input.title, input.description ?? '', input.kind, input.startsOn, input.endsOn ?? null, input.mysteryCount ?? 0];
      const saved = id === null
        ? await client.query(
          `INSERT INTO gamification.tb_elemental_event (title, description, kind, starts_on, ends_on, mystery_count)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING id_event`, values)
        : await client.query(
          `UPDATE gamification.tb_elemental_event SET title = $1, description = $2, kind = $3, starts_on = $4, ends_on = $5, mystery_count = $6, updated_at = NOW()
           WHERE id_event = $7 RETURNING id_event`, [...values, id]);
      if (!saved.rows[0]) throw new HttpError(404, 'Evento não encontrado.');
      const eventId = saved.rows[0].id_event;
      await client.query('DELETE FROM gamification.tb_elemental_event_sprite WHERE fk_id_event = $1', [eventId]);
      await client.query(
        'INSERT INTO gamification.tb_elemental_event_sprite (fk_id_event, fk_id_sprite) SELECT DISTINCT $1::uuid, UNNEST($2::int[])', [eventId, input.elementalIds]);
      return (await client.query(`${EVENT} WHERE id_event = $1`, [eventId])).rows[0];
    });
  }

  async deleteEvent(id: string): Promise<void> {
    const result = await pool.query('DELETE FROM gamification.tb_elemental_event WHERE id_event = $1', [id]);
    if (!result.rowCount) throw new HttpError(404, 'Evento não encontrado.');
  }

  private async freeSlug(slug: string): Promise<string> {
    const taken = await pool.query('SELECT 1 FROM gamification.tb_elemental_news WHERE slug = $1', [slug]);
    return taken.rows.length ? `${slug}-${Date.now().toString(36)}` : slug;
  }
}

export const editorialService = new EditorialService();
