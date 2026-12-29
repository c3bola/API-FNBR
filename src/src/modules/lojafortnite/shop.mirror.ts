import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { fetchFortniteApi, readEnvelope } from '../knowledge/fortnite-api.client';
import { DAY_MS, dateOf, dayOf, fingerprintOf, normalizeOffers, Offer, RawEntry } from './shop.offers';

const SHOP_PATH = '/v2/shop';
/** O `4` traz as aparições de cada item (`shopHistory`), que a resposta comum não tem. */
const HISTORY_FLAGS = '?responseFlags=4';
const CATALOG_PATH = '/v2/cosmetics';
/** A loja pode mudar durante o dia, além da virada. */
const REFRESH_MS = 10 * 60_000;
/** A origem pode publicar a loja aos poucos: só vale depois deste tempo sem mudar. */
const SETTLE_MS = 2 * 60_000;

export interface ShopDay { shopDate: string; revision: number; offers: Offer[]; changedAt: Date; syncedAt: Date }

/** Espelho da loja do jogo e das aparições de cada item. */
class ShopMirror {
  async sync(): Promise<void> {
    const { date, entries } = readEnvelope<{ date: string; entries: RawEntry[] }>(await fetchFortniteApi(`${SHOP_PATH}${HISTORY_FLAGS}`), SHOP_PATH);
    await this.replace(date, entries ?? []);
  }

  async replace(date: string, entries: RawEntry[]): Promise<void> {
    const offers = normalizeOffers(entries);
    if (!offers.length) throw new Error('A Fortnite-API devolveu a loja vazia.');
    const shopDate = dateOf(dayOf(date));
    const fingerprint = fingerprintOf(offers);
    await transaction(async (client) => {
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('fortnite_shop'))`);
      const known = (await client.query<{ revision: number; fingerprint: string; offers: Offer[] }>(
        'SELECT revision, fingerprint, offers FROM cosmetics.tb_shop_day WHERE shop_date = $1', [shopDate])).rows[0];
      const revisions = new Map(known?.offers.map((offer) => [offer.key, offer.revision]));
      const hasNew = Boolean(known) && offers.some(({ key }) => !revisions.has(key));
      const revision = (known?.revision ?? 1) + Number(hasNew);
      const saved = offers.map((offer) => ({ ...offer, revision: revisions.get(offer.key) ?? revision }));
      await client.query(
        `INSERT INTO cosmetics.tb_shop_day (shop_date, revision, fingerprint, offers) VALUES ($1, $2, $3, $4::jsonb)
         ON CONFLICT (shop_date) DO UPDATE SET revision = EXCLUDED.revision, offers = EXCLUDED.offers, synced_at = NOW(), fingerprint = EXCLUDED.fingerprint,
           changed_at = CASE WHEN tb_shop_day.fingerprint = EXCLUDED.fingerprint THEN tb_shop_day.changed_at ELSE NOW() END`,
        [shopDate, revision, fingerprint, JSON.stringify(saved)]);

      // Vale o menor preço em que o item é vendido sozinho: o de um pacote não diz quanto ele custa.
      const prices = new Map<string, number | null>();
      for (const { gameIds, price } of offers) {
        for (const id of gameIds) {
          const [alone, before] = [gameIds.length === 1 ? price : null, prices.get(id) ?? null];
          prices.set(id, alone === null ? before : before === null ? alone : Math.min(alone, before));
        }
      }
      const day = dayOf(shopDate);
      await client.query(
        `WITH today AS (
           SELECT c.id_cosmetic, s.price FROM UNNEST($1::text[], $2::int[]) AS s(game_id, price) JOIN cosmetics.tb_cosmetic c ON LOWER(c.game_id) = s.game_id
         ), kept AS (
           UPDATE cosmetics.tb_cosmetic_shop_appearance a SET out_at = $4, final_price = COALESCE(today.price, a.final_price)
           FROM today WHERE a.fk_id_cosmetic = today.id_cosmetic AND NOT a.is_bundle AND a.out_at >= $3 AND a.in_at < $4 RETURNING a.fk_id_cosmetic
         )
         INSERT INTO cosmetics.tb_cosmetic_shop_appearance (fk_id_cosmetic, in_at, out_at, final_price)
         SELECT id_cosmetic, LEAST(NOW(), $4::timestamptz - INTERVAL '1 second'), $4, price FROM today WHERE id_cosmetic NOT IN (SELECT fk_id_cosmetic FROM kept)
         ON CONFLICT DO NOTHING`,
        [[...prices.keys()], [...prices.values()], new Date(day * DAY_MS), new Date((day + 1) * DAY_MS)]);
      await client.query('UPDATE cosmetics.tb_cosmetic_sync_setting SET last_shop_sync_at = NOW()');
    });
  }

  /** A loja mais recente que já foi copiada. */
  async current(): Promise<ShopDay | null> {
    return (await pool.query(
      `SELECT shop_date::text AS "shopDate", revision, offers, changed_at AS "changedAt", synced_at AS "syncedAt" FROM cosmetics.tb_shop_day ORDER BY shop_date DESC LIMIT 1`)).rows[0] ?? null;
  }

  isDue(now: Date, last: Pick<ShopDay, 'shopDate' | 'syncedAt'> | null): boolean {
    return !last || dayOf(last.shopDate) < dayOf(now) || now.getTime() - last.syncedAt.getTime() >= REFRESH_MS;
  }

  isSettled(now: Date, { changedAt }: Pick<ShopDay, 'changedAt'>): boolean {
    return now.getTime() - changedAt.getTime() >= SETTLE_MS;
  }

  /** Falta o passado: nunca foi lido, ou a API ficou um dia inteiro sem copiar a loja. Espera o catálogo existir. */
  async needsHistory(now: Date): Promise<boolean> {
    const today = dateOf(dayOf(now));
    const { rows: [state] } = await pool.query<{ needed: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM cosmetics.tb_cosmetic) AND NOT EXISTS (
         SELECT 1 FROM cosmetics.tb_shop_history_sync
         WHERE (synced_at AT TIME ZONE 'UTC')::date >= $1::date OR EXISTS (SELECT 1 FROM cosmetics.tb_shop_day WHERE shop_date = $1::date - 1)) AS needed`, [today]);
    return state.needed;
  }

