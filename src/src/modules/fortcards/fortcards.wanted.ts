import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { Notice } from '../fortme/fortme.session';
import { canReceive, receiverOf } from './fortcards.audiences';
import { Card, CARD_COLUMNS, CARD_FROM } from './fortcards.cards';
import { Filter, Page } from './fortcards.filter';
import { loadTrade, requirePartner, Trade } from './fortcards.trades';
import { completeAndNotify } from './fortcards.wallet';

/** Cópias disponíveis para troca de um card do álbum `a`: as que a pessoa escolheu, ou todas, sem passar das que ela tem. */
export const FOR_TRADE = '(CASE WHEN a.is_for_trade THEN LEAST(COALESCE(a.trade_amount, a.amount), a.amount) ELSE 0 END)';

/** Marcar também pode ser uma missão. */
const marked = (userId: string) => transaction((client) => completeAndNotify(client, userId));

/** Marca ou desmarca cards do álbum como disponíveis para quem atender um pedido. Sem `amount`, valem todas as cópias. */
export async function markForTrade(userId: string, cardIds: number[], isForTrade: boolean, amount?: number): Promise<void> {
  const owned = await pool.query('SELECT fk_id_card AS id, amount FROM gamification.tb_fortcards_album WHERE fk_id_user = $1 AND fk_id_card = ANY($2::int[])', [userId, cardIds]);
  const missing = cardIds.filter((id) => !owned.rows.some((row) => row.id === id));
  if (missing.length) throw new Notice(`🔎 Você não tem: ${missing.join(', ')}. Use /album para ver os seus números.`);
  if (isForTrade && amount && owned.rows.some((row) => row.amount < amount)) throw new Notice('🔎 Você não tem tantas cópias deste card.');
  await pool.query('UPDATE gamification.tb_fortcards_album SET is_for_trade = $3, trade_amount = $4 WHERE fk_id_user = $1 AND fk_id_card = ANY($2::int[])',
    [userId, cardIds, isForTrade, isForTrade ? amount ?? null : null]);
  if (isForTrade && cardIds.length) await marked(userId);
}

export async function markFavorite(userId: string, cardId: number, isFavorite: boolean): Promise<void> {
  const changed = await pool.query('UPDATE gamification.tb_fortcards_album SET is_favorite = $3 WHERE fk_id_user = $1 AND fk_id_card = $2', [userId, cardId, isFavorite]);
  if (!changed.rowCount) throw new Notice('🔎 Você não tem este card.');
  if (isFavorite) await marked(userId);
}

/** Cada card muda de lado: o marcado sai da lista e o que não estava entra. */
export async function toggleForTrade(userId: string, cardIds: number[]): Promise<void> {
  const current = await pool.query('SELECT fk_id_card AS id FROM gamification.tb_fortcards_album WHERE fk_id_user = $1 AND is_for_trade AND fk_id_card = ANY($2::int[])', [userId, cardIds]);
  const isMarked = (id: number) => current.rows.some((row) => row.id === id);
  // Primeiro os novos: um número errado é recusado antes de qualquer mudança.
  await markForTrade(userId, cardIds.filter((id) => !isMarked(id)), true);
  await markForTrade(userId, cardIds.filter(isMarked), false);
}

export async function markRepeated(userId: string): Promise<void> {
  await pool.query('UPDATE gamification.tb_fortcards_album SET is_for_trade = TRUE, trade_amount = NULL WHERE fk_id_user = $1 AND amount > 1 AND NOT is_for_trade', [userId]);
  await marked(userId);
}

export async function clearForTrade(userId: string): Promise<void> {
  await pool.query('UPDATE gamification.tb_fortcards_album SET is_for_trade = FALSE, trade_amount = NULL WHERE fk_id_user = $1 AND is_for_trade', [userId]);
}

const ALBUM = `${CARD_FROM} JOIN gamification.tb_fortcards_album a ON a.fk_id_card = k.id_card`;
interface CardPage { items: Card[]; total: number }

/** Quem evoluiu a última cópia fica com o card no álbum, mas sem nada para entregar. */
export function cardsForTrade(userId: string, page: Page): Promise<{ items: (Card & { forTradeAmount: number })[]; total: number }> {
  return new Filter().add(userId, (value) => `a.fk_id_user = ${value} AND a.is_for_trade AND a.amount > 0`).page<Card & { forTradeAmount: number }>(`${CARD_COLUMNS}, ${FOR_TRADE} AS "forTradeAmount"`, ALBUM, 'k.id_card', page);
}

/** O que a pessoa pode escolher ao atender um pedido: os cards marcados por quem pediu, menos os que ela não pode receber. */
export async function tradeChoices(tradeId: string, userId: string, page: Page): Promise<CardPage & { trade: Trade }> {
  const trade = await transaction((client) => loadTrade(tradeId, client));
  requirePartner(trade, userId);
  if (!trade.isWanted) throw new Notice('🔁 Nesta troca os cards já estão definidos.');
  const { isClub, plans } = await receiverOf(userId);
  const { items, total } = await new Filter()
    .add(trade.owner.userId, (value) => `a.fk_id_user = ${value} AND a.is_for_trade AND a.amount > 0`)
    .add(trade.take.map((card) => card.id), (value) => `NOT k.id_card = ANY(${value}::int[])`)
    .add(userId, (value) => canReceive(`${value}::uuid`, isClub ? 'TRUE' : 'FALSE', `'{${plans.join(',')}}'::int[]`))
    .page<Card>(CARD_COLUMNS, ALBUM, 'k.id_card', page);
  return { trade, items, total };
}
