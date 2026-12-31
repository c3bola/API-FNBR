// Jogos do Elementário: partida, conferência, loja, painel e o comando /games. Requer um banco local descartável criado por `npm run db:reset`:
// CORE_TEST_DATABASE=<nome igual a DB_NAME> node --test test/games.postgres.test.cjs
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { once } = require('node:events');
const jwt = require('jsonwebtoken');
const { after, before, test } = require('node:test');
const { playAs } = require('./games-player.cjs');

const enabled = Boolean(process.env.CORE_TEST_DATABASE) && process.env.CORE_TEST_DATABASE === process.env.DB_NAME
  && ['127.0.0.1', 'localhost'].includes(process.env.DB_HOST);
const options = { skip: !enabled && 'CORE_TEST_DATABASE não configurado' };

const GAME = '/elementario/me/games/infinito';
let server; let base; let pool; let admin;
const session = (userId) => jwt.sign({ sub: userId, role: 'Membro' }, 'games-test');

async function call(status, method, url, body, token = admin) {
  const response = await fetch(base + url, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
  const text = await response.text();
  assert.equal(response.status, status, `${method} ${url}: ${text.slice(0, 500)}`);
  return text ? JSON.parse(text) : undefined;
}
async function newPerson(name) {
  const id = 800000000 + crypto.randomInt(90_000_000);
  await call(200, 'POST', '/fortme/commands/start', bot({ telegramUserId: id, displayName: name, username: `j${id}` }), 'service-test');
  const userId = (await pool.query(`SELECT fk_id_user AS id FROM iam.tb_user_identity WHERE provider = 'telegram' AND provider_user_id = $1`, [String(id)])).rows[0].id;
  return { userId, token: session(userId), telegramUserId: id, displayName: name, username: `j${id}` };
}
let messageId = 1;
const bot = (user, extra) => ({ botId: 'fortme', correlationId: crypto.randomUUID(), telegramMessageId: ++messageId, telegramChatId: user.telegramUserId, chatType: 'private',
  telegramUserId: user.telegramUserId, displayName: user.displayName, username: user.username, ...extra });

/** Joga e envia como o site. `clock` adianta o começo da partida, para o teste não esperar. */
async function race(person, { error = 2, maxTicks = 60 * 90, clock, changes = {}, checkpoints = true } = {}) {
  const run = await call(201, 'POST', `${GAME}/runs`, { engineRevision: 1 }, person.token);
  const { inputs, result } = playAs(run.rules, run.seed, error, maxTicks);
  await pool.query(`UPDATE gamification.tb_game_run SET started_at = NOW() - $2 * INTERVAL '1 second' WHERE id_run = $1`, [run.id, clock ?? result.ticks / 60 + 2]);
  let from = 0;
  for (let tick = 600; checkpoints && tick < result.ticks; tick += 600) {
    const count = inputs.filter((item) => item < tick).length;
    await call(204, 'POST', `/elementario/me/game-runs/${run.id}/checkpoints`, { from, tick, inputs: inputs.slice(from, count) }, person.token);
    from = count;
  }
  const body = { ticks: result.ticks, score: result.score, inputs, pausedMs: 0, pauses: 0, ...changes };
  return { id: run.id, result, body, outcome: await call(200, 'POST', `/elementario/me/game-runs/${run.id}/finish`, body, person.token) };
}
const save = async (change) => { const game = await call(200, 'GET', '/games/infinito'); const { title, description, config } = structuredClone(game); const input = { title, description, imageUrl: null, isEnabled: true, config }; change?.(input); return call(200, 'PUT', '/games/infinito', input); };
const mine = (person) => call(200, 'GET', GAME, undefined, person.token);

before(async () => {
  if (!enabled) return;
  Object.assign(process.env, { NODE_ENV: 'development', JWT_SECRET: 'games-test', FNBR_API_TOKEN: 'service-test', OPENAPI_VALIDATE_RESPONSES: '1' });
  ({ pool } = require('../dist/infra/database/postgres.config.js'));
  await pool.query(`UPDATE bot_engine.tb_bot SET status = 'online', is_active = TRUE WHERE id_bot = 'fortme'`);
  await pool.query(`UPDATE gamification.tb_game SET is_enabled = FALSE, config = '{}'`);
  const app = require('../dist/apifnbr.js').default;
  await require('../dist/modules/replays/replays.bootstrap.js').registerReplayIngestion(app);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  admin = (await (await fetch(`${base}/auth/mock`, { method: 'POST' })).json()).token;
});
after(async () => { if (!enabled) return; await new Promise((resolve) => server.close(resolve)); await pool.end(); });

test('the game is born closed: only the team plays, and everybody can see it', options, async () => {
  const visitor = await call(200, 'GET', '/elementario/games/infinito', undefined, null);
  assert.deepEqual([visitor.isOpen, visitor.elementals.length, visitor.characters.length, 'reviewAbove' in visitor.rewards], [false, 6, 6, false]);
  assert.deepEqual((await call(200, 'GET', '/elementario/games', undefined, null)).map(({ code }) => code), ['infinito']);
  await call(404, 'GET', '/elementario/games/outro', undefined, null);
  await call(401, 'POST', `${GAME}/runs`, { engineRevision: 1 }, null);
  const ana = await newPerson('Ana');
  assert.equal((await mine(ana)).canPlay, false);
  await call(409, 'POST', `${GAME}/runs`, { engineRevision: 1 }, ana.token);
  await call(201, 'POST', `${GAME}/runs`, { engineRevision: 1 });
  await call(403, 'GET', '/games', undefined, ana.token);
  await save();
  await call(409, 'POST', `${GAME}/runs`, { engineRevision: 999 }, ana.token);
});

test('an honest run pays once, enters the ranking and buys coins', options, async () => {
  await save(({ config }) => { config.rewards = { scorePerPoint: 1, maxPointsPerRun: 200, maxPointsPerDay: 300, reviewAbove: 0 }; });
  const bia = await newPerson('Bia');
  await call(200, 'PATCH', '/elementario/me', { isPublic: true, handle: `bia_${bia.telegramUserId}`, rankingEnabled: true }, bia.token);
  const run = await race(bia);
  assert.deepEqual([run.outcome.status, run.outcome.score, run.outcome.metres], ['approved', run.result.score, run.result.metres]);
  assert.equal(run.outcome.points, Math.min(200, run.result.score));
  // A resposta se perdeu e o site mandou de novo.
  assert.deepEqual(await call(200, 'POST', `/elementario/me/game-runs/${run.id}/finish`, run.body, bia.token), run.outcome);
  const paid = await mine(bia);
  assert.deepEqual([paid.points, paid.todayPoints, paid.best, paid.runs.length, paid.captured], [run.outcome.points, run.outcome.points, run.result.score, 1, run.result.captured]);
  const rank = (await call(200, 'GET', '/elementario/games/infinito/ranking?period=week', undefined, null)).find(({ handle }) => handle === `bia_${bia.telegramUserId}`);
  assert.equal(rank.score, run.result.score);
  // O dia paga até 300.
  await race(bia); await race(bia);
  const full = await mine(bia);
  assert.ok(full.points <= 300);

  await pool.query('UPDATE gamification.tb_game_player SET points = 1000 WHERE fk_id_user = $1', [bia.userId]);
  const wallet = async () => (await pool.query('SELECT coupons, stars, vbucks FROM gamification.tb_fortcards_player WHERE fk_id_user = $1', [bia.userId])).rows[0];
  const bought = await call(200, 'POST', `${GAME}/purchases`, { coin: 'star' }, bia.token);
  assert.deepEqual([bought.points, bought.boughtToday], [550, [{ coin: 'star', times: 1 }]]);
  await call(409, 'POST', `${GAME}/purchases`, { coin: 'star' }, bia.token);
  await call(200, 'POST', `${GAME}/purchases`, { coin: 'vbuck' }, bia.token);
  const held = await wallet();
  assert.deepEqual([held.stars, held.vbucks >= 100], [1, true]);
  const { rows } = await pool.query(`SELECT coin, amount FROM gamification.tb_fortcards_statement WHERE fk_id_user = $1 AND origin = 'game' ORDER BY amount`, [bia.userId]);
  assert.deepEqual(rows, [{ coin: 'star', amount: 1 }, { coin: 'vbuck', amount: 100 }]);
  await pool.query('UPDATE gamification.tb_game_player SET points = 3 WHERE fk_id_user = $1', [bia.userId]);
  await call(409, 'POST', `${GAME}/purchases`, { coin: 'coupon' }, bia.token);
  // O extrato do FortCards mostra a troca.
  assert.ok(JSON.stringify(await call(200, 'GET', `/fortcards/players/${bia.userId}`)).includes('"game"'));
});

test('two exchanges at the same time never spend the same points', options, async () => {
  const caio = await newPerson('Caio');
  await mine(caio);
  await pool.query('INSERT INTO gamification.tb_game_player (fk_id_user, points) VALUES ($1, 200) ON CONFLICT (fk_id_user) DO UPDATE SET points = 200', [caio.userId]);
  const answers = await Promise.all([1, 2, 3].map(() => fetch(`${base}${GAME}/purchases`, { method: 'POST', headers: { authorization: `Bearer ${caio.token}`, 'content-type': 'application/json' }, body: '{"coin":"vbuck"}' }).then(({ status }) => status)));
  assert.deepEqual(answers.sort(), [200, 409, 409]);
  assert.equal((await mine(caio)).points, 80);
});

test('cheating pays nothing and shows in the panel', options, async () => {
  const davi = await newPerson('Davi');
  const inflated = await race(davi, { changes: { score: 999999 } });
  assert.deepEqual([inflated.outcome.status, inflated.outcome.score], ['rejected', inflated.result.score]);
  assert.equal((await race(davi, { clock: 3 })).outcome.status, 'rejected');
  const { points, runs } = await mine(davi);
  assert.deepEqual([points, runs.length], [0, 2]);
  const { items, total } = await call(200, 'GET', `/game-runs?status=rejected&search=${davi.username}`);
  assert.equal(total, 2);
  const listed = items.find(({ id }) => id === inflated.id);
  assert.deepEqual([listed.claimedScore, listed.score, listed.reasons.map(({ reason }) => reason)], [999999, inflated.result.score, ['score']]);
  assert.equal(items.find(({ id }) => id !== inflated.id).reasons[0].reason, 'speed');
  const replay = await call(200, 'GET', `/game-runs/${inflated.id}/replay`);
  assert.deepEqual([replay.inputs, replay.ticks], [inflated.body.inputs, inflated.result.ticks]);
  // A equipe viu a partida e entendeu que foi um erro; depois volta atrás.
  const approved = await call(200, 'POST', `/game-runs/${inflated.id}/decision`, { action: 'approve', note: 'Erro do navegador' });
  assert.deepEqual([approved.status, approved.note], ['approved', 'Erro do navegador']);
  assert.equal((await mine(davi)).points, approved.points);
  await call(409, 'POST', `/game-runs/${inflated.id}/decision`, { action: 'approve' });
  await call(200, 'POST', `/game-runs/${inflated.id}/decision`, { action: 'reject' });
  assert.equal((await mine(davi)).points, 0);
});

test('a robot waits for the team, and a blocked person does not play', options, async () => {
  const edu = await newPerson('Edu');
  let robot;
  for (let index = 0; index < 5 && robot?.outcome.status !== 'review'; index += 1) robot = await race(edu, { error: 0, maxTicks: 60 * 150 });
  assert.equal(robot.outcome.status, 'review');
  assert.equal((await call(200, 'GET', '/games')).find(({ code }) => code === 'infinito').inReview > 0, true);
  assert.ok((await mine(edu)).pendingPoints >= 0);
  assert.deepEqual(await call(200, 'PATCH', `/game-players/${edu.userId}`, { isBlocked: true }), { userId: edu.userId, isBlocked: true });
  assert.equal((await mine(edu)).canPlay, false);
  await call(409, 'POST', `${GAME}/runs`, { engineRevision: 1 }, edu.token);
  await call(409, 'POST', `${GAME}/purchases`, { coin: 'vbuck' }, edu.token);
  // O registro da auditoria é gravado depois da resposta.
  const isAudited = async () => (await pool.query(`SELECT 1 FROM audit.tb_event WHERE area = 'games'`)).rowCount > 0;
  for (let index = 0; index < 20 && !(await isAudited()); index += 1) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.ok(await isAudited());
});

test('checkpoints survive repeated answers, and nobody touches the run of another person', options, async () => {
  const [fabi, gui] = [await newPerson('Fabi'), await newPerson('Gui')];
  const { id } = await call(201, 'POST', `${GAME}/runs`, { engineRevision: 1 }, fabi.token);
  const path = `/elementario/me/game-runs/${id}`;
  await call(204, 'POST', `${path}/checkpoints`, { from: 0, tick: 600, inputs: [10, 20] }, fabi.token);
  await call(204, 'POST', `${path}/checkpoints`, { from: 0, tick: 1200, inputs: [10, 20, 700, 710] }, fabi.token);
  assert.deepEqual((await pool.query('SELECT inputs FROM gamification.tb_game_run WHERE id_run = $1', [id])).rows[0].inputs, [10, 20, 700, 710]);
  await call(409, 'POST', `${path}/checkpoints`, { from: 9, tick: 1800, inputs: [] }, fabi.token);
  await call(409, 'POST', `${path}/checkpoints`, { from: 4, tick: 1800, inputs: [] }, gui.token);
  await call(404, 'POST', `${path}/finish`, { ticks: 1, score: 0, inputs: [], pausedMs: 0, pauses: 0 }, gui.token);
  await call(400, 'POST', `${path}/finish`, { ticks: -1, score: 0, inputs: [], pausedMs: 0, pauses: 0 }, fabi.token);
  // Uma partida nova encerra a que estava aberta.
  await call(201, 'POST', `${GAME}/runs`, { engineRevision: 1 }, fabi.token);
  await call(409, 'POST', `${path}/finish`, { ticks: 1, score: 0, inputs: [], pausedMs: 0, pauses: 0 }, fabi.token);
});

test('the panel changes rules, files and shop, and refuses what would break the game', options, async () => {
  const saved = await save((input) => { input.title = 'Corrida dos elementais'; input.config.rules.startSpeed = 400; input.config.shop.items[0].price = 77; input.config.assets['elementals/seta'] = '/uploads/images/nova.webp'; input.config.characters[0].isEnabled = false; });
  assert.deepEqual([saved.title, saved.config.rules.startSpeed, saved.defaults.rules.startSpeed], ['Corrida dos elementais', 400, 330]);
  const site = await call(200, 'GET', '/elementario/games/infinito', undefined, null);
  assert.deepEqual([site.rules.startSpeed, site.shop.items[0].price, site.assets['elementals/seta'], site.characters.length], [400, 77, '/uploads/images/nova.webp', 5]);
  const put = (status, change) => { const { title, description, config } = structuredClone(saved); const input = { title, description, imageUrl: null, isEnabled: true, config }; change(input); return call(status, 'PUT', '/games/infinito', input); };
  await put(400, ({ config }) => { config.rules.startSpeed = 5000; });
  await put(400, ({ config }) => { config.assets.qualquer = '/uploads/x.png'; });
  await put(400, ({ config }) => { config.characters.forEach((item) => { item.isEnabled = false; }); });
  await put(400, (input) => { input.imageUrl = 'javascript:alert(1)'; });
  await save((input) => Object.assign(input, { title: 'Corrida Infinita', config: input.config }));
});

test('/games shows the picture, the title and the button that opens the game', options, async () => {
  const hugo = await newPerson('Hugo');
  const { response } = await call(200, 'POST', '/fortme/commands/games', bot(hugo), 'service-test');
  assert.equal(response.type, 'photo');
  assert.match(response.caption, /Corrida Infinita/);
  const [play, close] = response.replyMarkup.inline_keyboard.flat();
  assert.match(play.url, /\/jogos\/infinito$/);
  assert.equal((await call(200, 'POST', '/fortme/callbacks', bot(hugo, { callbackData: close.callback_data }), 'service-test')).status, 'ok');
  // Com dois jogos aparecem as setas, e o desligado só para a equipe.
  await pool.query(`INSERT INTO gamification.tb_game (code, title, is_enabled, display_order) VALUES ('teste', 'Outro jogo', TRUE, 2) ON CONFLICT (code) DO UPDATE SET is_enabled = TRUE`);
  const [previous, , next] = (await call(200, 'POST', '/fortme/commands/jogos', bot(hugo), 'service-test')).response.replyMarkup.inline_keyboard[0];
  assert.ok(previous.callback_data);
  assert.match((await call(200, 'POST', '/fortme/callbacks', bot(hugo, { callbackData: next.callback_data }), 'service-test')).response.caption, /Outro jogo/);
  await pool.query(`DELETE FROM gamification.tb_game WHERE code = 'teste'`);
  await pool.query('UPDATE gamification.tb_game SET is_enabled = FALSE');
  assert.equal((await call(200, 'POST', '/fortme/commands/games', bot(hugo), 'service-test')).response.type, 'text');
  await pool.query('UPDATE gamification.tb_game SET is_enabled = TRUE');
});

test('joining two accounts joins the points, and leaving the Elementário erases them', options, async () => {
  const { transaction } = require('../dist/infra/database/transaction.js');
  const { cleanGames, eraseGames, mergeGames } = require('../dist/modules/games/games.store.js');
  const [iris, joao] = [await newPerson('Iris'), await newPerson('João')];
  await save(({ config }) => { config.rewards = { scorePerPoint: 1, maxPointsPerRun: 100, maxPointsPerDay: 1000, reviewAbove: 0 }; });
  const [one, two] = [await race(iris), await race(joao)];
  await transaction((client) => mergeGames(client, iris.userId, joao.userId));
  const joined = await mine(joao);
  assert.deepEqual([joined.points, joined.runs.length], [one.outcome.points + two.outcome.points, 2]);
  await transaction((client) => eraseGames(client, joao.userId));
  const erased = await mine(joao);
  assert.deepEqual([erased.points, erased.runs.length, erased.best], [0, 0, 0]);
  assert.equal(erased.todayPoints, joined.todayPoints, 'apagar não recomeça o limite do dia');
  await pool.query(`UPDATE gamification.tb_game_run SET started_at = NOW() - INTERVAL '3 days' WHERE fk_id_user = $1`, [joao.userId]);
  await cleanGames();
  assert.equal((await pool.query('SELECT 1 FROM gamification.tb_game_run WHERE fk_id_user = $1', [joao.userId])).rowCount, 0);
});
