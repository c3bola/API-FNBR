import { createHash } from 'crypto';
import { PoolClient } from 'pg';
import { pool } from '../../infra/database/postgres.config';
import { Queryable } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { GameRules } from './engine';
import { DEFAULT_COVER } from './games.assets';
import { GameConfig, normalizeConfig } from './games.config';
import type { GameDevice } from './games.device';

export interface Game { code: string; title: string; description: string; imageUrl: string; isEnabled: boolean; /** Aparece no site. No Telegram, quem decide é o nome curto. */ isOnSite: boolean; config: GameConfig; /** Sobe quando a equipe manda atualizar os jogos abertos. */ release: number; releasedAt: Date | null; updatedAt: Date; /** Nome curto no BotFather, por bot. */ telegram: Record<string, string> }
export type RunStatus = 'playing' | 'approved' | 'review' | 'rejected' | 'abandoned' | 'erased';

const GAME = 'SELECT code, title, description, image_url AS "imageUrl", is_enabled AS "isEnabled", is_on_site AS "isOnSite", release, released_at AS "releasedAt", updated_at AS "updatedAt", config, telegram FROM gamification.tb_game';
const read = (row: Game): Game => ({ ...row, imageUrl: row.imageUrl ?? DEFAULT_COVER, config: normalizeConfig(row.config) });
/** Dia de Brasília. */
export const DAY = (column: string) => `(${column} AT TIME ZONE 'America/Sao_Paulo')::date`;

export async function listGames(db: Queryable = pool): Promise<Game[]> {
  return (await db.query<Game>(`${GAME} ORDER BY display_order, code`)).rows.map(read);
}

export async function findGame(code: string, db: Queryable = pool): Promise<Game> {
  const row = (await db.query<Game>(`${GAME} WHERE code = $1`, [code])).rows[0];
  if (!row) throw new HttpError(404, 'Jogo não encontrado.');
  return read(row);
}

const siteUrl = () => (process.env.ELEMENTARIO_SITE_URL?.trim() || 'https://elementario.fortcards.me').replace(/\/+$/, '');
/** Endereço da página do jogo no Elementário. */
export const playUrl = (code: string): string => `${siteUrl()}/jogos/${code}`;
/** A mesma partida, na tela do Telegram. O que vem depois do `#` não chega a nenhum servidor nem aos registros dele. */
export const telegramPlayUrl = (code: string, token: string): string => `${siteUrl()}/telegram/jogo/${code}#acesso=${token}`;

/** O endereço que envia o jogo para uma conversa do Telegram, pelo bot original. */
export async function telegramUrl({ telegram, isEnabled }: Pick<Game, 'telegram' | 'isEnabled'>): Promise<string | null> {
  if (!isEnabled || !Object.keys(telegram).length) return null;
  const bot = (await pool.query<{ id: string; username: string }>(
    `SELECT id_bot AS id, username FROM bot_engine.tb_bot WHERE id_bot = ANY($1) AND is_active AND status = 'online' ORDER BY fk_id_source_bot IS NOT NULL, sort_order LIMIT 1`, [Object.keys(telegram)])).rows[0];
  return bot ? `https://t.me/${bot.username.replace(/^@/, '')}?game=${telegram[bot.id]}` : null;
}

/** Onde jogar o primeiro jogo aberto, para as missões que falam dele. O Telegram vem antes do site. */
export async function whereToPlay(): Promise<{ name: string; url: string } | null> {
  const game = (await listGames()).find(({ isEnabled }) => isEnabled);
  if (!game) return null;
  const url = await telegramUrl(game) ?? (game.isOnSite ? playUrl(game.code) : null);
  return url ? { name: game.title, url } : null;
}

export const isTeam = async (userId: string): Promise<boolean> =>
  Boolean((await pool.query('SELECT 1 FROM iam.tb_user u JOIN iam.tb_role r ON r.id_role = u.fk_id_role WHERE u.id_user = $1 AND r.is_admin', [userId])).rowCount);

