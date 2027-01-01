import { PoolClient } from 'pg';
import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { GroupFrequency, GroupSchedule, lastResetOf, nextResetOf, NO_SCHEDULE, scheduleProblem } from './games.group-schedule';
import { RUN, RUN_FROM } from './games.panel';
import { BOARD_BOT, BOARD_CHAT, countedNow, findGame, GROUP_HISTORY_DAYS, isVisible, SITE, THIS_WEEK } from './games.store';
import { publishScores } from './games.telegram';

/** Um bot numa conversa: cada bot tem o seu placar no mesmo grupo, como no Telegram. O site é mais um, com `site` nas duas chaves. */
export interface Place { code: string; botId: string; chatInstance: string }
interface ScheduleRow { ownFrequency: GroupFrequency | null; ownHour: number | null; ownDay: number | null; frequency: GroupFrequency | null; hour: number | null; day: number | null }

const TOP = 100;
const SCORED = `r.status = 'approved' AND r.score > 0 AND r.is_ranked`;
const ACTIVE = `JOIN iam.vw_user_profile p ON p.id_user = r.fk_id_user AND p.status = 'active'`;
/** As partidas da conversa de `place`, que tem as três colunas da chave. */
const runsOf = (place: string) => `gamification.tb_game_run r LEFT JOIN gamification.tb_game_launch l ON l.id_launch = r.fk_launch ${ACTIVE} AND r.fk_game = ${place}.fk_game AND ${BOARD_BOT('l')} = ${place}.fk_id_bot AND ${BOARD_CHAT('l')} = ${place}.chat_instance`;
const samePlace = (one: string, other: string) => `${one}.fk_game = ${other}.fk_game AND ${one}.fk_id_bot = ${other}.fk_id_bot AND ${one}.chat_instance = ${other}.chat_instance`;
/** Os números de um placar: só as partidas de `place` que terminaram dentro de `counted`. */
const statsOf = (place: string, counted: string) => `CROSS JOIN LATERAL (SELECT COUNT(DISTINCT r.fk_id_user)::int AS players, COUNT(*)::int AS runs, MAX(r.score) AS best, MAX(r.finished_at) AS last
    FROM ${runsOf(place)} WHERE ${SCORED} AND r.finished_at <@ ${counted}) stats`;
/** A escolha do grupo (`o`) e o padrão do jogo (`d`). */
const SCHEDULES = `LEFT JOIN gamification.tb_game_chat_schedule o ON ${samePlace('o', 'c')}
  LEFT JOIN gamification.tb_game_chat_schedule d ON d.fk_game = c.fk_game AND d.fk_id_bot IS NULL`;
const SCHEDULE_FIELDS = `o.frequency AS "ownFrequency", o.hour AS "ownHour", o.day AS "ownDay", d.frequency, d.hour, d.day`;
const KEPT = `s.ended_at > NOW() - INTERVAL '${GROUP_HISTORY_DAYS} days'`;

const GROUPS = `WITH chats AS (
    (SELECT DISTINCT ON (fk_id_bot, chat_instance) fk_game, fk_id_bot, chat_instance, chat_id FROM gamification.tb_game_launch
    WHERE fk_game = $1 AND chat_id < 0 AND ($2::text IS NULL OR (fk_id_bot = $2 AND chat_instance = $3)) ORDER BY fk_id_bot, chat_instance, created_at DESC)
    UNION ALL SELECT $1::varchar, '${SITE}', '${SITE}', NULL WHERE $2::text IS NULL OR ($2 = '${SITE}' AND $3 = '${SITE}'))
  SELECT CASE WHEN b.id_bot IS NULL THEN 'site' ELSE 'group' END AS kind, c.fk_id_bot AS "botId", COALESCE(b.name, 'Site') AS "botName", c.chat_instance AS "chatInstance", c.chat_id::text AS "chatId", CASE WHEN b.id_bot IS NULL THEN 'Elementário' ELSE place.name END AS name, stats.players, stats.runs, stats.best AS "bestScore", stats.last AS "lastRunAt",
         z.reset_at AS "resetAt", a.name AS "resetBy", COALESCE(z.is_automatic, FALSE) AS "isAutomaticReset", z.restored_at AS "restoredAt", ${SCHEDULE_FIELDS},
         (SELECT COUNT(*)::int FROM gamification.tb_game_chat_season s WHERE ${samePlace('s', 'c')} AND ${KEPT}) AS "historyCount"
  FROM chats c LEFT JOIN bot_engine.tb_bot b ON b.id_bot = c.fk_id_bot
  LEFT JOIN community.tb_comunidade place ON place.platform = 'telegram' AND place.platform_id = c.chat_id::text
  LEFT JOIN gamification.tb_game_chat_reset z ON ${samePlace('z', 'c')}
  LEFT JOIN iam.vw_user_profile a ON a.id_user = z.fk_id_author
  ${SCHEDULES} ${statsOf('c', countedNow('z'))}
  ORDER BY b.id_bot IS NOT NULL, stats.last DESC NULLS LAST, place.name, c.chat_id`;

