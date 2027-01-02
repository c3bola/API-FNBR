const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

process.env.JWT_SECRET ??= 'games-test';
process.env.FNBR_API_TOKEN ??= 'games-test';
const { ARENA, GameRun, ghostOf, INVADED, PIECE_WIDTH, SECTIONS, simulate, tickOf } = require('../dist/modules/games/engine.js');
const { configProblem, DEFAULT_CONFIG, easyRules, engineRules, normalizeConfig, openItems } = require('../dist/modules/games/games.config.js');
const { assetProblem, assetUrls, sceneProblem, siteLayers, siteSprites, slotsOf } = require('../dist/modules/games/games.assets.js');
const { CHECKPOINT_TICKS, review } = require('../dist/modules/games/games.review.js');
const { pointsFor } = require('../dist/modules/games/games.site.js');
const { changedTexts, textsOf, withCoins } = require('../dist/modules/games/games.texts.js');
const { COINS } = require('../dist/modules/fortcards/fortcards.config.js');
const { trackOf } = require('../dist/modules/games/games.rivals.js');
const { play } = require('./game-bot.cjs');
const { playAs, robot } = require('./games-player.cjs');

const rules = engineRules(DEFAULT_CONFIG);
const only = (kind, extra) => ({ ...rules, elementals: rules.elementals.map((item, index) => ({ ...item, weight: index === kind ? 1 : 0 })), ...extra });
const start = new Date('2026-01-01T12:00:00Z');
const at = (seconds) => new Date(start.getTime() + seconds * 1000);
const honest = playAs(rules, 12345, 2, 60 * 60 * 3);

