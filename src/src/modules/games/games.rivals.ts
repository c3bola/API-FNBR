import { createHash } from 'crypto';
import { pool } from '../../infra/database/postgres.config';
import { Queryable } from '../../infra/database/transaction';
import { ENGINE_REVISION, GameRules, ghostOf, INVADED, METRE, Rival, TRACK_REVISION } from './engine';
import { inSameChat, isVisible } from './games.store';

/** Quantas pessoas vão com a corrida: uma por palavra completa. As corridas de treino completam a lista. */
const RIVALS = 4;
/** Um trecho que acaba antes não alcança quem completou a primeira palavra. */
const LEAST_END = 300 * METRE;
const LEAST = 100 * METRE;
/** Um minuto de corrida: o encontro é perto do fim (`rivalSeconds`), e mais do que isso só pesaria no envio. */
export const LONGEST = 60 * 60;

/** `isTraining`: a corrida é do sistema, e não de uma pessoa. O jogo diz isso. */
export interface SiteRival extends Rival { id: string; name: string; avatarUrl: string | null; character: string | null; isTraining: boolean }

/** O que faz duas corridas terem a mesma pista para a mesma semente. O que só muda pontos e tempos fica de fora. */
export function trackOf({ startSpeed, maxSpeed, secondsToMax, jumpHeight, gapSize, hazardRate, coinRate, elementalEvery, stageMetres, difficulty, speedGrowth, elementals, gearEvery, gearPower, gearSeconds, hazardSize, airHeight, dashSeconds, dashPower, dashWait, barRate, playerSize }: GameRules): string {
  const shape = [TRACK_REVISION, startSpeed, maxSpeed, secondsToMax, jumpHeight, gapSize, hazardRate, coinRate, elementalEvery, stageMetres, difficulty, speedGrowth, elementals.map(({ key, weight }) => [key, weight]), gearEvery, gearPower, gearSeconds, hazardSize, airHeight, dashSeconds, dashPower, dashWait, barRate, playerSize];
  return createHash('sha256').update(JSON.stringify(shape)).digest('hex');
}

/** Quem a pessoa pode invadir: gente da mesma conversa primeiro, depois qualquer um que apareça nos rankings, uma corrida por pessoa. No fim vêm as de treino. */
export async function pickRivals(userId: string, code: string, rules: GameRules, launchId?: string): Promise<SiteRival[]> {
  if (!rules.rivalSeconds || !rules.letterEvery) return [];
  const { rows } = await pool.query<SiteRival>(
    `WITH recent AS (SELECT DISTINCT ON (r.fk_id_user) g.id_run, r.fk_id_user, r.character_key, ${launchId ? inSameChat('r.fk_launch', '$4') : '$4::uuid IS NOT NULL'} AS is_near
       FROM gamification.tb_game_ghost g JOIN gamification.tb_game_run r ON r.id_run = g.id_run
       LEFT JOIN gamification.tb_elemental_user_config c ON c.fk_id_user = r.fk_id_user LEFT JOIN gamification.tb_game_player b ON b.fk_id_user = r.fk_id_user
       WHERE g.track = $1 AND g.fk_game = $2 AND g.created_at > NOW() - INTERVAL '14 days' AND r.status = 'approved' AND r.fk_id_user <> $3
         AND ${isVisible('r.fk_id_user')} AND NOT COALESCE(b.is_blocked, FALSE)
       ORDER BY r.fk_id_user, RANDOM()),
     chosen AS (SELECT * FROM recent ORDER BY is_near DESC, RANDOM() LIMIT ${RIVALS})
     SELECT g.id_run AS id, g.seed::float8 AS seed, g.path, g.is_dead AS "isDead", FALSE AS "isTraining", COALESCE(c.display_name, p.name) AS name, COALESCE(c.avatar_url, p.avatar_url) AS "avatarUrl", o.character_key AS character
     FROM chosen o JOIN gamification.tb_game_ghost g ON g.id_run = o.id_run JOIN iam.vw_user_profile p ON p.id_user = o.fk_id_user LEFT JOIN gamification.tb_elemental_user_config c ON c.fk_id_user = o.fk_id_user
     ORDER BY o.is_near DESC, RANDOM()`, [trackOf(rules), code, userId, launchId ?? null]);
  if (!rules.trainingRivals) return rows;
  const training = await pool.query<SiteRival>(
    `SELECT id_run AS id, seed::float8 AS seed, path, is_dead AS "isDead", TRUE AS "isTraining", 'Treino' AS name, NULL AS "avatarUrl", NULL AS character
     FROM gamification.tb_game_ghost WHERE track = $1 AND fk_game = $2 AND is_training ORDER BY RANDOM() LIMIT $3`, [trackOf(rules), code, rules.trainingRivals]);
  return [...rows, ...training.rows];
}