const SEASONS = `SELECT s.id_season AS id, LOWER(s.counted) AS "startedAt", s.ended_at AS "endedAt", s.ended_at + INTERVAL '${GROUP_HISTORY_DAYS} days' AS "expiresAt", s.is_automatic AS "isAutomatic", a.name AS author,
         stats.players, stats.runs, stats.best AS "bestScore", leader.name AS leader
  FROM gamification.tb_game_chat_season s LEFT JOIN iam.vw_user_profile a ON a.id_user = s.fk_id_author ${statsOf('s', 's.counted')}
  LEFT JOIN LATERAL (SELECT p.name FROM ${runsOf('s')} LEFT JOIN gamification.tb_elemental_user_config c ON c.fk_id_user = r.fk_id_user
    WHERE ${SCORED} AND r.finished_at <@ s.counted AND ${isVisible('r.fk_id_user')} ORDER BY r.score DESC, r.finished_at LIMIT 1) leader ON TRUE
  WHERE s.fk_game = $1 AND s.fk_id_bot = $2 AND s.chat_instance = $3 AND ($4::uuid IS NULL OR s.id_season = $4) AND ${KEPT} ORDER BY s.ended_at DESC`;

const scheduleOf = ({ ownFrequency, ownHour, ownDay, frequency, hour, day }: ScheduleRow): GroupSchedule =>
  ownFrequency ? { frequency: ownFrequency, hour: ownHour!, day: ownDay! } : frequency ? { frequency, hour: hour!, day: day! } : NO_SCHEDULE;
function shown({ ownFrequency, ownHour, ownDay, frequency, hour, day, ...group }: ScheduleRow & Record<string, unknown>) {
  const schedule = scheduleOf({ ownFrequency, ownHour, ownDay, frequency, hour, day });
  return { ...group, schedule, hasOwnSchedule: ownFrequency !== null, nextResetAt: nextResetOf(schedule, new Date()) };
}

const keyOf = ({ code, botId, chatInstance }: Place) => [code, botId, chatInstance];
/** Zerar e restaurar mexem nos mesmos períodos: um espera o outro. */
const lock = (client: PoolClient, place: Place) => client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`game_board:${keyOf(place).join(':')}`]);

/**
 * Fecha o placar atual em `at`, ou agora, e o guarda no histórico. Um placar vazio não é guardado. Sem autor, foi o reinício automático.
 * Devolve falso se o placar já tinha sido zerado depois de `at`.
 */
