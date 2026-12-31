import { createHash } from 'crypto';
import { PoolClient } from 'pg';
import { pool } from '../../infra/database/postgres.config';
import { Queryable } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { GameRules } from './engine';
import { DEFAULT_COVER } from './games.assets';
import { GameConfig, normalizeConfig } from './games.config';

export interface Game { code: string; title: string; description: string; imageUrl: string; isEnabled: boolean; config: GameConfig }
export type RunStatus = 'playing' | 'approved' | 'review' | 'rejected' | 'abandoned' | 'erased';

const GAME = 'SELECT code, title, description, image_url AS "imageUrl", is_enabled AS "isEnabled", config FROM gamification.tb_game';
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

/** Endereço da página do jogo no Elementário. */
export const playUrl = (code: string): string => `${(process.env.ELEMENTARIO_SITE_URL?.trim() || 'https://elementario.fortcards.me').replace(/\/+$/, '')}/jogos/${code}`;

/** Guarda as regras uma vez só e devolve a chave delas. */
export async function keepRules(client: PoolClient, rules: GameRules): Promise<string> {
  const text = JSON.stringify(rules);
  const hash = createHash('sha256').update(text).digest('hex');
  await client.query('INSERT INTO gamification.tb_game_rules (hash, rules) VALUES ($1, $2) ON CONFLICT DO NOTHING', [hash, text]);
  return hash;
}

/** Trava os pontos da pessoa até o fim da transação. */
export async function lockGamePlayer(client: PoolClient, userId: string): Promise<{ points: number; isBlocked: boolean }> {
  await client.query('INSERT INTO gamification.tb_game_player (fk_id_user) VALUES ($1) ON CONFLICT DO NOTHING', [userId]);
  return (await client.query('SELECT points, is_blocked AS "isBlocked" FROM gamification.tb_game_player WHERE fk_id_user = $1 FOR UPDATE', [userId])).rows[0];
}

/** Pontos já ganhos ou em análise no dia de `at`. O que a pessoa apagou continua contando, para o limite não recomeçar. */
export async function pointsOfDay(client: Queryable, userId: string, at: Date): Promise<number> {
  return (await client.query(
    `SELECT COALESCE(SUM(points), 0)::int AS total FROM gamification.tb_game_run
     WHERE fk_id_user = $1 AND status IN ('approved', 'review', 'erased') AND ${DAY('finished_at')} = ${DAY('$2::timestamptz')}`, [userId, at])).rows[0].total;
}

/** Leva os pontos e as partidas de uma conta para a que fica com ela, dentro da transação de quem chama. Um bloqueio acompanha a pessoa. */
export async function mergeGames(client: PoolClient, from: string, into: string): Promise<void> {
  await client.query(`UPDATE gamification.tb_game_run SET status = 'abandoned' WHERE fk_id_user = $1 AND status = 'playing'`, [from]);
  await client.query('UPDATE gamification.tb_game_run SET fk_id_user = $2 WHERE fk_id_user = $1', [from, into]);
  await client.query('UPDATE gamification.tb_game_purchase SET fk_id_user = $2 WHERE fk_id_user = $1', [from, into]);
  await client.query(
    `INSERT INTO gamification.tb_game_player AS p (fk_id_user, points, is_blocked, blocked_at)
     SELECT $2, points, is_blocked, blocked_at FROM gamification.tb_game_player WHERE fk_id_user = $1
     ON CONFLICT (fk_id_user) DO UPDATE SET points = p.points + EXCLUDED.points, is_blocked = p.is_blocked OR EXCLUDED.is_blocked, blocked_at = COALESCE(p.blocked_at, EXCLUDED.blocked_at)`, [from, into]);
  await client.query('DELETE FROM gamification.tb_game_player WHERE fk_id_user = $1', [from]);
}

/** Apaga os jogos de uma pessoa. As partidas do último dia ficam vazias por dois dias, só para os limites não recomeçarem; o bloqueio também fica. */
export async function eraseGames(client: PoolClient, userId: string): Promise<void> {
  await client.query(`DELETE FROM gamification.tb_game_run WHERE fk_id_user = $1 AND (finished_at IS NULL OR finished_at < NOW() - INTERVAL '1 day')`, [userId]);
  await client.query(
    `UPDATE gamification.tb_game_run SET points = CASE WHEN status = 'rejected' THEN 0 ELSE points END, status = 'erased', inputs = NULL, checkpoints = '[]', reasons = '[]', note = NULL,
       score = NULL, claimed_score = NULL, metres = NULL, coins = NULL, captured = NULL WHERE fk_id_user = $1`, [userId]);
  await client.query(`DELETE FROM gamification.tb_game_purchase WHERE fk_id_user = $1 AND created_at < NOW() - INTERVAL '1 day'`, [userId]);
  await client.query('DELETE FROM gamification.tb_game_player WHERE fk_id_user = $1 AND NOT is_blocked', [userId]);
  await client.query('UPDATE gamification.tb_game_player SET points = 0 WHERE fk_id_user = $1', [userId]);
}

/** Os toques ocupam espaço e só servem para conferir: saem depois de 30 dias. O que não terminou sai em dois. */
export async function cleanGames(): Promise<void> {
  await pool.query(`DELETE FROM gamification.tb_game_run WHERE status IN ('playing', 'abandoned', 'erased') AND started_at < NOW() - INTERVAL '2 days'`);
  await pool.query(`UPDATE gamification.tb_game_run SET inputs = NULL WHERE inputs IS NOT NULL AND status IN ('approved', 'rejected') AND finished_at < NOW() - INTERVAL '30 days'`);
}
