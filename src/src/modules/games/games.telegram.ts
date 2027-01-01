import jwt from 'jsonwebtoken';
import { transaction } from '../../infra/database/transaction';
import { pool } from '../../infra/database/postgres.config';
import { callGateway } from '../../shared/gateway-client';
import { getJwtSecret } from '../../shared/jwt-secret';
import { GAME_SCOPE } from '../../shared/middlewares/auth.middleware';
import { TelegramChat, TelegramProfile } from '../../shared/telegram/telegram-identity';
import { botContextService } from '../bot-runtime/bot-context.service';
import { payPending } from './games.prizes';
import { afterReset, bestRuns, findGame, Game, isTeam, isVisible, lockGamePlayer, listGames, telegramPlayUrl, THIS_WEEK } from './games.store';

/** Uma mensagem de jogo fica aberta por muito tempo; depois disto a pessoa toca em Jogar de novo. */
const SESSION_HOURS = 12;
const COMMAND = 'games';

export interface LaunchRequest {
  botId: string; gameShortName: string; user: TelegramProfile; chat?: TelegramChat; chatId?: number; messageId?: number; inlineMessageId?: string; chatInstance: string;
}
export interface Launch { url: string | null; message: string | null }

export const shortNameOf = (game: Game, botId: string): string | null => game.telegram[botId] ?? null;
/** O BotFather não diferencia maiúsculas, e o Telegram devolve o nome como foi criado. */
const isSame = (one: string | null, other: string) => one?.toLowerCase() === other.toLowerCase();
const refuse = (message: string): Launch => ({ url: null, message });

/** Os jogos dentro do Telegram, como no GameBot: a mensagem é do Telegram, a partida roda na página do Elementário e o placar volta para a conversa. */
class GamesTelegram {
  async list(botId: string) {
    return (await listGames()).flatMap((game) => { const shortName = shortNameOf(game, botId); return game.isEnabled && shortName ? [{ code: game.code, title: game.title, shortName }] : []; });
  }

  /** O endereço leva um acesso que só serve para os jogos: quem copiar o link não entra na conta. */
  async launch({ botId, gameShortName, user, chat, chatId, messageId, inlineMessageId, chatInstance }: LaunchRequest): Promise<Launch> {
    const game = (await listGames()).find((item) => isSame(shortNameOf(item, botId), gameShortName));
    if (!game) return refuse('Este jogo não está mais disponível.');
    const access = await botContextService.resolve(botId, user, chat ?? null, COMMAND, 'none', true);
    if (access.userStatus !== 'active') return refuse('Sua conta está suspensa.');
    if (!access.isEnabled) return refuse('O bot não está ativo neste grupo.');
    if (!access.command?.allowed) return refuse(access.command?.blockMessage?.replace(/<[^>]+>/g, '') ?? '🚫 Os jogos não estão liberados aqui para você.');
    if (!game.isEnabled && !(await isTeam(access.userId))) return refuse('🧪 Este jogo ainda está em teste. Volte em breve!');
    const { id } = (await pool.query(
      `INSERT INTO gamification.tb_game_launch (fk_game, fk_id_user, fk_id_bot, telegram_user_id, chat_id, message_id, inline_message_id, chat_instance) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id_launch AS id`,
      [game.code, access.userId, botId, user.id, chatId ?? null, messageId ?? null, inlineMessageId ?? null, chatInstance])).rows[0];
    const token = jwt.sign({ sub: access.userId, scope: GAME_SCOPE, launch: id }, getJwtSecret(), { expiresIn: `${SESSION_HOURS}h` });
    return { url: telegramPlayUrl(game.code, token), message: null };
  }