export async function closeBoard(client: PoolClient, place: Place, at: Date | null, authorId: string | null, seasonId: string | null = null): Promise<boolean> {
  await lock(client, place);
  const values = keyOf(place);
  const now = (await client.query<{ at: string; counted: string; isLate: boolean }>(
    `SELECT m.at::text AS at, (${countedNow('z')} * TSTZMULTIRANGE(TSTZRANGE(NULL, m.at, '(]')))::text AS counted, COALESCE(z.reset_at >= m.at, FALSE) AS "isLate"
     FROM (SELECT COALESCE($4::timestamptz, CLOCK_TIMESTAMP()) AS at) m LEFT JOIN gamification.tb_game_chat_reset z ON z.fk_game = $1 AND z.fk_id_bot = $2 AND z.chat_instance = $3`, [...values, at])).rows[0];
  if (now.isLate) return false;
  const inSeason = `FROM gamification.tb_game_run r LEFT JOIN gamification.tb_game_launch l ON l.id_launch = r.fk_launch WHERE r.fk_game = $1::varchar AND ${BOARD_BOT('l')} = $2::varchar AND ${BOARD_CHAT('l')} = $3::varchar`;
  // Uma partida em análise pode ser aprovada depois, e é neste placar que ela entra.
  await client.query(
    `INSERT INTO gamification.tb_game_chat_season (fk_game, fk_id_bot, chat_instance, counted, ended_at, fk_id_author, is_automatic, fk_id_season) SELECT $1::varchar, $2::varchar, $3::varchar, $4::tstzmultirange, $5::timestamptz, $6::uuid, $6::uuid IS NULL, $7::uuid
     WHERE EXISTS (SELECT 1 ${inSeason} AND r.status IN ('approved', 'review') AND r.score > 0 AND r.is_ranked AND r.finished_at <@ $4::tstzmultirange)`, [...values, now.counted, now.at, authorId, seasonId]);
  await client.query(
    `INSERT INTO gamification.tb_game_chat_reset (fk_game, fk_id_bot, chat_instance, fk_id_author, reset_at, counted, is_automatic) VALUES ($1, $2, $3, $4::uuid, $5::timestamptz, TSTZMULTIRANGE(TSTZRANGE($5::timestamptz, NULL, '()')), $4::uuid IS NULL)
     ON CONFLICT (fk_game, fk_id_bot, chat_instance) DO UPDATE SET fk_id_author = EXCLUDED.fk_id_author, reset_at = EXCLUDED.reset_at, counted = EXCLUDED.counted, is_automatic = EXCLUDED.is_automatic, restored_at = NULL`, [...values, authorId, now.at]);
  // Uma partida por pessoa que está no placar do Telegram basta para tirá-la de lá. As que estavam a caminho voltam à fila: levariam o placar antigo.
  await client.query(
    `WITH here AS (SELECT r.id_run, r.fk_id_user, r.score_next_at, r.score_sent_at, r.finished_at ${inSeason} AND r.status IN ('approved', 'rejected') AND (r.score_next_at IS NOT NULL OR r.finished_at <@ $4::tstzmultirange))
     UPDATE gamification.tb_game_run SET score_next_at = NOW(), score_attempts = 0 WHERE id_run IN (
       SELECT id_run FROM here WHERE score_next_at IS NOT NULL
       UNION (SELECT DISTINCT ON (fk_id_user) id_run FROM here WHERE score_sent_at IS NOT NULL ORDER BY fk_id_user, finished_at DESC))`, [...values, now.counted]);
  return true;
}
/** As partidas do placar guardado voltam a contar. Falso quando ele não está mais no histórico. */
export async function reopenBoard(client: PoolClient, place: Place, id: string, updatesTelegram: boolean): Promise<boolean> {
  await lock(client, place);
  const season = (await client.query<{ counted: string }>(
    `DELETE FROM gamification.tb_game_chat_season s WHERE s.fk_game = $1 AND s.fk_id_bot = $2 AND s.chat_instance = $3 AND s.id_season = $4 AND ${KEPT} RETURNING s.counted::text AS counted`, [...keyOf(place), id])).rows[0];
  if (!season) return false;
  await client.query(
    `UPDATE gamification.tb_game_chat_reset z SET counted = ${countedNow('z')} + $4::tstzmultirange, restored_at = NOW() WHERE z.fk_game = $1 AND z.fk_id_bot = $2 AND z.chat_instance = $3`, [...keyOf(place), season.counted]);
  if (updatesTelegram) await client.query(
    `UPDATE gamification.tb_game_run SET score_next_at = NOW(), score_attempts = 0 WHERE id_run IN (
       SELECT DISTINCT ON (r.fk_id_user) r.id_run FROM gamification.tb_game_run r JOIN gamification.tb_game_launch l ON l.id_launch = r.fk_launch
       WHERE r.fk_game = $1 AND l.fk_id_bot = $2 AND l.chat_instance = $3 AND ${SCORED} AND r.finished_at <@ $4::tstzmultirange ORDER BY r.fk_id_user, r.finished_at DESC)`, [...keyOf(place), season.counted]);
  return true;
}
export const publishBoards = () => void publishScores().catch((error) => console.warn('[Jogos] Placar do grupo ainda não enviado:', error instanceof Error ? error.message : error));

/** O placar de cada grupo do Telegram e o do site, para a equipe ver, assistir, zerar e restaurar. Conversas privadas não aparecem aqui. */
class GamesGroups {
  async list(code: string) {
    await findGame(code);
    return (await pool.query(GROUPS, [code, null, null])).rows.map(shown);
  }

  private async find(place: Place) {
    const group = (await pool.query(GROUPS, keyOf(place))).rows[0];
    if (!group) throw new HttpError(404, 'Ninguém abriu este jogo neste grupo.');
    return shown(group);
  }

