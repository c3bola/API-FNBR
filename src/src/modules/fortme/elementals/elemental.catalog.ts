import { Injectable } from '@nestjs/common';
import { pool } from '../../../infra/database/postgres.config';
import { transaction } from '../../../infra/database/transaction';
import { Notice } from '../fortme.session';

/** Elemental liberado na temporada ativa, com a situação dele na coleção da pessoa consultada. */
export interface Variant {
  id: number; spriteId: number; spriteName: string; spriteSlug: string; description: string | null;
  categoryId: number; categoryCode: string; categoryName: string; backgroundUrl: string | null;
  cardColor: string | null; panelColor: string | null; borderColor: string | null; progressColor: string | null;
  location: string | null; summonCost: number | null; dropChance: number | null;
  imageUrl: string | null; fileId: string | null; isOwned: boolean; isDominated: boolean;
}

export interface Season { id: number; code: string; name: string }
export interface UserConfig { help: boolean; dm: boolean; mentions: boolean; ranking: boolean }

const CATEGORY_EMOJI: Record<string, string> = {
  basico: '🟦', dourado: '👑', gelatina: '🍮', galaxia: '🌌', gema: '💎', metalizado: '⚙️', cubo: '🟪',
  especial: '✨', trapaceiro: '🃏', tempestade: '⛈️', hacker: '💻', cacador: '🎯', gout: '🎃',
};

export function categoryEmoji(code: string): string {
  return CATEGORY_EMOJI[code] ?? '🔹';
}

/** Categorias presentes na lista, na ordem de exibição. */
export function groupByCategory(variants: Variant[]): Variant[][] {
  const groups = new Map<number, Variant[]>();
  for (const variant of variants) groups.set(variant.categoryId, [...groups.get(variant.categoryId) ?? [], variant]);
  return [...groups.values()];
}

@Injectable()
export class ElementalCatalog {
  async season(): Promise<Season> {
    const result = await pool.query('SELECT id_season AS id, code, name FROM gamification.tb_elemental_season WHERE is_active');
    if (!result.rows[0]) throw new Notice('⚠️ Nenhuma temporada está ativa no momento.');
    return result.rows[0];
  }

  async variants(userId: string, filter: { seasonId?: number; categoryId?: number; spriteId?: number; variantId?: number; name?: string } = {}): Promise<Variant[]> {
    // Sem temporada escolhida, a ativa.
    const id = filter.seasonId ?? (await this.season()).id;
    const result = await pool.query<Variant>(
      `SELECT v.id_elemental_variant AS id, s.id_elemental_sprite AS "spriteId", s.name AS "spriteName", s.slug AS "spriteSlug", s.description,
              c.id_elemental_category AS "categoryId", c.code AS "categoryCode", c.name AS "categoryName", c.background_url AS "backgroundUrl",
              c.card_color AS "cardColor", c.panel_color AS "panelColor", c.border_color AS "borderColor", c.progress_color AS "progressColor",
              v.location, v.summon_cost AS "summonCost", v.drop_chance::float8 AS "dropChance",
              COALESCE(v.image_url, s.image_url) AS "imageUrl", COALESCE(v.telegram_file_id, s.telegram_file_id) AS "fileId",
              o.fk_id_user IS NOT NULL AS "isOwned", COALESCE(o.is_dominated, FALSE) AS "isDominated"
       FROM gamification.tb_elemental_season_variant sv
       JOIN gamification.tb_elemental_variant v ON v.id_elemental_variant = sv.fk_id_variant AND v.is_active
       JOIN gamification.tb_elemental_sprite s ON s.id_elemental_sprite = v.fk_id_sprite AND s.is_active
       JOIN gamification.tb_elemental_category c ON c.id_elemental_category = v.fk_id_category AND c.is_active
       LEFT JOIN gamification.tb_elemental_collection o ON o.fk_id_user = $2 AND o.fk_id_season = $1 AND o.fk_id_variant = v.id_elemental_variant
       WHERE sv.fk_id_season = $1 AND sv.is_available
         AND ($3::int IS NULL OR c.id_elemental_category = $3) AND ($4::int IS NULL OR s.id_elemental_sprite = $4)
         AND ($5::int IS NULL OR v.id_elemental_variant = $5)
         AND ($6::text IS NULL OR POSITION(LOWER($6) IN LOWER(s.name)) > 0 OR s.slug = LOWER($6))
       ORDER BY c.display_order, c.id_elemental_category, s.name, v.id_elemental_variant`,
      [id, userId, filter.categoryId ?? null, filter.spriteId ?? null, filter.variantId ?? null, filter.name ?? null]);
    return result.rows;
  }