export interface Rank { position: number; name: string; avatarUrl: string | null; handle: string | null; score: number; metres: number; coins: number; elementals: number; combo: number; words: number; device: GameDevice | null; isMe?: boolean }
/** Quem aparece nos rankings dos jogos: a escolha feita no jogo ou, sem ela, a dos rankings do Elementário (`c`). */
export const isVisible = (user: string, config = 'c'): string => `COALESCE((SELECT v.show_in_ranking FROM gamification.tb_game_player v WHERE v.fk_id_user = ${user}), ${config}.ranking_enabled, TRUE)`;
/** Quantas pessoas aparecem de cada lado de quem está vendo. */
const AROUND = 3;
/** A semana de agora, de segunda a domingo, em Brasília. */
export const THIS_WEEK = `finished_at >= DATE_TRUNC('week', NOW() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo'`;
/**
 * Melhor partida de cada pessoa. Quem escolheu não aparecer fica de fora. `where` começa em $4. Com `me`, vão os primeiros lugares e
 * também a vizinhança da pessoa, onde quer que ela esteja. O que foi zerado não entra em nenhum ranking.
 */
export async function bestRuns(code: string, where: string, values: unknown[], limit: number, me: string | null = null): Promise<Rank[]> {
  const { rows } = await pool.query<Rank>(
    `WITH ranking AS (SELECT (ROW_NUMBER() OVER (ORDER BY best.score DESC, best.finished_at))::int AS position, COALESCE(c.display_name, p.name) AS name, COALESCE(c.avatar_url, p.avatar_url) AS "avatarUrl",
            CASE WHEN c.is_public THEN c.handle END AS handle, best.score, best.metres, COALESCE(best.coins, 0)::int AS coins, (SELECT COALESCE(SUM(k), 0)::int FROM UNNEST(best.captured) k) AS elementals, best.combo, best.words, best.device, best.fk_id_user = $3::uuid AS "isMe"
     FROM (SELECT DISTINCT ON (fk_id_user) fk_id_user, score, metres, coins, captured, combo, words, device, finished_at FROM gamification.tb_game_run
           WHERE fk_game = $1 AND status = 'approved' AND score > 0 AND is_ranked AND ${afterReset('tb_game_run')} AND ${where}
           ORDER BY fk_id_user, score DESC, finished_at) best
     JOIN iam.vw_user_profile p ON p.id_user = best.fk_id_user AND p.status = 'active'
     LEFT JOIN gamification.tb_elemental_user_config c ON c.fk_id_user = best.fk_id_user
     WHERE ${isVisible('best.fk_id_user')})
     SELECT * FROM ranking WHERE position <= $2 OR ABS(position - (SELECT position FROM ranking WHERE "isMe")) <= ${AROUND} ORDER BY position`, [code, limit, me, ...values]);
  return me ? rows : rows.map(({ isMe: _isMe, ...row }) => row);
}

/** O placar que a pessoa fez, e que ela vê nas próprias partidas. `score` é o que conta, e só é menor para quem está com pontos reduzidos. */
export const ownScore = (run: string) => `COALESCE(${run}.full_score, ${run}.score)`;
/** O site tem um placar como o de um grupo, e este é o nome dele no lugar do bot e da conversa. */
export const SITE = 'site';
/** De qual placar é a partida: o da conversa em que foi aberta (`launch`, num LEFT JOIN) ou o do site. */
export const BOARD_BOT = (launch: string) => `COALESCE(${launch}.fk_id_bot, '${SITE}')`;
export const BOARD_CHAT = (launch: string) => `COALESCE(${launch}.chat_instance, '${SITE}')`;
/** Por quantos dias o placar zerado de um grupo fica guardado. */
export const GROUP_HISTORY_DAYS = 30;
/** O período em que as partidas contam no placar atual da conversa: tudo, para a que nunca foi zerada. `reset` pode ser um LEFT JOIN. */
export const countedNow = (reset: string) => `COALESCE(${reset}.counted, TSTZMULTIRANGE(TSTZRANGE(${reset}.reset_at, NULL, '()')))`;
/** A partida conta no placar atual da conversa em que foi aberta: terminou depois de ele ser zerado, ou é de um placar restaurado. */
export const afterReset = (run: string) => `NOT EXISTS (SELECT 1 FROM gamification.tb_game_chat_reset z LEFT JOIN gamification.tb_game_launch zl ON zl.id_launch = ${run}.fk_launch
  WHERE z.fk_game = ${run}.fk_game AND z.fk_id_bot = ${BOARD_BOT('zl')} AND z.chat_instance = ${BOARD_CHAT('zl')} AND NOT ${run}.finished_at <@ ${countedNow('z')})`;
