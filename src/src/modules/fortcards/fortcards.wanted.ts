import { PoolClient } from 'pg';
import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { Notice } from '../fortme/fortme.session';
import { canReceive, receiverOf } from './fortcards.audiences';
import { Card, CARD_COLUMNS, CARD_FROM, cardFilter, CardFilter, cardOrder } from './fortcards.cards';
import { Filter, Page } from './fortcards.filter';
import { loadTrade, requirePartner, Trade } from './fortcards.trades';
import { completeAndNotify } from './fortcards.wallet';
import { alertMarked } from './fortcards.wishes';

/** Cópias disponíveis para troca de um card do álbum `a`: as que a pessoa escolheu, ou todas, sem passar das que ela tem. */
export const FOR_TRADE = '(CASE WHEN a.is_for_trade THEN LEAST(COALESCE(a.trade_amount, a.amount), a.amount) ELSE 0 END)';

/** Condição SQL: entregar a cópia que resta do card do álbum `a` tira o card dele. O já evoluído continua registrado, como em `removeCard`. */
export const LAST_COPY = '(a.amount = 1 AND NOT EXISTS (SELECT 1 FROM gamification.tb_fortcards_evolved e WHERE e.fk_id_user = a.fk_id_user AND e.fk_id_card = a.fk_id_card))';

/** Os filtros de quem escolhe cards de outra pessoa numa troca. */
export type TradeCardQuery = CardFilter & Page & { order?: string; missing?: boolean };
/** Com `missing`, só os cards que a pessoa não tem no álbum. Um evoluído sem cópias continua sendo dela. */
export const withMissing = (filter: Filter, { missing }: { missing?: boolean }, userId: string): Filter =>
  filter.add(missing ? userId : null, (value) => `NOT EXISTS (SELECT 1 FROM gamification.tb_fortcards_album own WHERE own.fk_id_user = ${value}::uuid AND own.fk_id_card = k.id_card)`);
/** Card que outra pessoa pode entregar, com as cópias disponíveis. */
export type TradeCard = Card & { available: number };

/** Trava a pessoa, muda as marcas e só então confere as missões: o que conta é o resultado, e não uma etapa do caminho. */
function change(userId: string, apply: (client: PoolClient) => Promise<unknown>): Promise<void> {
  return transaction(async (client) => {
    await client.query('SELECT 1 FROM gamification.tb_fortcards_player WHERE fk_id_user = $1 FOR UPDATE', [userId]);
    await apply(client);
    await completeAndNotify(client, userId);
  });
}

async function requireOwned(client: PoolClient, userId: string, cardIds: number[]): Promise<{ id: number; amount: number }[]> {
  const owned = (await client.query<{ id: number; amount: number }>('SELECT fk_id_card AS id, amount FROM gamification.tb_fortcards_album WHERE fk_id_user = $1 AND fk_id_card = ANY($2::int[])', [userId, cardIds])).rows;
  const missing = cardIds.filter((id) => !owned.some((row) => row.id === id));
  if (missing.length) throw new Notice(`🔎 Você não tem: ${missing.join(', ')}. Use /album para ver os seus números.`);
  return owned;
}

/** Marca ou desmarca cards do álbum como disponíveis para quem atender um pedido. Sem `amount`, valem todas as cópias. */
export async function markForTrade(userId: string, cardIds: number[], isForTrade: boolean, amount?: number): Promise<void> {
  await change(userId, async (client) => {
    const owned = await requireOwned(client, userId, cardIds);
    if (isForTrade && amount && owned.some((row) => row.amount < amount)) throw new Notice('🔎 Você não tem tantas cópias deste card.');
    await client.query('UPDATE gamification.tb_fortcards_album SET is_for_trade = $3, trade_amount = $4 WHERE fk_id_user = $1 AND fk_id_card = ANY($2::int[])',
      [userId, cardIds, isForTrade, isForTrade ? amount ?? null : null]);
  });
  if (isForTrade && cardIds.length) await alertMarked(userId);
}

export async function markFavorite(userId: string, cardId: number, isFavorite: boolean): Promise<void> {
  await change(userId, async (client) => {
    const changed = await client.query('UPDATE gamification.tb_fortcards_album SET is_favorite = $3 WHERE fk_id_user = $1 AND fk_id_card = $2', [userId, cardId, isFavorite]);
    if (!changed.rowCount) throw new Notice('🔎 Você não tem este card.');
  });
}

