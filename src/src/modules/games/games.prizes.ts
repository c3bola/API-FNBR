import { PoolClient } from 'pg';
import { pool } from '../../infra/database/postgres.config';
import { Queryable, transaction } from '../../infra/database/transaction';
import { Coin, coinName, COINS } from '../fortcards/fortcards.config';
import { drawCard } from '../fortcards/fortcards.draw';
import { receiverOf } from '../fortcards/fortcards.audiences';
import { notify } from '../fortcards/fortcards.notices';
import { Quest } from '../fortcards/fortcards.quests';
import { addCard, completeQuests, credit, ensureAlbum, findPlayer, lockPlayer, notifyQuests, openAccount, removeCard } from '../fortcards/fortcards.wallet';
import { Notice } from '../fortme/fortme.session';
import { PRIZE_KEYS } from './engine';
import type { GameConfig, PrizeKey } from './games.config';
import { secretFrom } from './games.secret';
import { DAY } from './games.store';

/** Um prêmio como o jogo mostra: o que veio e quanto. */
export interface PrizeShown { kind: PrizeKey; name: string; amount: number; imageUrl: string | null; cardId: number | null }

/** Quantos de cada a pessoa ainda pode achar hoje. O que espera a conferência também conta. */
export async function prizesLeft(userId: string, { prizes }: GameConfig, db: Queryable = pool): Promise<PrizeKey[]> {
  if (!prizes.isEnabled) return [];
  const today = (await db.query<{ kind: PrizeKey; total: number }>(
    `SELECT kind, COUNT(*)::int AS total FROM gamification.tb_game_prize WHERE fk_id_user = $1 AND ${DAY('created_at')} = ${DAY('NOW()')} GROUP BY kind`, [userId])).rows;
  return prizes.items.filter(({ key, isEnabled, perDay }) => isEnabled && (today.find(({ kind }) => kind === key)?.total ?? 0) < perDay).map(({ key }) => key);
}