  async importHistory(): Promise<number> {
    const text = await fetchFortniteApi(`${CATALOG_PATH}${HISTORY_FLAGS}`);
    return this.saveHistory(historyWindows(readEnvelope<Record<string, HistoryItem[]>>(text, CATALOG_PATH)));
  }

  /** O período importado substitui os pedaços dele que a cópia diária guardou. */
  async saveHistory(windows: HistoryWindow[]): Promise<number> {
    return transaction(async (client) => {
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('fortnite_shop'))`);
      await client.query('CREATE TEMP TABLE past_windows (id_cosmetic INT, in_at TIMESTAMPTZ, out_at TIMESTAMPTZ) ON COMMIT DROP');
      const column = (pick: (window: HistoryWindow) => unknown) => windows.map(pick);
      await client.query(
        `INSERT INTO past_windows SELECT c.id_cosmetic, w.in_at, w.out_at FROM UNNEST($1::text[], $2::timestamptz[], $3::timestamptz[]) AS w(game_id, in_at, out_at)
         JOIN cosmetics.tb_cosmetic c ON LOWER(c.game_id) = w.game_id`, [column((w) => w.gameId), column((w) => w.inAt), column((w) => w.outAt)]);
      await client.query('CREATE INDEX ON past_windows (id_cosmetic); ANALYZE past_windows');
      await client.query(
        `DELETE FROM cosmetics.tb_cosmetic_shop_appearance a USING past_windows w
         WHERE a.fk_id_cosmetic = w.id_cosmetic AND a.in_at >= w.in_at AND a.out_at <= w.out_at`);
      const saved = await client.query(
        `INSERT INTO cosmetics.tb_cosmetic_shop_appearance (fk_id_cosmetic, in_at, out_at)
         SELECT DISTINCT ON (w.id_cosmetic, w.in_at) w.id_cosmetic, w.in_at, w.out_at FROM past_windows w
         WHERE NOT EXISTS (SELECT 1 FROM cosmetics.tb_cosmetic_shop_appearance a WHERE a.fk_id_cosmetic = w.id_cosmetic AND a.in_at < w.out_at AND a.out_at > w.in_at)
         ON CONFLICT DO NOTHING`);
      await client.query(`INSERT INTO cosmetics.tb_shop_history_sync (id_sync, windows) VALUES (1, $1) ON CONFLICT (id_sync) DO UPDATE SET windows = EXCLUDED.windows, synced_at = NOW()`, [windows.length]);
      return saved.rowCount ?? 0;
    });
  }
}

interface HistoryItem { id?: string; shopHistory?: string[] | null }
export interface HistoryWindow { gameId: string; inAt: Date; outAt: Date }

/** A origem dá uma data por dia na loja; dias seguidos viram um período. */
export function historyWindows(data: Record<string, HistoryItem[]>): HistoryWindow[] {
  const windows: HistoryWindow[] = [];
  for (const items of Object.values(data)) {
    if (!Array.isArray(items)) continue;
    for (const { id, shopHistory } of items) {
      if (!id || !shopHistory?.length) continue;
      const days = [...new Set(shopHistory.map(dayOf))].sort((a, b) => a - b);
      let start = days[0];
      days.forEach((day, index) => {
        if (days[index + 1] === day + 1) return;
        windows.push({ gameId: id.toLowerCase(), inAt: new Date(start * DAY_MS), outAt: new Date((day + 1) * DAY_MS) });
        start = days[index + 1];
      });
    }
  }
  return windows;
}

export const shopMirror = new ShopMirror();
