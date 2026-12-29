import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../../shared/http';
import { rarityKey, RARITY_LABELS } from '../cosmetics/rarity-art';
import { mergeStays } from './prediction.service';
import { DAY_MS, dayOf } from './shop.offers';

/** Item do catálogo do jogo, com o que as consultas mostram. */
export interface CatalogItem {
  id: number; gameId: string; name: string; type: string | null; typeName: string; rarityCode: string | null; seriesCode: string | null; setName: string | null;
  imageUrl: string | null; description: string | null; chapter: number | null; season: string | null;
}
export interface OwnItem extends CatalogItem { hasIt: boolean; hasAlert: boolean }
/** Passagens pela loja, em dias desde 1970 (UTC). */
export interface ShopRecord { stays: [first: number, last: number][] }

const MAX_ALERTS = 100;
/** Versões LEGO e do Fall Guys repetem o nome da skin e não são vendidas à parte. */
const FAMILIES = `'br', 'car', 'instrument', 'track'`;
const COLUMNS = `c.id_cosmetic AS id, LOWER(c.game_id) AS "gameId", c.name, t.code AS type,
  COALESCE(t.display_name, CASE f.code WHEN 'track' THEN 'Música' WHEN 'instrument' THEN 'Instrumento' WHEN 'car' THEN 'Carro' ELSE 'Item' END) AS "typeName",
  r.code AS "rarityCode", s.code AS "seriesCode", e.name AS "setName", COALESCE(c.featured_url, c.icon_url, c.small_icon_url) AS "imageUrl", c.description,
  c.intro_chapter AS chapter, c.intro_season AS season`;
const FROM = `cosmetics.tb_cosmetic c JOIN cosmetics.tb_cosmetic_family f ON f.id_family = c.fk_id_family AND f.code IN (${FAMILIES})
  LEFT JOIN cosmetics.tb_cosmetic_type t ON t.id_type = c.fk_id_type LEFT JOIN cosmetics.tb_cosmetic_rarity r ON r.id_rarity = c.fk_id_rarity
  LEFT JOIN cosmetics.tb_cosmetic_series s ON s.id_series = c.fk_id_series LEFT JOIN cosmetics.tb_cosmetic_set e ON e.id_set = c.fk_id_set`;
const PLAIN = `TRANSLATE(LOWER(c.name), 'áàâãäéèêëíìîïóòôõöúùûüçñ', 'aaaaaeeeeiiiiooooouuuucn')`;

export const plain = (value: string): string => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
export const rarityName = ({ seriesCode, rarityCode }: Pick<CatalogItem, 'seriesCode' | 'rarityCode'>): string => RARITY_LABELS[rarityKey(seriesCode, rarityCode)];

class LojafortniteCatalog {
  /** Nome igual primeiro, depois o começo do nome; as skins vêm antes dos outros tipos. */
  async search(term: string, { limit = 12, onlyOutfits = false } = {}): Promise<{ items: CatalogItem[]; total: number }> {
    const query = plain(term);
    if (query.length < 2) return { items: [], total: 0 };
    const { rows } = await pool.query<CatalogItem & { total: number }>(
      `SELECT ${COLUMNS}, COUNT(*) OVER ()::int AS total FROM ${FROM}
       WHERE POSITION($1 IN ${PLAIN}) > 0 AND (NOT $3 OR t.code = 'outfit')
       ORDER BY ${PLAIN} = $1 DESC, (t.code = 'outfit') IS TRUE DESC, POSITION($1 IN ${PLAIN}) = 1 DESC, c.added_at DESC NULLS LAST, c.id_cosmetic LIMIT $2`, [query, limit, onlyOutfits]);
    return { items: rows.map(({ total: _total, ...item }) => item), total: rows[0]?.total ?? 0 };
  }

  async item(id: number): Promise<CatalogItem | null> {
    return (await pool.query<CatalogItem>(`SELECT ${COLUMNS} FROM ${FROM} WHERE c.id_cosmetic = $1`, [id])).rows[0] ?? null;
  }

  async byGameId(gameId: string): Promise<CatalogItem | null> {
    return (await pool.query<CatalogItem>(`SELECT ${COLUMNS} FROM ${FROM} WHERE LOWER(c.game_id) = $1`, [gameId])).rows[0] ?? null;
  }

