import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { Notice } from '../fortme/fortme.session';
import { fetchFortniteApi, readEnvelope } from '../knowledge/fortnite-api.client';
import { schedulerEnabled } from '../knowledge/knowledge.service';
import { requireReceiver } from './fortcards.audiences';
import { Card, CARD_COLUMNS, CARD_FROM } from './fortcards.cards';
import { COINS, CREW } from './fortcards.config';
import { addCard, completeQuests, credit, findPlayer, lockPlayer, OpenedPack, openAccount } from './fortcards.wallet';

const PATH = '/v2/shop';
const POLL_MS = 5 * 60_000;
/** A loja pode mudar durante o dia, além da troca da meia-noite (UTC). */
const REFRESH_MS = 60 * 60_000;

interface ShopEntry {
  finalPrice?: number; inDate?: string; outDate?: string | null; bundle?: { name?: string } | null; layout?: { name?: string; rank?: number } | null; sortPriority?: number;
  brItems?: { id: string; type?: { value?: string } }[];
}
export interface ShopSkin { gameId: string; price: number | null; bundleName: string | null; section: string; position: number; inAt: string; outAt: string | null }

/** Uma linha por skin. Vale o menor preço em que ela é a única da oferta: o de um pacote com várias não diz quanto uma custa. */
export function shopSkins(entries: ShopEntry[]): ShopSkin[] {
  const skins = new Map<string, ShopSkin>();
  // As seções de maior `rank` aparecem primeiro no jogo.
  const ordered = [...entries].sort((a, b) => (b.layout?.rank ?? 0) - (a.layout?.rank ?? 0) || (b.sortPriority ?? 0) - (a.sortPriority ?? 0));
  ordered.forEach((entry, position) => {
    const outfits = (entry.brItems ?? []).filter((item) => item.type?.value === 'outfit');
    if (!outfits.length || !entry.inDate) return;
    const price = outfits.length === 1 && entry.finalPrice && entry.finalPrice > 0 ? entry.finalPrice : null;
    for (const { id } of outfits) {
      const gameId = id.toLowerCase();
      const known = skins.get(gameId);
      if (known && (price === null || (known.price !== null && known.price <= price))) continue;
      skins.set(gameId, {
        gameId, price, bundleName: price === null ? entry.bundle?.name?.trim().slice(0, 150) || null : null, section: (entry.layout?.name ?? '').trim().slice(0, 150),
        position: known?.position ?? position, inAt: entry.inDate, outAt: entry.outDate ?? null,
      });
    }
  });
  return [...skins.values()];
}

/** Hora de consultar de novo: virou o dia da loja ou passou uma hora. */
export function isShopDue(now: Date, last: { shopDate: Date; syncedAt: Date } | null): boolean {
  if (!last) return true;
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return last.shopDate.getTime() < today || now.getTime() - last.syncedAt.getTime() >= REFRESH_MS;
}

const ON_SALE = 'shop.in_at <= NOW() AND (shop.out_at IS NULL OR shop.out_at > NOW())';
/** Só cards que existem na coleção e não são do Clube do Fortnite. Os de público restrito aparecem, mas só quem faz parte dele compra. */
const FROM = `${CARD_FROM} JOIN gamification.tb_fortcards_shop shop ON shop.fk_id_cosmetic = k.fk_id_cosmetic AND ${ON_SALE}`;

/** A Loja de Itens do jogo, só com as skins. O card custa os mesmos V-Bucks, pagos com o saldo da coleção. */
class FortcardsShop {
  async sync(): Promise<number> {
    const { date, entries } = readEnvelope<{ date: string; entries: ShopEntry[] }>(await fetchFortniteApi(PATH), PATH);
    if (!entries?.length) throw new Error('A Fortnite-API devolveu a loja vazia.');
    return this.replace(date, entries);
  }