  /** Placar da conversa em que o jogo foi aberto, da semana ou de sempre: cada grupo tem o seu. No site, que não tem conversa, é o de quem joga lá, na semana. */
  async chatRanking(userId: string, code: string, launchId?: string, period: string = 'all') {
    const launch = launchId && (await pool.query<{ botId: string; chatInstance: string; isPrivate: boolean; isHidden: boolean }>(
      `SELECT l.fk_id_bot AS "botId", l.chat_instance AS "chatInstance", COALESCE(l.chat_id > 0, FALSE) AS "isPrivate", NOT ${isVisible('l.fk_id_user')} AS "isHidden"
       FROM gamification.tb_game_launch l LEFT JOIN gamification.tb_elemental_user_config c ON c.fk_id_user = l.fk_id_user WHERE l.id_launch = $1 AND l.fk_id_user = $2 AND l.fk_game = $3`, [launchId, userId, code])).rows[0];
    if (!launch) {
      const isHidden = (await pool.query<{ isHidden: boolean }>(
        `SELECT NOT ${isVisible('u.id_user')} AS "isHidden" FROM iam.tb_user u LEFT JOIN gamification.tb_elemental_user_config c ON c.fk_id_user = u.id_user WHERE u.id_user = $1`, [userId])).rows[0]?.isHidden ?? false;
      return { kind: 'site', period: 'week', isHidden, isPhoneOnly: false, entries: await bestRuns(code, `fk_launch IS NULL AND ${THIS_WEEK}`, [], TOP, userId) };
    }
    const isPhoneOnly = (await findGame(code)).config.ranking.groupDevice === 'mobile';
    return { kind: launch.isPrivate ? 'private' : 'group', period: period === 'week' ? 'week' : 'all', isHidden: launch.isHidden, isPhoneOnly, entries: await bestRuns(code, `${inChat(4)}${period === 'week' ? ` AND ${THIS_WEEK}` : ''}`, [launch.botId, launch.chatInstance], TOP, userId) };
  }

  /** Aparecer ou não nos rankings dos jogos. O placar de cada conversa no Telegram acompanha a escolha. */
  async setVisibility(userId: string, code: string, isShown: boolean, launchId?: string) {
    const runs = await transaction(async (client) => {
      await lockGamePlayer(client, userId);
      await client.query('UPDATE gamification.tb_game_player SET show_in_ranking = $2 WHERE fk_id_user = $1', [userId, isShown]);
      // Uma partida por conversa basta: o envio leva sempre o melhor da pessoa nela.
      return (await client.query<{ id: string }>(
        `UPDATE gamification.tb_game_run SET score_next_at = NOW(), score_attempts = 0 WHERE id_run IN (
           SELECT DISTINCT ON (l.fk_id_bot, l.chat_instance) r.id_run FROM gamification.tb_game_run r JOIN gamification.tb_game_launch l ON l.id_launch = r.fk_launch
           WHERE r.fk_id_user = $1 AND r.status = 'approved' AND r.score > 0 AND r.is_ranked AND ($2 OR r.score_sent_at IS NOT NULL) ORDER BY l.fk_id_bot, l.chat_instance, r.score_sent_at DESC NULLS LAST, r.finished_at DESC) RETURNING id_run AS id`, [userId, isShown])).rows;
    });
    runs.forEach(({ id }) => publishSoon(id));
    return this.chatRanking(userId, code, launchId);
  }

  /** Para o botão da mensagem, que só conhece o número do grupo. */
  topOfChat(code: string, botId: string, chatId: number, limit: number) {
    return bestRuns(code, `fk_launch IN (SELECT id_launch FROM gamification.tb_game_launch WHERE fk_id_bot = $4
      AND chat_instance IN (SELECT chat_instance FROM gamification.tb_game_launch WHERE fk_id_bot = $4 AND chat_id = $5))`, [botId, chatId], limit);
  }
}
const TOP = 20;
const inChat = (bot: number) => `fk_launch IN (SELECT id_launch FROM gamification.tb_game_launch WHERE fk_id_bot = $${bot} AND chat_instance = $${bot + 1})`;

export const gamesTelegram = new GamesTelegram();

// Envio do placar ----------------------------------------------------------------------------------------------------

const POLL_MS = 30_000;
const MAX_ATTEMPTS = 8;
interface PendingScore {
  id: string; claimedAt: Date; attempts: number; status: string; game: string; userId: string; botId: string; telegramUserId: number; chatId: number | null; messageId: number | null;
  inlineMessageId: string | null; chatInstance: string; isHidden: boolean; wasSent: boolean; /** O placar foi corrigido (`db:fix-game-scores`). */ isFixed: boolean; /** A equipe zerou o placar da conversa. */ wasReset: boolean;
}
type ScoreAnswer = { status: 'done' | 'unchanged' | 'refused'; error?: string };

/**
 * Manda ao Telegram o placar das partidas aprovadas. Vai sempre o melhor da pessoa naquela conversa, então repetir não muda nada. Só a partida que a equipe
 * recusou depois de aprovada, a que teve o placar corrigido ou a de uma conversa zerada pela equipe pode baixá-lo (`force`).
 */
