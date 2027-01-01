import { PoolClient } from 'pg';
import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { callGateway } from '../../shared/gateway-client';
import { checkChannels, checkFollows, FollowableChannel, followableChannels } from '../twitch/twitch.follows';
import { isTwitchChat, TWITCH_CHAT } from '../twitch/twitch.profile';
import { Card, CARD_COLUMNS, CARD_FROM } from './fortcards.cards';
import { Coin, coinName, COINS, FORTCARDS_BOT } from './fortcards.config';
import { questOrderSql, readQuestOrder } from './fortcards.site-options';
import { notify } from './fortcards.notices';
import { LIVE_QUEST, PROGRESS, QUEST_DONE, questWindows, windowJoin, windowValues } from './fortcards.quests';
import { whereToPlay } from '../games/games.store';
import { addCard, chatName, chatUrl, completeQuests, credit, lockPlayer, openAccount, Quest, questColumns, removeCard } from './fortcards.wallet';

/**
 * As missões de entrar num canal, ou de seguir um canal escolhido da Twitch, valem enquanto a pessoa está nele. Quem sai perde a recompensa: o que está no saldo é debitado, os
 * cards comprados com ela saem do álbum e o que faltar é cobrado dos próximos ganhos. Quem volta recebe tudo de novo.
 */
const TIMEOUT_MS = 5_000;
const POLL_MS = 30_000;
const BATCH = 25;
const RECHECK = `INTERVAL '6 hours'`;
/** Onde a pessoa precisa ficar. Uma linha gravada pela versão anterior da API não tem o canal. */
const DONE_CHAT = `COALESCE(d.chat, CASE WHEN q.kind = 'join' THEN q.chat END)`;
const DONE_FROM = 'FROM gamification.tb_fortcards_quest_done d JOIN gamification.tb_fortcards_quest q ON q.id_quest = d.fk_id_quest';

/** O que o bot não conseguiu ver não está em nenhuma das listas. */
interface Answer { joined: string[]; left?: string[] }
interface Checked extends Answer { asked: string[] }
interface Joined { questId: number; title: string; chat: string; chatName: string; hasLeft: boolean; taken: number; coin: Coin }
export interface QuestStatus extends Quest { isDone: boolean; hasLeft: boolean; owed: number; /** Quanto já foi feito, até `target`. */ progress: number; /** Quando uma missão que se repete volta a valer. */ renewsAt: Date | null; /** Na missão de seguir, os canais que ainda valem para a pessoa. */ channels?: FollowableChannel[] }
export interface LockedChat { title: string; chatName: string; chatUrl: string | null }
export interface LockedCard extends Card { amount: number; chats: LockedChat[] }

const ask = (botId: string, telegramUserId: number, chats: string[]): Promise<Answer> =>
  callGateway<Answer>(`/internal/bots/${encodeURIComponent(botId)}/memberships`, { userId: telegramUserId, chats }, TIMEOUT_MS);
const onTwitch = (chat: string) => chat.startsWith(TWITCH_CHAT);

/** Junta o que o Telegram e a Twitch responderam. Sem o gateway, os canais do Telegram ficam como estão até a próxima conferência. */
async function askAll(botId: string, telegramUserId: number | null, userId: string, chats: string[]): Promise<Checked | null> {
  const [twitch, telegram] = [chats.filter(onTwitch), chats.filter((chat) => !onTwitch(chat))];
  const [follows, answer] = await Promise.all([
    twitch.length ? checkChannels(userId, twitch) : null, telegram.length && telegramUserId ? ask(botId, telegramUserId, telegram).catch(() => null) : null]);
  if (!follows && !answer) return null;
  return { asked: [...(follows ? twitch : []), ...(answer ? telegram : [])], joined: [...(follows?.joined ?? []), ...(answer?.joined ?? [])], left: [...(follows?.left ?? []), ...(answer?.left ?? [])] };
}