  async variant(userId: string, variantId: number): Promise<Variant> {
    const [variant] = await this.variants(userId, { variantId });
    if (!variant) throw new Notice('⚠️ Este elemental não está disponível na temporada atual.');
    return variant;
  }

  /** Marca ou desmarca; devolve se a pessoa passou a ter o elemental. */
  async toggleOwned(userId: string, variantId: number, communityId: string | null): Promise<boolean> {
    const { id } = await this.season();
    await this.variant(userId, variantId);
    const removed = await pool.query(
      'DELETE FROM gamification.tb_elemental_collection WHERE fk_id_user = $1 AND fk_id_season = $2 AND fk_id_variant = $3', [userId, id, variantId]);
    if (removed.rowCount) return false;
    await pool.query(
      `INSERT INTO gamification.tb_elemental_collection (fk_id_user, fk_id_season, fk_id_variant, fk_id_comunidade) VALUES ($1, $2, $3, $4)
       ON CONFLICT DO NOTHING`, [userId, id, variantId, communityId]);
    return true;
  }

  async toggleDominated(userId: string, variantId: number): Promise<boolean> {
    const { id } = await this.season();
    const result = await pool.query(
      `UPDATE gamification.tb_elemental_collection SET is_dominated = NOT is_dominated
       WHERE fk_id_user = $1 AND fk_id_season = $2 AND fk_id_variant = $3 RETURNING is_dominated`, [userId, id, variantId]);
    if (!result.rows[0]) throw new Notice('❌ Marque o elemental na coleção antes de dominá-lo!');
    return result.rows[0].is_dominated;
  }

  async findUser(username: string): Promise<{ userId: string; name: string } | null> {
    const result = await pool.query(
      `SELECT id_user AS "userId", name FROM iam.vw_user_profile WHERE LOWER(username) = LOWER($1) AND status = 'active' LIMIT 1`, [username]);
    return result.rows[0] ?? null;
  }

  async config(userId: string): Promise<UserConfig> {
    const result = await pool.query(
      `SELECT help_enabled AS help, dm_enabled AS dm, mentions_enabled AS mentions, ranking_enabled AS ranking
       FROM gamification.tb_elemental_user_config WHERE fk_id_user = $1`, [userId]);
    return result.rows[0] ?? { help: true, dm: true, mentions: true, ranking: true };
  }

  async toggleConfig(userId: string, setting: keyof UserConfig): Promise<void> {
    // `setting` vem do tipo fechado acima, nunca do usuário: pode compor o SQL.
    const column = `${setting}_enabled`;
    await pool.query(
      `INSERT INTO gamification.tb_elemental_user_config AS config (fk_id_user, ${column}) VALUES ($1, FALSE)
       ON CONFLICT (fk_id_user) DO UPDATE SET ${column} = NOT config.${column}, updated_at = NOW()`, [userId]);
  }

  // Agradecimentos ---------------------------------------------------------------------------------------------

  async startThanks(requesterId: string, helperId: string, communityId: string, telegramUserId: number): Promise<void> {
    await pool.query(
      `INSERT INTO gamification.tb_fortme_thanks_session (fk_requester, fk_helper, fk_id_comunidade, telegram_user_id, expires_at)
       VALUES ($1, $2, $3, $4, NOW() + INTERVAL '30 minutes')
       ON CONFLICT (fk_requester, fk_id_comunidade) DO UPDATE
       SET fk_helper = EXCLUDED.fk_helper, selected_variant_ids = ARRAY[]::INT[], expires_at = EXCLUDED.expires_at, updated_at = NOW()`,
      [requesterId, helperId, communityId, telegramUserId]);
  }