/** Guarda o que a partida achou, na transação que a encerra. Só vira moeda ou card com a partida aprovada (`payRun`). */
export async function keepPrizes(client: PoolClient, runId: string, userId: string, found: number[], config: GameConfig): Promise<void> {
  if (!found.some(Boolean)) return;
  const left = await prizesLeft(userId, config, client);
  for (const [index, kind] of PRIZE_KEYS.entries()) {
    if (!found[index] || !left.includes(kind)) continue;
    const { amount } = config.prizes.items.find(({ key }) => key === kind)!;
    await client.query('INSERT INTO gamification.tb_game_prize (fk_id_run, fk_id_user, kind, amount) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [runId, userId, kind, kind === 'card' ? 1 : amount]);
  }
}

/** Entrega os prêmios e as missões de uma partida aprovada. Repetir não entrega de novo. */
export async function payRun(runId: string): Promise<{ prizes: PrizeShown[]; quests: Quest[] }> {
  const run = (await pool.query<{ userId: string; title: string; waiting: number; countsQuests: boolean }>(
    `SELECT r.fk_id_user AS "userId", g.title, r.counts_quests AS "countsQuests", (SELECT COUNT(*)::int FROM gamification.tb_game_prize p WHERE p.fk_id_run = r.id_run AND p.paid_at IS NULL AND p.taken_at IS NULL) AS waiting
     FROM gamification.tb_game_run r JOIN gamification.tb_game g ON g.code = r.fk_game WHERE r.id_run = $1 AND r.status = 'approved'`, [runId])).rows[0];
  if (!run) return { prizes: [], quests: [] };
  const { userId, title, waiting, countsQuests } = run;
  const quests: Quest[] = [];
  if (waiting) {
    await ensureAlbum(userId);
    quests.push(...await transaction(async (client) => {
      await lockPlayer(client, userId);
      const { rows } = await client.query<{ id: string; kind: PrizeKey; amount: number }>(
        'SELECT id_prize AS id, kind, amount FROM gamification.tb_game_prize WHERE fk_id_run = $1 AND paid_at IS NULL AND taken_at IS NULL ORDER BY id_prize FOR UPDATE', [runId]);
      for (const { id, kind, amount } of rows) {
        const cardId = kind === 'card' ? await giveCard(client, userId) : null;
        // Sem nenhum card que a pessoa possa receber, vai o cupom: o prêmio não some.
        const coin: Coin | null = kind !== 'card' ? kind : cardId ? null : 'coupon';
        if (coin) await credit(client, userId, coin, amount, 'game', { reference: `pista:${id}`, note: title });
        await client.query('UPDATE gamification.tb_game_prize SET paid_at = NOW(), fk_id_card = $2, kind = $3 WHERE id_prize = $1', [id, cardId, coin ?? 'card']);
      }
      return completeQuests(client, userId);
    }));
  } else if (await findPlayer(userId)) quests.push(...(await openAccount(userId)).quests);
  else if (countsQuests && await hasGameQuest()) quests.push(...(await openAccount(userId)).quests);
  return { prizes: await prizesOf(runId), quests };
}

/** Sem conta no FortCards, só vale abrir uma se houver missão do jogo para cumprir. */
const hasGameQuest = async (): Promise<boolean> => Boolean((await pool.query(`SELECT 1 FROM gamification.tb_fortcards_quest WHERE is_active AND kind LIKE 'game\\_%' LIMIT 1`)).rowCount);

async function giveCard(client: PoolClient, userId: string): Promise<number | null> {
  try {
    const card = await drawCard('coupon', await receiverOf(userId, client), client);
    await addCard(client, userId, card.id);
    return card.id;
  } catch (error) {
    if (error instanceof Notice) return null;
    throw error;
  }
}

export async function prizesOf(runId: string): Promise<PrizeShown[]> {
  const { rows } = await pool.query<{ kind: PrizeKey; amount: number; cardId: number | null; name: string | null; imageUrl: string | null }>(
    `SELECT p.kind, p.amount, p.fk_id_card AS "cardId", c.name, COALESCE(k.site_image_url, k.image_url, c.featured_url, c.icon_url) AS "imageUrl" FROM gamification.tb_game_prize p LEFT JOIN gamification.tb_fortcards_card k ON k.id_card = p.fk_id_card
     LEFT JOIN cosmetics.tb_cosmetic c ON c.id_cosmetic = k.fk_id_cosmetic WHERE p.fk_id_run = $1 AND p.taken_at IS NULL ORDER BY p.id_prize`, [runId]);
  return rows.map(({ kind, amount, cardId, name, imageUrl }) => ({ kind, amount, cardId, name: kind === 'card' ? name ?? 'Card' : coinName(kind, amount), imageUrl: kind === 'card' ? imageUrl : COINS[kind].imageUrl }));
}

/** A equipe recusou uma partida já paga. A moeda sai mesmo que o saldo fique negativo; o card, só se a pessoa ainda o tiver. */
export async function takeBack(client: PoolClient, runId: string): Promise<void> {
  const { rows } = await client.query<{ id: string; userId: string; kind: PrizeKey; amount: number; cardId: number | null; isPaid: boolean }>(
    'SELECT id_prize AS id, fk_id_user AS "userId", kind, amount, fk_id_card AS "cardId", paid_at IS NOT NULL AS "isPaid" FROM gamification.tb_game_prize WHERE fk_id_run = $1 AND taken_at IS NULL FOR UPDATE', [runId]);
  for (const { id, userId, kind, amount, cardId, isPaid } of rows) {
    if (isPaid && cardId && !await removeCard(client, userId, cardId)) continue;
    if (isPaid && kind !== 'card') { await lockPlayer(client, userId); await credit(client, userId, kind, -amount, 'game', { reference: `pista:${id}:volta`, note: 'Partida recusada' }); }
    await client.query('UPDATE gamification.tb_game_prize SET taken_at = NOW() WHERE id_prize = $1', [id]);
  }
}

/** Depois da decisão da equipe a pessoa não está olhando: o que ela ganhou chega como notificação. */
export async function payAndNotify(runId: string): Promise<void> {
  const { prizes, quests } = await payRun(runId);
  const secret = await secretFrom(runId);
  if (!prizes.length && !quests.length && !secret) return;
  const { userId, title } = (await pool.query('SELECT r.fk_id_user AS "userId", g.title FROM gamification.tb_game_run r JOIN gamification.tb_game g ON g.code = r.fk_game WHERE r.id_run = $1', [runId])).rows[0];
  await transaction(async (client) => {
    if (prizes.length) await notify(client, 'bonus', { title: `Prêmio de ${title}`, body: `A sua corrida foi conferida: ${prizes.map(({ name, amount }) => amount > 1 ? `${amount} ${name}` : name).join(', ')}.`, link: '/conta/album' }, { userId });
    if (secret) await notify(client, 'bonus', { title: `Segredo de ${title}`, body: `A sua corrida foi conferida: ${secret} agora é seu. Escolha em Personagens, no jogo.`, link: null }, { userId });
    await notifyQuests(client, userId, quests);
  });
}

/** O que a API não chegou a entregar, por ter caído no meio. */
export async function payPending(): Promise<void> {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT DISTINCT p.fk_id_run AS id FROM gamification.tb_game_prize p JOIN gamification.tb_game_run r ON r.id_run = p.fk_id_run
     WHERE p.paid_at IS NULL AND p.taken_at IS NULL AND r.status = 'approved' AND COALESCE(r.decided_at, r.finished_at) < NOW() - INTERVAL '1 minute' LIMIT 20`);
  for (const { id } of rows) await payAndNotify(id).catch((error) => console.warn(`[Jogos] Prêmios da partida ${id} não entregues:`, error instanceof Error ? error.message : error));
}