const joinedOf = async (client: PoolClient, userId: string): Promise<Joined[]> => (await client.query<Joined>(
  `SELECT q.id_quest AS "questId", q.title, ${DONE_CHAT} AS chat, ${chatName(DONE_CHAT)} AS "chatName", d.left_at IS NOT NULL AS "hasLeft", d.taken, q.reward_coin AS coin
   ${DONE_FROM} WHERE d.fk_id_user = $1 AND ${DONE_CHAT} IS NOT NULL ORDER BY q.id_quest`, [userId])).rows;

/** Retira a recompensa. Quem chama já travou a pessoa. */
async function revoke(client: PoolClient, userId: string, { questId, title, chat: key, chatName: chat }: Joined): Promise<void> {
  const isFollow = onTwitch(key);
  // Quem apagou a coleção depois da recompensa já a perdeu, mesmo que não tivesse mais saldo nenhum.
  const reward = (await client.query<{ id: string; coin: Coin; amount: number }>(
    `SELECT s.id_statement AS id, s.coin, s.amount FROM gamification.tb_fortcards_statement s WHERE s.fk_id_user = $1 AND s.origin = 'quest' AND s.reference = $2
       AND NOT EXISTS (SELECT 1 FROM gamification.tb_fortcards_quest_done d WHERE d.fk_id_user = $1 AND d.fk_id_quest = $3 AND d.discarded_at IS NOT NULL)`,
    [userId, String(questId), questId])).rows[0];
  let [taken, missing, locked] = [0, 0, 0];
  if (reward) {
    const player = await lockPlayer(client, userId);
    taken = Math.min(player[COINS[reward.coin].column], reward.amount);
    if (taken) await credit(client, userId, reward.coin, -taken, 'left', { reference: String(questId), note: title });
    missing = reward.amount - taken;
    // Uma compra pode ter sido paga por mais de uma missão: conta só o pedaço do preço que ainda não tem dona.
    const purchases = (await client.query<{ id: string; cardId: number; extras: number[]; free: number; isLocked: boolean }>(
      `SELECT s.id_statement AS id, s.reference::int AS "cardId", s.extra_cards AS extras, (-s.amount - COALESCE(SUM(l.covered), 0))::int AS free, COUNT(l.fk_id_statement) > 0 AS "isLocked"
       FROM gamification.tb_fortcards_statement s LEFT JOIN gamification.tb_fortcards_locked_card l ON l.fk_id_statement = s.id_statement
       WHERE s.fk_id_user = $1 AND s.coin = $2 AND s.amount < 0 AND s.origin IN ('card', 'shop') AND s.reference ~ '^[0-9]+$' AND s.id_statement > $3
       GROUP BY s.id_statement HAVING -s.amount > COALESCE(SUM(l.covered), 0) ORDER BY s.id_statement`, [userId, reward.coin, reward.id])).rows;
    for (const { id, cardId, extras, free, isLocked } of purchases) {
      if (!missing) break;
      // Trocado ou gasto numa evolução, o card não está mais aqui: a próxima compra ou a dívida cobre.
      if (!isLocked && !await removeCard(client, userId, cardId)) continue;
      const covered = Math.min(free, missing);
      // Os outros cards do mesmo pacotinho saem juntos. Com o pacotinho já bloqueado por outra missão, eles estão na linha dela.
      const taken: number[] = [];
      if (!isLocked) for (const extra of extras) if (await removeCard(client, userId, extra)) taken.push(extra);
      await client.query('INSERT INTO gamification.tb_fortcards_locked_card (fk_id_user, fk_id_quest, fk_id_statement, fk_id_card, covered, extra_cards) VALUES ($1, $2, $3, $4, $5, $6)', [userId, questId, id, cardId, covered, taken]);
      missing -= covered;
      locked += 1 + taken.length;
    }
  }
  await client.query('UPDATE gamification.tb_fortcards_quest_done SET left_at = NOW(), taken = $3, owed = $4 WHERE fk_id_user = $1 AND fk_id_quest = $2', [userId, questId, taken, missing]);
  const lost = [
    taken && `${COINS[reward.coin].icon} -${taken.toLocaleString('pt-BR')} ${coinName(reward.coin, taken)}`,
    locked && `🔒 ${locked === 1 ? '1 card comprado com ela saiu' : `${locked} cards comprados com ela saíram`} do seu álbum`,
    missing && `O que falta (${missing.toLocaleString('pt-BR')} ${coinName(reward.coin, missing)}) sai dos seus próximos ganhos`].filter(Boolean);
  if (!lost.length) return;
  await notify(client, 'quest', {
    title: 'Recompensa bloqueada', link: '/conta/missoes', body: [`Você ${isFollow ? 'deixou de seguir' : 'saiu de'} ${chat} e perdeu a recompensa da missão "${title}".`, ...lost, `${isFollow ? 'Siga o canal de novo' : 'Volte para lá'} e tudo é liberado.`].join('\n'),
  }, { userId });
}