/** Todas as partidas da mesma conversa da abertura `$n`: o mesmo bot e a mesma `chat_instance`. */
export const inSameChat = (column: string, launch: string) => `COALESCE(${column} IN (SELECT o.id_launch FROM gamification.tb_game_launch o JOIN gamification.tb_game_launch l ON l.fk_id_bot = o.fk_id_bot AND l.chat_instance = o.chat_instance WHERE l.id_launch = ${launch}), FALSE)`;
const sameChat = (launch: string) => inSameChat('fk_launch', launch);
export async function bestInChat(userId: string, code: string, launchId: string, isEasy: boolean): Promise<number> {
  return (await pool.query(`SELECT COALESCE(MAX(${ownScore('tb_game_run')}), 0)::int AS best FROM gamification.tb_game_run WHERE fk_id_user = $1 AND fk_game = $2 AND status = 'approved' AND is_easy = $4 AND ${sameChat('$3')} AND ${afterReset('tb_game_run')}`, [userId, code, launchId, isEasy])).rows[0].best;
}

/** Guarda as regras uma vez só e devolve a chave delas. */
export async function keepRules(client: PoolClient, rules: GameRules): Promise<string> {
  const text = JSON.stringify(rules);
  const hash = createHash('sha256').update(text).digest('hex');
  await client.query('INSERT INTO gamification.tb_game_rules (hash, rules) VALUES ($1, $2) ON CONFLICT DO NOTHING', [hash, text]);
  return hash;
}

/** Trava os pontos da pessoa até o fim da transação. */
export async function lockGamePlayer(client: PoolClient, userId: string): Promise<{ points: number; isBlocked: boolean; /** As partidas valem só uma parte (`rewards.reducedRate`), sem a pessoa saber. */ isReduced: boolean }> {
  await client.query('INSERT INTO gamification.tb_game_player (fk_id_user) VALUES ($1) ON CONFLICT DO NOTHING', [userId]);
  return (await client.query('SELECT points, is_blocked AS "isBlocked", is_reduced AS "isReduced" FROM gamification.tb_game_player WHERE fk_id_user = $1 FOR UPDATE', [userId])).rows[0];
}

/** Pontos já ganhos ou em análise no dia de `at`. O que a pessoa apagou continua contando, para o limite não recomeçar. */
export async function pointsOfDay(client: Queryable, userId: string, at: Date): Promise<number> {
  return (await client.query(
    `SELECT COALESCE(SUM(points), 0)::int AS total FROM gamification.tb_game_run
     WHERE fk_id_user = $1 AND status IN ('approved', 'review', 'erased') AND ${DAY('finished_at')} = ${DAY('$2::timestamptz')}`, [userId, at])).rows[0].total;
}