  async replace(date: string, entries: ShopEntry[]): Promise<number> {
    const skins = shopSkins(entries);
    const column = (pick: (skin: ShopSkin) => unknown) => skins.map(pick);
    return transaction(async (client) => {
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('fortcards_shop'))`);
      await client.query('DELETE FROM gamification.tb_fortcards_shop');
      const saved = await client.query(
        `INSERT INTO gamification.tb_fortcards_shop (fk_id_cosmetic, price, bundle_name, section, position, in_at, out_at)
         SELECT c.id_cosmetic, s.price, s.bundle_name, s.section, s.position, s.in_at, s.out_at
         FROM UNNEST($1::text[], $2::int[], $3::text[], $4::text[], $5::int[], $6::timestamptz[], $7::timestamptz[]) AS s(game_id, price, bundle_name, section, position, in_at, out_at)
         JOIN cosmetics.tb_cosmetic c ON LOWER(c.game_id) = s.game_id JOIN cosmetics.tb_cosmetic_type t ON t.id_type = c.fk_id_type AND t.code = 'outfit'
         ON CONFLICT DO NOTHING`,
        [column((s) => s.gameId), column((s) => s.price), column((s) => s.bundleName), column((s) => s.section), column((s) => s.position), column((s) => s.inAt), column((s) => s.outAt)]);
      // O preço do jogo também aparece no card; o que alguém escreveu no painel não muda.
      await client.query(
        `UPDATE gamification.tb_fortcards_card k SET price = shop.price FROM gamification.tb_fortcards_shop shop
         WHERE shop.fk_id_cosmetic = k.fk_id_cosmetic AND k.is_auto AND k.price IS NULL AND shop.price IS NOT NULL`);
      await client.query(
        `INSERT INTO gamification.tb_fortcards_shop_sync (id_sync, shop_date) VALUES (1, $1) ON CONFLICT (id_sync) DO UPDATE SET shop_date = EXCLUDED.shop_date, synced_at = NOW()`, [date]);
      return saved.rowCount ?? 0;
    });
  }

  async lastSync(): Promise<{ shopDate: Date; syncedAt: Date } | null> {
    return (await pool.query('SELECT shop_date AS "shopDate", synced_at AS "syncedAt" FROM gamification.tb_fortcards_shop_sync')).rows[0] ?? null;
  }

  async list() {
    const [cards, last] = await Promise.all([
      pool.query<Card & { shopPrice: number | null; bundleName: string | null; section: string; outAt: Date | null; isNew: boolean }>(
        `SELECT ${CARD_COLUMNS}, COALESCE(shop.price, k.price) AS "shopPrice", shop.bundle_name AS "bundleName", shop.section, shop.out_at AS "outAt",
                shop.in_at > NOW() - INTERVAL '24 hours' AS "isNew"
         ${FROM} WHERE k.status = 'available' AND k.source <> '${CREW}' ORDER BY shop.position, k.id_card`),
      this.lastSync()]);
    return { items: cards.rows, last };
  }

  /** Quantas cópias a pessoa tem de cada card que está na loja. Zero: evoluiu todas, mas o card continua no álbum. */
  async owned(userId: string): Promise<{ id: number; amount: number }[]> {
    return (await pool.query(
      `SELECT k.id_card AS id, a.amount FROM gamification.tb_fortcards_album a JOIN gamification.tb_fortcards_card k ON k.id_card = a.fk_id_card
       WHERE a.fk_id_user = $1 AND EXISTS (SELECT 1 FROM gamification.tb_fortcards_shop shop WHERE shop.fk_id_cosmetic = k.fk_id_cosmetic AND ${ON_SALE})`, [userId])).rows;
  }

  /** Mesma ordem de travas das outras compras: a pessoa primeiro. */
  async buy(userId: string, cardId: number): Promise<Omit<OpenedPack, 'range'>> {
    const entry = await openAccount(userId);
    return transaction(async (client) => {
      const player = await lockPlayer(client, userId);
      const offer = (await client.query<Card & { shopPrice: number | null }>(
        `SELECT ${CARD_COLUMNS}, COALESCE(shop.price, k.price) AS "shopPrice" ${FROM} WHERE k.id_card = $1 AND k.status = 'available' AND k.source <> '${CREW}'`, [cardId])).rows[0];
      if (!offer) throw new HttpError(404, 'Esta skin não está mais na loja de hoje.');
      const { shopPrice, ...card } = offer;
      await requireReceiver(client, card, userId);
      if (!shopPrice) throw new HttpError(409, 'No jogo, esta skin só é vendida em pacote, então o card não tem preço.');
      if (player.vbucks < shopPrice) {
        throw new Notice(`${COINS.vbuck.icon} Faltam ${(shopPrice - player.vbucks).toLocaleString('pt-BR')} ${COINS.vbuck.plural} da coleção. Conclua missões para ganhar mais!`);
      }
      await credit(client, userId, 'vbuck', -shopPrice, 'shop', { reference: String(card.id), note: card.name });
      const amount = await addCard(client, userId, card.id);
      const quests = await completeQuests(client, userId);
      return { card, amount, extras: [], gainedStar: false, quests: [...entry.quests, ...quests], player: (await findPlayer(userId, client))! };
    });
  }
}

export const fortcardsShop = new FortcardsShop();

let timer: NodeJS.Timeout | null = null;
let isRunning = false;

async function tick(): Promise<void> {
  if (isRunning) return;
  isRunning = true;
  try {
    if (isShopDue(new Date(), await fortcardsShop.lastSync())) console.log(`[FortCards] Loja do jogo atualizada: ${await fortcardsShop.sync()} skins.`);
  } catch (error) {
    // A loja anterior continua valendo até os prazos dela; a próxima volta tenta de novo.
    console.error('[FortCards] Não foi possível atualizar a loja:', (error as Error).message);
  } finally {
    isRunning = false;
  }
}

/** Segue a mesma chave da base de conhecimento (`KNOWLEDGE_SYNC_SCHEDULE`), porque a origem é a mesma. */
export function startFortcardsShop(): void {
  if (timer || !schedulerEnabled()) return;
  void tick();
  timer = setInterval(() => void tick(), POLL_MS);
  timer.unref();
}

export function stopFortcardsShop(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
