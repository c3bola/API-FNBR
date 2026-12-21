import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';

/** As artes e as cores de cada conjunto ficam no site (`public/art/themes` e `src/season-themes.css`). */
export interface SeasonTheme { preset: 'neon' | 'tesouro' | 'praia'; tagline: string | null; focus: number; characters: boolean }

/** Versões do tema visual de uma temporada. Publicar não ativa a temporada nem mexe em elementais ou coleções. */
class SeasonThemeService {
  async history(seasonId: number) {
    const season = await pool.query('SELECT 1 FROM gamification.tb_elemental_season WHERE id_season = $1', [seasonId]);
    if (!season.rowCount) throw new HttpError(404, 'Temporada não encontrada.');
    const versions = await pool.query(
      `SELECT t.version, t.config, t.is_published AS "isPublished", t.created_at AS "createdAt", p.name AS author
       FROM gamification.tb_elemental_season_theme t LEFT JOIN iam.vw_user_profile p ON p.id_user = t.fk_id_created_by
       WHERE t.fk_id_season = $1 ORDER BY t.version DESC LIMIT 50`, [seasonId]);
    return { publishedVersion: versions.rows.find((row) => row.isPublished)?.version ?? null, versions: versions.rows };
  }

  async save(seasonId: number, { preset, tagline, focus, characters }: SeasonTheme, userId: string) {
    await transaction(async (client) => {
      // A trava na temporada evita que dois salvamentos ao mesmo tempo peguem o mesmo número.
      const season = await client.query('SELECT 1 FROM gamification.tb_elemental_season WHERE id_season = $1 FOR UPDATE', [seasonId]);
      if (!season.rowCount) throw new HttpError(404, 'Temporada não encontrada.');
      await client.query(
        `INSERT INTO gamification.tb_elemental_season_theme (fk_id_season, version, config, fk_id_created_by)
         SELECT $1, COALESCE(MAX(version), 0) + 1, $2::jsonb, $3 FROM gamification.tb_elemental_season_theme WHERE fk_id_season = $1`,
        [seasonId, JSON.stringify({ preset, tagline: tagline?.trim() || null, focus, characters }), userId]);
    });
    return this.history(seasonId);
  }

  /** Sem versão, a temporada volta ao visual padrão do site. */
  async publish(seasonId: number, version: number | null) {
    await transaction(async (client) => {
      await client.query('SELECT 1 FROM gamification.tb_elemental_season WHERE id_season = $1 FOR UPDATE', [seasonId]);
      await client.query('UPDATE gamification.tb_elemental_season_theme SET is_published = FALSE WHERE fk_id_season = $1 AND is_published', [seasonId]);
      if (version === null) return;
      const published = await client.query(
        'UPDATE gamification.tb_elemental_season_theme SET is_published = TRUE WHERE fk_id_season = $1 AND version = $2', [seasonId, version]);
      if (!published.rowCount) throw new HttpError(404, 'Versão do tema não encontrada.');
    });
    return this.history(seasonId);
  }
}

export const seasonThemeService = new SeasonThemeService();
