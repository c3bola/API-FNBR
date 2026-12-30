import { PoolClient } from 'pg';
import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { Notice } from '../fortme/fortme.session';
import { inClub, plansIn } from '../vips/club-rights.service';
import { canReceive } from './fortcards.audiences';
import { Card, CARD_COLUMNS, CARD_FROM, findCards } from './fortcards.cards';
import { Filter, Page } from './fortcards.filter';
import { NOTICE_PLAYERS, notify } from './fortcards.notices';
import { OPEN_OFFER, tradeGives } from './fortcards.trade-fit';

export const MAX_WISHES = 100;
/** Os cards de um aviso citados pelo nome. */
const NAMED = 5;

/** Põe cards na lista de desejos da pessoa, ou tira. */
export async function setWishes(userId: string, cardIds: number[], isWished: boolean): Promise<void> {
  if (!isWished) {
    await pool.query('DELETE FROM gamification.tb_fortcards_wish WHERE fk_id_user = $1 AND fk_id_card = ANY($2::int[])', [userId, cardIds]);
    return;
  }
  const known = await findCards(cardIds);
  const unknown = cardIds.filter((id) => !known.has(id));
  if (unknown.length) throw new Notice(`🔎 Verifique os números dos cards. Não encontrei: ${unknown.join(', ')}.`);
  await transaction(async (client) => {
    // A trava impede que dois pedidos ao mesmo tempo passem do limite.
    await client.query('SELECT 1 FROM gamification.tb_fortcards_player WHERE fk_id_user = $1 FOR UPDATE', [userId]);
    await client.query('INSERT INTO gamification.tb_fortcards_wish (fk_id_user, fk_id_card) SELECT $1, UNNEST($2::int[]) ON CONFLICT DO NOTHING', [userId, cardIds]);
    const { total } = (await client.query('SELECT COUNT(*)::int AS total FROM gamification.tb_fortcards_wish WHERE fk_id_user = $1', [userId])).rows[0];
    if (total > MAX_WISHES) throw new Notice(`💫 A lista de desejos tem lugar para ${MAX_WISHES} cards. Tire alguns antes de colocar outros.`);
  });
}

/** Cada card muda de lado: o que está na lista sai e o que não está entra. */
export async function toggleWishes(userId: string, cardIds: number[]): Promise<void> {
  const current = new Set((await pool.query('SELECT fk_id_card AS id FROM gamification.tb_fortcards_wish WHERE fk_id_user = $1 AND fk_id_card = ANY($2::int[])', [userId, cardIds])).rows.map((row) => row.id));
  // Primeiro os novos: um número errado é recusado antes de qualquer mudança.
  const added = cardIds.filter((id) => !current.has(id));
  if (added.length) await setWishes(userId, added, true);
  await setWishes(userId, [...current], false);
}

export async function clearWishes(userId: string): Promise<void> {
  await pool.query('DELETE FROM gamification.tb_fortcards_wish WHERE fk_id_user = $1', [userId]);
}

export async function isWished(userId: string, cardId: number): Promise<boolean> {
  return Boolean((await pool.query('SELECT 1 FROM gamification.tb_fortcards_wish WHERE fk_id_user = $1 AND fk_id_card = $2', [userId, cardId])).rowCount);
}

/** Os desejos da pessoa e em quantas trocas da vitrine dá para receber cada um agora. */
export function wishes(userId: string, page: Page) {
  return new Filter().add(userId, (value) => `w.fk_id_user = ${value}`).page<Card & { offers: number }>(
    `${CARD_COLUMNS}, (SELECT COUNT(*)::int FROM gamification.tb_fortcards_trade t WHERE ${OPEN_OFFER} AND t.fk_id_user <> w.fk_id_user AND ${tradeGives('k.id_card')}) AS offers`,
    `${CARD_FROM} JOIN gamification.tb_fortcards_wish w ON w.fk_id_card = k.id_card`, 'w.created_at DESC, k.id_card', page);
}

export interface PublishedTrade { id: string; owner: { userId: string; name: string }; give: Card[]; take: Card[]; isWanted: boolean }

