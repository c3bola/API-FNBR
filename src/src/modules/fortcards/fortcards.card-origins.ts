import { pool } from '../../infra/database/postgres.config';
import { Queryable } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { IMAGE, textOf } from './fortcards.coins';
import { COINS, FORTCARDS_BOT } from './fortcards.config';

/** De onde vem um card. As missões não entram: elas pagam moedas, e o card que sai depois é de um pacotinho ou da loja. */
const KEYS = ['coupon', 'star', 'shop', 'crew', 'live', 'game', 'trade', 'delivery'] as const;
export type CardOriginKey = (typeof KEYS)[number];
interface Figure { name: string; icon: string; imageUrl: string | null }
export interface CardOriginIcon extends Figure { key: CardOriginKey; isVisible: boolean; /** Ninguém trocou a figura: o site desenha a dele. */ isOriginal: boolean }
export interface CardOrigins { isEnabled: boolean; items: CardOriginIcon[] }
export interface CardOrigin { key: CardOriginKey; /** Das cópias que a pessoa tem agora. */ amount: number; lastAt: Date }

/** Os pacotinhos seguem o nome e a figura da moeda, que o painel muda na aba Moedas. */
const usual = (key: CardOriginKey): Figure => {
  if (key === 'coupon' || key === 'star') return { name: `Pacotinho: ${COINS[key].label}`, icon: COINS[key].icon, imageUrl: COINS[key].imageUrl };
  return { shop: { name: 'Comprado na loja', icon: '🛒', imageUrl: null }, crew: { name: 'Clubinho', icon: '👑', imageUrl: null }, live: { name: 'Live da Twitch', icon: '📺', imageUrl: null },
    game: { name: 'Achado no jogo', icon: '🎮', imageUrl: null }, trade: { name: 'Troca', icon: '🔁', imageUrl: null }, delivery: { name: 'Entregue pela equipe', icon: '🎁', imageUrl: null } }[key];
};

/** O que não servir volta ao original. */
export function normalizeCardOrigins(value: unknown): CardOrigins {
  const input = (typeof value === 'object' && value !== null ? value : {}) as { isEnabled?: unknown; items?: Partial<Record<CardOriginKey, Record<string, unknown>>> };
  return { isEnabled: input.isEnabled !== false, items: KEYS.map((key) => {
    const [saved, original] = [input.items?.[key] ?? {}, usual(key)];
    const icon = textOf(saved.icon, 8);
    const imageUrl = typeof saved.imageUrl === 'string' && IMAGE.test(saved.imageUrl) ? saved.imageUrl : null;
    const isOriginal = !icon && !imageUrl;
    return { key, name: textOf(saved.name, 40) ?? original.name, icon: icon ?? original.icon, imageUrl: isOriginal ? original.imageUrl : imageUrl, isVisible: saved.isVisible !== false, isOriginal };
  }) };
}

export async function readCardOrigins(db: Queryable = pool): Promise<CardOrigins> {
  return normalizeCardOrigins((await db.query(`SELECT config_data->'cardOrigins' AS origins FROM bot_engine.tb_bot WHERE id_bot = $1`, [FORTCARDS_BOT])).rows[0]?.origins);
}

/** Só o que difere do original é guardado: o nome de uma moeda trocado depois continua chegando aqui. */
export async function saveCardOrigins({ isEnabled, items }: CardOrigins): Promise<CardOrigins> {
  if (new Set(items.map(({ key }) => key)).size !== items.length) throw new HttpError(400, 'Envie cada origem uma vez.');
  const broken = items.find(({ imageUrl }) => imageUrl && !IMAGE.test(imageUrl));
  if (broken) throw new HttpError(400, `A imagem de "${broken.name}" precisa ser enviada pelo painel ou começar com https.`);
  const saved = Object.fromEntries(items.map(({ key, name, icon, imageUrl, isVisible }) => {
    const original = usual(key);
    return [key, { ...(name.trim() !== original.name && { name: name.trim() }), ...(icon.trim() !== original.icon && { icon: icon.trim() }), ...(imageUrl !== original.imageUrl && { imageUrl }), isVisible }];
  }));
  const result = await pool.query(
    `UPDATE bot_engine.tb_bot SET config_data = config_data || jsonb_build_object('cardOrigins', $2::jsonb), updated_at = NOW() WHERE id_bot = $1`, [FORTCARDS_BOT, JSON.stringify({ isEnabled, items: saved })]);
  if (!result.rowCount) throw new HttpError(404, 'O FortCards não está cadastrado.');
  return readCardOrigins();
}