  async idsOf(gameIds: string[]): Promise<Map<string, number>> {
    const { rows } = await pool.query<{ gameId: string; id: number }>('SELECT LOWER(game_id) AS "gameId", id_cosmetic AS id FROM cosmetics.tb_cosmetic WHERE LOWER(game_id) = ANY($1)', [gameIds]);
    return new Map(rows.map(({ gameId, id }) => [gameId, id]));
  }

  async record(id: number): Promise<ShopRecord> {
    const { rows } = await pool.query<{ first: string; last: string }>(
      `SELECT (in_at AT TIME ZONE 'UTC')::date::text AS first, ((out_at - INTERVAL '1 second') AT TIME ZONE 'UTC')::date::text AS last
       FROM cosmetics.tb_cosmetic_shop_appearance WHERE fk_id_cosmetic = $1 AND out_at IS NOT NULL ORDER BY in_at`, [id]);
    return { stays: mergeStays(rows.map(({ first, last }) => [dayOf(first), dayOf(last)])) };
  }

  /** Último dia na loja antes de hoje, para saber quem voltou depois de muito tempo. Quem nunca veio fica de fora. */
  async lastSeen(gameIds: string[], shopDate: string): Promise<Map<string, number>> {
    const { rows } = await pool.query<{ gameId: string; last: string }>(
      `SELECT LOWER(c.game_id) AS "gameId", MAX(((a.out_at - INTERVAL '1 second') AT TIME ZONE 'UTC')::date)::text AS last
       FROM cosmetics.tb_cosmetic c JOIN cosmetics.tb_cosmetic_shop_appearance a ON a.fk_id_cosmetic = c.id_cosmetic
       WHERE LOWER(c.game_id) = ANY($1) AND a.in_at < $2 GROUP BY 1`, [gameIds, new Date(dayOf(shopDate) * DAY_MS)]);
    return new Map(rows.map(({ gameId, last }) => [gameId, dayOf(last)]));
  }

  // O que a pessoa tem e quer --------------------------------------------------------------------------------------
  async marks(userId: string, id: number): Promise<{ hasIt: boolean; hasAlert: boolean }> {
    return (await pool.query(
      `SELECT EXISTS (SELECT 1 FROM cosmetics.tb_user_cosmetic WHERE fk_id_user = $1 AND fk_id_cosmetic = $2) AS "hasIt",
              EXISTS (SELECT 1 FROM cosmetics.tb_cosmetic_alert WHERE fk_id_user = $1 AND fk_id_cosmetic = $2 AND alert_type = 'return' AND is_active) AS "hasAlert"`, [userId, id])).rows[0];
  }

  async setOwned(userId: string, id: number, isOwned: boolean): Promise<void> {
    if (!isOwned) await pool.query('DELETE FROM cosmetics.tb_user_cosmetic WHERE fk_id_user = $1 AND fk_id_cosmetic = $2', [userId, id]);
    else await pool.query('INSERT INTO cosmetics.tb_user_cosmetic (fk_id_user, fk_id_cosmetic) SELECT $1, id_cosmetic FROM cosmetics.tb_cosmetic WHERE id_cosmetic = $2 ON CONFLICT DO NOTHING', [userId, id]);
  }

  async setAlert(userId: string, id: number, isOn: boolean): Promise<void> {
    if (!isOn) {
      await pool.query(`DELETE FROM cosmetics.tb_cosmetic_alert WHERE fk_id_user = $1 AND fk_id_cosmetic = $2 AND alert_type = 'return'`, [userId, id]);
      return;
    }
    const { rows: [state] } = await pool.query<{ total: number }>(`SELECT COUNT(*)::int AS total FROM cosmetics.tb_cosmetic_alert WHERE fk_id_user = $1 AND alert_type = 'return'`, [userId]);
    if (state.total >= MAX_ALERTS) throw new HttpError(409, `Você já tem ${MAX_ALERTS} avisos. Apague um para adicionar outro.`);
    await pool.query(
      `INSERT INTO cosmetics.tb_cosmetic_alert (fk_id_user, fk_id_cosmetic, alert_type) SELECT $1, id_cosmetic, 'return' FROM cosmetics.tb_cosmetic WHERE id_cosmetic = $2
       ON CONFLICT (fk_id_user, fk_id_cosmetic, alert_type, COALESCE(after_days, 0)) DO UPDATE SET is_active = TRUE, updated_at = NOW()`, [userId, id]);
  }

