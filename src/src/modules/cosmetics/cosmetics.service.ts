import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../../shared/http';

export interface CosmeticFilters { search?: string; family?: string; type?: string; rarity?: string; image?: 'with' | 'without'; page?: string | number; limit?: string | number }

/** Nomes das famílias no painel. O banco guarda o nome em inglês da origem. */
const FAMILIES: Record<string, string> = {
  br: 'Battle Royale', track: 'Músicas', instrument: 'Instrumentos', car: 'Carros', lego: 'LEGO', lego_kit: 'Kits LEGO', bean: 'Fall Guys',
};

const COLUMNS = `
  c.id_cosmetic AS id, c.game_id AS "gameId", c.name, f.code AS family, COALESCE(t.display_name, t.code) AS type, COALESCE(r.display_name, r.code) AS rarity,
  COALESCE(c.small_icon_url, c.icon_url, c.featured_url) AS "thumbnailUrl", COALESCE(c.featured_url, c.icon_url, c.small_icon_url) AS "imageUrl"`;
const FROM = `
  FROM cosmetics.tb_cosmetic c JOIN cosmetics.tb_cosmetic_family f ON f.id_family = c.fk_id_family
  LEFT JOIN cosmetics.tb_cosmetic_type t ON t.id_type = c.fk_id_type LEFT JOIN cosmetics.tb_cosmetic_rarity r ON r.id_rarity = c.fk_id_rarity`;

/** Catálogo de consulta. As imagens ficam na origem: aqui só existem os endereços. */
class CosmeticsService {
  async search({ search, family, type, rarity, image, page = 1, limit = 40 }: CosmeticFilters) {
    const values: unknown[] = [];
    const where: string[] = [];
    const add = (value: unknown, condition: (parameter: string) => string) => where.push(condition(`$${values.push(value)}`));
    const term = search?.trim();
    if (term) add(term, (parameter) => `(POSITION(LOWER(${parameter}) IN LOWER(c.name)) > 0 OR LOWER(c.game_id) = LOWER(${parameter}))`);
    if (family) add(family, (parameter) => `f.code = ${parameter}`);
    if (type) add(type, (parameter) => `t.code = ${parameter}`);
    if (rarity) add(rarity, (parameter) => `r.code = ${parameter}`);
    if (image) where.push(`COALESCE(c.icon_url, c.small_icon_url, c.featured_url) IS ${image === 'with' ? 'NOT NULL' : 'NULL'}`);
    const filter = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const size = Number(limit);
    const [total, result] = await Promise.all([
      pool.query(`SELECT COUNT(*)::int AS total ${FROM} ${filter}`, values),
      pool.query(`SELECT ${COLUMNS} ${FROM} ${filter} ORDER BY c.added_at DESC NULLS LAST, c.id_cosmetic LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
        [...values, size, (Number(page) - 1) * size]),
    ]);
    return { data: result.rows, pagination: { page: Number(page), limit: size, total: total.rows[0].total } };
  }

  async filters() {
    const [families, types, rarities, imported] = await Promise.all([
      pool.query(`SELECT f.code, COUNT(c.id_cosmetic)::int AS total FROM cosmetics.tb_cosmetic_family f
                  LEFT JOIN cosmetics.tb_cosmetic c ON c.fk_id_family = f.id_family GROUP BY f.id_family ORDER BY f.id_family`),
      pool.query(`SELECT f.code AS family, t.code, COALESCE(t.display_name, t.code) AS name
                  FROM cosmetics.tb_cosmetic_type t JOIN cosmetics.tb_cosmetic_family f ON f.id_family = t.fk_id_family ORDER BY name`),
      pool.query(`SELECT code, MIN(COALESCE(display_name, code)) AS name FROM cosmetics.tb_cosmetic_rarity GROUP BY code ORDER BY name`),
      pool.query('SELECT MAX(finished_at) AS at FROM cosmetics.tb_cosmetic_import'),
    ]);
    return {
      families: families.rows.map((row) => ({ ...row, name: FAMILIES[row.code] ?? row.code })),
      types: types.rows, rarities: rarities.rows, importedAt: imported.rows[0].at,
    };
  }

  async get(cosmeticId: number) {
    const result = await pool.query(
      `SELECT ${COLUMNS}, c.description, c.added_at AS "addedAt", c.intro_chapter AS "introChapter", c.intro_season AS "introSeason", s.name AS series, e.name AS "set",
              CASE WHEN p.id_cosmetic IS NULL THEN NULL ELSE jsonb_build_object('id', p.id_cosmetic, 'name', p.name) END AS parent,
              COALESCE((SELECT jsonb_agg(jsonb_build_object('role', i.role, 'url', i.url) ORDER BY i.role)
                        FROM cosmetics.tb_cosmetic_image i WHERE i.fk_id_cosmetic = c.id_cosmetic), '[]') AS images
       ${FROM}
       LEFT JOIN cosmetics.tb_cosmetic_series s ON s.id_series = c.fk_id_series
       LEFT JOIN cosmetics.tb_cosmetic_set e ON e.id_set = c.fk_id_set
       LEFT JOIN cosmetics.tb_cosmetic p ON p.id_cosmetic = c.fk_id_parent
       WHERE c.id_cosmetic = $1`, [cosmeticId]);
    if (!result.rows[0]) throw new HttpError(404, 'Cosmético não encontrado.');
    return result.rows[0];
  }
}

export const cosmeticsService = new CosmeticsService();