const S = 'gamification.tb_fortcards';
const BOUGHT = `s.fk_id_user = $1 AND s.origin IN ('card', 'shop') AND s.amount < 0 AND s.reference ~ '^[0-9]{1,9}$'`;
const FROM_COIN = `CASE WHEN s.origin = 'shop' THEN 'shop' ELSE s.coin END`;
/** Cada entrada de cards da pessoa `$1`, com a data. Uma forma nova de ganhar cards entra aqui e em `CARD_MOVES`. */
const ARRIVALS = `
  SELECT s.reference::int AS card_id, ${FROM_COIN} AS origin, 1 AS amount, s.created_at AS at FROM ${S}_statement s WHERE ${BOUGHT}
  UNION ALL SELECT extra, ${FROM_COIN}, 1, s.created_at FROM ${S}_statement s CROSS JOIN LATERAL UNNEST(s.extra_cards) extra WHERE ${BOUGHT}
  UNION ALL SELECT fk_id_card, 'crew', 1, created_at FROM ${S}_crew_claim WHERE fk_id_user = $1
  UNION ALL SELECT fk_id_card, 'game', 1, paid_at FROM gamification.tb_game_prize WHERE fk_id_user = $1 AND fk_id_card IS NOT NULL AND taken_at IS NULL
  UNION ALL SELECT fk_id_card, 'delivery', amount, created_at FROM ${S}_delivery WHERE fk_id_user = $1
  UNION ALL SELECT card, 'live', 1, r.decided_at FROM ${S}_stream_redemption r CROSS JOIN LATERAL UNNEST(r.fk_id_card || r.extra_cards) card WHERE r.fk_id_user = $1 AND r.status = 'delivered'
  UNION ALL SELECT i.fk_id_card, 'trade', 1, t.finished_at FROM ${S}_trade t JOIN ${S}_trade_item i ON i.fk_id_trade = t.id_trade
    AND i.side = CASE WHEN t.fk_id_user = $1 THEN 'take' ELSE 'give' END WHERE t.status = 'done' AND (t.fk_id_user = $1 OR t.fk_id_partner = $1)`;

/**
 * De onde vieram as cópias que a pessoa tem agora, a mais recente primeiro. As cópias são iguais entre si: ao trocar uma, considera-se que
 * saiu a mais antiga. Um card evoluído, com zero cópias, mostra a última entrada. Vazio para o que não tem registro.
 */
export async function originsOf(userId: string, cardIds: number[]): Promise<Map<number, CardOrigin[]>> {
  if (!cardIds.length) return new Map();
  const { rows } = await pool.query<{ cardId: number; origins: CardOrigin[] }>(
    `SELECT card_id AS "cardId", JSON_AGG(JSON_BUILD_OBJECT('key', origin, 'amount', amount, 'lastAt', at) ORDER BY at DESC, origin) AS origins FROM (
       SELECT card_id, origin, SUM(LEAST(amount, held - newer))::int AS amount, MAX(at) AS at FROM (
         SELECT m.card_id, m.origin, m.amount, m.at, GREATEST(a.amount, 1) AS held,
                COALESCE(SUM(m.amount) OVER (PARTITION BY m.card_id ORDER BY m.at DESC, m.origin ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS newer
         FROM (${ARRIVALS}) m JOIN ${S}_album a ON a.fk_id_user = $1 AND a.fk_id_card = m.card_id WHERE m.card_id = ANY($2::int[])) counted
       WHERE newer < held GROUP BY card_id, origin) grouped GROUP BY card_id`, [userId, cardIds]);
  return new Map(rows.map(({ cardId, origins }) => [cardId, origins]));
}