  async thanks(requesterId: string, communityId: string | null): Promise<{ helperId: string; helperName: string; selected: number[] }> {
    const result = await pool.query(
      `SELECT t.fk_helper AS "helperId", p.name AS "helperName", t.selected_variant_ids AS selected
       FROM gamification.tb_fortme_thanks_session t JOIN iam.vw_user_profile p ON p.id_user = t.fk_helper
       WHERE t.fk_requester = $1 AND t.fk_id_comunidade = $2 AND t.expires_at > NOW()`, [requesterId, communityId]);
    if (!result.rows[0]) throw new Notice('❌ Este agradecimento expirou. Use /agradecer de novo.');
    return result.rows[0];
  }

  async toggleThanks(requesterId: string, communityId: string | null, variantId: number): Promise<void> {
    await pool.query(
      `UPDATE gamification.tb_fortme_thanks_session
       SET selected_variant_ids = CASE WHEN $3 = ANY(selected_variant_ids) THEN array_remove(selected_variant_ids, $3) ELSE selected_variant_ids || $3::int END,
           updated_at = NOW()
       WHERE fk_requester = $1 AND fk_id_comunidade = $2 AND expires_at > NOW()`, [requesterId, communityId, variantId]);
  }

  async cancelThanks(requesterId: string, communityId: string | null): Promise<void> {
    await pool.query('DELETE FROM gamification.tb_fortme_thanks_session WHERE fk_requester = $1 AND fk_id_comunidade = $2', [requesterId, communityId]);
  }

  /**
   * Completa a coleção de quem agradeceu e registra as ajudas. Apagar a sessão primeiro impede registro em dobro. Todas ficam no histórico, mas só vale
   * pontos (`is_scored`) o elemental que era novo na coleção e que ainda não rendeu pontos por esta mesma pessoa na temporada: desmarcar e agradecer
   * de novo não soma nada.
   */
  async finishThanks(requesterId: string, communityId: string | null): Promise<{ helperId: string; total: number; added: number; scored: number }> {
    const { id } = await this.season();
    return transaction(async (client) => {
      const session = await client.query(
        `DELETE FROM gamification.tb_fortme_thanks_session
         WHERE fk_requester = $1 AND fk_id_comunidade = $2 AND expires_at > NOW() RETURNING fk_helper, selected_variant_ids`, [requesterId, communityId]);
      if (!session.rows[0]) throw new Notice('❌ Este agradecimento expirou. Use /agradecer de novo.');
      const { fk_helper: helperId, selected_variant_ids: variants } = session.rows[0];
      if (!variants.length) throw new Notice('⚠️ Selecione pelo menos um elemental antes de encerrar!');
      const added = await client.query<{ id: number }>(
        `INSERT INTO gamification.tb_elemental_collection (fk_id_user, fk_id_season, fk_id_variant, fk_id_comunidade, origin)
         SELECT $1, $2, UNNEST($3::int[]), $4, 'help' ON CONFLICT DO NOTHING RETURNING fk_id_variant AS id`, [requesterId, id, variants, communityId]);
      const helps = await client.query<{ isScored: boolean }>(
        `INSERT INTO gamification.tb_elemental_help_log (fk_id_sender, fk_id_receiver, fk_id_comunidade, fk_id_variant, fk_id_season, action, is_scored)
         SELECT $1, $2, $3, picked.id, $5, 'thank', picked.id = ANY($6::int[]) AND NOT EXISTS (
           SELECT 1 FROM gamification.tb_elemental_help_log h WHERE h.fk_id_receiver = $2 AND h.fk_id_season = $5 AND h.fk_id_variant = picked.id AND h.action = 'thank' AND h.is_scored)
         FROM UNNEST($4::int[]) picked(id) RETURNING is_scored AS "isScored"`, [helperId, requesterId, communityId, variants, id, added.rows.map((row) => row.id)]);
      return { helperId, total: variants.length, added: added.rowCount ?? 0, scored: helps.rows.filter((row) => row.isScored).length };
    });
  }

  // Comunidade -------------------------------------------------------------------------------------------------