/** Leva os pontos e as partidas de uma conta para a que fica com ela, dentro da transação de quem chama. Um bloqueio e os pontos reduzidos acompanham a pessoa. */
export async function mergeGames(client: PoolClient, from: string, into: string): Promise<void> {
  await client.query(`UPDATE gamification.tb_game_run SET status = 'abandoned' WHERE fk_id_user = $1 AND status = 'playing'`, [from]);
  await client.query('UPDATE gamification.tb_game_launch SET fk_id_user = $2 WHERE fk_id_user = $1', [from, into]);
  await client.query('UPDATE gamification.tb_game_run SET fk_id_user = $2 WHERE fk_id_user = $1', [from, into]);
  await client.query('UPDATE gamification.tb_game_purchase SET fk_id_user = $2 WHERE fk_id_user = $1', [from, into]);
  await client.query('UPDATE gamification.tb_game_prize SET fk_id_user = $2 WHERE fk_id_user = $1', [from, into]);
  await client.query('INSERT INTO gamification.tb_game_invasion (fk_id_run, fk_id_rival, has_passed, created_at) SELECT fk_id_run, $2, has_passed, created_at FROM gamification.tb_game_invasion WHERE fk_id_rival = $1 ON CONFLICT DO NOTHING', [from, into]);
  await client.query('DELETE FROM gamification.tb_game_invasion WHERE fk_id_rival = $1', [from]);
  await client.query(
    `INSERT INTO gamification.tb_game_player AS p (fk_id_user, points, is_blocked, blocked_at, is_reduced, reduced_at, show_in_ranking)
     SELECT $2, points, is_blocked, blocked_at, is_reduced, reduced_at, show_in_ranking FROM gamification.tb_game_player WHERE fk_id_user = $1
     ON CONFLICT (fk_id_user) DO UPDATE SET points = p.points + EXCLUDED.points, is_blocked = p.is_blocked OR EXCLUDED.is_blocked, blocked_at = COALESCE(p.blocked_at, EXCLUDED.blocked_at),
       is_reduced = p.is_reduced OR EXCLUDED.is_reduced, reduced_at = COALESCE(p.reduced_at, EXCLUDED.reduced_at),
       show_in_ranking = COALESCE(p.show_in_ranking, EXCLUDED.show_in_ranking)`, [from, into]);
  // O personagem que as duas contas têm é um só: o que a segunda pagou por ele volta em pontos.
  await client.query(
    `WITH moved AS (INSERT INTO gamification.tb_game_character (fk_game, fk_id_user, character_key, price, created_at)
       SELECT fk_game, $2, character_key, price, created_at FROM gamification.tb_game_character WHERE fk_id_user = $1 ON CONFLICT DO NOTHING RETURNING fk_game, character_key)
     UPDATE gamification.tb_game_player SET points = points + (SELECT COALESCE(SUM(c.price), 0)::int FROM gamification.tb_game_character c
       WHERE c.fk_id_user = $1 AND NOT EXISTS (SELECT 1 FROM moved m WHERE m.fk_game = c.fk_game AND m.character_key = c.character_key)) WHERE fk_id_user = $2`, [from, into]);
  await client.query('DELETE FROM gamification.tb_game_character WHERE fk_id_user = $1', [from]);
  await client.query(
    `WITH moved AS (INSERT INTO gamification.tb_game_track (fk_game, fk_id_user, track_key, price, created_at)
       SELECT fk_game, $2, track_key, price, created_at FROM gamification.tb_game_track WHERE fk_id_user = $1 ON CONFLICT DO NOTHING RETURNING fk_game, track_key)
     UPDATE gamification.tb_game_player SET points = points + (SELECT COALESCE(SUM(c.price), 0)::int FROM gamification.tb_game_track c
       WHERE c.fk_id_user = $1 AND NOT EXISTS (SELECT 1 FROM moved m WHERE m.fk_game = c.fk_game AND m.track_key = c.track_key)) WHERE fk_id_user = $2`, [from, into]);
  await client.query('DELETE FROM gamification.tb_game_track WHERE fk_id_user = $1', [from]);
  await client.query(
    `WITH moved AS (INSERT INTO gamification.tb_game_glider (fk_game, fk_id_user, glider_key, price, created_at)
       SELECT fk_game, $2, glider_key, price, created_at FROM gamification.tb_game_glider WHERE fk_id_user = $1 ON CONFLICT DO NOTHING RETURNING fk_game, glider_key)
     UPDATE gamification.tb_game_player SET points = points + (SELECT COALESCE(SUM(c.price), 0)::int FROM gamification.tb_game_glider c
       WHERE c.fk_id_user = $1 AND NOT EXISTS (SELECT 1 FROM moved m WHERE m.fk_game = c.fk_game AND m.glider_key = c.glider_key)) WHERE fk_id_user = $2`, [from, into]);
  await client.query('DELETE FROM gamification.tb_game_glider WHERE fk_id_user = $1', [from]);
  await client.query(
    `INSERT INTO gamification.tb_game_season_points AS s (fk_id_season, fk_id_user, points) SELECT fk_id_season, $2, points FROM gamification.tb_game_season_points WHERE fk_id_user = $1
     ON CONFLICT (fk_id_season, fk_id_user) DO UPDATE SET points = s.points + EXCLUDED.points`, [from, into]);
  await client.query('DELETE FROM gamification.tb_game_season_points WHERE fk_id_user = $1', [from]);
  await client.query('INSERT INTO gamification.tb_game_easy_player (fk_game, fk_id_user, fk_id_author, created_at) SELECT fk_game, $2, fk_id_author, created_at FROM gamification.tb_game_easy_player WHERE fk_id_user = $1 ON CONFLICT DO NOTHING', [from, into]);
  await client.query('DELETE FROM gamification.tb_game_easy_player WHERE fk_id_user = $1', [from]);
  await client.query('DELETE FROM gamification.tb_game_player WHERE fk_id_user = $1', [from]);
}

