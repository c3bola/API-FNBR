// A subida do segredo: como se entra, o que ela vale e como acaba.
const assert = require('node:assert/strict');
const { test } = require('node:test');

process.env.JWT_SECRET ??= 'games-test';
process.env.FNBR_API_TOKEN ??= 'games-test';
const { CLIMB, GameRun, SECRET, simulate } = require('../dist/modules/games/engine.js');
const { configProblem, DEFAULT_CONFIG, engineRules, normalizeConfig, openItems } = require('../dist/modules/games/games.config.js');
const { trackOf } = require('../dist/modules/games/games.rivals.js');
const { seek } = require('./games-player.cjs');

const rules = engineRules(DEFAULT_CONFIG);
// A pista mais fácil: aqui interessa só o segredo.
const secretRules = { ...rules, stageMetres: 60, hazardRate: 0, barRate: 0, gapSize: 40, letterEvery: 0, gearEvery: 0, difficulty: 0, prizes: [0, 0, 0] };

test('three gates in a row, in the air and sliding, open the climb, and the race goes on where it stopped', () => {
  const found = seek(secretRules, 11, 4000);
  assert.deepEqual(['climb', 'meet', 'throw', 'secret', 'landing'].map((type) => found.events.indexOf(type) >= 0), [true, true, true, true, true]);
  assert.equal(found.events.slice(0, found.events.indexOf('climb')).filter((type) => type === 'stage').length, 3);
  assert.equal(found.events.filter((type) => type === 'climb').length, 1);
  assert.equal(found.result.secret, SECRET.done);
  // A API refaz a corrida e chega ao mesmo lugar.
  assert.deepEqual(simulate(secretRules, 11, found.inputs, found.run.tick, []).result(), found.result);
  // Passar correndo por um recomeça a conta: a subida só vem três portais depois dele.
  const late = seek(secretRules, 11, 4000, { skip: 1 });
  assert.equal(late.events.slice(0, late.events.indexOf('climb')).filter((type) => type === 'stage').length, 5);
  assert.equal(seek({ ...secretRules, climbGates: 0 }, 11, 4000).result.secret, SECRET.none);
});

test('the climb gives no score, spares nobody who stands still and never becomes impossible', () => {
  const climb = (extra, seed, isLost) => { const run = new GameRun({ ...rules, ...extra }, seed); const before = [run.score, run.metres, run.x]; run.startClimb(); return { ...climbed(run, isLost), before }; };
  const climbed = (run, isLost) => { while (!run.isDead && run.climb && !run.climb.top) { if (!isLost && run.tick % 6 === 0) { const hold = seek.dodge(run); if (hold !== run.isHolding) { if (hold) run.press(); else run.release(); } } run.step(); } return { run }; };
  for (const extra of [{}, { climbEvery: 0.4, climbFall: 9 }, { climbEvery: 0.4, climbFall: 2, climbSide: 4, hazardSize: 250, playerSize: 130 }]) {
    for (let seed = 1; seed <= 8; seed += 1) {
      const { run, before } = climb(extra, seed * 7919);
      assert.equal(run.climb?.top > 0, true, `semente ${seed * 7919}`);
      assert.deepEqual([run.score, run.metres, run.x], before);
      assert.ok(Math.abs(run.climb.x) <= CLIMB.range);
    }
  }
  const idle = climb({}, 7919, true).run;
  assert.deepEqual([idle.isDead, idle.cause, idle.result().secret], [true, 'hazard', SECRET.found]);
});

test('whoever already has the secret is always eliminated at the top, wherever they stand', () => {
  for (const x of [-CLIMB.range, -60, 0, 60, CLIMB.range]) {
    const run = new GameRun({ ...rules, isSecretKnown: true }, 5);
    run.startClimb();
    Object.assign(run.climb, { height: 200 * 50 - 1, drops: [] });
    while (!run.climb.top) run.step();
    run.climb.x = x;
    const seen = [];
    while (!run.isDead && run.tick < 2000) { run.step(); seen.push(...run.events.map(({ type }) => type)); run.events.length = 0; }
    assert.ok(run.isDead && seen.includes('trap') && !seen.includes('landing'), `x ${x}`);
  }
});

test('the climb does not change the track, and its settings are checked', () => {
  assert.equal(trackOf({ ...rules, climbGates: 5, climbMetres: 300 }), trackOf(rules));
  const change = (extra) => configProblem({ ...DEFAULT_CONFIG, rules: { ...DEFAULT_CONFIG.rules, ...extra } });
  assert.equal(change({}), null);
  for (const extra of [{ climbThrow: 90 }, { climbLeave: 105 }, { climbMetres: 185 }]) assert.match(change(extra), /subida do segredo/);
  const people = (unlock) => ({ ...DEFAULT_CONFIG, characters: DEFAULT_CONFIG.characters.map((item) => (item.key === 'demi' ? { ...item, unlock } : item)) });
  assert.match(configProblem(people('secret')), /Só um personagem/);
  assert.match(configProblem({ ...DEFAULT_CONFIG, tracks: [{ key: 'rock', name: 'Rock', isEnabled: true, unlock: 'secret', amount: 1 }], assets: { 'music/rock': '/uploads/a.mp3' } }), /Só um personagem/);
  // Nenhuma quantidade de pontos abre: só quem já o tem usa.
  assert.equal(openItems(DEFAULT_CONFIG.characters, 1e9, []).includes('embananado-sol'), false);
  assert.equal(openItems(DEFAULT_CONFIG.characters, 0, ['embananado-sol']).includes('embananado-sol'), true);
  // Um jogo salvo antes ganha o personagem, no fim da lista.
  assert.equal(normalizeConfig({ characters: [{ key: 'demi', name: 'Demi' }] }).characters.at(-1).unlock, 'secret');
});
