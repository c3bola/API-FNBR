// Grava as demonstrações do guia do jogo (`elementario/src/games/demos.ts`): um jogador que olha adiante corre em várias pistas, e fica o
// trecho que melhor mostra cada assunto. Rode de novo sempre que o motor mudar: `cd src && npx tsc && node ../scripts/record-game-demos.cjs`.
const fs = require('node:fs');
const path = require('node:path');
const { apply, GameRun, ENGINE_REVISION, tickOf } = require('../src/dist/modules/games/engine.js');
const { DEFAULT_CONFIG, engineRules } = require('../src/dist/modules/games/games.config.js');
const { play } = require('../src/test/game-bot.cjs');

const base = engineRules(DEFAULT_CONFIG);
/** Sem elementais nem prêmios: a demonstração mostra um assunto por vez. */
const common = { ...base, climbGates: 0, letterEvery: 0, gearEvery: 0, barRate: 0, prizes: [0, 0, 0], hazardRate: 45, coinRate: 80, elementals: base.elementals.map((item) => ({ ...item, weight: 0 })) };
const WINDOW = 340;
const biome = (wanted, only, ticks, value, rules = {}) => ({ only, ticks, rules: { stageMetres: 60, ...rules }, value: (seen) => (seen.biome[wanted] > WINDOW * 0.75 ? value(seen) : 0) });
/** `value` diz o quanto um trecho serve, com o que aconteceu nele. Um assunto pode ter mais de uma, que se revezam. */
const DEMOS = [
  { key: 'jump', only: 'plain', rules: { stageMetres: 400 }, ticks: 1100, value: ({ jump, doubleJump, low }) => Math.min(jump, 4) + Math.min(doubleJump, 2) * 3 + Math.min(low, 2) * 2 },
  { key: 'stages', rules: { stageMetres: 60 }, ticks: 1100, value: ({ stage, at }) => (stage === 1 ? 20 - Math.abs(at.stage - 130) / 10 : 0) },
  { key: 'spring', only: 'spring', rules: { stageMetres: 400 }, ticks: 900, value: ({ spring, coin }) => Math.min(spring, 2) * 5 + Math.min(coin, 14) / 2 },
  { key: 'spring', ...biome(4, 'boostway', 2600, ({ boost }) => Math.min(boost, 2) * 5) },
  { key: 'ground', ...biome(1, 'crumble', 1300, ({ crumble }) => Math.min(crumble, 9)) },
  { key: 'ground', ...biome(2, 'movers', 1800, ({ moving }) => Math.min(moving, 5)) },
  { key: 'letters', rules: { stageMetres: 400, letterEvery: 6, difficulty: 40 }, ticks: 1900, value: ({ letter, word, landing, at }) => (word && landing && at.word > 40 && at.word < 95 ? 20 + Math.min(letter, 4) : 0) },
  { key: 'routes', only: 'routes', rules: { stageMetres: 400 }, ticks: 1100, value: ({ high, coin }) => Math.min(high, 120) / 10 + coin / 4 },
  { key: 'dangers', ...biome(0, 'mines', 900, ({ air, low }) => Math.min(air, 4) * 3 + Math.min(low, 1) * 4, { hazardRate: 60, stageMetres: 400 }) },
  { key: 'dangers', ...biome(4, 'drones', 2500, ({ drone }) => Math.min(drone, 5) * 3, { hazardRate: 60 }) },
  { key: 'dangers', ...biome(1, 'rollers', 1300, ({ roller }) => Math.min(roller, 5) * 3, { hazardRate: 60 }) },
  { key: 'slide', ...biome(4, 'bars', 2500, ({ bar, dash }) => Math.min(bar, 3) * 3 + Math.min(dash, 3) * 3, { hazardRate: 60 }) },
  { key: 'void', ...biome(3, 'stones', 2100, ({ land }) => Math.min(land, 8)) },
];