  async helpers(variantId: number, requesterId: string): Promise<{ telegramId: number; name: string; username: string | null; mentions: boolean }[]> {
    const { id } = await this.season();
    const result = await pool.query(
      `SELECT p.telegram_id::float8 AS "telegramId", p.name, p.username, COALESCE(config.mentions_enabled, TRUE) AS mentions
       FROM gamification.tb_elemental_collection c
       JOIN iam.vw_user_profile p ON p.id_user = c.fk_id_user AND p.status = 'active' AND p.telegram_id IS NOT NULL
       LEFT JOIN gamification.tb_elemental_user_config config ON config.fk_id_user = c.fk_id_user
       WHERE c.fk_id_variant = $1 AND c.fk_id_season = $2 AND c.fk_id_user <> $3 AND COALESCE(config.help_enabled, TRUE)
       ORDER BY RANDOM() LIMIT 15`, [variantId, id, requesterId]);
    return result.rows;
  }

  async recordRequest(requesterId: string, communityId: string | null, variantId: number): Promise<void> {
    const { id } = await this.season();
    // Um pedido ainda não tem ajudante: quem pediu aparece nos dois lados.
    await pool.query(
      `INSERT INTO gamification.tb_elemental_help_log (fk_id_sender, fk_id_receiver, fk_id_comunidade, fk_id_variant, fk_id_season, action)
       VALUES ($1, $1, $2, $3, $4, 'request')`, [requesterId, communityId, variantId, id]);
  }

  async guardians(communityId: string): Promise<{ name: string; helps: number }[]> {
    const result = await pool.query(
      `SELECT p.name, COUNT(*)::int AS helps FROM gamification.tb_elemental_help_log h JOIN iam.vw_user_profile p ON p.id_user = h.fk_id_sender
       WHERE h.fk_id_comunidade = $1 AND h.action = 'thank' GROUP BY p.id_user, p.name ORDER BY helps DESC, p.name LIMIT 10`, [communityId]);
    return result.rows;
  }

  async diary(communityId: string): Promise<{ telegramId: number | null; name: string; spriteName: string; categoryName: string; time: string }[]> {
    const result = await pool.query(
      `SELECT p.telegram_id::float8 AS "telegramId", p.name, s.name AS "spriteName", c.name AS "categoryName",
              TO_CHAR(o.marked_at AT TIME ZONE 'America/Sao_Paulo', 'DD/MM HH24:MI') AS time
       FROM gamification.tb_elemental_collection o
       JOIN iam.vw_user_profile p ON p.id_user = o.fk_id_user
       JOIN gamification.tb_elemental_variant v ON v.id_elemental_variant = o.fk_id_variant
       JOIN gamification.tb_elemental_sprite s ON s.id_elemental_sprite = v.fk_id_sprite
       JOIN gamification.tb_elemental_category c ON c.id_elemental_category = v.fk_id_category
       WHERE o.fk_id_comunidade = $1 ORDER BY o.marked_at DESC LIMIT 10`, [communityId]);
    return result.rows;
  }

  // Jardim e capas ---------------------------------------------------------------------------------------------

  async garden(userId: string): Promise<{ code: string; name: string; available: number; owned: number; dominated: number }[]> {
    const result = await pool.query(
      `SELECT s.code, s.name, COUNT(v.id_elemental_variant)::int AS available, COUNT(o.fk_id_variant)::int AS owned,
              COUNT(*) FILTER (WHERE o.is_dominated)::int AS dominated
       FROM gamification.tb_elemental_season s
       LEFT JOIN gamification.tb_elemental_season_variant sv ON sv.fk_id_season = s.id_season AND sv.is_available
       LEFT JOIN gamification.tb_elemental_variant v ON v.id_elemental_variant = sv.fk_id_variant AND v.is_active
       LEFT JOIN gamification.tb_elemental_collection o ON o.fk_id_season = s.id_season AND o.fk_id_variant = v.id_elemental_variant AND o.fk_id_user = $1
       GROUP BY s.id_season ORDER BY s.chapter, s.season_number, s.id_season`, [userId]);
    return result.rows;
  }

  async helpsGiven(userId: string, seasonId: number): Promise<number> {
    const result = await pool.query(
      `SELECT COUNT(*)::int AS total FROM gamification.tb_elemental_help_log WHERE fk_id_sender = $1 AND fk_id_season = $2 AND action = 'thank'`, [userId, seasonId]);
    return result.rows[0].total;
  }
}