/** Devolve o que a saída tirou. Um card que outra missão ainda segura continua bloqueado. */
async function restore(client: PoolClient, userId: string, { questId, title, chat: key, chatName: chat, coin: current, taken }: Joined): Promise<void> {
  // A moeda é a que foi paga: a missão pode ter mudado de recompensa.
  const paid = (await client.query<{ coin: Coin }>(
    `SELECT coin FROM gamification.tb_fortcards_statement WHERE fk_id_user = $1 AND origin = 'quest' AND reference = $2`, [userId, String(questId)])).rows[0];
  if (taken) await credit(client, userId, paid?.coin ?? current, taken, 'back', { reference: String(questId), note: title });
  const released = (await client.query<{ id: string; cardId: number; extras: number[] }>(
    'DELETE FROM gamification.tb_fortcards_locked_card WHERE fk_id_user = $1 AND fk_id_quest = $2 RETURNING fk_id_statement AS id, fk_id_card AS "cardId", extra_cards AS extras', [userId, questId])).rows;
  for (const { id, cardId, extras } of released) {
    // Outra missão ainda segura o pacotinho: os outros cards dele passam para uma linha dela.
    const held = await client.query(
      `UPDATE gamification.tb_fortcards_locked_card SET extra_cards = extra_cards || $2::int[]
       WHERE (fk_id_statement, fk_id_quest) = (SELECT fk_id_statement, fk_id_quest FROM gamification.tb_fortcards_locked_card WHERE fk_id_statement = $1 ORDER BY fk_id_quest LIMIT 1)`, [id, extras]);
    if (!held.rowCount) for (const back of [cardId, ...extras]) await addCard(client, userId, back);
  }
  await client.query('UPDATE gamification.tb_fortcards_quest_done SET left_at = NULL, taken = 0, owed = 0 WHERE fk_id_user = $1 AND fk_id_quest = $2', [userId, questId]);
  if (taken || released.length) await notify(client, 'quest', { title: 'Recompensa liberada', link: '/conta/album', body: `Você voltou ${onTwitch(key) ? 'a seguir' : 'para'} ${chat}, e a recompensa da missão "${title}" está de volta.` }, { userId });
}

/** Aplica a resposta. Só uma saída confirmada retira algo: um canal que não pôde ser conferido não pune ninguém. */
async function apply(client: PoolClient, userId: string, { asked, joined, left = [] }: Checked): Promise<void> {
  await lockPlayer(client, userId);
  for (const quest of await joinedOf(client, userId)) {
    if (!quest.hasLeft && left.includes(quest.chat)) await revoke(client, userId, quest);
    else if (quest.hasLeft && joined.includes(quest.chat)) await restore(client, userId, quest);
  }
  await client.query(
    `UPDATE gamification.tb_fortcards_quest_done d SET checked_at = NOW() FROM gamification.tb_fortcards_quest q WHERE q.id_quest = d.fk_id_quest AND d.fk_id_user = $1 AND ${DONE_CHAT} = ANY($2::text[])`, [userId, asked]);
}

/** Só pergunta à Twitch a quem ainda pode ganhar alguma missão de seguir. */
const needsFollows = async (userId: string): Promise<boolean> => Boolean((await pool.query(
  `SELECT 1 FROM gamification.tb_fortcards_quest q WHERE ${LIVE_QUEST} AND q.kind = 'follow' AND q.chat IS NULL
     AND NOT EXISTS (SELECT 1 FROM gamification.tb_fortcards_quest_done d WHERE d.fk_id_quest = q.id_quest AND d.fk_id_user = $1) LIMIT 1`, [userId])).rowCount);

