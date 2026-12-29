import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../../shared/http';
import { normalizeSeasonMosaic } from '../contents/season-mosaic';

export interface RankingFilter { order?: string; seasonId?: number; limit?: number }
export interface RankingEntry {
  position: number; name: string; avatarUrl: string | null; handle: string | null; collected: number; helps: number; firsts: number; points: number;
}

/** Pontos do ranking: completar a própria coleção vale mais, mas ajudar também faz subir. Só pontua a ajuda com um elemental novo (`is_scored`). */
const POINTS = { collected: 20, help: 10 };

/** Variação exibida no site: ativa e liberada na temporada `sv`. */
const RELEASED = `
  gamification.tb_elemental_season_variant sv
  JOIN gamification.tb_elemental_variant v ON v.id_elemental_variant = sv.fk_id_variant AND v.is_active
  JOIN gamification.tb_elemental_sprite s ON s.id_elemental_sprite = v.fk_id_sprite AND s.is_active
  JOIN gamification.tb_elemental_category c ON c.id_elemental_category = v.fk_id_category AND c.is_active`;

const NEWS = `
  id_news AS id, slug, title, summary, category, image_url AS "imageUrl", is_featured AS "isFeatured", published_at AS "publishedAt", view_count AS views`;
const PUBLISHED = 'is_published AND published_at <= NOW()';

/** Consultas públicas do site. Nenhuma delas recebe quem está perguntando. */
class ElementarioCatalog {
  async seasons() {
    const result = await pool.query(
      `SELECT season.id_season AS id, season.code, season.name, season.chapter, season.season_number AS "seasonNumber", season.description,
              season.theme_color AS "themeColor", season.image_url AS "imageUrl", season.mosaic_config AS "mosaicConfig", season.is_active AS "isActive",
              (SELECT t.config FROM gamification.tb_elemental_season_theme t WHERE t.fk_id_season = season.id_season AND t.is_published) AS "siteTheme",
              released.elementals, released.variants, released.artworks
       FROM gamification.tb_elemental_season season
       CROSS JOIN LATERAL (
         SELECT COUNT(DISTINCT s.id_elemental_sprite)::int AS elementals, COUNT(*)::int AS variants,
                COALESCE((ARRAY_AGG(DISTINCT COALESCE(s.image_url, v.image_url)) FILTER (WHERE COALESCE(s.image_url, v.image_url) IS NOT NULL))[1:3], '{}') AS artworks
         FROM ${RELEASED} WHERE sv.fk_id_season = season.id_season AND sv.is_available
       ) released
       ORDER BY season.is_active DESC, season.chapter DESC NULLS LAST, season.season_number DESC NULLS LAST, season.id_season DESC`);
    return result.rows.map((row) => ({ ...row, mosaicConfig: normalizeSeasonMosaic(row.mosaicConfig) }));
  }

  async elementals(seasonId: number) {
    const season = await pool.query('SELECT 1 FROM gamification.tb_elemental_season WHERE id_season = $1', [seasonId]);
    if (!season.rows.length) throw new HttpError(404, 'Temporada não encontrada.');
    const result = await pool.query(
      `SELECT s.id_elemental_sprite AS id, s.slug, s.name, s.description,
              COALESCE(s.image_url, (ARRAY_AGG(v.image_url ORDER BY c.display_order) FILTER (WHERE v.image_url IS NOT NULL))[1]) AS "imageUrl",
              JSON_AGG(JSON_BUILD_OBJECT(
                'id', v.id_elemental_variant, 'categoryId', c.id_elemental_category, 'categoryName', c.name, 'color', c.card_color, 'rarity', v.rarity,
                'imageUrl', COALESCE(v.image_url, s.image_url), 'location', v.location, 'summonCost', v.summon_cost, 'dropChance', v.drop_chance)
                ORDER BY c.display_order, c.id_elemental_category) AS variants
       FROM ${RELEASED} WHERE sv.fk_id_season = $1 AND sv.is_available
       GROUP BY s.id_elemental_sprite ORDER BY s.display_order, s.name`, [seasonId]);
    return result.rows;
  }

  async ranking({ order = 'points', seasonId, limit = 50 }: RankingFilter) {
    const rows = await this.rankingRows(order, seasonId ?? null, limit, null);
    return { total: rows[0]?.total ?? 0, items: rows.map(({ total: _total, ...entry }) => entry) };
  }

  /** Posição geral de uma pessoa, ou null se ela não participa ou ainda não pontuou. */
  async standing(userId: string): Promise<RankingEntry | null> {
    return (await this.rankingRows('points', null, 1, userId))[0] ?? null;
  }