function watch(rules, seed, only, inputs, ticks) {
  const run = new GameRun(rules, seed, only);
  const log = [];
  let next = 0;
  while (run.tick < ticks && !run.isDead) {
    while (next < inputs.length && tickOf(inputs[next]) <= run.tick) { apply(run, inputs[next]); next += 1; }
    const ahead = run.hazards.filter(({ x, isGone }) => !isGone && x > run.x);
    run.step();
    const seen = run.events.map(({ type }) => type);
    run.events.length = 0;
    for (const hazard of ahead) if (hazard.x <= run.x) seen.push(hazard.kind);
    if (run.floor?.kind === 'moving' && run.isGrounded && !run.wasMoving) seen.push('moving');
    run.wasMoving = run.floor?.kind === 'moving';
    if (run.floor && run.floor.y < 400 && run.isGrounded) seen.push('high');
    log.push(seen);
    seen.biome = run.biomeAt(run.x);
  }
  return log;
}

const result = DEMOS.map(({ key, only, rules, ticks, value }) => {
  const own = { ...common, ...rules };
  let best = { value: -1 };
  for (let seed = 1; seed <= 5; seed += 1) {
    const { run, inputs } = play(new GameRun(own, seed, only), ticks, { error: 0, random: () => 0.5, budget: 12000, isTidy: true, flair: key === 'jump' ? 2 : 0 });
    const log = watch(own, seed, only, inputs, run.tick);
    for (let from = 60; from + WINDOW < log.length - 40; from += 20) {
      const seen = { jump: 0, doubleJump: 0, low: 0, tall: 0, air: 0, drone: 0, roller: 0, bar: 0, dash: 0, stage: 0, spring: 0, boost: 0, crumble: 0, moving: 0, high: 0, coin: 0, land: 0, letter: 0, word: 0, landing: 0, biome: [0, 0, 0, 0, 0], at: {} };
      for (let tick = from; tick < from + WINDOW; tick += 1) { seen.biome[log[tick].biome] += 1; for (const type of log[tick]) { seen[type] += 1; seen.at[type] ??= tick - from; } }
      const score = value(seen);
      if (score > best.value) best = { value: score, seen, seed, from, ticks: from + WINDOW, inputs: inputs.filter((input) => tickOf(input) < from + WINDOW) };
    }
  }
  if (best.value <= 0) throw new Error(`Nenhuma pista serviu para ${key}`);
  const { at: _at, biome: _biome, ...seen } = best.seen;
  console.log(key, best.value.toFixed(1), JSON.stringify(Object.fromEntries(Object.entries(seen).filter(([, count]) => count))));
  return { key, only, seed: best.seed, rules, from: best.from, ticks: best.ticks, inputs: best.inputs };
});

const lines = result.map((item) => `  ${JSON.stringify(item).replace(/"(\w+)":/g, '$1: ').replace(/"/g, "'").replace(/,(?=\S)/g, ', ').replace(/^\{/, '{ ').replace(/\}$/, ' }')},`);
fs.writeFileSync(path.join(__dirname, '../../elementario/src/games/demos.ts'), `import type { GameRules, SectionName } from './engine';

/**
 * Corridas gravadas para o guia, uma por assunto. Arquivo escrito por \`API-FNBR/scripts/record-game-demos.cjs\`: não edite à mão.
 * As regras são daqui, e não as do painel: uma mudança nos ajustes não estraga uma demonstração.
 */
export const DEMO_REVISION = ${ENGINE_REVISION};
export interface Demo { key: string; only?: SectionName; seed: number; rules: Partial<GameRules>; from: number; ticks: number; inputs: number[] }
export const DEMO_RULES: GameRules = ${JSON.stringify(common).replace(/"(\w+)":/g, '$1: ').replace(/"/g, "'").replace(/,(?=\S)/g, ', ')};
export const DEMOS: Demo[] = [
${lines.join('\n')}
];
`);