/** Apaga os jogos de uma pessoa. As partidas do último dia ficam vazias por dois dias, só para os limites não recomeçarem; o bloqueio e os pontos reduzidos também ficam. */
export async function eraseGames(client: PoolClient, userId: string): Promise<void> {
  await client.query(`DELETE FROM gamification.tb_game_run WHERE fk_id_user = $1 AND (finished_at IS NULL OR finished_at < NOW() - INTERVAL '1 day')`, [userId]);
  await client.query(
    `UPDATE gamification.tb_game_run SET points = CASE WHEN status = 'rejected' THEN 0 ELSE points END, status = 'erased', inputs = NULL, checkpoints = '[]', reasons = '[]', note = NULL,
       score_next_at = NULL, score = NULL, full_score = NULL, leads = NULL, reading = NULL, claimed_score = NULL, metres = NULL, coins = NULL, captured = NULL, haul = 0, style = 0, combo = 1, letters = 0, words = 0, secret = 0, secret_gates = NULL, secret_height = NULL, character_key = NULL, device = NULL, orientation = NULL WHERE fk_id_user = $1`, [userId]);
  await client.query('DELETE FROM gamification.tb_game_invasion i USING gamification.tb_game_run r WHERE r.id_run = i.fk_id_run AND (i.fk_id_rival = $1 OR r.fk_id_user = $1)', [userId]);
  // O que já foi entregue é do FortCards e fica; o que ainda esperava some com a partida.
  await client.query('UPDATE gamification.tb_game_prize SET taken_at = NOW() WHERE fk_id_user = $1 AND paid_at IS NULL AND taken_at IS NULL', [userId]);
  await client.query('DELETE FROM gamification.tb_game_season_points WHERE fk_id_user = $1', [userId]);
  await client.query('DELETE FROM gamification.tb_game_track WHERE fk_id_user = $1', [userId]);
  await client.query('DELETE FROM gamification.tb_game_glider WHERE fk_id_user = $1', [userId]);
  await client.query('DELETE FROM gamification.tb_game_easy_player WHERE fk_id_user = $1', [userId]);
  await client.query('DELETE FROM gamification.tb_game_character WHERE fk_id_user = $1', [userId]);
  await client.query('DELETE FROM gamification.tb_game_launch WHERE fk_id_user = $1', [userId]);
  await client.query(`DELETE FROM gamification.tb_game_purchase WHERE fk_id_user = $1 AND created_at < NOW() - INTERVAL '1 day'`, [userId]);
  await client.query('DELETE FROM gamification.tb_game_player WHERE fk_id_user = $1 AND NOT is_blocked AND NOT is_reduced', [userId]);
  await client.query('UPDATE gamification.tb_game_player SET points = 0, show_in_ranking = NULL WHERE fk_id_user = $1', [userId]);
}

/** Os toques ocupam espaço e só servem para conferir: saem depois de 30 dias. O que não terminou sai em dois. */
export async function cleanGames(): Promise<void> {
  await pool.query(`DELETE FROM gamification.tb_game_run WHERE status IN ('playing', 'abandoned', 'erased') AND started_at < NOW() - INTERVAL '2 days'`);
  await pool.query(`UPDATE gamification.tb_game_run SET inputs = NULL, leads = NULL WHERE inputs IS NOT NULL AND status IN ('approved', 'rejected') AND finished_at < NOW() - INTERVAL '30 days'`);
  // Um trecho sai quando nenhuma corrida que o recebeu precisa mais ser refeita.
  await pool.query(`DELETE FROM gamification.tb_game_ghost g WHERE created_at < NOW() - INTERVAL '15 days' AND NOT EXISTS (SELECT 1 FROM gamification.tb_game_run r WHERE r.inputs IS NOT NULL AND g.id_run = ANY(r.rivals))`);
  // As partidas do placar guardado continuam; só não dá mais para restaurá-lo.
  await pool.query(`DELETE FROM gamification.tb_game_chat_season WHERE ended_at < NOW() - INTERVAL '${GROUP_HISTORY_DAYS} days'`);
  await pool.query(`DELETE FROM gamification.tb_game_season WHERE created_at < NOW() - INTERVAL '${GROUP_HISTORY_DAYS} days'`);
  // Quem abriu e não terminou nenhuma partida. As outras aberturas dizem de qual conversa é cada placar.
  await pool.query(`DELETE FROM gamification.tb_game_launch l WHERE created_at < NOW() - INTERVAL '2 days' AND NOT EXISTS (SELECT 1 FROM gamification.tb_game_run r WHERE r.fk_launch = l.id_launch)`);
}