/** Cada card muda de lado: o marcado sai da lista e o que não estava entra. */
export async function toggleForTrade(userId: string, cardIds: number[]): Promise<void> {
  let hasNew = false;
  await change(userId, async (client) => {
    await requireOwned(client, userId, cardIds);
    const { rows } = await client.query<{ isNew: boolean }>(
      `UPDATE gamification.tb_fortcards_album SET is_for_trade = NOT is_for_trade, trade_amount = NULL WHERE fk_id_user = $1 AND fk_id_card = ANY($2::int[]) RETURNING is_for_trade AS "isNew"`, [userId, cardIds]);
    hasNew = rows.some((row) => row.isNew);
  });
  if (hasNew) await alertMarked(userId);
}

export async function markRepeated(userId: string): Promise<void> {
  await change(userId, (client) => client.query('UPDATE gamification.tb_fortcards_album SET is_for_trade = TRUE, trade_amount = NULL WHERE fk_id_user = $1 AND amount > 1 AND NOT is_for_trade', [userId]));
  await alertMarked(userId);
}

export async function clearForTrade(userId: string): Promise<void> {
  await pool.query('UPDATE gamification.tb_fortcards_album SET is_for_trade = FALSE, trade_amount = NULL WHERE fk_id_user = $1 AND is_for_trade', [userId]);
}

const ALBUM = `${CARD_FROM} JOIN gamification.tb_fortcards_album a ON a.fk_id_card = k.id_card`;
interface CardPage { items: TradeCard[]; total: number }

/** Quem evoluiu a última cópia fica com o card no álbum, mas sem nada para entregar. */
export function cardsForTrade(userId: string, page: Page): Promise<{ items: (Card & { forTradeAmount: number })[]; total: number }> {
  return new Filter().add(userId, (value) => `a.fk_id_user = ${value} AND a.is_for_trade AND a.amount > 0`).page<Card & { forTradeAmount: number }>(`${CARD_COLUMNS}, ${FOR_TRADE} AS "forTradeAmount"`, ALBUM, 'k.id_card', page);
}

/** O que a pessoa pode escolher ao atender um pedido: os cards marcados por quem pediu, menos os que ela não pode receber. */
export async function tradeChoices(tradeId: string, userId: string, query: TradeCardQuery): Promise<CardPage & { trade: Trade }> {
  const trade = await transaction((client) => loadTrade(tradeId, client));
  requirePartner(trade, userId);
  if (!trade.isWanted) throw new Notice('🔁 Nesta troca os cards já estão definidos.');
  const { isClub, plans } = await receiverOf(userId);
  const { items, total } = await withMissing(cardFilter(query), query, userId)
    .add(trade.owner.userId, (value) => `a.fk_id_user = ${value} AND a.is_for_trade AND a.amount > 0`)
    .add(trade.take.map((card) => card.id), (value) => `NOT k.id_card = ANY(${value}::int[])`)
    .add(userId, (value) => canReceive(`${value}::uuid`, isClub ? 'TRUE' : 'FALSE', `'{${plans.join(',')}}'::int[]`))
    .page<TradeCard>(`${CARD_COLUMNS}, ${FOR_TRADE} AS available`, ALBUM, cardOrder(query.order), query);
  return { trade, items, total };
}

/** O que a pessoa já escolheu, pelo bot, num pedido que aceita entregar mais de um card. O que deixou de estar marcado não conta. */
export async function pickedCards(tradeId: string, userId: string): Promise<Card[]> {
  return (await pool.query<Card>(
    `SELECT ${CARD_COLUMNS} ${ALBUM} JOIN gamification.tb_fortcards_trade t ON t.fk_id_user = a.fk_id_user AND t.id_trade = $1
     JOIN gamification.tb_fortcards_trade_pick p ON p.fk_id_trade = t.id_trade AND p.fk_id_card = k.id_card AND p.fk_id_user = $2 WHERE a.is_for_trade AND a.amount > 0 ORDER BY k.id_card`, [tradeId, userId])).rows;
}

/** Escolhe o card ou desfaz a escolha. O limite é conferido de novo ao aceitar. */
export async function togglePick({ id, giveLimit, owner }: Trade, userId: string, cardId: number): Promise<void> {
  const values = [id, userId, cardId];
  if ((await pool.query('DELETE FROM gamification.tb_fortcards_trade_pick WHERE fk_id_trade = $1 AND fk_id_user = $2 AND fk_id_card = $3', values)).rowCount) return;
  if ((await pickedCards(id, userId)).length >= giveLimit) throw new Notice(`🔎 ${owner.name} aceita entregar até ${giveLimit} cards. Tire um para escolher outro.`);
  await pool.query('INSERT INTO gamification.tb_fortcards_trade_pick (fk_id_trade, fk_id_user, fk_id_card) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', values);
}