  /** A melhor partida de cada pessoa. Quem escolheu não aparecer vem sem posição: o grupo não a vê, mas a equipe precisa saber. */
  private async entries(place: Place, counted: string, values: unknown[]) {
    const { rows } = await pool.query(
      `WITH best AS (SELECT DISTINCT ON (r.fk_id_user) r.id_run, r.fk_id_user, r.score, r.finished_at FROM gamification.tb_game_run r LEFT JOIN gamification.tb_game_launch l ON l.id_launch = r.fk_launch ${ACTIVE}
         LEFT JOIN gamification.tb_game_chat_reset z ON z.fk_game = $1 AND z.fk_id_bot = $2 AND z.chat_instance = $3
         WHERE r.fk_game = $1 AND ${BOARD_BOT('l')} = $2 AND ${BOARD_CHAT('l')} = $3 AND ${SCORED} AND ${counted} ORDER BY r.fk_id_user, r.score DESC, r.finished_at),
       shown AS (SELECT best.*, ${isVisible('best.fk_id_user')} AS is_shown FROM best LEFT JOIN gamification.tb_elemental_user_config c ON c.fk_id_user = best.fk_id_user),
       placed AS (SELECT id_run, CASE WHEN is_shown THEN (ROW_NUMBER() OVER (PARTITION BY is_shown ORDER BY score DESC, finished_at))::int END AS position FROM shown)
       SELECT placed.position, ${RUN} ${RUN_FROM} JOIN placed ON placed.id_run = r.id_run ORDER BY r.score DESC, r.finished_at LIMIT ${TOP}`, [...keyOf(place), ...values]);
    return rows.map(({ position, ...run }) => ({ position, run }));
  }

  async ranking(place: Place, period = 'all') {
    const group = await this.find(place);
    return { group, entries: await this.entries(place, `r.finished_at <@ ${countedNow('z')} AND ($4 = 'all' OR r.${THIS_WEEK})`, [period]) };
  }

  /** O placar recomeça do zero, aqui e no Telegram: as partidas saem também do ranking de todos os grupos e do recorde de cada pessoa. O que foi ganho fica. */
  async reset(place: Place, authorId: string) {
    await this.find(place);
    await transaction((client) => closeBoard(client, place, null, authorId));
    publishBoards();
    return this.find(place);
  }

  // Histórico --------------------------------------------------------------------------------------------------------

  async history(place: Place) {
    await this.find(place);
    return (await pool.query(SEASONS, [...keyOf(place), null])).rows;
  }

  async season(place: Place, id: string) {
    const season = (await pool.query(SEASONS, [...keyOf(place), id])).rows[0];
    if (!season) throw new HttpError(404, GONE);
    return { season, entries: await this.entries(place, 'r.finished_at <@ (SELECT s.counted FROM gamification.tb_game_chat_season s WHERE s.id_season = $4)', [id]) };
  }

  /**
   * As partidas do placar guardado voltam a contar junto com as de agora, e cada pessoa fica com a melhor. Os outros placares guardados não mudam.
   * O Telegram pode avisar na conversa cada placar que sobe: sem `updatesTelegram`, o de cada pessoa só muda lá quando ela jogar de novo.
   */
  async restore(place: Place, id: string, updatesTelegram: boolean) {
    if (!(await transaction((client) => reopenBoard(client, place, id, updatesTelegram)))) throw new HttpError(404, GONE);
    if (updatesTelegram) publishBoards();
    return this.find(place);
  }

  // Reinício automático ----------------------------------------------------------------------------------------------

  /** O padrão do jogo, para os grupos que não têm uma escolha própria. */
  async defaultSchedule(code: string): Promise<GroupSchedule> {
    await findGame(code);
    return (await pool.query<GroupSchedule>('SELECT frequency, hour, day FROM gamification.tb_game_chat_schedule WHERE fk_game = $1 AND fk_id_bot IS NULL', [code])).rows[0] ?? NO_SCHEDULE;
  }

  async saveDefaultSchedule(code: string, schedule: GroupSchedule): Promise<GroupSchedule> {
    await findGame(code);
    await this.keepSchedule([code, null, null], schedule);
    return this.defaultSchedule(code);
  }

  /** Sem `schedule`, o grupo volta a seguir o padrão. */
  async saveSchedule(place: Place, schedule: GroupSchedule | null) {
    await this.find(place);
    await this.keepSchedule(keyOf(place), schedule);
    return this.find(place);
  }