/**
 * Avisa quem quer um dos cards que entraram na vitrine. Num pedido em aberto valem os cards marcados por quem o fez, e só é avisado quem
 * tem o que ele pede. O mesmo card, oferecido pela mesma pessoa, avisa no máximo uma vez por dia.
 */
export async function alertWishes(client: PoolClient, { id, owner, give, take, isWanted }: PublishedTrade): Promise<void> {
  const wanted = take.map((card) => card.id);
  const offered = isWanted
    ? (await client.query('SELECT fk_id_card AS id FROM gamification.tb_fortcards_album WHERE fk_id_user = $1 AND is_for_trade AND amount > 0 AND NOT fk_id_card = ANY($2::int[])', [owner.userId, wanted])).rows.map((row) => row.id as number)
    : give.map((card) => card.id);
  if (!offered.length) return;
  const { rows } = await client.query<{ userId: string; cards: number[] }>(
    `WITH due AS (
       INSERT INTO gamification.tb_fortcards_wish_alert AS last (fk_id_user, fk_id_card, fk_id_owner)
       SELECT p.fk_id_user, k.id_card, $1::uuid FROM ${NOTICE_PLAYERS} JOIN gamification.tb_fortcards_wish w ON w.fk_id_user = p.fk_id_user JOIN gamification.tb_fortcards_card k ON k.id_card = w.fk_id_card
       WHERE k.id_card = ANY($2::int[]) AND p.fk_id_user <> $1::uuid AND ${canReceive('p.fk_id_user', inClub('p.fk_id_user'), plansIn('p.fk_id_user'))}
         AND (NOT $3::boolean OR (SELECT COUNT(*) FROM gamification.tb_fortcards_album a WHERE a.fk_id_user = p.fk_id_user AND a.fk_id_card = ANY($4::int[]) AND a.amount > 0) = CARDINALITY($4::int[]))
       ON CONFLICT (fk_id_user, fk_id_card, fk_id_owner) DO UPDATE SET alerted_at = NOW() WHERE last.alerted_at < NOW() - INTERVAL '1 day'
       RETURNING fk_id_user, fk_id_card)
     SELECT fk_id_user AS "userId", ARRAY_AGG(fk_id_card ORDER BY fk_id_card) AS cards FROM due GROUP BY fk_id_user`, [owner.userId, offered, isWanted, wanted]);
  if (!rows.length) return;
  const cards = await findCards([...new Set(rows.flatMap((row) => row.cards))], client);
  const names = (list: Card[]) => list.slice(0, NAMED).map((card) => `#${card.id} ${card.name}`).join(', ') + (list.length > NAMED ? ` e mais ${list.length - NAMED}` : '');
  for (const { userId, cards: ids } of rows) {
    await notify(client, 'wish', {
      title: ids.length === 1 ? 'Um card que você quer entrou para troca!' : `${ids.length} cards que você quer entraram para troca!`,
      body: `${owner.name} ${isWanted ? 'aceita entregar' : 'oferece'}: ${names(ids.map((id) => cards.get(id)!))}\nEm troca de: ${names(take)}`, link: `/trocas?recebo=${ids[0]}`,
    }, { userId, tradeId: id });
  }
}

/** Cards marcados para troca depois da publicação também contam para os pedidos que a pessoa já tem na vitrine. */
export async function alertMarked(userId: string): Promise<void> {
  const { rows } = await pool.query<{ id: string; name: string; take: number[] }>(
    `SELECT t.id_trade AS id, u.name, ARRAY(SELECT fk_id_card FROM gamification.tb_fortcards_trade_item WHERE fk_id_trade = t.id_trade AND side = 'take') AS take
     FROM gamification.tb_fortcards_trade t JOIN iam.vw_user_profile u ON u.id_user = t.fk_id_user WHERE t.fk_id_user = $1 AND t.is_wanted AND ${OPEN_OFFER}`, [userId]);
  if (!rows.length) return;
  const cards = await findCards([...new Set(rows.flatMap((row) => row.take))]);
  await transaction(async (client) => {
    for (const { id, name, take } of rows) await alertWishes(client, { id, owner: { userId, name }, give: [], take: take.map((id) => cards.get(id)!), isWanted: true });
  });
}
