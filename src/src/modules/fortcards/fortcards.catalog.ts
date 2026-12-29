import { transaction } from '../../infra/database/transaction';
import { CREW, CREW_SERIES, readSettings } from './fortcards.config';
import { fortcardsGroups } from './fortcards.groups';
import { ORIGINS } from './fortcards.origins';
import { syncStyles } from './fortcards.styles';

/** Quantas skins num mesmo dia marcam a abertura de uma temporada, quando o jogo entrega também as do Passe. */
const OPENING_SIZE = 5;

/** Condição SQL: a skin `c` já saiu no jogo. Personagens do mapa e modelos provisórios não têm temporada ou têm nomes como "TBD". */
export const IS_RELEASED = `c.intro_chapter IS NOT NULL AND c.name !~* '^(tbd|null|pnj)' AND c.game_id !~* '_npc(_|$)|placeholder'`;

/**
 * O que o catálogo diz de cada skin: a origem conhecida, se já foi lançada (personagens do mapa e modelos provisórios não têm temporada
 * ou têm nomes como "TBD") e se a origem precisa ser conferida.
 */
export const FACTS = `
  WITH outfit AS (
    SELECT c.*, COALESCE(s.code = '${CREW_SERIES}', FALSE) AS is_crew FROM cosmetics.tb_cosmetic c
    JOIN cosmetics.tb_cosmetic_type t ON t.id_type = c.fk_id_type AND t.code = 'outfit' JOIN cosmetics.tb_cosmetic_family f ON f.id_family = c.fk_id_family AND f.code = 'br'
    LEFT JOIN cosmetics.tb_cosmetic_series s ON s.id_series = c.fk_id_series
  ), opening AS (
    SELECT intro_chapter, intro_season, MIN(day) AS day FROM (
      SELECT intro_chapter, intro_season, added_at::date AS day FROM outfit WHERE intro_chapter IS NOT NULL GROUP BY 1, 2, 3 HAVING COUNT(*) >= ${OPENING_SIZE}) days GROUP BY 1, 2
  ), fact AS (
    SELECT c.id_cosmetic, c.added_at, COALESCE(c.featured_url, c.icon_url) IS NOT NULL AS has_art,
           CASE WHEN c.is_crew THEN '${CREW}' ELSE COALESCE(known.source, 'itemshop') END AS source, known.price, c.is_crew OR known.source IS NOT NULL AS is_known,
           ${IS_RELEASED} AS is_released,
           NOT c.is_crew AND known.source IS NULL AND COALESCE(c.added_at::date = opening.day, FALSE) AS needs_review
    FROM outfit c LEFT JOIN UNNEST($1::text[], $2::text[], $3::int[]) AS known(game_id, source, price) ON known.game_id = LOWER(c.game_id)
    LEFT JOIN opening ON opening.intro_chapter = c.intro_chapter AND opening.intro_season = c.intro_season
  )`;
export const KNOWN = [ORIGINS.map((item) => item.gameId), ORIGINS.map((item) => item.source), ORIGINS.map((item) => item.price)];

/** Traz as skins do catálogo para os cards. */
class FortcardsCatalog {
  /**
   * Cria o card de cada skin que ainda não tem um e libera as que já foram lançadas. Roda ao iniciar a API, depois de cada atualização
   * do catálogo e pelo painel. Um card em que alguém mexeu nunca é alterado.
   * O ajuste `autoRelease` diz quais são liberadas; as outras ficam pendentes.
   */
  async sync(): Promise<{ created: number; released: number }> {
    const result = await transaction(async (client) => {
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('fortcards_card'))`);
      const { autoRelease } = await readSettings(client);
      const created = await client.query(
        `${FACTS} INSERT INTO gamification.tb_fortcards_card (id_card, fk_id_cosmetic, source, status)
         SELECT (SELECT COALESCE(MAX(id_card), 0) FROM gamification.tb_fortcards_card) + ROW_NUMBER() OVER (ORDER BY fact.added_at NULLS LAST, fact.id_cosmetic), fact.id_cosmetic, fact.source, 'pending'
         FROM fact WHERE fact.has_art AND NOT EXISTS (SELECT 1 FROM gamification.tb_fortcards_card k WHERE k.fk_id_cosmetic = fact.id_cosmetic)`, KNOWN);
      const waiting = `SELECT COUNT(*)::int AS total FROM gamification.tb_fortcards_card WHERE is_auto AND status = 'available'`;
      const before = (await client.query(waiting)).rows[0].total as number;
      await client.query(
        `${FACTS} UPDATE gamification.tb_fortcards_card k SET source = fact.source, price = COALESCE(k.price, fact.price), needs_review = fact.needs_review AND fact.is_released,
           status = CASE WHEN (fact.is_released AND $4 = 'all') OR (fact.source = '${CREW}' AND $4 <> 'none') THEN 'available' ELSE k.status END
         FROM fact WHERE k.fk_id_cosmetic = fact.id_cosmetic AND k.is_auto`, [...KNOWN, autoRelease]);
      await syncStyles(client);
      return { created: created.rowCount ?? 0, released: (await client.query(waiting)).rows[0].total - before };
    });
    await fortcardsGroups.classify();
    return result;
  }
}

export const fortcardsCatalog = new FortcardsCatalog();