/** Os trechos na ordem em que foram com a corrida: a posição de cada um faz parte da partida. */
export async function rivalsOf(ids: string[], db: Queryable = pool): Promise<Rival[]> {
  if (!ids.length) return [];
  const { rows } = await db.query<Rival & { id: string }>('SELECT id_run AS id, seed::float8 AS seed, path, is_dead AS "isDead" FROM gamification.tb_game_ghost WHERE id_run = ANY($1::uuid[])', [ids]);
  return ids.map((id) => { const found = rows.find((row) => row.id === id); return { seed: found?.seed ?? 0, path: found?.path ?? [], isDead: found?.isDead ?? false }; });
}

/** Deixa a corrida aprovada disponível para os outros, quando ela foi longe o bastante. */
export async function keepGhost(runId: string): Promise<void> {
  const run = (await pool.query<{ game: string; seed: number; rules: GameRules; inputs: number[]; ticks: number; rivals: string[] }>(
    `SELECT r.fk_game AS game, r.seed::float8 AS seed, k.rules, r.inputs, r.ticks, r.rivals FROM gamification.tb_game_run r JOIN gamification.tb_game_rules k ON k.hash = r.fk_rules
     WHERE r.id_run = $1 AND r.status = 'approved' AND r.inputs IS NOT NULL AND r.engine_revision = $2 AND r.metres >= $3`, [runId, ENGINE_REVISION, LEAST_END / METRE])).rows[0];
  if (!run) return;
  const ghost = ghostOf(run.rules, run.seed, run.inputs, run.ticks, await rivalsOf(run.rivals), LEAST, LONGEST);
  if (!ghost || ghost.path[ghost.path.length - 2] < LEAST_END) return;
  await pool.query('INSERT INTO gamification.tb_game_ghost (id_run, fk_game, track, seed, path, is_dead) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING', [runId, run.game, trackOf(run.rules), ghost.seed, ghost.path, ghost.isDead]);
}

/** Quem foi invadido fica sabendo na próxima vez que abrir o jogo. */
export async function keepInvasions(db: Queryable, runId: string, userId: string, rivals: string[], invaded: number[]): Promise<void> {
  for (const [index, id] of rivals.entries()) {
    if (!invaded[index]) continue;
    await db.query(`INSERT INTO gamification.tb_game_invasion (fk_id_run, fk_id_rival, has_passed) SELECT $1, fk_id_user, $3 FROM gamification.tb_game_run WHERE id_run = $2 AND fk_id_user <> $4 ON CONFLICT DO NOTHING`,
      [runId, id, Boolean(invaded[index] & INVADED.passed), userId]);
  }
}

/** As invasões que a pessoa sofreu na semana. Quem não aparece nos rankings conta, mas sem nome. */
export async function invasionsOf(userId: string, code: string): Promise<{ total: number; passed: number; last: { name: string; avatarUrl: string | null; hasPassed: boolean } | null }> {
  const { rows } = await pool.query<{ name: string; avatarUrl: string | null; hasPassed: boolean; isShown: boolean }>(
    `SELECT COALESCE(c.display_name, p.name) AS name, COALESCE(c.avatar_url, p.avatar_url) AS "avatarUrl", i.has_passed AS "hasPassed", ${isVisible('r.fk_id_user')} AS "isShown"
     FROM gamification.tb_game_invasion i JOIN gamification.tb_game_run r ON r.id_run = i.fk_id_run AND r.status = 'approved' AND r.fk_game = $2
     JOIN iam.vw_user_profile p ON p.id_user = r.fk_id_user LEFT JOIN gamification.tb_elemental_user_config c ON c.fk_id_user = r.fk_id_user
     WHERE i.fk_id_rival = $1 AND i.created_at > NOW() - INTERVAL '7 days' ORDER BY i.created_at DESC`, [userId, code]);
  const last = rows.find(({ isShown }) => isShown);
  return { total: rows.length, passed: rows.filter(({ hasPassed }) => hasPassed).length, last: last ? { name: last.name, avatarUrl: last.avatarUrl, hasPassed: last.hasPassed } : null };
}
