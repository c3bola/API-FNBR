import { pool } from '../../infra/database/postgres.config';
import { ENGINE_REVISION, GameRules, SECRET, simulate } from './engine';
import { secretOf } from './games.config';
import { RUN, RUN_FROM } from './games.panel';
import { rivalsOf } from './games.rivals';
import { trackSecret } from './games.secret-progress';
import { findGame } from './games.store';

const BATCH = 10;
/** As corridas feitas antes desta medida, enquanto os toques delas ainda existem. Poucas de cada vez: refazer uma ocupa a API. */
export async function measureSecrets(): Promise<number> {
  const { rows } = await pool.query<{ id: string; rules: GameRules; seed: number; inputs: number[]; ticks: number; rivals: string[] }>(
    `SELECT r.id_run AS id, k.rules, r.seed, r.inputs, r.ticks, r.rivals FROM gamification.tb_game_run r JOIN gamification.tb_game_rules k ON k.hash = r.fk_rules
     WHERE r.secret_gates IS NULL AND r.inputs IS NOT NULL AND r.ticks IS NOT NULL AND r.engine_revision = ${ENGINE_REVISION} AND r.status IN ('approved', 'review') ORDER BY r.finished_at DESC LIMIT ${BATCH}`);
  for (const { id, rules, seed, inputs, ticks, rivals } of rows) {
    const progress = trackSecret();
    simulate(rules, seed, inputs, ticks, await rivalsOf(rivals, pool), progress.each);
    const { gates, height } = progress.read();
    await pool.query('UPDATE gamification.tb_game_run SET secret_gates = $2, secret_height = $3 WHERE id_run = $1', [id, gates, height]);
  }
  return rows.length;
}

/** As corridas medidas de quem ainda não tinha o personagem, com a subida ligada. */
const TRIES = `SELECT r.id_run, r.fk_id_user, r.finished_at, r.secret, r.secret_height, (k.rules->>'climbGates')::int AS needed, LEAST(r.secret_gates, (k.rules->>'climbGates')::int) AS gates, (k.rules->>'climbMetres')::int AS metres
  FROM gamification.tb_game_run r JOIN gamification.tb_game_rules k ON k.hash = r.fk_rules JOIN iam.vw_user_profile u ON u.id_user = r.fk_id_user AND u.status = 'active'
  WHERE r.fk_game = $1 AND r.status IN ('approved', 'review') AND r.secret_gates > 0 AND COALESCE((k.rules->>'climbGates')::int, 0) > 0 AND NOT COALESCE((k.rules->>'isSecretKnown')::boolean, FALSE)`;
/** Perto: faltou um portal, ou nenhum. */
const NEAR = `(t.secret > 0 OR t.gates >= GREATEST(t.needed - 1, 1))`;

/** Quem chegou perto do segredo, para a equipe saber se ele está fácil ou difícil demais. */
class GamesSecretStats {
  async get(code: string, view = 'people', page = 1, pageSize = 20) {
    const { config } = await findGame(code);
    const { climbGates = 0, climbMetres = 0 } = config.rules;
    const secret = secretOf(config);
    const [steps, totals, items] = await Promise.all([
      pool.query<{ gates: number; people: number }>(
        `WITH tries AS (${TRIES}), best AS (SELECT fk_id_user, MAX(gates) AS gates FROM tries GROUP BY 1)
         SELECT n AS gates, (SELECT COUNT(*)::int FROM best WHERE best.gates >= n) AS people FROM GENERATE_SERIES(1, $2::int) n ORDER BY n`, [code, climbGates]),
      pool.query(
        `WITH tries AS (${TRIES})
         SELECT COUNT(DISTINCT fk_id_user) FILTER (WHERE secret > 0)::int AS "climbed", COUNT(DISTINCT fk_id_user) FILTER (WHERE secret = ${SECRET.done})::int AS "found",
                (SELECT COUNT(*)::int FROM gamification.tb_game_run r WHERE r.fk_game = $1 AND r.status IN ('approved', 'review') AND r.secret_gates IS NOT NULL) AS "measuredRuns",
                (SELECT COUNT(*)::int FROM gamification.tb_game_run r WHERE r.fk_game = $1 AND r.status IN ('approved', 'review') AND r.secret_gates IS NULL AND r.inputs IS NOT NULL AND r.engine_revision = ${ENGINE_REVISION}) AS "pendingRuns"
         FROM tries`, [code]),
      pool.query(
        `WITH tries AS (${TRIES}), near AS (SELECT t.*, COUNT(*) OVER (PARTITION BY t.fk_id_user)::int AS attempts FROM tries t WHERE ${NEAR}),
              best AS (SELECT DISTINCT ON (fk_id_user) id_run FROM near ORDER BY fk_id_user, secret DESC, secret_height DESC NULLS LAST, gates DESC, finished_at),
              chosen AS (SELECT * FROM near WHERE $2 = 'runs' OR id_run IN (SELECT id_run FROM best)),
              paged AS (SELECT *, COUNT(*) OVER ()::int AS total, ROW_NUMBER() OVER (ORDER BY CASE WHEN $2 = 'runs' THEN finished_at END DESC, secret DESC, secret_height DESC NULLS LAST, gates DESC, finished_at) AS place FROM chosen)
         SELECT t.total, t.gates, t.needed AS "neededGates", t.secret_height AS height, t.metres AS "neededHeight", t.attempts, t.secret AS progress, ${RUN} ${RUN_FROM} JOIN paged t ON t.id_run = r.id_run
         ORDER BY t.place LIMIT $3 OFFSET $4`, [code, view, pageSize, (page - 1) * pageSize]),
    ]);
    return {
      isOn: climbGates > 0 && Boolean(secret?.isEnabled), character: secret?.name ?? null, gates: climbGates, metres: climbMetres, steps: steps.rows, ...totals.rows[0], total: items.rows[0]?.total ?? 0,
      items: items.rows.map(({ total: _total, gates, neededGates, height, neededHeight, attempts, progress, ...run }) => (
        { gates, neededGates, height, neededHeight, attempts, outcome: progress === SECRET.done ? 'found' : progress === SECRET.found ? 'climbed' : 'gates', run })),
    };
  }
}
export const gamesSecretStats = new GamesSecretStats();

const POLL_MS = 15_000;
let timer: NodeJS.Timeout | null = null;
let isRunning = false;
async function tick(): Promise<void> {
  if (isRunning) return;
  isRunning = true;
  try { await measureSecrets(); } catch (error) { console.warn('[Jogos] Corridas ainda não medidas:', error instanceof Error ? error.message : error); } finally { isRunning = false; }
}
export function startSecretStats(): void {
  if (timer) return;
  timer = setInterval(() => void tick(), POLL_MS);
  timer.unref();
}
export function stopSecretStats(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