/** Uma partida enviada como o site envia: acompanhamentos a cada dez segundos e o fim. */
function sent({ inputs, result }, { clock = result.ticks / 60 + 1, stopped = 0, seed = 12345, ...changes } = {}, reviewAbove = 0) {
  const checkpoints = [];
  for (let tick = CHECKPOINT_TICKS; tick < result.ticks; tick += CHECKPOINT_TICKS) {
    checkpoints.push({ tick, count: inputs.filter((item) => tickOf(item) < tick).length, at: at(Math.min(clock, tick / 60 * ((clock - stopped) / (result.ticks / 60)) + 0.2 + (tick > result.ticks / 2 ? stopped : 0))).toISOString() });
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

test('every kind of section can be passed, one by one and all together', () => {
  const fast = { ...rules, startSpeed: rules.maxSpeed };
  for (const { name } of SECTIONS) for (const [index, set] of [rules, fast].entries()) {
    for (const seed of [3, 71]) assert.ok(!play(new GameRun(set, seed, name), 900).run.isDead, `${name}, semente ${seed}, ${index ? 'rápido' : 'devagar'}`);
  }
  for (const seed of [3, 7]) assert.ok(!play(new GameRun(rules, seed), 60 * 180).run.isDead, `semente ${seed}`);
  // No extremo do que o painel aceita também dá para passar.
  const hardest = { ...rules, difficulty: 300, hazardRate: 100, gapSize: 160, maxSpeed: 1000, secondsToMax: 10, jumpHeight: 110, stageMetres: 60, speedGrowth: 20 };
  assert.ok(!play(new GameRun(hardest, 5), 60 * 60).run.isDead);
});

test('the race changes from one stage to the next', () => {
  const { run } = play(new GameRun(rules, 7), 60 * 180);
  assert.ok(run.stage >= 7, `fase ${run.stage}`);
  const metre = 50;
  assert.deepEqual([0, 210, 410, 610, 810, 1010].map((metres) => run.biomeAt(metres * metre)), [0, 1, 2, 3, 4, 0]);
  // A velocidade segue subindo depois da máxima, com um respiro no começo de cada fase.
  assert.ok(run.speedAt(190 * metre) > run.speedAt(205 * metre + 1000));
  assert.ok(run.speedAt(5990 * metre) > rules.maxSpeed / 60 * 1.1);
  // No Vazio se cai mais devagar.
  assert.ok(run.gravityAt(700 * metre) < run.gravityAt(100 * metre));
});

test('prizes show up by their chance, at most one of each, and never in the first stage', () => {
  const found = (prizes, seed) => {
    const run = new GameRun({ ...rules, prizes }, seed);
    const seen = new Map();
    run.die = () => {};
    while (run.tick < 60 * 100) { if (run.y > 600) { run.y = 300; run.vy = 0; } run.step(); run.events.length = 0; for (const item of run.prizes) seen.set(item, item); }
    return [...seen.values()];
  };
  assert.equal(found([0, 0, 0], 4).length, 0);
  const all = found([100, 100, 100], 4);
  assert.deepEqual(all.map(({ kind }) => kind).sort(), [0, 1, 2]);
  assert.ok(all.every(({ x }) => x > 200 * 50));
  // As chances não mudam a pista: é o que deixa treinar com a mesma semente.
  const [without, sure] = [new GameRun({ ...rules, prizes: [0, 0, 0] }, 4), new GameRun({ ...rules, prizes: [100, 100, 100] }, 4)];
  for (let tick = 0; tick < 400; tick += 1) { without.step(); sure.step(); }
  assert.deepEqual(without.platforms, sure.platforms);
  const run = new GameRun(rules, 9);
  run.prizes = [{ x: run.x + 10, y: run.y - 40, kind: 1, isGone: false }];
  run.step();
  assert.deepEqual(run.result().prizes, [0, 1, 0]);
});

test('springs, pads and falling bridges do their part', () => {
  const on = (change) => { const run = new GameRun(rules, 9); run.hazards = []; change(run); run.step(); return run; };
  const spring = on((run) => run.props.push({ x: run.x + 5, y: run.y, kind: 'spring', biome: 0, isGone: false }));
  assert.ok(!spring.isGrounded && spring.vy < -15);
  spring.press(); spring.release();
  assert.ok(spring.vy < -5, 'o pulo do ar ainda vale depois do trampolim');
  const pad = on((run) => run.props.push({ x: run.x + 5, y: run.y, kind: 'pad', biome: 0, isGone: false }));
  const before = pad.x; pad.step();
  assert.ok(pad.x - before > pad.speedAt(before) * 1.3);
  const bridge = on((run) => { run.platforms[0].kind = 'crumble'; });
  const [home] = [bridge.platforms[0].y];
  for (let tick = 0; tick < 40; tick += 1) bridge.step();
  assert.ok(bridge.platforms[0].y > home + 20);
});

test('platforms are as long as their pieces', () => {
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
  const hit = (run) => { run.hazards = [{ x: run.x, y: run.y, width: 60, height: 40, kind: 'low', biome: 0, isGone: false, homeX: run.x, homeY: run.y, phase: 0 }]; run.step(); return run; };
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
  assert.equal(sent(honest, { clock: honest.result.ticks / 60 + 66, stopped: 65, run: { pausedMs: 60000, pauses: 1 } }).status, 'approved');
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

test('a robot with few jumps in each run is recognised by the recent runs together', () => {
  const runs = [11, 222, 3333, 44, 55, 66, 77, 88].map((seed) => ({ seed, ...robot(rules, seed, 60 * 100) }));
  const touches = runs.map(({ inputs, run }) => ({ leads: [...run.leads], inputs }));
  const [last, ...history] = touches;
  const { seed } = runs[0];
  assert.ok(last.leads.length < 40 && touches.reduce((sum, { leads }) => sum + leads.length, 0) >= 40);
  assert.deepEqual(sent(runs[0], { seed }).reasons, []);
  assert.deepEqual(sent(runs[0], { seed, evidence: { history } }).reasons, ['robotic']);
  // Quem varia não é marcado por jogar muito.
  const person = [11, 222, 3333].map((seed) => playAs(rules, seed, 6, 60 * 60)).map(({ run, inputs }) => ({ leads: [...run.leads], inputs }));
  assert.deepEqual(sent(honest, { evidence: { history: [...person, ...person, ...person] } }).reasons, []);
});

test('the easy mode lets a clumsy player go much further, and gives nothing by default', () => {
  const normal = engineRules(DEFAULT_CONFIG, ['coupon', 'star', 'card']);
  const easy = easyRules(normal, DEFAULT_CONFIG.easy);
  assert.deepEqual([easy.prizes, easy.climbGates, easy.startSpeed], [[0, 0, 0], 0, DEFAULT_CONFIG.easy.rules.startSpeed]);
  assert.deepEqual(easyRules(normal, { ...DEFAULT_CONFIG.easy, hasRewards: true }).prizes, normal.prizes);
  const seeds = Array.from({ length: 20 }, (_, index) => index * 97 + 5);
  const reach = (chosen) => seeds.map((seed) => robot(chosen, seed, 60 * 60).result.ticks).sort((a, b) => a - b)[10];
  assert.ok(reach(easy) > reach(normal) * 2, `${reach(easy)} ${reach(normal)}`);
});

test('what looks odd waits for the team', () => {
  const flat = { ...rules, hazardRate: 0, difficulty: 0, stageMetres: 1000 };
  const steady = sent(robot(flat, 12345, 60 * 120), { evidence: { rules: flat } });
  assert.deepEqual([steady.status, steady.reasons], ['review', ['robotic']]);
  assert.deepEqual(sent(honest, { clock: honest.result.ticks / 60 * 2.5 }).reasons, ['slow']);
  // Câmera lenta do começo ao fim, dizendo que foram pausas.
  assert.deepEqual(sent(honest, { clock: honest.result.ticks / 60 * 1.5, run: { pausedMs: honest.result.ticks / 60 * 500, pauses: 3 } }).reasons, ['slow']);
  assert.deepEqual(sent(honest, { run: { pauses: 200, pausedMs: 0 } }).reasons, ['pauses']);
  assert.deepEqual(sent(honest, { evidence: { checkpoints: [], received: [] } }).reasons, ['gaps']);
});

test('people with different skills are not taken for robots', () => {
  let checked = 0;
  for (let seed = 1; seed <= 10; seed += 1) {
    const run = playAs(rules, seed * 101, 2.5 + seed % 3, 60 * 240);
    assert.deepEqual(sent(run, { seed: seed * 101 }).reasons, [], `semente ${seed}`);
    checked += run.run.leads.length >= 40 ? 1 : 0;
  }
  assert.ok(checked >= 4, `poucas partidas longas: ${checked}`);
});

test('points respect the limits of the run and of the day', () => {
  const rewards = { scorePerPoint: 50, maxPointsPerRun: 150, maxPointsPerDay: 300, reviewAbove: 0 };
  assert.deepEqual([pointsFor(49, 0, rewards), pointsFor(1000, 0, rewards), pointsFor(90000, 0, rewards), pointsFor(90000, 280, rewards), pointsFor(90000, 400, rewards)], [0, 20, 150, 20, 0]);
  // Pontos reduzidos: os limites também encolhem, ou bastaria jogar mais.
  assert.deepEqual([pointsFor(1000, 0, rewards, 0.1), pointsFor(90000, 0, rewards, 0.1), pointsFor(90000, 20, rewards, 0.1), pointsFor(90000, 30, rewards, 0.1), pointsFor(90000, 0, rewards, 0)], [2, 15, 10, 0, 0]);
});

test('settings saved before a new option keep working, and wrong ones are refused', () => {
  assert.deepEqual(normalizeConfig({}), DEFAULT_CONFIG);
  const saved = normalizeConfig({ rules: { startSpeed: 400, maxSpeed: 'x', elementals: [{ key: 'banana', points: 5 }] }, shop: { items: [{ coin: 'star', price: 9 }] } });
  assert.deepEqual([saved.rules.startSpeed, saved.rules.maxSpeed, saved.rules.elementals[4].points, saved.shop.items[1].price], [400, 660, 5, 9]);
  assert.equal(configProblem(DEFAULT_CONFIG), null);
  assert.ok(configProblem({ ...DEFAULT_CONFIG, rules: { ...DEFAULT_CONFIG.rules, startSpeed: 700, maxSpeed: 300 } }));
  // Uma lista aumentada e reordenada no painel fica como está; o que veio com o jogo não some.
  const own = { key: 'gato', name: 'Gato', isEnabled: true, unlock: 'price', amount: 90, animation: 'spin', hint: '' };
  const people = normalizeConfig({ characters: [own, { key: 'demi', name: 'Demi 2' }] });
  assert.deepEqual(people.characters.map(({ key }) => key), ['gato', 'demi', 'jonesy', 'heroina', 'embananado', 'abraco', 'acorde', 'embananado-sol']);
  assert.deepEqual([people.characters[0], people.characters[1].name, people.characters[1].animation], [own, 'Demi 2', 'run']);
  assert.match(configProblem(people), /Gato/);
  assert.equal(configProblem({ ...people, assets: { 'players/gato': '/uploads/images/a.webp' } }), null);
  assert.ok(configProblem({ ...DEFAULT_CONFIG, characters: DEFAULT_CONFIG.characters.slice(1) }));
  const tracks = [{ key: 'rock', name: 'Rock', isEnabled: true, unlock: 'price', amount: 50 }];
  assert.match(configProblem({ ...DEFAULT_CONFIG, tracks }), /Rock/);
  assert.equal(configProblem({ ...DEFAULT_CONFIG, tracks, assets: { 'music/rock': '/uploads/audio/a.mp3' } }), null);
  assert.deepEqual(openItems([{ ...own }, { ...own, key: 'b', unlock: 'total' }, { ...own, key: 'c', unlock: 'free' }, { ...own, key: 'd', unlock: 'free', isEnabled: false }], 90, ['gato']), ['gato', 'b', 'c']);
  const { supporters } = normalizeConfig({ supporters: { hasScreen: false, items: [{ codeId: 4, character: 'demi' }, { codeId: 'x' }, { codeId: 4, message: 'a' }] } });
  assert.deepEqual(supporters, { inFooter: true, hasScreen: false, footerMode: 'rotate', rotateMinutes: 1, fixedCodeId: 0, items: [{ codeId: 4, isEnabled: true, character: '', animation: 'idle', message: 'a' }] });
  // Os prêmios só entram nas regras para quem ainda pode achar hoje.
  assert.deepEqual([engineRules(DEFAULT_CONFIG).prizes, engineRules(DEFAULT_CONFIG, ['star']).prizes], [[0, 0, 0], [0, 4, 0]]);
  assert.ok(configProblem({ ...DEFAULT_CONFIG, characters: DEFAULT_CONFIG.characters.map((item) => ({ ...item, isEnabled: false })) }));
});

test('every file of the game exists, and only known ones can be replaced', () => {
  for (const { key, defaultUrl } of slotsOf()) if (defaultUrl) assert.ok(fs.existsSync(defaultUrl.replace('/uploads/games', 'public/games')), key);
  assert.equal(assetProblem({ 'elementals/seta': '/uploads/images/a.webp' }), null);
  assert.ok(assetProblem({ 'players/gato': '/uploads/images/a.webp' }));
  assert.equal(assetProblem({ 'players/gato': '/uploads/images/a.webp' }, { ...DEFAULT_CONFIG, characters: [{ key: 'gato', name: 'Gato' }] }), null);
  assert.ok(assetProblem({ 'nada/disso': '/uploads/images/a.webp' }));
  assert.ok(assetProblem({ 'elementals/seta': 'javascript:alert(1)' }));
  assert.equal(assetUrls({ 'elementals/seta': '/uploads/x.webp' })['elementals/seta'], '/uploads/x.webp');
});

test('pieces are fixed or animated, and the background is made of layers', () => {
  const layer = { key: 'x-a', name: 'Montanhas', imageUrl: '/uploads/images/m.webp', isEnabled: true, speed: 20, drift: 0, rise: 0, sway: 0, height: 100, bottom: 0, gap: 0, opacity: 100 };
  // O fundo único de antes vira a primeira camada, no mesmo ritmo.
  const old = normalizeConfig({ assets: { 'scenes/gelo/background': '/uploads/images/f.webp', 'scenes/gelo/spring': '/uploads/images/s.webp' } });
  assert.deepEqual([old.scenes.gelo.length, old.scenes.gelo[0].imageUrl, old.scenes.gelo[0].speed, old.assets['scenes/gelo/background']], [1, '/uploads/images/f.webp', 25, undefined]);
  assert.deepEqual(normalizeConfig(old), old);
  // A que veio com o jogo é animada; uma trocada é fixa até alguém dizer o contrário.
  const sprites = siteSprites(old);
  assert.deepEqual([sprites['scenes/floresta/spring'].frames, sprites['scenes/gelo/spring'].frames], [6, 1]);
  assert.equal(siteSprites({ ...old, sprites: { 'scenes/gelo/spring': { frames: 4, fps: 8, size: 90 } } })['scenes/gelo/spring'].frames, 4);
  const scenes = { gelo: [layer, { ...layer, key: 'x-b', isEnabled: false }] };
  assert.equal(sceneProblem({ ...DEFAULT_CONFIG, scenes }), null);
  assert.deepEqual(siteLayers({ ...DEFAULT_CONFIG, scenes }).gelo.map(({ asset }) => asset), ['scenes/gelo/layer-x-a']);
  assert.ok(sceneProblem({ ...DEFAULT_CONFIG, scenes: { lua: [layer] } }));
  assert.ok(sceneProblem({ ...DEFAULT_CONFIG, scenes: { gelo: [layer, layer] } }));
  assert.ok(sceneProblem({ ...DEFAULT_CONFIG, scenes: { gelo: [{ ...layer, imageUrl: 'https://outro.site/a.png' }] } }));
  assert.ok(sceneProblem({ ...DEFAULT_CONFIG, sprites: { 'scenes/gelo/platform-m': { frames: 2, fps: 8, size: 100 } } }));
  // Só um paraquedas pode usar a imagem do catálogo do Fortnite.
  const gliders = { ...DEFAULT_CONFIG, gliders: [{ key: 'asa', name: 'Asa', isEnabled: true, unlock: 'free', amount: 1 }] };
  const art = 'https://fortnite-api.com/images/cosmetics/br/glider_id_001/icon.png';
  assert.equal(assetProblem({ 'gliders/asa': art }, gliders), null);
  assert.ok(assetProblem({ 'elementals/seta': art }, gliders));
  assert.ok(assetProblem({ 'gliders/asa': 'https://fortnite-api.com.outro.site/images/a.png' }, gliders));
  assert.match(configProblem(gliders), /Asa/);
});

test('the names of the coins come from FortCards', () => {
  const { plural } = COINS.vbuck;
  try {
    COINS.vbuck.plural = 'Moedinhas';
    assert.equal(withCoins('10 {{vbucks}}, {{ outra }}'), '10 Moedinhas, {{ outra }}');
    assert.ok(slotsOf().some(({ key, label }) => key === 'ui/vbuck' && label.startsWith('Moedinhas')));
  } finally { COINS.vbuck.plural = plural; }
  assert.ok(!Object.values(textsOf({})).some((text) => /v-?bucks/i.test(text)));
  assert.deepEqual(changedTexts({ 'menu.play': 'Jogar', 'menu.shop': 'Feira' }), { 'menu.shop': 'Feira' });
});

test('each picture has a size and each sound a volume, inside the limits of its kind', () => {
  const { sizeProblem } = require('../dist/modules/games/games.assets.js');
  const problem = (sizes) => sizeProblem({ ...DEFAULT_CONFIG, sizes });
  assert.equal(problem({ 'ui/coin': 150, 'players/jonesy': 30, 'audio/menu': 0, 'elementals/seta': 300 }), null);
  assert.match(problem({ 'ui/coin': 10 }), /tamanho/);
  assert.match(problem({ 'audio/menu': 250 }), /volume/);
  // O que envolve um texto, ou cobre a tela, não muda de tamanho; uma peça da pista tem o próprio.
  for (const key of ['ui/button-green', 'ui/panel', 'ui/menu-background', 'scenes/gelo/spring', 'nada']) assert.ok(problem({ [key]: 120 }), key);
  assert.deepEqual(normalizeConfig({ sizes: { 'ui/coin': 100, 'ui/star': 120, 'ui/card': 'x' } }).sizes, { 'ui/star': 120 });
});

test('the words of the profile are born off and a group saved before them is not changed', () => {
  const { moderationConfig } = require('../dist/modules/moderation/moderation-config.js');
  assert.deepEqual(moderationConfig({}).profileCheck, { status: false, firstName: true, lastName: true, bio: true, words: [], action: 'ban' });
  assert.deepEqual(moderationConfig({ profileCheck: { status: true, words: ['vendo'] } }, { profileCheck: { bio: false } }).profileCheck,
    { status: true, firstName: true, lastName: true, bio: false, words: ['vendo'], action: 'ban' });
});

test('only a capture animation has a position, and a centred one is not stored', () => {
  const { offsetProblem } = require('../dist/modules/games/games.assets.js');
  assert.equal(offsetProblem({ ...DEFAULT_CONFIG, offsets: { 'effects/seta': { x: 12, y: -30 } } }), null);
  for (const key of ['ui/coin', 'elementals/seta', 'effects/nada']) assert.ok(offsetProblem({ ...DEFAULT_CONFIG, offsets: { [key]: { x: 1, y: 0 } } }), key);
  assert.deepEqual(normalizeConfig({ offsets: { 'effects/seta': { x: 5 }, 'effects/banana': { x: 0, y: 0 }, 'effects/rocha': 'x' } }).offsets, { 'effects/seta': { x: 5, y: 0 } });
  assert.deepEqual(normalizeConfig({}).offsets, {});
});

test('letters stay out of holes and dangers, do not change the track, and get further apart after each word', () => {
  const build = (every) => { const run = new GameRun({ ...rules, letterEvery: every }, 77); while (run.edge < 60_000) run.section(); return run; };
  const [off, on] = [build(0), build(18)];
  assert.deepEqual([on.platforms, on.hazards, on.coins, on.elementals], [off.platforms, off.hazards, off.coins, off.elementals]);
  assert.equal(off.letters.length, 0);
  assert.ok(on.letters.length > 25);
  for (const { x, y } of on.letters) assert.ok(on.platforms.some((item) => x > item.x && x < item.x + item.width && y < item.home && item.home - y < rules.jumpHeight + 163 + 24));
  const lettersWith = (words) => { const run = new GameRun(rules, 77); run.words = words; while (run.edge < 60_000) run.section(); return run.letters.length; };
  const amounts = [0, 1, 2, 3].map(lettersWith);
  assert.ok(amounts.every((amount, index) => !index || amount < amounts[index - 1]), amounts.join());
  assert.equal(lettersWith(9), amounts[3], 'depois da quarta palavra, a distância não cresce mais');
});

/** Uma coisa só, parada à frente de quem corre em pé, a esta altura do chão. */
const meets = (own, list, up, item = {}, slide = false) => {
  const run = new GameRun({ ...rules, hazardRate: 0, ...own }, 5);
  for (const name of ['coins', 'letters', 'elementals', 'prizes', 'gears', 'hazards', 'props']) run[name] = [];
  const thing = { x: run.x + 60, y: run.y - up, isGone: false, ...item };
  run[list] = [thing];
  for (let tick = 0; tick < 24; tick += 1) { if (slide && tick === 1) run.slide(); run.step(); run[list] = [thing]; }
  return thing.isGone;
};

test('the whole drawn body catches things, from the feet to the top of the head, and the slide lowers it', () => {
  for (const [list, item] of [['coins'], ['letters'], ['elementals', { kind: 0 }], ['prizes', { kind: 0 }], ['gears', { kind: 0 }], ['gears', { kind: 1 }]]) {
    for (const up of [0, 50, 100, 130, 160]) assert.ok(meets({}, list, up, item), `${list} a ${up}`);
    assert.equal(meets({}, list, 210, item), false, `${list} acima da cabeça`);
    assert.equal(meets({}, list, 160, item, true), false, `${list} com a pessoa deslizando`);
  }
});

test('the size of the character changes what it reaches, and stays where the bars still work', () => {
  assert.equal(meets({ playerSize: 130 }, 'gears', 210, { kind: 0 }), true);
  assert.equal(meets({ playerSize: 75 }, 'gears', 160, { kind: 0 }), false);
  const body = (playerSize) => new GameRun({ ...rules, playerSize }, 5).bodySize;
  assert.deepEqual([body(undefined), body(10), body(900)], [1, 0.75, 1.3]);
  const bar = new GameRun(rules, 5).boxOf('bar');
  for (const size of [0.75, 1.3]) assert.ok(130 * size > bar.up && 70 * size < bar.up, 'em pé bate na barra, e deslizando passa');
});

test('what asks for a jump stays above the head', () => {
  for (const playerSize of [75, 100, 130]) {
    const run = new GameRun({ ...rules, playerSize, gearEvery: 30 }, 77);
    while (run.edge < 60_000) run.section();
    const fast = run.gears.filter(({ kind }) => !kind);
    assert.ok(fast.length > 5);
    for (const { x, y } of fast) { const under = run.platforms.find((item) => x > item.x && x < item.x + item.width); const up = under.home - y; assert.ok(up > 163 * playerSize / 100 + 24 && up < 163 * playerSize / 100 + 24 + rules.jumpHeight, `${playerSize}: ${up}`); }
  }
});

test('the proportions keep only what differs, inside the limits, and the site receives all of them', () => {
  const { LAYOUT_SLOTS, layoutOf, layoutProblem } = require('../dist/modules/games/games.layout.js');
  assert.deepEqual(normalizeConfig({ layout: { 'foot-bottom': 12, 'menu-play': 100, 'pad-size': 9000, antiga: 5 } }).layout, { 'foot-bottom': 12 });
  assert.deepEqual([layoutProblem({ 'foot-bottom': 12 }), DEFAULT_CONFIG.layout], [null, {}]);
  assert.match(layoutProblem({ 'menu-play': 900 }), /Botão de jogar/);
  assert.match(layoutProblem({ nada: 1 }), /não existe/);
  const all = layoutOf({ 'foot-bottom': 12 });
  assert.deepEqual([all['foot-bottom'], all['menu-play'], Object.keys(all).length], [12, 100, LAYOUT_SLOTS.length]);
  assert.equal(new Set(LAYOUT_SLOTS.map(({ key }) => key)).size, LAYOUT_SLOTS.length);
  for (const { key, default: usual, min, max } of LAYOUT_SLOTS) assert.ok(/^[a-z]+-[A-Za-z]+$/.test(key) && usual >= min && usual <= max, key);
});

/** Põe a palavra inteira na frente de quem corre. */
const spell = (run) => { run.letters = Array.from({ length: 9 }, () => ({ x: run.x + 5, y: run.y - 44, isGone: false })); };

test('without a rival the word gives a fixed score and the climb gives nothing', () => {
  const run = new GameRun(rules, 77);
  run.chain = 999;
  const before = run.result();
  spell(run);
  run.step();
  assert.deepEqual([run.words, run.letterCount, run.phase], [1, 9, 'rise']);
  const { score, metres } = run.result();
  assert.ok(score - before.score <= rules.wordBonus + 9 * rules.letterPoints * rules.multiplierMax + 5, `${score - before.score}`);
  const last = run.rideTicks;
  for (let tick = 0; tick < last; tick += 1) { run.press(); run.step(); assert.equal(run.isDead, false); }
  assert.deepEqual([run.phase, run.result().score, run.result().metres], [null, score, metres]);
  assert.equal(run.result().distance + run.result().haul + run.result().style, run.result().score);
});

test('the card goes up and down with the touch, inside its limits, and the way does not matter', () => {
  const fly = (touch) => { const run = new GameRun(rules, 77); spell(run); run.step(); const seen = []; while (run.phase === 'rise') { touch(run); run.step(); seen.push(run.ride.y); } return { run, seen }; };
  const [up, down] = [fly((run) => { if (run.phaseTick === 1) run.press(); }), fly(() => {})];
  assert.ok(Math.min(...up.seen) <= -150 && Math.max(...down.seen) >= 150);
  assert.ok([...up.seen, ...down.seen].every((y) => Math.abs(y) <= 150));
  assert.deepEqual(up.run.result(), down.run.result());
  assert.equal(new GameRun({ ...rules, rideSeconds: 2 }, 1).rideTicks, 120);
});

test('the slide passes under a bar, waits before the next one, and is part of the replay', () => {
  const under = (slides, extra = {}) => {
    const run = new GameRun({ ...rules, ...extra }, 9);
    run.hazards = [];
    run.danger(run.x + 120, run.platforms[0], 'bar');
    const from = run.x;
    while (!run.isDead && run.x < from + 400) { if (slides && run.x > from + 30 && run.dashWait === 0 && run.x < from + 120) run.slide(); run.step(); }
    return run;
  };
  assert.equal(under(false).cause, 'hazard');
  assert.equal(under(true).isDead, false);
  // Curto demais para a barra: ele continua abaixado até ela passar.
  assert.equal(under(true, { dashSeconds: 0.2 }).isDead, false);
  assert.equal(new GameRun({ ...rules, dashSeconds: 0 }, 9).slide(), false);
  const run = new GameRun(rules, 9);
  assert.deepEqual([run.slide(), run.slide()], [true, false]);
  // Pular levanta quem desliza.
  run.press();
  assert.equal(run.bodyHeight, 130);
  const inputs = [10, 14, -21, 60, 64];
  const replayed = simulate(rules, 9, inputs, 100);
  const played = new GameRun(rules, 9);
  while (played.tick < 100 && !played.isDead) { const at = played.tick; if (at === 10 || at === 60) played.press(); if (at === 14 || at === 64) played.release(); if (at === 20) played.slide(); played.step(); }
  assert.deepEqual(replayed.result(), played.result());
  assert.ok(played.x > simulate(rules, 9, inputs.filter((item) => item >= 0), 100).x);
  // Sem o deslize não há barras na pista; com ele, há.
  const bars = (extra) => { const track = new GameRun({ ...rules, stageMetres: 60, hazardRate: 100, ...extra }, 5); while (track.edge < 90_000) track.section(); return track.hazards.filter(({ kind }) => kind === 'bar').length; };
  assert.deepEqual([bars({ dashSeconds: 0 }), bars({ barRate: 0 }), bars({}) > 0], [0, 0, true]);
});

test('the obstacles grow up to what a jump passes, and nobody standing touches what is high', () => {
  const box = (kind, extra) => new GameRun({ ...rules, ...extra }, 1).boxOf(kind);
  assert.ok(box('low', { hazardSize: 150 }).height > box('low', { hazardSize: 100 }).height);
  for (const jumpHeight of [110, 150, 220]) assert.ok(box('tall', { hazardSize: 250, jumpHeight }).height < jumpHeight);
  assert.deepEqual([box('air', { airHeight: 200 }).up, box('air', { airHeight: 50 }).up > 130], [200, true]);
});

test('the multiplier has a ceiling, whatever the sequence', () => {
  const worth = (combo, power) => { const run = new GameRun(rules, 1); run.chain = combo; if (power) run.power = run.power.map(() => 600); return run.worth; };
  assert.ok(worth(1, false) < worth(30, false));
  assert.ok(worth(999, true) <= rules.multiplierMax);
});

const training = (async () => {
  const { train } = require('../dist/modules/games/games.training.js');
  const runs = [];
  for (const metres of [450, 700, 1000]) runs.push({ seed: metres * 31, ...await train(rules, metres * 31, metres) });
  return runs;
})();

test('the training rivals run on the real track, go as far as asked and fall', async () => {
  for (const [index, { path: seen, metres, isDead }] of (await training).entries()) {
    assert.ok(metres >= [450, 700, 1000][index] && metres < [450, 700, 1000][index] + 150, String(metres));
    assert.deepEqual([isDead, seen.length % 2, seen.every(Number.isInteger)], [true, 0, true]);
  }
});

test('an invasion puts both on a safe floor, counts down, and plays the same twice', async () => {
  const rivals = (await training).map(({ seed, path: seen, isDead }) => ({ seed, path: seen, isDead }));
  const quick = { ...rules, letterEvery: 12, rivalSeconds: 12 };
  const meet = (own) => {
    const run = new GameRun(own, 5, undefined, rivals);
    while (run.metres < 30 && !run.isDead) run.step();
    spell(run);
    return run;
  };
  const run = meet(rules);
  const [metres, seen, scores] = [run.result().metres, [], new Set()];
  while (run.phase !== null || !run.words) {
    if (run.phase === 'arena') { run.press(); run.release(); scores.add(run.result().metres); }
    run.step(); seen.push(...run.events.splice(0));
    assert.equal(run.isDead, false, 'ninguém cai antes do Já');
  }
  assert.deepEqual(seen.filter(({ type }) => type === 'count').map(({ left }) => left), [3, 2, 1]);
  for (const type of ['invasion', 'entry', 'go']) assert.equal(seen.filter((event) => event.type === type).length, 1, type);
  assert.deepEqual([[...scores].length, run.result().metres - metres <= 1], [1, true]);
  assert.ok(Math.abs(run.chase.x - run.x) <= ARENA.beside + 1, 'o invasor cai ao lado');
  const { points } = seen.find(({ type }) => type === 'entry');
  assert.ok(points > 0 && points <= rules.entryMax);
  // Os limites do bônus: por invasão, por corrida, e desligado.
  const entryOf = (changes) => { const other = meet({ ...rules, ...changes }); let found = null; while (other.phase !== null || !other.words) { other.step(); found ??= other.events.splice(0).find(({ type }) => type === 'entry') ?? null; } return found?.points ?? 0; };
  assert.equal(entryOf({ entryRate: 100, entryMax: 40 }), 40);
  assert.equal(entryOf({ entryRate: 100, entryMax: 900, entryTotal: 70 }), 70);
  assert.equal(entryOf({ entryRate: 0 }), 0);
  // Um salto maior do que o permitido não acontece.
  const near = meet({ ...rules, entryReach: 100 });
  while (near.phase === 'rise') near.step();
  assert.equal(near.chase, null);
  let [met, won] = [0, 0];
  for (let seed = 1; seed <= 6; seed += 1) {
    const { inputs, result } = playAs(quick, seed, 0, 60 * 60, rivals);
    assert.deepEqual(simulate(quick, seed, inputs, result.ticks, rivals).result(), result);
    if (!result.invaded.some(Boolean)) continue;
    met += 1;
    won += result.invaded.filter((how) => how & INVADED.won).length;
    // Sem o rival, a mesma lista de toques é outra partida: a API precisa guardar quem foi com ela.
    assert.notDeepEqual(simulate(quick, seed, inputs, result.ticks).result(), result);
  }
  assert.ok(met > 1 && won > 0, `${met} encontros, ${won} vitórias`);
  assert.equal(trackOf(rules), trackOf({ ...rules, coinPoints: 99, prizes: [1, 2, 3], invasionBonus: 0, entryMax: 1 }));
  for (const key of ['gapSize', 'gearEvery', 'gearPower']) assert.notEqual(trackOf(rules), trackOf({ ...rules, [key]: rules[key] + 1 }), key);
});

test('the speed items change who catches them for a while and nobody else', () => {
  const quiet = { ...rules, letterEvery: 0, hazardRate: 0, gearEvery: 0 };
  const after = (kind) => {
    const run = new GameRun(quiet, 3);
    run.gears = kind === null ? [] : [{ x: run.x + 20, y: run.y - 40, kind, isGone: false }];
    const seen = [];
    for (let tick = 0; tick < 60; tick += 1) { run.step(); seen.push(...run.events.splice(0).map(({ type }) => type)); }
    return { x: run.x, seen };
  };
  const [plain, fast, slow] = [after(null), after(0), after(1)];
  assert.ok(slow.x < plain.x && plain.x < fast.x, `${slow.x} ${plain.x} ${fast.x}`);
  assert.deepEqual([fast.seen.includes('fast'), slow.seen.includes('slow')], [true, true]);
});

test('the corrected engine of revision 4 only changes the score', () => {
  const old = require('../database/game-scores-r4/engine.cjs');
  const run = new old.GameRun({ ...rules, flightSeconds: 7, invasionSeconds: 12 }, 9);
  for (let tick = 0; tick < 200 && !run.isDead; tick += 1) run.step();
  const result = run.result();
  assert.deepEqual(old.simulate({ ...rules, flightSeconds: 7, invasionSeconds: 12 }, 9, [], result.ticks).result(), result);
  assert.ok(result.score > 0);
});

test('o aparelho vem da página e do navegador, e um computador não passa por celular', () => {
  const { deviceOf } = require('../dist/modules/games/games.device.js');
  const [windows, android, ipad] = ['Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Mozilla/5.0 (Linux; Android 15; Pixel) Mobile', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'];
  assert.deepEqual([deviceOf('mobile', windows), deviceOf('mobile', android), deviceOf('mobile', ipad), deviceOf('desktop', android)], ['desktop', 'mobile', 'mobile', 'desktop']);
  // Uma página de antes não manda nada: vale o navegador, e o que não dá para saber fica sem aparelho.
  assert.deepEqual([deviceOf(undefined, windows), deviceOf(undefined, android), deviceOf(undefined, ''), deviceOf(undefined)], ['desktop', 'mobile', null, null]);
});

test('o placar do caminho tem teto, o portal vale mais a cada um, e uma partida antiga vale o que valia', () => {
  const plain = { ...engineRules(DEFAULT_CONFIG), letterEvery: 0 };
  const { distanceMax, bananaPower, rochaPower, comboStep, chainLetter, chainElemental, chainClose, stageBonusStep, stageBonusMax, ...old } = plain;
  const powered = (rules) => { const run = new GameRun(rules, 7); run.power[4] = run.power[5] = 600; return run; };
  assert.deepEqual([powered(plain).distanceWorth, powered(old).distanceWorth, powered({ ...old, bananaPower: 1.5, rochaPower: 1 }).distanceWorth], [2, 6, 1.5]);
  const gates = (rules) => [1, 2, 6, 11, 50].map((count) => new GameRun(rules, 7).gateBonus(count));
  assert.deepEqual(gates({ ...old, stageBonus: 10, stageBonusStep: 2, stageBonusMax: 30 }), [10, 12, 20, 30, 30]);
  assert.deepEqual(gates(old), [10, 10, 10, 10, 10]);
  // Um máximo menor que o primeiro não diminui nada.
  assert.deepEqual(gates({ ...old, stageBonusStep: 5, stageBonusMax: 3 }), [10, 10, 10, 10, 10]);
  // Nenhum destes números muda a pista: a gravação dos rivais continua servindo.
  assert.equal(trackOf(plain), trackOf({ ...plain, distanceMax: 9, comboStep: 3, stageBonusStep: 50 }));
});
