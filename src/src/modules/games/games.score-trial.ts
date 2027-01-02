import { pool } from '../../infra/database/postgres.config';
import { GameRules, OLDEST_REPLAY, RunResult, simulate } from './engine';
import { engineRules, GameConfig, GameRewards } from './games.config';
import { rivalsOf } from './games.rivals';
import { pointsFor } from './games.site';
import { findGame } from './games.store';

/** O que só muda quanto se ganha. Com o resto igual, a pista é a mesma, e a corrida que a pessoa fez continua valendo. */
const SCORING = ['coinPoints', 'pointsPerMetre', 'stageBonus', 'closeCall', 'letterPoints', 'wordBonus', 'burnPoints', 'comboMax', 'comboSeconds', 'multiplierMax', 'overtakeBonus', 'invasionBonus', 'entryRate', 'entryMax', 'entryTotal',
  'distanceMax', 'bananaPower', 'rochaPower', 'comboStep', 'chainLetter', 'chainElemental', 'chainClose', 'stageBonusStep', 'stageBonusMax'] as const;
const RUNS = 150;
const EXAMPLES = 5;
/** Refazer uma corrida ocupa a API: a cada uma, os outros pedidos passam na frente. */
const breathe = () => new Promise<void>((resolve) => { setImmediate(resolve); });

interface KeptRun { name: string; rules: GameRules; seed: number; inputs: number[]; ticks: number; rivals: string[]; score: number }

/** As últimas corridas de verdade, com os valores que estão na tela e ainda não foram salvos. Não guarda nada. */
export async function tryScore(code: string, { rules, rewards }: Pick<GameConfig, 'rules'> & { rewards: GameRewards }) {
  const { config } = await findGame(code);
  const wanted = engineRules({ ...config, rules: { ...config.rules, ...rules } });
  const change = Object.fromEntries(SCORING.map((key) => [key, wanted[key]]));
  const { rows } = await pool.query<KeptRun>(
    `SELECT p.name, k.rules, r.seed::float8 AS seed, r.inputs, r.ticks, r.rivals, COALESCE(r.full_score, r.score) AS score FROM gamification.tb_game_run r JOIN gamification.tb_game_rules k ON k.hash = r.fk_rules
     JOIN iam.vw_user_profile p ON p.id_user = r.fk_id_user
     WHERE r.fk_game = $1 AND r.status = 'approved' AND NOT r.is_easy AND r.inputs IS NOT NULL AND r.engine_revision >= ${OLDEST_REPLAY} ORDER BY r.finished_at DESC LIMIT ${RUNS}`, [code]);
  const runs: { name: string; before: number; result: RunResult }[] = [];
  for (const run of rows) {
    const elementals = run.rules.elementals.map((item) => ({ ...item, points: wanted.elementals.find(({ key }) => key === item.key)?.points ?? item.points }));
    const result = simulate({ ...run.rules, ...change, elementals }, run.seed, run.inputs, run.ticks, await rivalsOf(run.rivals)).result();
    runs.push({ name: run.name, before: run.score, result });
    await breathe();
  }
  const pays = (score: number, values: GameRewards) => pointsFor(score, 0, { ...values, maxPointsPerDay: values.maxPointsPerRun });
  const sideOf = (scores: number[], values: GameRewards) => {
    const sorted = [...scores].sort((a, b) => a - b);
    const at = (share: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0;
    return { median: at(0.5), high: at(0.9), top: at(1), points: scores.reduce((sum, score) => sum + pays(score, values), 0) };
  };
  const total = runs.reduce((sum, { result }) => sum + result.score, 0);
  const share = (key: 'haul' | 'style') => total ? Math.round(runs.reduce((sum, { result }) => sum + result[key], 0) / total * 100) : 0;
  const [haul, style] = [share('haul'), share('style')];
  return {
    runs: runs.length, before: sideOf(runs.map(({ before }) => before), config.rewards), after: sideOf(runs.map(({ result }) => result.score), rewards),
    parts: { distance: total ? 100 - haul - style : 0, haul, style },
    examples: [...runs].sort((a, b) => b.result.score - a.result.score).slice(0, EXAMPLES).map(({ name, before, result }) => ({
      name, metres: result.metres, coins: result.coins, elementals: result.captured.reduce((sum, count) => sum + count, 0), before, after: result.score, points: pays(result.score, rewards) })),
  };
}