/** Confere os canais no Telegram, pelo gateway, e na Twitch, e devolve todas as missões com a situação de cada uma. */
export async function reviewQuests(botId: string, telegramUserId: number | null, userId: string): Promise<{ completed: Quest[]; quests: QuestStatus[] }> {
  if (await needsFollows(userId)) await checkFollows(userId);
  const entry = await openAccount(userId);
  const chats = (await pool.query<{ chat: string }>(
    `SELECT q.chat FROM gamification.tb_fortcards_quest q WHERE ${LIVE_QUEST} AND q.kind IN ('join', 'follow') AND q.chat IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM gamification.tb_fortcards_quest_done d WHERE d.fk_id_quest = q.id_quest AND d.fk_id_user = $1)
     UNION SELECT ${DONE_CHAT} ${DONE_FROM} WHERE d.fk_id_user = $1 AND ${DONE_CHAT} IS NOT NULL`, [userId])).rows.map((row) => row.chat);
  const answer = await askAll(botId, telegramUserId, userId, chats);
  const completed = [...entry.quests, ...(answer ? await transaction(async (client) => {
    await apply(client, userId, answer);
    return completeQuests(client, userId, answer.joined);
  }) : [])];
  const windows = await questWindows();
  // Uma missão desativada continua na lista de quem saiu, para a pessoa saber como liberar o que perdeu.
  const { rows } = await pool.query<QuestStatus>(
    `SELECT ${questColumns(`COALESCE(d.chat, q.chat)`)}, ${QUEST_DONE} AND d.left_at IS NULL AS "isDone", d.left_at IS NOT NULL AS "hasLeft", COALESCE(d.owed, 0) AS owed, d.first_at IS NOT NULL AS "isFirst",
            LEAST(${PROGRESS}, q.target)::int AS progress
     FROM gamification.tb_fortcards_quest q JOIN gamification.tb_fortcards_player p ON p.fk_id_user = $1 ${windowJoin('$3', '$4')}
     LEFT JOIN gamification.tb_fortcards_quest_done d ON d.fk_id_quest = q.id_quest AND d.fk_id_user = $1
     WHERE ${LIVE_QUEST} OR d.left_at IS NOT NULL ORDER BY ${questOrderSql(await readQuestOrder(), 'q.')}`, [userId, answer?.joined ?? [], ...windowValues(windows)]);
  /** Sem um canal escolhido, a pessoa segue qualquer um do Clubinho. */
  const isOpen = (quest: QuestStatus) => quest.kind === 'follow' && !quest.chat && !quest.isDone;
  const channels = rows.some(isOpen) ? await followableChannels(userId) : [];
  /** As dos jogos levam ao jogo, no mesmo lugar do endereço do canal. */
  const game = rows.some(({ kind }) => kind.startsWith('game_')) ? await whereToPlay() : null;
  return { completed, quests: rows.map((quest) => ({ ...quest, ...(quest.isFirst && !quest.repeatUnit ? { rewardCoin: quest.firstCoin, rewardAmount: quest.firstAmount } : {}), ...(isOpen(quest) ? { channels } : {}), ...(game && quest.kind.startsWith('game_') ? { chatName: game.name, chatUrl: game.url } : {}), progress: quest.isDone ? quest.target : quest.progress, renewsAt: windows.get(quest.id)?.renewsAt ?? null })) };
}

/** As que já têm data para começar. O endereço do canal só aparece quando a missão começa. */
export async function upcomingQuests(): Promise<Quest[]> {
  return (await pool.query<Quest>(
    `SELECT ${questColumns('NULL::text')} FROM gamification.tb_fortcards_quest q WHERE q.is_active AND q.starts_at > NOW() AND (q.ends_at IS NULL OR q.ends_at > q.starts_at) ORDER BY q.starts_at, q.id_quest LIMIT 50`)).rows;
}

