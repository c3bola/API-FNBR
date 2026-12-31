const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

process.env.JWT_SECRET ??= 'games-test';
process.env.FNBR_API_TOKEN ??= 'games-test';
const { GameRun, PIECE_WIDTH, simulate } = require('../dist/modules/games/engine.js');
const { configProblem, DEFAULT_CONFIG, engineRules, normalizeConfig } = require('../dist/modules/games/games.config.js');
const { ASSET_SLOTS, assetProblem, assetUrls } = require('../dist/modules/games/games.assets.js');
const { CHECKPOINT_TICKS, review } = require('../dist/modules/games/games.review.js');
const { pointsFor } = require('../dist/modules/games/games.site.js');
const { playAs } = require('./games-player.cjs');

const rules = engineRules(DEFAULT_CONFIG);
const only = (kind, extra) => ({ ...rules, elementals: rules.elementals.map((item, index) => ({ ...item, weight: index === kind ? 1 : 0 })), ...extra });
const start = new Date('2026-01-01T12:00:00Z');
const at = (seconds) => new Date(start.getTime() + seconds * 1000);
const honest = playAs(rules, 12345, 2, 60 * 60 * 3);

/** Uma partida enviada como o site envia: acompanhamentos a cada dez segundos e o fim. */
function sent({ inputs, result }, { clock = result.ticks / 60 + 1, seed = 12345, ...changes } = {}, reviewAbove = 0) {
  const checkpoints = [];
  for (let tick = CHECKPOINT_TICKS; tick < result.ticks; tick += CHECKPOINT_TICKS) {
    checkpoints.push({ tick, count: inputs.filter((item) => item < tick).length, at: at(Math.min(clock, tick / 60 * (clock / (result.ticks / 60)) + 0.2)).toISOString() });
  }
  const evidence = { rules, seed, startedAt: start, checkpoints, received: inputs.slice(0, checkpoints.at(-1)?.count ?? 0), ...changes.evidence };
  const run = { ticks: result.ticks, score: result.score, inputs, pausedMs: 0, pauses: 0, ...changes.run };
  const { status, reasons, result: replayed } = review(evidence, run, reviewAbove, at(clock));
  return { status, reasons: reasons.map(({ reason }) => reason), score: replayed.score };
}

test('the engine of the site is the same file', { skip: !fs.existsSync('../../elementario/src/games/engine.ts') && 'o Elementário não está ao lado' }, () => {
  const read = (file) => fs.readFileSync(path.resolve(file), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(read('../../elementario/src/games/engine.ts'), read('src/modules/games/engine.ts'));
});

test('the same touches give the same run, and other touches do not', () => {
  assert.ok(honest.result.ticks > 1800, `partida curta demais: ${honest.result.ticks}`);
  assert.deepEqual(simulate(rules, 12345, honest.inputs, honest.result.ticks).result(), honest.result);
  // As regras voltam do banco com as chaves em outra ordem.
  const shuffled = JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(rules).reverse())));
  assert.deepEqual(simulate(shuffled, 12345, honest.inputs, honest.result.ticks).result(), honest.result);
  assert.notEqual(simulate(rules, 12346, honest.inputs, honest.result.ticks).score, honest.result.score);
  assert.ok(simulate(rules, 12345, [], honest.result.ticks).isDead);
});

test('the course can always be finished: a perfect player goes on for minutes', () => {
  for (const seed of [3, 7, 20]) assert.ok(playAs(rules, seed, 0, 60 * 120).result.ticks >= 60 * 60, `semente ${seed}`);
  const run = new GameRun({ ...rules, gapSize: 160 }, 5);
  for (const { width, pieces } of run.platforms) assert.equal(width, pieces.reduce((sum, piece) => sum + PIECE_WIDTH[piece], 0));
});

test('each elemental gives its power', () => {
  const meet = (kind) => { const run = new GameRun(rules, 9); run.elementals = [{ x: run.x + 10, y: run.y - 40, kind, isGone: false }]; run.hazards = []; run.step(); return run; };
  const [arrow, galaxy, pepper, doctor, banana, rock] = [0, 1, 2, 3, 4, 5].map(meet);
  assert.deepEqual([arrow, galaxy, pepper, banana, rock].map((run, index) => run.has([0, 1, 2, 4, 5][index])), [true, true, true, true, true]);
  assert.equal(doctor.shields, 1);
  assert.deepEqual([banana.multiplier, rock.multiplier], [2, 3]);
  // Setinha: três pulos em vez de dois.
  const jumps = (run) => { let count = 0; for (let index = 0; index < 5; index += 1) { run.events.length = 0; run.press(); run.release(); count += run.events.filter(({ type }) => /ump/.test(type)).length; run.step(); } return count; };
  assert.deepEqual([jumps(arrow), jumps(galaxy)], [3, 2]);
  const hit = (run) => { run.hazards = [{ x: run.x, y: run.y, width: 60, height: 40, isTall: false, biome: 0, isGone: false }]; run.step(); return run; };
  assert.deepEqual([hit(meet(2)).isDead, hit(meet(5)).isDead, hit(meet(1)).cause], [false, false, 'hazard']);
  const saved = hit(meet(3));
  assert.deepEqual([saved.isDead, saved.shields], [false, 0]);
  // O escudo também salva de uma queda, e a fenda segura quem cairia.
  const drop = (kind) => { const run = meet(kind); run.platforms = [{ ...run.platforms[0], x: run.x + 50000 }]; run.isGrounded = false; for (let index = 0; index < 90; index += 1) run.step(); return run; };
  assert.deepEqual([drop(3).isDead, drop(5).isDead, drop(1).cause], [false, false, 'fall']);
});