export async function publishScores(runId?: string): Promise<number> {
  // Quem pega a partida já marca a próxima tentativa: a API cair no meio não perde o placar.
  const { rows } = await pool.query<PendingScore>(
    `WITH due AS (SELECT id_run FROM gamification.tb_game_run WHERE score_next_at <= NOW() AND ($1::uuid IS NULL OR id_run = $1) ORDER BY score_next_at LIMIT 20 FOR UPDATE SKIP LOCKED),
          claimed AS (UPDATE gamification.tb_game_run r SET score_attempts = r.score_attempts + 1, score_next_at = DATE_TRUNC('milliseconds', NOW()) + LEAST(60, POWER(2, r.score_attempts)) * INTERVAL '1 minute'
                      FROM due WHERE r.id_run = due.id_run RETURNING r.*)
     SELECT r.id_run AS id, r.score_next_at AS "claimedAt", r.score_attempts AS attempts, r.status, r.fk_game AS game, r.fk_id_user AS "userId", l.fk_id_bot AS "botId", l.telegram_user_id::float8 AS "telegramUserId",
            l.chat_id::float8 AS "chatId", l.message_id::float8 AS "messageId", l.inline_message_id AS "inlineMessageId", l.chat_instance AS "chatInstance",
            COALESCE(l.chat_id, 0) <= 0 AND NOT ${isVisible('r.fk_id_user')} AS "isHidden", r.score_sent_at IS NOT NULL AS "wasSent", r.original_score IS NOT NULL AS "isFixed",
            EXISTS (SELECT 1 FROM gamification.tb_game_chat_reset z WHERE z.fk_game = l.fk_game AND z.fk_id_bot = l.fk_id_bot AND z.chat_instance = l.chat_instance) AS "wasReset"
     FROM claimed r JOIN gamification.tb_game_launch l ON l.id_launch = r.fk_launch LEFT JOIN gamification.tb_elemental_user_config c ON c.fk_id_user = r.fk_id_user`, [runId ?? null]);
  for (const item of rows) {
    // A decisão da equipe pode ter mudado enquanto o Telegram respondia: aí `score_next_at` é outro e vale o novo.
    const settle = (wasSent: boolean) => pool.query(
      `UPDATE gamification.tb_game_run SET score_next_at = NULL, score_attempts = 0, score_sent_at = CASE WHEN $4 THEN NULL WHEN $3 THEN NOW() ELSE score_sent_at END WHERE id_run = $1 AND score_next_at = $2`, [item.id, item.claimedAt, wasSent, item.isHidden]);
    // Quem escolheu não aparecer só vai ao grupo para tirar o placar que já estava lá.
    if (item.isHidden && !item.wasSent) { await settle(false); continue; }
    const best = item.isHidden ? 0 : (await pool.query<{ score: number }>(
      `SELECT COALESCE(MAX(score), 0)::int AS score FROM gamification.tb_game_run WHERE fk_id_user = $5 AND fk_game = $1 AND status = $2 AND is_ranked AND ${afterReset('tb_game_run')} AND ${inChat(3)}`, [item.game, 'approved', item.botId, item.chatInstance, item.userId])).rows[0].score;
    const place = item.inlineMessageId ? { inlineMessageId: item.inlineMessageId } : { chatId: item.chatId, messageId: item.messageId };
    try {
      const { status, error } = await callGateway<ScoreAnswer>(`/internal/bots/${encodeURIComponent(item.botId)}/game-score`, { userId: item.telegramUserId, score: best, force: item.isHidden || item.isFixed || item.wasReset || item.status === 'rejected', ...place });
      if (status === 'refused') console.warn(`[Jogos] O Telegram não aceitou o placar da partida ${item.id}: ${error}`);
      await settle(status !== 'refused');
    } catch (error) {
      console.warn(`[Jogos] Placar da partida ${item.id} não enviado (tentativa ${item.attempts}):`, error instanceof Error ? error.message : error);
      if (item.attempts >= MAX_ATTEMPTS) await settle(false);
    }
  }
  return rows.length;
}

/** Em segundo plano: quem jogou não espera pelo Telegram. O que falhar sai na próxima volta. */
export function publishSoon(runId: string): void {
  void publishScores(runId).catch((error) => console.warn('[Jogos] Placar não enviado:', error instanceof Error ? error.message : error));
}

let timer: NodeJS.Timeout | null = null;
let isRunning = false;
async function tick(): Promise<void> {
  if (isRunning) return;
  isRunning = true;
  try {
    await publishScores();
    await payPending();
  } catch (error) { console.warn('[Jogos] Placares ou prêmios não enviados:', error instanceof Error ? error.message : error); } finally { isRunning = false; }
}
export function startGameScores(): void {
  if (timer) return;
  timer = setInterval(() => void tick(), POLL_MS);
  timer.unref();
}
export function stopGameScores(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