/** Cards fora do álbum e para onde a pessoa precisa voltar. */
export async function lockedCards(userId: string): Promise<LockedCard[]> {
  return (await pool.query<LockedCard>(
    `SELECT ${CARD_COLUMNS}, locked.amount, locked.chats ${CARD_FROM} JOIN (
       SELECT held.id AS fk_id_card, COUNT(DISTINCT (l.fk_id_statement, held.position))::int AS amount,
              JSONB_AGG(DISTINCT JSONB_BUILD_OBJECT('title', q.title, 'chatName', ${chatName(DONE_CHAT)}, 'chatUrl', ${chatUrl(DONE_CHAT)})) AS chats
       ${DONE_FROM} JOIN gamification.tb_fortcards_locked_card l ON l.fk_id_user = d.fk_id_user AND l.fk_id_quest = d.fk_id_quest
       CROSS JOIN LATERAL UNNEST(l.fk_id_card || l.extra_cards) WITH ORDINALITY held(id, position) WHERE d.fk_id_user = $1 GROUP BY held.id
     ) locked ON locked.fk_id_card = k.id_card ORDER BY k.id_card`, [userId])).rows;
}

/** Alguém entrou ou saiu de um canal: passa na frente na próxima conferência, que pergunta ao Telegram em vez de confiar no aviso. */
export async function membershipChanged(telegramUserId: number): Promise<void> {
  await pool.query(
    `UPDATE gamification.tb_fortcards_quest_done d SET checked_at = 'epoch' FROM iam.vw_user_profile u
     WHERE u.id_user = d.fk_id_user AND u.telegram_id = $1 AND d.chat IS NOT NULL AND NOT ${isTwitchChat('d.chat')}`, [telegramUserId]);
}

/** Confere de novo quem está há mais tempo sem conferência. Devolve quantas pessoas foram vistas. */
export async function checkMemberships(limit = BATCH): Promise<number> {
  // A Twitch primeiro e à parte: com o gateway fora do ar, a conferência do Telegram para aqui.
  const follows = (await pool.query<{ userId: string; chats: string[] }>(
    `SELECT d.fk_id_user AS "userId", ARRAY_AGG(DISTINCT ${DONE_CHAT}) AS chats ${DONE_FROM}
     WHERE ${isTwitchChat(DONE_CHAT)} GROUP BY 1 HAVING MIN(d.checked_at) < NOW() - ${RECHECK} ORDER BY MIN(d.checked_at) LIMIT $1`, [limit])).rows;
  for (const { userId, chats } of follows) {
    const answer = await checkChannels(userId, chats);
    await transaction((client) => apply(client, userId, { ...answer, asked: chats }));
  }
  const due = (await pool.query<{ userId: string; telegramId: number; chats: string[] }>(
    `SELECT d.fk_id_user AS "userId", u.telegram_id::float8 AS "telegramId", ARRAY_AGG(DISTINCT ${DONE_CHAT}) AS chats
     ${DONE_FROM} JOIN iam.vw_user_profile u ON u.id_user = d.fk_id_user AND u.telegram_id IS NOT NULL
     WHERE ${DONE_CHAT} IS NOT NULL AND NOT ${isTwitchChat(DONE_CHAT)} GROUP BY 1, 2 HAVING MIN(d.checked_at) < NOW() - ${RECHECK} ORDER BY MIN(d.checked_at) LIMIT $1`, [limit])).rows;
  for (const { userId, telegramId, chats } of due) {
    const answer = await ask(FORTCARDS_BOT, telegramId, chats);
    await transaction((client) => apply(client, userId, { ...answer, asked: chats }));
  }
  return follows.length + due.length;
}

let timer: NodeJS.Timeout | null = null;
let isRunning = false;

async function tick(): Promise<void> {
  if (isRunning) return;
  isRunning = true;
  try {
    await checkMemberships();
  } catch (error) {
    console.warn('[FortCards] Participação nos canais não conferida:', error instanceof Error ? error.message : error);
  } finally {
    isRunning = false;
  }
}

export function startFortcardsMemberships(): void {
  if (timer) return;
  timer = setInterval(() => void tick(), POLL_MS);
  timer.unref();
}

export function stopFortcardsMemberships(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