test('the rarest elementals show up less and count more', () => {
  const totals = [0, 0, 0, 0, 0, 0];
  for (let seed = 1; seed < 15; seed += 1) {
    const { run } = playAs({ ...rules, elementalEvery: 2 }, seed, 0, 1);
    for (let index = 0; index < 1500; index += 1) totals[run.pick()] += 1;
  }
  assert.deepEqual([...totals].sort((a, b) => b - a), totals);
  assert.deepEqual([...rules.elementals].sort((a, b) => a.points - b.points), rules.elementals);
  assert.equal(new GameRun(only(-1), 3).pick(), -1);
});

test('an honest run is approved', () => {
  assert.deepEqual(sent(honest), { status: 'approved', reasons: [], score: honest.result.score });
  // Cinco segundos de queda no celular e uma pausa de um minuto não são trapaça.
  assert.equal(sent(honest, { clock: honest.result.ticks / 60 + 66, run: { pausedMs: 60000, pauses: 1 } }).status, 'approved');
  assert.deepEqual(sent(honest, {}, 10).reasons, ['high']);
});

test('what could not have happened is rejected', () => {
  assert.deepEqual(sent(honest, { run: { score: honest.result.score + 5000 } }), { status: 'rejected', reasons: ['score'], score: honest.result.score });
  assert.deepEqual(sent(honest, { clock: honest.result.ticks / 60 / 2 }).reasons, ['speed']);
  assert.ok(sent(honest, { run: { ticks: honest.result.ticks + 6000 } }).reasons.includes('desync'));
  assert.ok(sent(honest, { run: { inputs: [...honest.inputs].reverse() } }).reasons.includes('desync'));
  assert.ok(sent(honest, { seed: 999 }).reasons.includes('score'));
  // Voltar no tempo: os toques do começo não são os que foram enviados na hora.
  const other = honest.inputs.map((tick, index) => (index === 3 ? tick + 1 : tick));
  const replay = simulate(rules, 12345, other, honest.result.ticks).result();
  assert.ok(sent({ inputs: other, result: replay }, { evidence: { received: honest.inputs.slice(0, 10), checkpoints: [{ tick: Math.min(600, replay.ticks), count: 10, at: at(10).toISOString() }] } }).reasons.includes('history'));
});

test('what looks odd waits for the team', () => {
  const robot = playAs(rules, 12345, 0, 60 * 180);
  assert.deepEqual([sent(robot).status, sent(robot).reasons], ['review', ['robotic']]);
  assert.deepEqual(sent(honest, { clock: honest.result.ticks / 60 * 2.5 }).reasons, ['slow']);
  assert.deepEqual(sent(honest, { run: { pauses: 200, pausedMs: 0 } }).reasons, ['pauses']);
  assert.deepEqual(sent(honest, { evidence: { checkpoints: [], received: [] } }).reasons, ['gaps']);
});

test('people with different skills are not taken for robots', () => {
  let checked = 0;
  for (let seed = 1; seed <= 40; seed += 1) {
    const run = playAs(rules, seed * 101, 2.5 + seed % 3, 60 * 300);
    assert.deepEqual(sent(run, { seed: seed * 101 }).reasons, [], `semente ${seed}`);
    checked += run.run.leads.length >= 40 ? 1 : 0;
  }
  assert.ok(checked >= 5, `poucas partidas longas: ${checked}`);
});

test('points respect the limits of the run and of the day', () => {
  const rewards = { scorePerPoint: 50, maxPointsPerRun: 150, maxPointsPerDay: 300, reviewAbove: 0 };
  assert.deepEqual([pointsFor(49, 0, rewards), pointsFor(1000, 0, rewards), pointsFor(90000, 0, rewards), pointsFor(90000, 280, rewards), pointsFor(90000, 400, rewards)], [0, 20, 150, 20, 0]);
});

test('settings saved before a new option keep working, and wrong ones are refused', () => {
  assert.deepEqual(normalizeConfig({}), DEFAULT_CONFIG);
  const saved = normalizeConfig({ rules: { startSpeed: 400, maxSpeed: 'x', elementals: [{ key: 'banana', points: 5 }] }, shop: { items: [{ coin: 'star', price: 9 }] } });
  assert.deepEqual([saved.rules.startSpeed, saved.rules.maxSpeed, saved.rules.elementals[4].points, saved.shop.items[1].price], [400, 660, 5, 9]);
  assert.equal(configProblem(DEFAULT_CONFIG), null);
  assert.ok(configProblem({ ...DEFAULT_CONFIG, rules: { ...DEFAULT_CONFIG.rules, startSpeed: 700, maxSpeed: 300 } }));
  assert.ok(configProblem({ ...DEFAULT_CONFIG, characters: DEFAULT_CONFIG.characters.map((item) => ({ ...item, isEnabled: false })) }));
});

test('every file of the game exists, and only known ones can be replaced', () => {
  for (const { key, defaultUrl } of ASSET_SLOTS) if (defaultUrl) assert.ok(fs.existsSync(defaultUrl.replace('/uploads/games', 'public/games')), key);
  assert.equal(assetProblem({ 'elementals/seta': '/uploads/images/a.webp' }), null);
  assert.ok(assetProblem({ 'nada/disso': '/uploads/images/a.webp' }));
  assert.ok(assetProblem({ 'elementals/seta': 'javascript:alert(1)' }));
  assert.equal(assetUrls({ 'elementals/seta': '/uploads/x.webp' })['elementals/seta'], '/uploads/x.webp');
});