  /** `updated_at` faz a escolha valer só do próximo horário em diante: o que já passou hoje não zera nada. */
  private async keepSchedule(key: (string | null)[], schedule: GroupSchedule | null) {
    const problem = schedule && scheduleProblem(schedule);
    if (problem) throw new HttpError(400, problem);
    await pool.query(
      `INSERT INTO gamification.tb_game_chat_schedule (fk_game, fk_id_bot, chat_instance, frequency, hour, day) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (fk_game, COALESCE(fk_id_bot, ''), COALESCE(chat_instance, '')) DO UPDATE SET frequency = EXCLUDED.frequency, hour = EXCLUDED.hour, day = EXCLUDED.day, updated_at = CLOCK_TIMESTAMP()`,
      [...key, schedule?.frequency ?? null, schedule?.hour ?? 0, schedule?.day ?? 1]);
  }
}
const GONE = `Este placar não está mais no histórico. Ele fica ${GROUP_HISTORY_DAYS} dias, ou até ser restaurado.`;

export const gamesGroups = new GamesGroups();

/** Os horários já cumpridos. Enquanto nenhum outro chega, não é preciso olhar todos os grupos. */
let settled = '';

/** Zera os grupos cujo horário chegou. Conta a hora marcada, e não a de agora: uma API parada à meia-noite não muda de que placar é cada partida. */
export async function resetDueGroups(now = new Date()): Promise<number> {
  const { rows: schedules } = await pool.query<GroupSchedule & { key: string }>(
    `SELECT frequency, hour, day, CONCAT_WS('|', fk_game, fk_id_bot, chat_instance, updated_at) AS key FROM gamification.tb_game_chat_schedule WHERE frequency <> 'none' ORDER BY key`);
  const due = schedules.map(({ key, ...schedule }) => `${key}|${lastResetOf(schedule, now)?.getTime()}`).join('\n');
  if (due === settled) return 0;
  const { rows } = await pool.query<ScheduleRow & Place & { chosenAt: Date; resetAt: Date | null; openedAt: Date }>(
    `WITH c AS (SELECT fk_game, fk_id_bot, chat_instance, MIN(created_at) AS opened_at FROM gamification.tb_game_launch WHERE chat_id < 0 GROUP BY 1, 2, 3
       UNION ALL SELECT fk_game, '${SITE}', '${SITE}', MIN(started_at) FROM gamification.tb_game_run WHERE fk_launch IS NULL GROUP BY 1)
     SELECT c.fk_game AS code, c.fk_id_bot AS "botId", c.chat_instance AS "chatInstance", c.opened_at AS "openedAt", z.reset_at AS "resetAt", ${SCHEDULE_FIELDS},
            CASE WHEN o.frequency IS NOT NULL THEN o.updated_at ELSE GREATEST(o.updated_at, d.updated_at) END AS "chosenAt"
     FROM c LEFT JOIN gamification.tb_game_chat_reset z ON ${samePlace('z', 'c')} ${SCHEDULES} WHERE COALESCE(o.frequency, d.frequency, 'none') <> 'none'`);
  let [total, hasFailed] = [0, false];
  for (const { code, botId, chatInstance, chosenAt, resetAt, openedAt, ...row } of rows) {
    const at = lastResetOf(scheduleOf(row), now);
    if (!at || at <= chosenAt || at <= openedAt || (resetAt && at <= resetAt)) continue;
    try {
      if (await transaction((client) => closeBoard(client, { code, botId, chatInstance }, at, null))) total += 1;
    } catch (error) {
      hasFailed = true;
      console.warn(`[Jogos] O placar do grupo ${chatInstance} não foi zerado:`, error instanceof Error ? error.message : error);
    }
  }
  if (!hasFailed) settled = due;
  return total;
}

const POLL_MS = 30_000;
let timer: NodeJS.Timeout | null = null;
let isRunning = false;
async function tick(): Promise<void> {
  if (isRunning) return;
  isRunning = true;
  try { await resetDueGroups(); } catch (error) { console.warn('[Jogos] Reinício dos placares:', error instanceof Error ? error.message : error); } finally { isRunning = false; }
}
/** O envio ao Telegram fica com a fila de `games.telegram.ts`. */
export function startGroupResets(): void {
  if (timer) return;
  void tick();
  timer = setInterval(() => void tick(), POLL_MS);
  timer.unref();
}
export function stopGroupResets(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