  private async rankingRows(order: string, seasonId: number | null, limit: number, userId: string | null): Promise<(RankingEntry & { total: number })[]> {
    // `order` só escolhe entre colunas conhecidas: pode compor o SQL.
    const column = ['collected', 'helps', 'firsts'].includes(order) ? order : 'points';
    const result = await pool.query(
      `WITH collections AS (
         SELECT fk_id_user, COUNT(*)::int AS collected, COUNT(*) FILTER (WHERE arrival = 1)::int AS firsts
         FROM (SELECT fk_id_user, ROW_NUMBER() OVER (PARTITION BY fk_id_season, fk_id_variant ORDER BY marked_at, fk_id_user) AS arrival
               FROM gamification.tb_elemental_collection WHERE $1::int IS NULL OR fk_id_season = $1) marks
         GROUP BY fk_id_user
       ), helps AS (
         SELECT fk_id_sender AS fk_id_user, COUNT(*)::int AS helps FROM gamification.tb_elemental_help_log
         WHERE action = 'thank' AND is_scored AND ($1::int IS NULL OR fk_id_season = $1) GROUP BY fk_id_sender
       ), scores AS (
         SELECT fk_id_user, COALESCE(collected, 0) AS collected, COALESCE(helps, 0) AS helps, COALESCE(firsts, 0) AS firsts,
                COALESCE(collected, 0) * ${POINTS.collected} + COALESCE(helps, 0) * ${POINTS.help} AS points
         FROM collections FULL JOIN helps USING (fk_id_user)
       ), ranked AS (
         SELECT (ROW_NUMBER() OVER (ORDER BY score.${column} DESC, score.points DESC, person.created_at, person.id_user))::int AS position,
                (COUNT(*) OVER ())::int AS total, person.id_user, COALESCE(config.display_name, person.name) AS name,
                COALESCE(config.avatar_url, person.avatar_url) AS "avatarUrl", CASE WHEN config.is_public THEN config.handle END AS handle,
                score.collected, score.helps, score.firsts, score.points
         FROM scores score
         JOIN iam.vw_user_profile person ON person.id_user = score.fk_id_user AND person.status = 'active'
         LEFT JOIN gamification.tb_elemental_user_config config ON config.fk_id_user = score.fk_id_user
         WHERE score.${column} > 0 AND COALESCE(config.ranking_enabled, TRUE)
       )
       SELECT position, total, name, "avatarUrl", handle, collected, helps, firsts, points FROM ranked
       WHERE $3::uuid IS NULL OR id_user = $3 ORDER BY position LIMIT $2`, [seasonId, limit, userId]);
    return result.rows;
  }

  async events(from?: string, to?: string) {
    const result = await pool.query(
      `SELECT e.id_event AS id, e.title, e.description, e.kind, TO_CHAR(e.starts_on, 'YYYY-MM-DD') AS "startsOn", TO_CHAR(e.ends_on, 'YYYY-MM-DD') AS "endsOn",
              e.mystery_count AS "mysteryCount",
              COALESCE((SELECT JSON_AGG(JSON_BUILD_OBJECT('id', s.id_elemental_sprite, 'name', s.name, 'imageUrl', COALESCE(s.image_url,
                          (SELECT v.image_url FROM gamification.tb_elemental_variant v WHERE v.fk_id_sprite = s.id_elemental_sprite AND v.image_url IS NOT NULL
                           ORDER BY v.display_order, v.id_elemental_variant LIMIT 1))) ORDER BY s.name)
                        FROM gamification.tb_elemental_event_sprite es JOIN gamification.tb_elemental_sprite s ON s.id_elemental_sprite = es.fk_id_sprite AND s.is_active
                        WHERE es.fk_id_event = e.id_event), '[]'::json) AS elementals
       FROM gamification.tb_elemental_event e
       WHERE COALESCE(e.ends_on, e.starts_on) >= COALESCE($1::date, (NOW() AT TIME ZONE 'America/Sao_Paulo')::date) AND ($2::date IS NULL OR e.starts_on <= $2)
       ORDER BY e.starts_on, e.title LIMIT 200`, [from ?? null, to ?? null]);
    return result.rows;
  }

  async newsPage(filter: { category?: string; search?: string; page?: number; pageSize?: number }) {
    const { page = 1, pageSize = 12 } = filter;
    const where = `${PUBLISHED} AND ($1::text IS NULL OR category = $1) AND ($2 = '' OR POSITION(LOWER($2) IN LOWER(title || ' ' || summary)) > 0)`;
    const params = [filter.category ?? null, filter.search?.trim() ?? ''];
    const [items, total] = await Promise.all([
      pool.query(`SELECT ${NEWS} FROM gamification.tb_elemental_news WHERE ${where} ORDER BY published_at DESC, id_news LIMIT $3 OFFSET $4`,
        [...params, pageSize, (page - 1) * pageSize]),
      pool.query(`SELECT COUNT(*)::int AS total FROM gamification.tb_elemental_news WHERE ${where}`, params),
    ]);
    return { page, pageSize, total: total.rows[0].total, items: items.rows };
  }

  async news(slug: string) {
    const result = await pool.query(
      `UPDATE gamification.tb_elemental_news SET view_count = view_count + 1 WHERE slug = $1 AND ${PUBLISHED} RETURNING ${NEWS}, body`, [slug]);
    if (!result.rows[0]) throw new HttpError(404, 'Notícia não encontrada.');
    return result.rows[0];
  }
}

export const elementarioCatalog = new ElementarioCatalog();