  owned(userId: string, limit: number, offset: number): Promise<{ items: CatalogItem[]; total: number }> {
    return this.list('cosmetics.tb_user_cosmetic', '', userId, limit, offset);
  }

  alerts(userId: string, limit: number, offset: number): Promise<{ items: CatalogItem[]; total: number }> {
    return this.list('cosmetics.tb_cosmetic_alert', `AND x.alert_type = 'return' AND x.is_active`, userId, limit, offset);
  }

  private async list(table: string, filter: string, userId: string, limit: number, offset: number): Promise<{ items: CatalogItem[]; total: number }> {
    const [items, total] = await Promise.all([
      pool.query<CatalogItem>(`SELECT ${COLUMNS} FROM ${FROM} JOIN ${table} x ON x.fk_id_cosmetic = c.id_cosmetic WHERE x.fk_id_user = $1 ${filter} ORDER BY c.name, c.id_cosmetic LIMIT $2 OFFSET $3`, [userId, limit, offset]),
      pool.query<{ total: number }>(`SELECT COUNT(*)::int AS total FROM ${table} x WHERE x.fk_id_user = $1 ${filter}`, [userId])]);
    return { items: items.rows, total: total.rows[0].total };
  }

  /** Dos itens desta loja, os que a pessoa já marcou como dela. */
  async ownedAmong(userId: string, gameIds: string[]): Promise<Set<string>> {
    const { rows } = await pool.query<{ gameId: string }>(
      `SELECT LOWER(c.game_id) AS "gameId" FROM cosmetics.tb_user_cosmetic x JOIN cosmetics.tb_cosmetic c ON c.id_cosmetic = x.fk_id_cosmetic
       WHERE x.fk_id_user = $1 AND LOWER(c.game_id) = ANY($2)`, [userId, gameIds]);
    return new Set(rows.map(({ gameId }) => gameId));
  }

  /** Avisos a enviar: o item entrou na loja depois do pedido e do último aviso. Só é dado como enviado em `alertsSent`. */
  async pendingAlerts(limit = 300): Promise<{ telegramUserId: number; alertIds: number[]; items: { id: number; gameId: string; name: string }[] }[]> {
    const { rows } = await pool.query<{ telegramId: string; alertId: number; id: number; gameId: string; name: string }>(
      `SELECT p.telegram_id::text AS "telegramId", a.id_alert AS "alertId", c.id_cosmetic AS id, LOWER(c.game_id) AS "gameId", c.name
       FROM cosmetics.tb_cosmetic_alert a JOIN cosmetics.tb_cosmetic c ON c.id_cosmetic = a.fk_id_cosmetic
       JOIN iam.vw_user_profile p ON p.id_user = a.fk_id_user AND p.status = 'active' AND p.telegram_id IS NOT NULL
       WHERE a.is_active AND a.alert_type = 'return' AND EXISTS (
         SELECT 1 FROM cosmetics.tb_cosmetic_shop_appearance s WHERE s.fk_id_cosmetic = a.fk_id_cosmetic AND s.out_at > NOW() AND s.in_at > GREATEST(a.created_at, a.last_notified_at))
       ORDER BY p.telegram_id, c.name LIMIT $1`, [limit]);
    const people = new Map<string, { telegramUserId: number; alertIds: number[]; items: { id: number; gameId: string; name: string }[] }>();
    for (const { telegramId, alertId, id, gameId, name } of rows) {
      const person = people.get(telegramId) ?? { telegramUserId: Number(telegramId), alertIds: [], items: [] };
      person.alertIds.push(alertId);
      person.items.push({ id, gameId, name });
      people.set(telegramId, person);
    }
    return [...people.values()];
  }

  async alertsSent(alertIds: number[]): Promise<void> {
    if (alertIds.length) await pool.query('UPDATE cosmetics.tb_cosmetic_alert SET last_notified_at = NOW() WHERE id_alert = ANY($1)', [alertIds]);
  }
}

export const lojafortniteCatalog = new LojafortniteCatalog();
