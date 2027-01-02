// Jogos do Elementário: partida, conferência, loja, painel e o comando /games. Requer um banco local descartável criado por `npm run db:reset`:
// CORE_TEST_DATABASE=<nome igual a DB_NAME> node --test test/games.postgres.test.cjs
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { once } = require('node:events');
const http = require('node:http');
const jwt = require('jsonwebtoken');
const { after, before, test } = require('node:test');
const { playAs, robot, seek } = require('./games-player.cjs');
const { ENGINE_REVISION } = require('../dist/modules/games/engine.js');

const enabled = Boolean(process.env.CORE_TEST_DATABASE) && process.env.CORE_TEST_DATABASE === process.env.DB_NAME
  && ['127.0.0.1', 'localhost'].includes(process.env.DB_HOST);
const options = { skip: !enabled && 'CORE_TEST_DATABASE não configurado' };

const GAME = '/elementario/me/games/infinito';
let server; let base; let pool; let admin; let gateway;
/** O que o gateway recebeu para pôr no placar do Telegram, e o que ele responde. */
const scores = [];
let gatewayAnswer = { status: 200, body: { status: 'done' } };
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
async function race(person, { error = 2, maxTicks = 60 * 90, isRobot, isSeeker, clock, changes = {}, checkpoints = true } = {}) {
  const run = await call(201, 'POST', `${GAME}/runs`, { engineRevision: ENGINE_REVISION }, person.token);
  const { inputs, result } = isSeeker ? seek(run.rules, run.seed, 5000) : isRobot ? robot(run.rules, run.seed, maxTicks, run.rivals) : playAs(run.rules, run.seed, error, maxTicks, run.rivals);
  await pool.query(`UPDATE gamification.tb_game_run SET started_at = NOW() - $2 * INTERVAL '1 second' WHERE id_run = $1`, [run.id, clock ?? result.ticks / 60 + 2]);
  let from = 0;
  for (let tick = 600; checkpoints && tick < result.ticks; tick += 600) {
    const count = inputs.filter((item) => (item < 0 ? -item - 1 : item) < tick).length;
    await call(204, 'POST', `/elementario/me/game-runs/${run.id}/checkpoints`, { from, tick, inputs: inputs.slice(from, count) }, person.token);
    from = count;
  }
  const body = { ticks: result.ticks, score: result.score, inputs, pausedMs: 0, pauses: 0, ...changes };
  return { id: run.id, rules: run.rules, result, body, outcome: await call(200, 'POST', `/elementario/me/game-runs/${run.id}/finish`, body, person.token) };
}
const save = async (change) => { const game = await call(200, 'GET', '/games/infinito'); const { title, description, config } = structuredClone(game); const input = { title, description, imageUrl: null, isEnabled: true, config }; change?.(input); return call(200, 'PUT', '/games/infinito', input); };
const mine = (person) => call(200, 'GET', GAME, undefined, person.token);

before(async () => {
  if (!enabled) return;
  Object.assign(process.env, { NODE_ENV: 'development', JWT_SECRET: 'games-test', FNBR_API_TOKEN: 'service-test', OPENAPI_VALIDATE_RESPONSES: '1', GATEWAY_SECRET: 'games-gateway' });
  gateway = http.createServer(async (request, response) => {
    let body = '';
    for await (const part of request) body += part;
    if (request.url.endsWith('/game-score')) scores.push({ url: request.url, ...JSON.parse(body) });
    response.writeHead(gatewayAnswer.status, { 'content-type': 'application/json' }).end(JSON.stringify(gatewayAnswer.body));
  }).listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  process.env.GATEWAY_URL = `http://127.0.0.1:${gateway.address().port}`;
  ({ pool } = require('../dist/infra/database/postgres.config.js'));
  await pool.query(`UPDATE bot_engine.tb_bot SET status = 'online', is_active = TRUE WHERE id_bot = 'fortme'`);
  await pool.query(`UPDATE gamification.tb_game SET is_enabled = FALSE, config = '{}', telegram = '{}'`);
  await pool.query(`DELETE FROM gamification.tb_fortcards_quest WHERE title LIKE 'Teste game%'`);
  // Placares que outra execução deixou na fila entrariam nas contas desta.
  await pool.query('UPDATE gamification.tb_game_run SET score_next_at = NULL');
  const app = require('../dist/apifnbr.js').default;
  await require('../dist/modules/replays/replays.bootstrap.js').registerReplayIngestion(app);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  admin = (await (await fetch(`${base}/auth/mock`, { method: 'POST' })).json()).token;
});
after(async () => { if (!enabled) return; await new Promise((resolve) => server.close(resolve)); await new Promise((resolve) => gateway.close(resolve)); await pool.end(); });

test('the game is born closed: only the team plays, and everybody can see it', options, async () => {
  const visitor = await call(200, 'GET', '/elementario/games/infinito', undefined, null);
  assert.deepEqual([visitor.isOpen, visitor.elementals.length, visitor.characters.length, 'reviewAbove' in visitor.rewards], [false, 6, 7, false]);
  assert.deepEqual((await call(200, 'GET', '/elementario/games', undefined, null)).map(({ code }) => code), ['infinito']);
  await call(404, 'GET', '/elementario/games/outro', undefined, null);
  await call(401, 'POST', `${GAME}/runs`, { engineRevision: ENGINE_REVISION }, null);
  const ana = await newPerson('Ana');
  assert.equal((await mine(ana)).canPlay, false);
  await call(409, 'POST', `${GAME}/runs`, { engineRevision: ENGINE_REVISION }, ana.token);
  await call(201, 'POST', `${GAME}/runs`, { engineRevision: ENGINE_REVISION });
  await call(403, 'GET', '/games', undefined, ana.token);
  await save();
  await call(409, 'POST', `${GAME}/runs`, { engineRevision: 999 }, ana.token);
});

test('an honest run pays once, enters the ranking and buys coins', options, async () => {
  await save(({ config }) => { config.rewards = { scorePerPoint: 1, maxPointsPerRun: 200, maxPointsPerDay: 300, reviewAbove: 0 }; config.prizes.isEnabled = false; });
  const bia = await newPerson('Bia');
  await call(200, 'PATCH', '/elementario/me', { isPublic: true, handle: `bia_${bia.telegramUserId}`, rankingEnabled: true }, bia.token);
  const run = await race(bia);
  assert.deepEqual([run.outcome.status, run.outcome.score, run.outcome.metres], ['approved', run.result.score, run.result.metres]);
  assert.equal(run.outcome.points, Math.min(200, run.result.score));
  // A resposta se perdeu e o site mandou de novo.
  assert.deepEqual(await call(200, 'POST', `/elementario/me/game-runs/${run.id}/finish`, run.body, bia.token), { ...run.outcome, quests: [] });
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
  await save(({ config }) => { Object.assign(config.rules, { hazardRate: 0, difficulty: 0, stageMetres: 1000 }); });
  // A pista é sorteada: numa em cada sessenta o robô cai antes de dar pulos suficientes para ser reconhecido.
  let status = '';
  for (let attempt = 0; attempt < 3 && status !== 'review'; attempt += 1) ({ outcome: { status } } = await race(edu, { isRobot: true, maxTicks: 60 * 100 }));
  assert.equal(status, 'review');
  await save(({ config }) => { Object.assign(config.rules, { hazardRate: 38, difficulty: 100, stageMetres: 200 }); });
  assert.equal((await call(200, 'GET', '/games')).find(({ code }) => code === 'infinito').inReview > 0, true);
  assert.ok((await mine(edu)).pendingPoints >= 0);
  assert.deepEqual(await call(200, 'PATCH', `/game-players/${edu.userId}`, { isBlocked: true }), { userId: edu.userId, isBlocked: true, isReduced: false });
  assert.equal((await mine(edu)).canPlay, false);
  await call(409, 'POST', `${GAME}/runs`, { engineRevision: ENGINE_REVISION }, edu.token);
  await call(409, 'POST', `${GAME}/purchases`, { coin: 'vbuck' }, edu.token);
  // O registro da auditoria é gravado depois da resposta.
  const isAudited = async () => (await pool.query(`SELECT 1 FROM audit.tb_event WHERE area = 'games'`)).rowCount > 0;
  for (let index = 0; index < 20 && !(await isAudited()); index += 1) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.ok(await isAudited());
});

test('with reduced points the person plays without knowing, and only a part counts', options, async () => {
  const ivo = await newPerson('Ivo');
  await save(({ config }) => { config.rewards = { scorePerPoint: 1, maxPointsPerRun: 200, maxPointsPerDay: 300, reviewAbove: 0 }; config.prizes.isEnabled = false; });
  // Um painel anterior não manda o valor, e o padrão fica.
  assert.equal((await call(200, 'GET', '/games/infinito')).config.rewards.reducedRate, 0.1);
  assert.equal('reducedRate' in (await call(200, 'GET', '/elementario/games/infinito', undefined, null)).rewards, false);
  await call(400, 'PATCH', `/game-players/${ivo.userId}`, {});
  assert.deepEqual(await call(200, 'PATCH', `/game-players/${ivo.userId}`, { isReduced: true }), { userId: ivo.userId, isBlocked: false, isReduced: true });
  const { id, result, outcome, body } = await race(ivo);
  const counted = Math.floor(result.score * 0.1 + 1e-9);
  assert.deepEqual([outcome.status, outcome.score, outcome.points], ['approved', result.score, Math.min(20, counted)]);
  assert.deepEqual(await call(200, 'POST', `/elementario/me/game-runs/${id}/finish`, body, ivo.token), outcome);
  const account = await mine(ivo);
  assert.deepEqual([account.points, account.best, account.runs[0].score, account.canPlay], [outcome.points, result.score, result.score, true]);
  const inRanking = (await call(200, 'GET', `${GAME}/chat-ranking`, undefined, ivo.token)).entries.find(({ isMe }) => isMe);
  assert.equal(inRanking.score, counted);
  const find = async (query = '') => (await call(200, 'GET', `/game-runs?search=${ivo.username}${query}`)).items.find((run) => run.id === id);
  const listed = await find();
  assert.deepEqual([listed.score, listed.fullScore, listed.claimedScore, listed.originalScore, listed.isReduced, listed.reading.runs], [counted, result.score, result.score, null, true, 1]);
  assert.deepEqual([(await find('&origin=site'))?.id, await find('&origin=telegram')], [id, undefined]);
  // Recusada, sai do ranking e leva só o que tinha pago.
  await call(200, 'POST', `/game-runs/${id}/decision`, { action: 'reject' });
  assert.equal((await mine(ivo)).points, 0);
  assert.equal((await call(200, 'GET', `${GAME}/chat-ranking`, undefined, ivo.token)).entries.some(({ isMe }) => isMe), false);
  // Bloquear não desfaz a redução, e voltar ao normal vale para as próximas.
  assert.deepEqual(await call(200, 'PATCH', `/game-players/${ivo.userId}`, { isBlocked: false }), { userId: ivo.userId, isBlocked: false, isReduced: true });
  await call(200, 'PATCH', `/game-players/${ivo.userId}`, { isReduced: false });
  const normal = await race(ivo);
  assert.equal(normal.outcome.points, Math.min(200, normal.result.score));
  const after = (await call(200, 'GET', `/game-runs?search=${ivo.username}`)).items.find((run) => run.id === normal.id);
  assert.deepEqual([after.score, after.fullScore, after.reading.runs], [normal.result.score, null, 2]);
});

test('with reduced points the prizes and the quests follow the panel', options, async () => {
  const noa = await newPerson('Noa');
  await save(({ config }) => { Object.assign(config.rewards, { scorePerPoint: 1, reviewAbove: 0, reducedPrizes: 0.5, reducedQuests: false }); config.prizes = { isEnabled: true, items: ['coupon', 'star', 'card'].map((key) => ({ key, isEnabled: true, chance: 10, amount: 1, perDay: 1 })) }; });
  await call(200, 'PATCH', `/game-players/${noa.userId}`, { isReduced: true });
  const counts = async (id) => (await pool.query('SELECT counts_quests AS counts FROM gamification.tb_game_run WHERE id_run = $1', [id])).rows[0].counts;
  const first = await race(noa);
  assert.deepEqual([first.rules.prizes, await counts(first.id)], [[5, 5, 5], false]);
  await save(({ config }) => { Object.assign(config.rewards, { reducedPrizes: 0, reducedQuests: true }); });
  const second = await race(noa);
  assert.deepEqual([second.rules.prizes, await counts(second.id)], [[0, 0, 0], true]);
  await save(({ config }) => { Object.assign(config.rewards, { reducedPrizes: 0.1, reducedQuests: false }); config.prizes.isEnabled = false; });
});

test('whoever is in the easy mode races on another track, and by default only for fun', options, async () => {
  const [lia, other] = [await newPerson('Lia'), await newPerson('Téo')];
  await save(({ config }) => { config.rewards.reviewAbove = 1; });
  const path = '/games/infinito/easy-players';
  const { players, notFound } = await call(200, 'POST', path, { people: [String(lia.telegramUserId), `@${lia.username}`, lia.userId, 'ninguem-aqui'] });
  assert.deepEqual([players.filter(({ user }) => user.id === lia.userId).length, notFound], [1, ['ninguem-aqui']]);
  assert.equal((await mine(other)).easy, null);
  const settings = (await call(200, 'GET', '/games/infinito')).config.easy;
  assert.deepEqual([settings.hasRewards, settings.inRanking], [false, false]);
  const fun = await race(lia);
  assert.deepEqual([fun.rules.startSpeed, fun.rules.prizes, fun.rules.climbGates], [settings.rules.startSpeed, [0, 0, 0], 0]);
  // Nem espera a equipe, mesmo acima do placar de conferência: não vale nada.
  assert.deepEqual([fun.outcome.status, fun.outcome.score, fun.outcome.points], ['approved', fun.result.score, 0]);
  const account = await mine(lia);
  assert.deepEqual([account.points, account.best, account.easy.hasRewards, account.easy.rules.startSpeed], [0, fun.result.score, false, settings.rules.startSpeed]);
  const inRanking = async () => (await call(200, 'GET', `${GAME}/chat-ranking`, undefined, lia.token)).entries.find(({ isMe }) => isMe)?.score;
  assert.equal(await inRanking(), undefined);
  const listed = (await call(200, 'GET', `/game-runs?search=${lia.username}`)).items[0];
  assert.deepEqual([listed.isEasy, listed.isEasyPlayer, listed.score, listed.fullScore], [true, true, 0, fun.result.score]);
  // Um placar alterado continua recusado.
  assert.equal((await race(lia, { changes: { score: 999999 } })).outcome.status, 'rejected');
  await save(({ config }) => { config.rewards.reviewAbove = 0; config.easy.hasRewards = true; config.easy.inRanking = true; });
  const paid = await race(lia);
  assert.ok(paid.outcome.points > 0);
  assert.equal(await inRanking(), paid.result.score);
  await save(({ config }) => { config.easy.hasRewards = false; config.easy.inRanking = false; });
  await call(200, 'DELETE', `${path}/${lia.userId}`);
  await call(404, 'DELETE', `${path}/${lia.userId}`);
  assert.deepEqual([(await mine(lia)).easy, (await race(lia)).rules.startSpeed], [null, 330]);
});

test('checkpoints survive repeated answers, and nobody touches the run of another person', options, async () => {
  const [fabi, gui] = [await newPerson('Fabi'), await newPerson('Gui')];
  const { id } = await call(201, 'POST', `${GAME}/runs`, { engineRevision: ENGINE_REVISION }, fabi.token);
  const path = `/elementario/me/game-runs/${id}`;
  await call(204, 'POST', `${path}/checkpoints`, { from: 0, tick: 600, inputs: [10, 20] }, fabi.token);
  await call(204, 'POST', `${path}/checkpoints`, { from: 0, tick: 1200, inputs: [10, 20, 700, 710] }, fabi.token);
  assert.deepEqual((await pool.query('SELECT inputs FROM gamification.tb_game_run WHERE id_run = $1', [id])).rows[0].inputs, [10, 20, 700, 710]);
  await call(409, 'POST', `${path}/checkpoints`, { from: 9, tick: 1800, inputs: [] }, fabi.token);
  await call(409, 'POST', `${path}/checkpoints`, { from: 4, tick: 1800, inputs: [] }, gui.token);
  await call(404, 'POST', `${path}/finish`, { ticks: 1, score: 0, inputs: [], pausedMs: 0, pauses: 0 }, gui.token);
  await call(400, 'POST', `${path}/finish`, { ticks: 1, score: 0, inputs: [], pausedMs: 0, pauses: 0, orientation: 'deitado' }, fabi.token);
  await call(400, 'POST', `${path}/finish`, { ticks: -1, score: 0, inputs: [], pausedMs: 0, pauses: 0 }, fabi.token);
  // Uma pista publicada no meio da corrida não vira acusação de trapaça.
  await pool.query('UPDATE gamification.tb_game_run SET engine_revision = 1 WHERE id_run = $1', [id]);
  await call(409, 'POST', `${path}/finish`, { ticks: 1, score: 0, inputs: [], pausedMs: 0, pauses: 0 }, fabi.token);
  // Uma partida nova encerra a que estava aberta.
  await call(201, 'POST', `${GAME}/runs`, { engineRevision: ENGINE_REVISION }, fabi.token);
  await call(409, 'POST', `${path}/finish`, { ticks: 1, score: 0, inputs: [], pausedMs: 0, pauses: 0 }, fabi.token);
});

test('the panel changes rules, files and shop, and refuses what would break the game', options, async () => {
  const saved = await save((input) => { input.title = 'Corrida dos elementais'; input.config.rules.startSpeed = 400; input.config.shop.items[0].price = 77; input.config.assets['elementals/seta'] = '/uploads/images/nova.webp'; input.config.characters[0].isEnabled = false; });
  assert.deepEqual([saved.title, saved.config.rules.startSpeed, saved.defaults.rules.startSpeed], ['Corrida dos elementais', 400, 330]);
  const site = await call(200, 'GET', '/elementario/games/infinito', undefined, null);
  assert.deepEqual([site.rules.startSpeed, site.shop.items[0].price, site.assets['elementals/seta'], site.characters.length], [400, 77, '/uploads/images/nova.webp', 6]);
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

// Telegram -----------------------------------------------------------------------------------------------------------

const useTelegram = (telegram = { fortme: 'infinito' }) => save((input) => { input.telegram = telegram; input.config.characters.forEach((item) => { item.isEnabled = true; }); input.config.rewards = { scorePerPoint: 1, maxPointsPerRun: 200, maxPointsPerDay: 5000, reviewAbove: 0 }; });
const groupOf = (id = -(1_000_000_000_000 + crypto.randomInt(900_000_000))) => ({ chat: { id, type: 'supergroup', title: 'Grupo do jogo' }, chatId: id, messageId: 55, chatInstance: `i${id}` });
const launch = (person, place, extra) => call(200, 'POST', '/bot-games/launch', { botId: 'fortme', gameShortName: 'Infinito', user: { id: person.telegramUserId, firstName: person.displayName, username: person.username }, ...place, ...extra }, 'service-test');
/** Abre o jogo pela mensagem e devolve a pessoa com o acesso que só vale para os jogos. */
async function open(person, place) {
  const { url, message } = await launch(person, place);
  assert.equal(message, null);
  assert.match(url, /\/telegram\/jogo\/infinito#acesso=/);
  return { ...person, token: url.split('#acesso=')[1] };
}
const until = async (check, text) => { for (let index = 0; index < 50; index += 1) { if (await check()) return; await new Promise((resolve) => setTimeout(resolve, 100)); } assert.fail(text); };
const chatRanking = (person) => call(200, 'GET', `${GAME}/chat-ranking`, undefined, person.token);

test('the game message opens the game, and each group has its own ranking', options, async () => {
  await useTelegram();
  const { response } = await call(200, 'POST', '/fortme/commands/games', bot(await newPerson('Lia')), 'service-test');
  assert.deepEqual([response.type, response.gameShortName, 'callback_game' in response.replyMarkup.inline_keyboard[0][0]], ['game', 'infinito', true]);
  assert.deepEqual(await call(200, 'GET', '/bot-games/fortme', undefined, 'service-test'), [{ code: 'infinito', title: 'Corrida Infinita', shortName: 'infinito' }]);

  const [kim, leo] = [await newPerson('Kim'), await newPerson('Leo')];
  const [north, south] = [groupOf(), groupOf()];
  const [kimNorth, leoNorth, kimSouth] = [await open(kim, north), await open(leo, north), await open(kim, south)];
  assert.deepEqual(await chatRanking(kimNorth), { kind: 'group', period: 'all', isHidden: false, isPhoneOnly: true, entries: [] });
  const before = scores.length;
  const [one, two] = [await race(kimNorth), await race(leoNorth)];
  const { entries } = await chatRanking(kimNorth);
  const order = [[kim, one], [leo, two]].sort((a, b) => b[1].result.score - a[1].result.score);
  assert.deepEqual(entries.map(({ position, score, isMe }) => [position, score, isMe]), order.map(([person, { result }], index) => [index + 1, result.score, person === kim]));
  assert.deepEqual((await chatRanking(kimSouth)).entries, [], 'o placar de um grupo não aparece no outro');
  // O recorde mostrado também é o de cada conversa, e no site, o de lá.
  assert.deepEqual([(await mine(kimNorth)).best, (await mine(kimSouth)).best, (await mine(kim)).best], [one.result.score, 0, 0]);
  // Cada conversa tem o da semana e o de sempre.
  await pool.query(`UPDATE gamification.tb_game_run SET finished_at = NOW() - INTERVAL '20 days' WHERE id_run = $1`, [one.id]);
  const inWeek = await call(200, 'GET', `${GAME}/chat-ranking?period=week`, undefined, kimNorth.token);
  assert.deepEqual([inWeek.period, inWeek.entries.map(({ isMe }) => isMe), (await chatRanking(kimNorth)).entries.length], ['week', [false], 2]);
  await pool.query('UPDATE gamification.tb_game_run SET finished_at = NOW() WHERE id_run = $1', [one.id]);
  // No site só contam as partidas do site, e ela só jogou no Telegram.
  const site = await chatRanking(kim);
  assert.deepEqual([site.kind, site.entries.some(({ isMe }) => isMe)], ['site', false]);

  await until(() => scores.length === before + 2, 'os placares não chegaram ao gateway');
  const sent = scores.slice(before).find(({ userId }) => userId === kim.telegramUserId);
  assert.deepEqual(sent, { url: '/internal/bots/fortme/game-score', userId: kim.telegramUserId, score: one.result.score, force: false, chatId: north.chatId, messageId: 55 });
  const listed = (await call(200, 'GET', `/game-runs?status=approved&search=${kim.username}`)).items[0];
  assert.equal(listed.origin, 'telegram');
  // O botão da mensagem também mostra o placar do grupo.
  const button = await call(200, 'POST', '/fortme/callbacks', bot(leo, { telegramChatId: north.chatId, chatType: 'supergroup', callbackData: 'gm_r_infinito' }), 'service-test');
  assert.ok(JSON.stringify(button).includes('1. '), JSON.stringify(button));
});

test('the ranking always brings the person and who is around them', options, async () => {
  const place = groupOf();
  const me = await open(await newPerson('Eu'), place);
  const people = (await pool.query(`WITH u AS (INSERT INTO iam.tb_user (fk_id_role, status) SELECT fk_id_role, status FROM iam.tb_user, GENERATE_SERIES(1, 40) WHERE id_user = $1 RETURNING id_user) SELECT id_user AS id FROM u`, [me.userId])).rows;
  const rules = (await pool.query('SELECT hash FROM gamification.tb_game_rules LIMIT 1')).rows[0].hash;
  const enter = (userId, score) => pool.query(
    `WITH l AS (INSERT INTO gamification.tb_game_launch (fk_game, fk_id_user, fk_id_bot, telegram_user_id, chat_id, message_id, chat_instance) VALUES ('infinito', $1, 'fortme', 1, $2, 55, $3) RETURNING id_launch)
     INSERT INTO gamification.tb_game_run (fk_game, fk_id_user, seed, fk_rules, engine_revision, status, score, metres, started_at, finished_at, fk_launch) SELECT 'infinito', $1, 1, $4, 3, 'approved', $5, 10, NOW(), NOW(), id_launch FROM l`, [userId, place.chatId, place.chatInstance, rules, score]);
  await Promise.all(people.map(({ id }, index) => enter(id, 5000 - index * 10)));
  await enter(me.userId, 5000 - 34 * 10 - 5);
  const { entries } = await chatRanking(me);
  assert.deepEqual(entries.map(({ position }) => position), [...Array.from({ length: 20 }, (_, index) => index + 1), 33, 34, 35, 36, 37, 38, 39]);
  assert.equal(entries.find(({ isMe }) => isMe).position, 36);
  await pool.query('DELETE FROM gamification.tb_game_launch WHERE chat_instance = $1', [place.chatInstance]);
  await pool.query('DELETE FROM gamification.tb_game_run WHERE fk_id_user = ANY($1)', [[me.userId, ...people.map(({ id }) => id)]]);
});

test('the access of the game opens nothing else', options, async () => {
  const mia = await open(await newPerson('Mia'), groupOf());
  await call(200, 'GET', GAME, undefined, mia.token);
  for (const [method, url] of [['GET', '/elementario/me'], ['DELETE', '/elementario/me'], ['GET', '/fortcards-site/me'], ['GET', '/games'], ['GET', '/clubinho/me']]) {
    const { status } = await fetch(base + url, { method, headers: { authorization: `Bearer ${mia.token}` } });
    assert.ok([401, 403].includes(status), `${method} ${url}: ${status}`);
  }
  // Sem o jogo no bot, ou com ele fechado, o toque explica em vez de abrir.
  assert.equal((await launch(mia, groupOf(), { gameShortName: 'outro' })).url, null);
  await pool.query('UPDATE gamification.tb_game SET is_enabled = FALSE');
  assert.match((await launch(mia, groupOf())).message, /teste/);
  await pool.query('UPDATE gamification.tb_game SET is_enabled = TRUE');
});

test('the score of the group follows the team, the retries and the choice of the person', options, async () => {
  const { publishScores } = require('../dist/modules/games/games.telegram.js');
  const nina = await open(await newPerson('Nina'), groupOf());
  gatewayAnswer = { status: 502, body: { message: 'fora do ar' } };
  let before = scores.length;
  const run = await race(nina);
  await until(async () => scores.length > before && (await pool.query('SELECT score_attempts AS n FROM gamification.tb_game_run WHERE id_run = $1', [run.id])).rows[0].n === 1, 'a primeira tentativa não aconteceu');
  gatewayAnswer = { status: 200, body: { status: 'done' } };
  await publishScores();
  assert.equal(scores.length, before + 1, 'a próxima tentativa espera um minuto');
  await pool.query(`UPDATE gamification.tb_game_run SET score_next_at = NOW() - INTERVAL '1 second' WHERE id_run = $1`, [run.id]);
  await publishScores();
  assert.equal(scores.at(-1).score, run.result.score);
  const state = (await pool.query('SELECT score_next_at AS next, score_sent_at AS sent FROM gamification.tb_game_run WHERE id_run = $1', [run.id])).rows[0];
  assert.deepEqual([state.next, state.sent !== null], [null, true]);

  // Trapaça não vai ao grupo; aprovada pela equipe, vai; recusada depois, sai.
  before = scores.length;
  const cheat = await race(nina, { changes: { score: 999999 } });
  assert.equal(cheat.outcome.status, 'rejected');
  await publishScores();
  assert.equal(scores.length, before);
  await pool.query('DELETE FROM gamification.tb_game_run WHERE id_run = $1', [run.id]);
  await call(200, 'POST', `/game-runs/${cheat.id}/decision`, { action: 'approve' });
  await until(() => scores.length === before + 1, 'a aprovação não chegou ao grupo');
  assert.deepEqual([scores.at(-1).score, scores.at(-1).force], [cheat.result.score, false]);
  await until(async () => (await pool.query('SELECT score_next_at AS next FROM gamification.tb_game_run WHERE id_run = $1', [cheat.id])).rows[0].next === null, 'envio não concluído');
  await call(200, 'POST', `/game-runs/${cheat.id}/decision`, { action: 'reject' });
  await until(() => scores.length === before + 2, 'a recusa não chegou ao grupo');
  assert.deepEqual([scores.at(-1).score, scores.at(-1).force], [0, true]);

  // Quem saiu dos rankings joga, ganha pontos e não aparece no grupo.
  const omar = await newPerson('Omar');
  await call(200, 'PATCH', '/elementario/me', { isPublic: false, handle: `omar_${omar.telegramUserId}`, rankingEnabled: false }, omar.token);
  const place = groupOf();
  const hidden = await open(omar, place);
  before = scores.length;
  assert.equal((await race(hidden)).outcome.status, 'approved');
  await publishScores();
  assert.equal(scores.length, before);
  assert.deepEqual(await chatRanking(hidden), { kind: 'group', period: 'all', isHidden: true, isPhoneOnly: true, entries: [] });

  // Quem quer aparecer só no jogo escolhe ali mesmo, e o melhor placar vai ao grupo na hora.
  const best = (await mine(hidden)).best;
  const shown = await call(200, 'PUT', `${GAME}/visibility`, { isVisible: true }, hidden.token);
  assert.deepEqual([shown.isHidden, shown.entries.map(({ isMe, score }) => [isMe, score])], [false, [[true, best]]]);
  await until(() => scores.length === before + 1, 'o placar não chegou ao grupo');
  assert.deepEqual([scores.at(-1).score, scores.at(-1).force], [best, false]);
  assert.equal((await call(200, 'GET', '/elementario/me', undefined, omar.token)).rankingEnabled, false);
  await until(async () => (await pool.query('SELECT 1 FROM gamification.tb_game_run WHERE fk_id_user = $1 AND score_sent_at IS NOT NULL', [hidden.userId])).rowCount === 1, 'envio não concluído');
  assert.deepEqual(await call(200, 'PUT', `${GAME}/visibility`, { isVisible: false }, hidden.token), { kind: 'group', period: 'all', isHidden: true, isPhoneOnly: true, entries: [] });
  await until(() => scores.length === before + 2, 'o placar não saiu do grupo');
  assert.deepEqual([scores.at(-1).score, scores.at(-1).force], [0, true]);
  await call(400, 'PUT', `${GAME}/visibility`, {}, hidden.token);
});

test('the team sees the ranking of each group, watches its runs and starts it again', options, async () => {
  const { publishScores } = require('../dist/modules/games/games.telegram.js');
  const settled = (ids) => until(async () => (await pool.query('SELECT 1 FROM gamification.tb_game_run WHERE id_run = ANY($1) AND score_next_at IS NOT NULL', [ids])).rowCount === 0, 'envio não concluído');
  const [north, south] = [groupOf(), groupOf()];
  const [pia, quim] = [await newPerson('Pia'), await newPerson('Quim')];
  const [piaNorth, quimNorth, piaSouth] = [await open(pia, north), await open(quim, north), await open(pia, south)];
  const [one, two, other] = [await race(piaNorth), await race(quimNorth), await race(piaSouth)];
  await settled([one.id, two.id, other.id]);
  const url = ({ chatInstance }) => `/games/infinito/groups/fortme/${encodeURIComponent(chatInstance)}`;
  const groups = await call(200, 'GET', '/games/infinito/groups');
  const listed = groups.find(({ chatInstance }) => chatInstance === north.chatInstance);
  assert.deepEqual([listed.players, listed.runs, listed.bestScore, listed.chatId, listed.resetAt], [2, 2, Math.max(one.result.score, two.result.score), String(north.chatId), null]);

  // Quem escolheu não aparecer vem marcado, sem ocupar uma posição.
  await call(200, 'PUT', `${GAME}/visibility`, { isVisible: false }, quimNorth.token);
  const { entries } = await call(200, 'GET', `${url(north)}?period=week`);
  assert.deepEqual(entries.map(({ position, run }) => [position, run.user.id]).sort(), [[1, pia.userId], [null, quim.userId]].sort());
  assert.equal(entries.every(({ run }) => run.hasReplay), true);
  assert.equal((await call(200, 'GET', `/game-runs/${one.id}/replay`)).ticks, one.result.ticks);
  await call(200, 'PUT', `${GAME}/visibility`, { isVisible: true }, quimNorth.token);
  await settled([one.id, two.id]);
  const filter = `botId=fortme&chatInstance=${encodeURIComponent(north.chatInstance)}`;
  const runs = await call(200, 'GET', `/game-runs?game=infinito&sort=score&${filter}`);
  assert.deepEqual(runs.items.map(({ score }) => score), [one.result.score, two.result.score].sort((a, b) => b - a));
  await call(400, 'GET', '/game-runs?botId=fortme');

  const points = (await mine(pia)).points;
  const before = scores.length;
  const reset = await call(200, 'POST', `${url(north)}/reset`);
  assert.deepEqual([reset.players, reset.runs, reset.bestScore, reset.resetAt !== null], [0, 0, null, true]);
  await until(() => scores.length >= before + 2, 'o Telegram não foi zerado');
  await settled([one.id, two.id]);
  assert.deepEqual(scores.slice(before).map(({ score, force, chatId }) => [score, force, chatId]), [[0, true, north.chatId], [0, true, north.chatId]]);
  assert.deepEqual([(await chatRanking(piaNorth)).entries, (await mine(piaNorth)).best, (await call(200, 'GET', url(north))).entries], [[], 0, []]);
  // Só este grupo: o outro e os pontos ficam. O recorde do site é só do que foi jogado lá.
  assert.deepEqual([(await chatRanking(piaSouth)).entries.length, (await mine(piaSouth)).best, (await mine(pia)).best, (await mine(pia)).points], [1, other.result.score, 0, points]);
  assert.equal((await call(200, 'GET', `/game-runs?${filter}`)).total, 2, 'as partidas continuam no painel');

  // A próxima corrida já vale, mesmo menor do que a antiga.
  const again = await race(piaNorth);
  await settled([again.id]);
  await publishScores();
  assert.deepEqual([scores.at(-1).score, scores.at(-1).force, (await chatRanking(piaNorth)).entries.map(({ score }) => score)], [again.result.score, true, [again.result.score]]);
  await call(404, 'POST', '/games/infinito/groups/fortme/nada/reset');
});

test('a ranking that was reset stays in the history, comes back and starts again by itself', options, async () => {
  const { resetDueGroups } = require('../dist/modules/games/games.groups.js');
  const { cleanGames } = require('../dist/modules/games/games.store.js');
  const settled = (ids) => until(async () => (await pool.query('SELECT 1 FROM gamification.tb_game_run WHERE id_run = ANY($1) AND score_next_at IS NOT NULL', [ids])).rowCount === 0, 'envio não concluído');
  const place = groupOf();
  const [rui, sol] = [await newPerson('Rui'), await newPerson('Sol')];
  const [ruiHere, solHere] = [await open(rui, place), await open(sol, place)];
  const url = `/games/infinito/groups/fortme/${encodeURIComponent(place.chatInstance)}`;
  const totals = async () => { const { entries } = await call(200, 'GET', url); return entries.map(({ run }) => [run.user.id, run.score]); };
  const [one, two] = [await race(ruiHere), await race(solHere)];
  await settled([one.id, two.id]);
  const first = await totals();
  const done = await call(200, 'POST', `${url}/reset`);
  assert.deepEqual([done.historyCount, done.isAutomaticReset, done.nextResetAt, done.hasOwnSchedule], [1, false, null, false]);
  await settled([one.id, two.id]);
  // Zerar um placar vazio não enche o histórico.
  assert.equal((await call(200, 'POST', `${url}/reset`)).historyCount, 1);
  const [season] = await call(200, 'GET', `${url}/history`);
  assert.deepEqual([season.players, season.runs, season.bestScore, season.startedAt, season.isAutomatic, first[0][0] === (season.leader === 'Rui' ? rui : sol).userId], [2, 2, first[0][1], null, false, true]);
  assert.deepEqual((await call(200, 'GET', `${url}/history/${season.id}`)).entries.map(({ run }) => [run.user.id, run.score]), first);

  // Restaurado sem mexer no Telegram: conta junto com o de agora e sai do histórico.
  const three = await race(ruiHere);
  await settled([three.id]);
  let before = scores.length;
  const back = await call(200, 'POST', `${url}/history/${season.id}/restore`, { updatesTelegram: false });
  assert.deepEqual([back.historyCount, back.runs, back.restoredAt !== null], [0, 3, true]);
  const ruiBest = Math.max(one.result.score, three.result.score);
  assert.deepEqual(new Map(await totals()), new Map([[rui.userId, ruiBest], [sol.userId, two.result.score]]));
  assert.equal((await mine(ruiHere)).best, ruiBest);
  assert.equal(scores.length, before, 'o grupo não recebe avisos');
  await call(404, 'POST', `${url}/history/${season.id}/restore`, { updatesTelegram: false });

  // Com o Telegram, cada pessoa volta com o melhor dela.
  const again = await call(200, 'POST', `${url}/reset`);
  await settled([one.id, two.id, three.id]);
  before = scores.length;
  const [whole] = await call(200, 'GET', `${url}/history`);
  assert.deepEqual([whole.runs, again.restoredAt], [3, null]);
  await call(200, 'POST', `${url}/history/${whole.id}/restore`, { updatesTelegram: true });
  await until(() => scores.length >= before + 2, 'o Telegram não recebeu o placar de volta');
  await settled([one.id, two.id, three.id]);
  assert.deepEqual(scores.slice(before).map(({ score }) => score).sort((a, b) => a - b), [ruiBest, two.result.score].sort((a, b) => a - b));

  // O padrão vale para quem não escolheu; a escolha do grupo vem antes.
  const standard = '/games/infinito/group-schedule';
  assert.equal((await call(200, 'GET', standard)).frequency, 'none');
  await call(400, 'PUT', standard, { frequency: 'weekly', hour: 0, day: 8 });
  await call(200, 'PUT', standard, { frequency: 'monthly', hour: 3, day: 5 });
  const follows = (await call(200, 'GET', url)).group;
  assert.deepEqual([follows.schedule.frequency, follows.hasOwnSchedule, follows.nextResetAt !== null], ['monthly', false, true]);
  const own = await call(200, 'PUT', `${url}/schedule`, { frequency: 'daily', hour: 0, day: 1 });
  assert.deepEqual([own.schedule.frequency, own.hasOwnSchedule], ['daily', true]);
  await call(200, 'PUT', standard, { frequency: 'none', hour: 0, day: 1 });
  // O horário que já passou hoje não zera nada.
  await resetDueGroups();
  assert.equal((await call(200, 'GET', url)).group.runs, 3);
  const next = new Date(own.nextResetAt);
  assert.equal(await resetDueGroups(new Date(next.getTime() + 60_000)), 1);
  assert.equal(await resetDueGroups(new Date(next.getTime() + 90_000)), 0, 'uma vez só');
  const after = (await call(200, 'GET', url)).group;
  assert.deepEqual([after.resetAt, after.isAutomaticReset, after.resetBy, after.runs, after.historyCount], [own.nextResetAt, true, null, 0, 1]);
  const follow = await call(200, 'DELETE', `${url}/schedule`);
  assert.deepEqual([follow.hasOwnSchedule, follow.schedule.frequency], [false, 'none']);

  await pool.query(`UPDATE gamification.tb_game_chat_season SET ended_at = NOW() - INTERVAL '31 days' WHERE chat_instance = $1`, [place.chatInstance]);
  assert.deepEqual(await call(200, 'GET', `${url}/history`), []);
  await cleanGames();
  assert.equal((await pool.query('SELECT 1 FROM gamification.tb_game_chat_season WHERE chat_instance = $1', [place.chatInstance])).rowCount, 0);
});

test('the team writes the texts of the game', options, async () => {
  const site = () => call(200, 'GET', '/elementario/games/infinito', undefined, null);
  assert.equal((await site()).texts['rarity.rocha'], 'Lendário');
  await save(({ config }) => { config.texts = { 'rarity.rocha': 'Mítico', 'menu.play': 'Jogar', 'shop.star': 'Estrelinha' }; });
  const { config, textSlots } = await call(200, 'GET', '/games/infinito');
  // Um texto igual ao original não é guardado.
  assert.deepEqual(config.texts, { 'rarity.rocha': 'Mítico', 'shop.star': 'Estrelinha' });
  assert.ok(textSlots.some(({ key }) => key === 'power.rocha'));
  assert.deepEqual([(await site()).texts['rarity.rocha'], (await site()).texts['menu.play']], ['Mítico', 'Jogar']);
  const { title, description } = await call(200, 'GET', '/games/infinito');
  const put = (status, texts) => call(status, 'PUT', '/games/infinito', { title, description, imageUrl: null, isEnabled: true, config: { ...config, texts } });
  await put(400, { 'nao.existe': 'x' });
  await put(400, { 'menu.play': 'x'.repeat(60) });
  // O painel de antes não conhece os textos: salvar por ele não os apaga.
  await put(200, undefined);
  assert.equal((await site()).texts['rarity.rocha'], 'Mítico');
  await put(200, {});
  assert.equal((await site()).texts['rarity.rocha'], 'Lendário');
});

test('characters open with the total of points or are bought once', options, async () => {
  const setUnlock = (key, unlock, amount) => save(({ config }) => Object.assign(config.characters.find((item) => item.key === key), { unlock, amount }));
  await setUnlock('demi', 'price', 100);
  await setUnlock('acorde', 'total', 150);
  const site = await call(200, 'GET', '/elementario/games/infinito', undefined, null);
  assert.deepEqual(site.characters.filter(({ unlock }) => unlock !== 'free').map(({ key, unlock, amount }) => [key, unlock, amount]), [['acorde', 'total', 150], ['demi', 'price', 100], ['embananado-sol', 'secret', 300]]);
  const pia = await newPerson('Pia');
  assert.deepEqual((await mine(pia)).characters.sort(), ['abraco', 'embananado', 'heroina', 'jonesy']);
  await call(409, 'POST', `${GAME}/characters`, { character: 'demi' }, pia.token);
  await call(409, 'POST', `${GAME}/characters`, { character: 'acorde' }, pia.token);
  for (let index = 0; index < 8 && (await mine(pia)).earnedPoints < 150; index += 1) await race(pia);
  const { points } = await mine(pia);
  const bought = await call(200, 'POST', `${GAME}/characters`, { character: 'demi' }, pia.token);
  assert.equal(bought.points, points - 100);
  // Gastar não tranca de novo o que o total liberou.
  assert.ok(bought.earnedPoints >= 150 && bought.characters.includes('acorde') && bought.characters.includes('demi'));
  await call(409, 'POST', `${GAME}/characters`, { character: 'demi' }, pia.token);
  await setUnlock('demi', 'price', 5000);
  assert.ok((await mine(pia)).characters.includes('demi'));

  // Duas contas da mesma pessoa com o mesmo personagem: a segunda compra volta em pontos.
  const { transaction } = require('../dist/infra/database/transaction.js');
  const { mergeGames } = require('../dist/modules/games/games.store.js');
  const other = await newPerson('Pia 2');
  await pool.query('INSERT INTO gamification.tb_game_player (fk_id_user, points) VALUES ($1, 7)', [other.userId]);
  await pool.query(`INSERT INTO gamification.tb_game_character (fk_game, fk_id_user, character_key, price) VALUES ('infinito', $1, 'demi', 100), ('infinito', $1, 'abraco', 30)`, [other.userId]);
  await transaction((client) => mergeGames(client, other.userId, pia.userId));
  assert.equal((await mine(pia)).points, bought.points + 7 + 100);
  const { title, description, config } = structuredClone(await call(200, 'GET', '/games/infinito'));
  config.characters.forEach((item) => { item.unlock = 'price'; });
  await call(400, 'PUT', '/games/infinito', { title, description, imageUrl: null, isEnabled: true, config });
  await call(400, 'PUT', '/games/infinito', { title, description, imageUrl: null, isEnabled: true, config: (await call(200, 'GET', '/games/infinito')).config, telegram: { guardaoi: 'x_y' } });
});

test('the secret is hidden until found, comes with an approved run and leaves with it', options, async () => {
  const before = (await call(200, 'GET', '/games/infinito')).config.rules;
  const setSecret = (changes) => save(({ config }) => Object.assign(config.characters.find(({ key }) => key === 'embananado-sol'), changes));
  await save(({ config }) => Object.assign(config.rules, { stageMetres: 60, hazardRate: 0, barRate: 0, gapSize: 40, letterEvery: 0, gearEvery: 0, difficulty: 0 }));
  await setSecret({ hint: 'Procure no alto.' });
  await pool.query(`INSERT INTO gamification.tb_fortcards_quest (kind, title, description, target, reward_coin, reward_amount, is_active, is_retroactive) VALUES ('game_secret', 'Teste game segredo', '', 1, 'coupon', 1, TRUE, TRUE)`);
  const site = () => call(200, 'GET', '/elementario/games/infinito', undefined, null);
  const shown = await site();
  const { name, hint, unlock } = shown.characters.find(({ key }) => key === 'embananado-sol');
  // Quem olha de fora vê a dica, e não o nome nem que há uma subida.
  assert.deepEqual([name, hint, unlock, shown.rules.climbGates], ['???', 'Procure no alto.', 'secret', 0]);

  const nina = await newPerson('Nina');
  await call(409, 'POST', `${GAME}/characters`, { character: 'embananado-sol' }, nina.token);
  let found;
  for (let index = 0; index < 8 && found?.result.secret !== 2; index += 1) found = await race(nina, { isSeeker: true });
  assert.equal(found.result.secret, 2);
  assert.deepEqual([found.rules.climbGates, found.rules.isSecretKnown], [3, false]);
  assert.deepEqual(found.outcome.secret, { key: 'embananado-sol', name: 'Embananado de Óculos' });
  // O fim enviado de novo responde igual.
  const again = await call(200, 'POST', `/elementario/me/game-runs/${found.id}/finish`, found.body, nina.token);
  assert.deepEqual(again.secret, found.outcome.secret);
  if (found.outcome.status === 'review') await call(200, 'POST', `/game-runs/${found.id}/decision`, { action: 'approve' });
  const owned = await mine(nina);
  assert.deepEqual([owned.characters.includes('embananado-sol'), owned.kept.characters.map((item) => [item.key, item.name])], [true, [['embananado-sol', 'Embananado de Óculos']]]);
  const quests = async () => (await pool.query(`SELECT COUNT(*)::int AS total FROM gamification.tb_fortcards_quest_done d JOIN gamification.tb_fortcards_quest q ON q.id_quest = d.fk_id_quest WHERE d.fk_id_user = $1 AND q.title = 'Teste game segredo'`, [nina.userId])).rows[0].total;
  assert.equal(await quests(), 1);

  // A equipe vê quem chegou, e as corridas de antes são medidas pelos toques guardados.
  const { measureSecrets } = require('../dist/modules/games/games.secret-stats.js');
  const near = async (view = 'people') => call(200, 'GET', `/games/infinito/secret?view=${view}&pageSize=100`);
  const shownNear = (stats) => { const { gates, neededGates, height, neededHeight, outcome } = stats.items.find(({ run }) => run.id === found.id); return { gates, neededGates, height, neededHeight, outcome }; };
  const first = await near();
  assert.deepEqual(shownNear(first), { gates: 3, neededGates: 3, height: 200, neededHeight: 200, outcome: 'found' });
  assert.deepEqual([first.isOn, first.gates, first.steps.map(({ gates }) => gates), first.found >= 1, first.steps[2].people <= first.steps[0].people], [true, 3, [1, 2, 3], true, true]);
  await pool.query('UPDATE gamification.tb_game_run SET secret_gates = NULL, secret_height = NULL WHERE id_run = $1', [found.id]);
  for (let index = 0; index < 40 && await measureSecrets(); index += 1);
  const measured = await near('runs');
  assert.deepEqual([shownNear(measured), measured.pendingRuns], [shownNear(first), 0]);

  // Recusada, o personagem sai; aprovada de novo, volta.
  await call(200, 'POST', `/game-runs/${found.id}/decision`, { action: 'reject' });
  assert.equal((await mine(nina)).characters.includes('embananado-sol'), false);
  await call(200, 'POST', `/game-runs/${found.id}/decision`, { action: 'approve' });
  assert.equal((await mine(nina)).characters.includes('embananado-sol'), true);

  // Quem já tem sobe de novo, sem ganhar nada, e não volta para a pista.
  let second;
  for (let index = 0; index < 8 && second?.result.secret !== 2; index += 1) second = await race(nina, { isSeeker: true });
  assert.deepEqual([second.rules.isSecretKnown, second.result.cause ?? 'hazard', second.outcome.secret], [true, 'hazard', null]);

  // Desligado, a subida some para quem ainda não achou, e o personagem continua de quem já tem.
  await setSecret({ isEnabled: false });
  assert.equal((await site()).characters.some(({ key }) => key === 'embananado-sol'), false);
  assert.equal((await call(201, 'POST', `${GAME}/runs`, { engineRevision: ENGINE_REVISION }, nina.token)).rules.climbGates, 0);
  assert.equal((await mine(nina)).characters.includes('embananado-sol'), true);
  await setSecret({ isEnabled: true });
  const wrong = structuredClone(await call(200, 'GET', '/games/infinito'));
  wrong.config.rules.climbLeave = 195;
  await call(400, 'PUT', '/games/infinito', { title: wrong.title, description: wrong.description, imageUrl: null, isEnabled: true, config: wrong.config });
  await pool.query(`UPDATE gamification.tb_fortcards_quest SET is_active = FALSE WHERE title = 'Teste game segredo'`);
  await save(({ config }) => { config.rules = before; });
});

test('what the person used stays with them after leaving the game', options, async () => {
  const gil = await newPerson('Gil');
  const setItem = (key, changes) => save(({ config }) => Object.assign(config.characters.find((item) => item.key === key), changes));
  await setItem('abraco', { isEnabled: true, unlock: 'free' });
  await call(201, 'POST', `${GAME}/runs`, { engineRevision: ENGINE_REVISION, character: 'abraco' }, gil.token);
  await setItem('abraco', { isEnabled: false });
  const { characters, kept } = await mine(gil);
  assert.deepEqual([characters.includes('abraco'), kept.characters.map(({ key }) => key)], [true, ['abraco']]);
  const stranger = await mine(await newPerson('Hugo'));
  assert.deepEqual([stranger.characters.includes('abraco'), stranger.kept.characters], [false, []]);
  // Um bloqueado não entra pela porta da corrida.
  await setItem('embananado', { unlock: 'price', amount: 900 });
  await call(201, 'POST', `${GAME}/runs`, { engineRevision: ENGINE_REVISION, character: 'embananado' }, gil.token);
  assert.equal((await mine(gil)).characters.includes('embananado'), false);
  await setItem('abraco', { isEnabled: true });
  await setItem('embananado', { unlock: 'free' });
});

test('the team can force the open games to update', options, async () => {
  const version = () => call(200, 'GET', '/elementario/games/infinito/version', undefined, null);
  const before = await version();
  await save(({ config }) => { config.rules.coinPoints += 1; });
  const saved = await version();
  assert.deepEqual([saved.release, saved.settings !== before.settings], [before.release, true]);
  const { release, releasedAt } = await call(200, 'POST', '/games/infinito/release');
  assert.ok(releasedAt);
  assert.deepEqual([(await version()).release, release], [before.release + 1, before.release + 1]);
  assert.equal((await call(200, 'GET', '/elementario/games/infinito', undefined, null)).version.release, release);
  await save(({ config }) => { config.rules.coinPoints -= 1; });
});

test('whoever completes the word falls on the run of another person, who is told', options, async () => {
  const { trainRivals } = require('../dist/modules/games/games.training.js');
  const rules = (changes) => save(({ config }) => { Object.assign(config.rules, changes); });
  const { letterEvery, trainingRivals } = (await call(200, 'GET', '/games/infinito')).config.rules;
  const [leo, nina] = [await newPerson('Leo'), await newPerson('Nina')];
  await pool.query('DELETE FROM gamification.tb_game_ghost');
  await rules({ letterEvery: 6 });
  // As de treino cobrem a falta de pessoas, dizem que são treino e não se repetem.
  assert.deepEqual([await trainRivals([450, 700]), await trainRivals([450, 700])], [2, 0]);
  const { rivals } = await call(201, 'POST', `${GAME}/runs`, { engineRevision: ENGINE_REVISION }, nina.token);
  assert.deepEqual(rivals.map(({ name, isTraining, isDead }) => [name, isTraining, isDead]), [['Treino', true, true], ['Treino', true, true]]);
  await rules({ trainingRivals: 0 });
  assert.deepEqual((await call(201, 'POST', `${GAME}/runs`, { engineRevision: ENGINE_REVISION }, nina.token)).rivals, []);
  // Sem letras, Leo corre longe na própria pista e vira rival.
  await rules({ letterEvery: 0 });
  const ghosts = async () => (await pool.query('SELECT COUNT(*)::int AS total FROM gamification.tb_game_ghost WHERE NOT is_training')).rows[0].total;
  for (let index = 0; index < 6 && !(await ghosts()); index += 1) { await race(leo, { error: 0 }); await new Promise((resolve) => { setTimeout(resolve, 150); }); }
  assert.ok(await ghosts());
  // A mesma pista com as letras ligadas: o que só muda pontos e tempos não separa as corridas.
  await rules({ letterEvery: 6, entryReach: 2000 });
  let met = null;
  for (let index = 0; index < 8 && !met; index += 1) { const run = await race(nina, { error: 0, maxTicks: 60 * 45 }); assert.equal(run.outcome.status, 'approved'); if (run.outcome.invaded[0]) met = run; }
  assert.ok(met);
  assert.deepEqual([met.outcome.invaded, met.outcome.score], [met.result.invaded, met.result.score]);
  const { invasions } = await mine(leo);
  assert.deepEqual([invasions.total, invasions.last.name, invasions.last.hasPassed], [1, 'Nina', Boolean(met.outcome.invaded[0] & 2)]);
  assert.equal((await mine(nina)).invasions.total, 0);
  const replay = await call(200, 'GET', `/game-runs/${met.id}/replay`);
  assert.equal(replay.rivals.length, 1);
  // Quem não aparece nos rankings também não aparece para ser invadido.
  await call(200, 'PUT', `${GAME}/visibility`, { isVisible: false }, leo.token);
  assert.deepEqual((await call(201, 'POST', `${GAME}/runs`, { engineRevision: ENGINE_REVISION }, nina.token)).rivals.filter(({ name }) => name === 'Leo'), []);
  await rules({ letterEvery, trainingRivals, entryReach: 500 });
});

test('the scores of revision 4 are corrected once, and only by the script', options, async () => {
  const { execFileSync } = require('node:child_process');
  const old = require('../database/game-scores-r4/engine.cjs');
  const run = (...args) => execFileSync(process.execPath, ['database/fix-game-scores.cjs', ...args], { encoding: 'utf8', env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  const clean = () => { for (const name of require('node:fs').readdirSync('.')) if (name.startsWith(`placares-${process.env.DB_NAME}-`)) require('node:fs').unlinkSync(name); };
  const ivo = await newPerson('Ivo');
  const { id } = await call(201, 'POST', `${GAME}/runs`, { engineRevision: ENGINE_REVISION }, ivo.token);
  const { rules, seed } = (await pool.query('SELECT k.rules, r.seed::float8 AS seed FROM gamification.tb_game_run r JOIN gamification.tb_game_rules k ON k.hash = r.fk_rules WHERE id_run = $1', [id])).rows[0];
  const right = old.simulate(rules, seed, [], 100).result();
  await pool.query(`UPDATE gamification.tb_game_run SET engine_revision = 4, status = 'approved', inputs = '{}', ticks = 100, rivals = '{}', score = 9000, haul = 8000, points = 150, metres = $2, finished_at = NOW() WHERE id_run = $1`, [id, right.metres]);
  await pool.query('UPDATE gamification.tb_game_player SET points = 160 WHERE fk_id_user = $1', [ivo.userId]);
  const state = async () => (await pool.query('SELECT r.score, r.points, r.original_score AS "before", p.points AS balance FROM gamification.tb_game_run r JOIN gamification.tb_game_player p USING (fk_id_user) WHERE id_run = $1', [id])).rows[0];
  try {
    assert.match(run(), /1 corrida\(s\) a corrigir/);
    assert.deepEqual(await state(), { score: 9000, points: 150, before: null, balance: 160 }, 'sem --confirm nada muda');
    // Quem gastou o que não devia ter ganho espera a decisão da equipe.
    await pool.query('UPDATE gamification.tb_game_player SET points = 5 WHERE fk_id_user = $1', [ivo.userId]);
    assert.throws(() => run(`--confirm=${process.env.DB_NAME}`), /Nada foi gravado/);
    assert.equal((await state()).score, 9000);
    await pool.query('UPDATE gamification.tb_game_player SET points = 160 WHERE fk_id_user = $1', [ivo.userId]);
    run(`--confirm=${process.env.DB_NAME}`);
    const { rewards } = (await call(200, 'GET', '/games/infinito')).config;
    const points = Math.min(Math.floor(right.score / rewards.scorePerPoint), rewards.maxPointsPerRun);
    assert.deepEqual(await state(), { score: right.score, points, before: 9000, balance: 10 + points });
    assert.match(run(), /0 corrida\(s\) a corrigir/);
  } finally { clean(); }
});

// Prêmios, músicas, missões e apoiadores ------------------------------------------------------------------------------

/** Uma corrida que já acabou, sem jogar. */
async function finished(person, { status = 'approved', metres = 900, score = 1500, stage = 4, captured = [3, 1, 0, 0, 0, 1] } = {}) {
  const run = await call(201, 'POST', `${GAME}/runs`, { engineRevision: ENGINE_REVISION }, person.token);
  await pool.query(`UPDATE gamification.tb_game_run SET status = $2, metres = $3, score = $4, stage = $5, captured = $6, coins = 40, points = 10, ticks = 600, claimed_score = $4, finished_at = NOW() - INTERVAL '2 minutes' WHERE id_run = $1`, [run.id, status, metres, score, stage, captured]);
  return run.id;
}
const wallet = async ({ userId }) => (await pool.query('SELECT coupons, stars FROM gamification.tb_fortcards_player WHERE fk_id_user = $1', [userId])).rows[0];

test('prizes found in the race go to FortCards once, and leave when the team refuses the run', options, async () => {
  const { transaction } = require('../dist/infra/database/transaction.js');
  const { keepPrizes, payPending, payRun, prizesLeft } = require('../dist/modules/games/games.prizes.js');
  const { findGame } = require('../dist/modules/games/games.store.js');
  await save(({ config }) => { config.prizes = { isEnabled: true, items: [{ key: 'coupon', isEnabled: true, chance: 100, amount: 2, perDay: 1 }, { key: 'star', isEnabled: true, chance: 100, amount: 1, perDay: 3 }, { key: 'card', isEnabled: true, chance: 100, amount: 1, perDay: 1 }] }; });
  const { config } = await findGame('infinito');
  const rosa = await newPerson('Rosa');
  assert.deepEqual((await call(201, 'POST', `${GAME}/runs`, { engineRevision: ENGINE_REVISION }, rosa.token)).rules.prizes, [100, 100, 100]);
  const run = await finished(rosa);
  await transaction((client) => keepPrizes(client, run, rosa.userId, [1, 1, 1], config));
  assert.deepEqual(await prizesLeft(rosa.userId, config), ['star']);
  assert.deepEqual((await call(201, 'POST', `${GAME}/runs`, { engineRevision: ENGINE_REVISION }, rosa.token)).rules.prizes, [0, 100, 0]);
  await payPending();
  const once = await wallet(rosa);
  const { prizes } = await payRun(run);
  assert.equal(prizes.length, 3);
  assert.deepEqual(await wallet(rosa), once, 'repetir não paga de novo');
  // Sem card para dar neste banco, vai um cupom no lugar.
  assert.deepEqual([once.stars, once.coupons >= 2], [1, true]);
  const { items } = await call(200, 'GET', `/game-runs?status=approved&search=${rosa.username}`);
  assert.equal(items.find(({ id }) => id === run).stage, 4);
  await call(200, 'POST', `/game-runs/${run}/decision`, { action: 'reject' });
  assert.deepEqual((await wallet(rosa)).stars, 0);
  await call(200, 'POST', `/game-runs/${run}/decision`, { action: 'approve' });
  assert.deepEqual((await wallet(rosa)).stars, 1);
  // O que espera a conferência não é pago.
  const waiting = await finished(rosa, { status: 'review' });
  await transaction((client) => keepPrizes(client, waiting, rosa.userId, [0, 1, 0], config));
  await payPending();
  assert.equal((await wallet(rosa)).stars, 1);
  await call(200, 'POST', `/game-runs/${waiting}/decision`, { action: 'approve' });
  assert.equal((await wallet(rosa)).stars, 2);
});

test('quests of the games count approved races and pay with the run', options, async () => {
  const sara = await newPerson('Sara');
  const quests = [];
  for (const [kind, target] of [['game_run', 2], ['game_metres', 1500], ['game_stage', 5], ['game_legend', 1], ['game_score', 999999], ['game_word', 2], ['game_invade', 2], ['game_overtake', 1], ['game_win', 1]]) {
    quests.push(await call(201, 'POST', '/fortcards/quests', { kind, title: `Teste ${kind}`, target, rewardCoin: 'star', rewardAmount: 1, isActive: true, isRetroactive: true }));
  }
  const { payRun } = require('../dist/modules/games/games.prizes.js');
  const done = async (run) => (await payRun(run)).quests.map(({ kind }) => kind).filter((kind) => kind.startsWith('game_')).sort();
  // As de poucos metros e as que esperam a equipe não contam.
  await finished(sara, { metres: 40 }); await finished(sara, { status: 'review' });
  assert.deepEqual(await done(await finished(sara)), ['game_legend', 'game_stage']);
  assert.deepEqual(await done(await finished(sara)), ['game_metres', 'game_run']);
  assert.deepEqual(await done(await finished(sara)), []);
  // O mesmo rival conta uma vez por dia; as corridas de treino contam todas as vezes.
  const [raul, tina] = [await newPerson('Raul'), await newPerson('Tina')];
  const met = async (rivals, invaded, words) => { const id = await finished(sara); await pool.query('UPDATE gamification.tb_game_run SET rivals = $2, invaded = $3, words = $4 WHERE id_run = $1', [id, rivals, invaded, words]); return done(id); };
  const [first, again, other] = [await finished(raul), await finished(raul), await finished(tina)];
  assert.deepEqual(await met([first], [1], 1), []);
  assert.deepEqual(await met([again], [3], 1), ['game_overtake', 'game_word']);
  assert.deepEqual(await met([other], [5], 0), ['game_invade', 'game_win']);
  assert.ok((await wallet(sara)).stars >= 4);
  for (const { id } of quests) await fetch(`${base}/fortcards/quests/${id}`, { method: 'DELETE', headers: { authorization: `Bearer ${admin}` } });
});

test('the panel adds characters and musics, which points can buy', options, async () => {
  await save(({ config }) => {
    config.characters.unshift({ key: 'gato', name: 'Gato', isEnabled: true, unlock: 'free', amount: 1, animation: 'spin' });
    config.tracks = [{ key: 'rock', name: 'Rock', isEnabled: true, unlock: 'price', amount: 50 }, { key: 'calma', name: 'Calma', isEnabled: true, unlock: 'free', amount: 1 }];
    Object.assign(config.assets, { 'players/gato': '/uploads/images/gato.webp', 'music/rock': '/uploads/audio/rock.mp3', 'music/calma': '/uploads/audio/calma.mp3' });
  });
  const site = await call(200, 'GET', '/elementario/games/infinito', undefined, null);
  assert.deepEqual([site.characters[0], site.tracks.map(({ key }) => key), site.assets['music/rock']], [{ key: 'gato', name: 'Gato', unlock: 'free', amount: 1, animation: 'spin', hint: '' }, ['rock', 'calma'], '/uploads/audio/rock.mp3']);
  const tito = await newPerson('Tito');
  assert.deepEqual((await mine(tito)).tracks, ['calma']);
  await call(409, 'POST', `${GAME}/tracks`, { track: 'rock' }, tito.token);
  await pool.query('INSERT INTO gamification.tb_game_player (fk_id_user, points) VALUES ($1, 60) ON CONFLICT (fk_id_user) DO UPDATE SET points = 60', [tito.userId]);
  const bought = await call(200, 'POST', `${GAME}/tracks`, { track: 'rock' }, tito.token);
  assert.deepEqual([bought.points, bought.tracks], [10, ['rock', 'calma']]);
  await call(409, 'POST', `${GAME}/tracks`, { track: 'rock' }, tito.token);
  await call(409, 'POST', `${GAME}/tracks`, { track: 'outra' }, tito.token);
  // Duas contas que viram uma: a música comprada nas duas volta em pontos.
  const { transaction } = require('../dist/infra/database/transaction.js');
  const { mergeGames } = require('../dist/modules/games/games.store.js');
  const ugo = await newPerson('Ugo');
  await pool.query('INSERT INTO gamification.tb_game_player (fk_id_user, points) VALUES ($1, 50) ON CONFLICT (fk_id_user) DO UPDATE SET points = 50', [ugo.userId]);
  await call(200, 'POST', `${GAME}/tracks`, { track: 'rock' }, ugo.token);
  await transaction((client) => mergeGames(client, ugo.userId, tito.userId));
  assert.equal((await mine(tito)).points, 60);
  await save(({ config }) => { config.characters.shift(); config.tracks = []; for (const key of ['players/gato', 'music/rock', 'music/calma']) delete config.assets[key]; });
});

test('a game out of the site is only played in Telegram', options, async () => {
  await save((input) => { input.isOnSite = false; });
  assert.deepEqual(await call(200, 'GET', '/elementario/games', undefined, null), []);
  const vera = await newPerson('Vera');
  await call(409, 'POST', `${GAME}/runs`, { engineRevision: ENGINE_REVISION }, vera.token);
  await call(201, 'POST', `${GAME}/runs`, { engineRevision: ENGINE_REVISION }, (await open(vera, groupOf())).token);
  await save((input) => { input.isOnSite = true; });
  assert.equal((await call(200, 'GET', '/elementario/games', undefined, null)).length, 1);
});

test('every supporter code of the games gets a character, with what the panel chose first', options, async () => {
  const [one, two] = [await call(201, 'POST', '/contents/supporter-codes', { code: `UM${crypto.randomInt(1e9)}`, ownerName: 'Um' }), await call(201, 'POST', '/contents/supporter-codes', { code: `DOIS${crypto.randomInt(1e9)}`, ownerName: 'Dois' })];
  await save(({ config }) => { config.supporters = { inFooter: true, hasScreen: true, items: [{ codeId: two.id, isEnabled: true, character: 'demi', animation: 'celebrate', message: 'Vem de {{codigo}}!' }] }; });
  const panel = await call(200, 'GET', '/games/infinito');
  assert.ok(panel.supporterCodes.some(({ id }) => id === one.id));
  const { supporters } = await call(200, 'GET', '/elementario/games/infinito', undefined, null);
  assert.deepEqual([supporters.codes[0].code, supporters.codes[0].character, supporters.codes[0].message], [two.code, 'demi', 'Vem de {{codigo}}!']);
  assert.ok(supporters.codes.some(({ code, character }) => code === one.code && character));
  // No rodapé: trocando a cada tantos minutos, ou um fixo.
  assert.deepEqual([supporters.rotateMinutes, supporters.fixedCode], [1, null]);
  const footer = async (changes) => { await save(({ config }) => { Object.assign(config.supporters, changes); }); const { supporters: shown } = await call(200, 'GET', '/elementario/games/infinito', undefined, null); return [shown.rotateMinutes, shown.fixedCode]; };
  assert.deepEqual(await footer({ footerMode: 'rotate', rotateMinutes: 15 }), [15, null]);
  assert.deepEqual(await footer({ footerMode: 'fixed', fixedCodeId: one.id }), [15, one.code]);
  assert.deepEqual(await footer({ fixedCodeId: 0 }), [15, two.code]);
  // Só os liberados para os jogos em Comunidade > Códigos de apoiador, no jogo e no painel.
  await call(400, 'PUT', '/contents/supporter-placements/games', { mode: 'fixed', codeIds: [one.id] });
  await call(200, 'PUT', '/contents/supporter-placements/games', { mode: 'group', codeIds: [one.id] });
  assert.deepEqual((await call(200, 'GET', '/games/infinito')).supporterCodes.map(({ id }) => id), [one.id]);
  assert.deepEqual((await call(200, 'GET', '/elementario/games/infinito', undefined, null)).supporters.codes.map(({ code }) => code), [one.code]);
  assert.equal((await call(200, 'GET', '/contents/supporter-placements')).find(({ placement }) => placement === 'games').mode, 'group');
  await call(200, 'PUT', '/contents/supporter-placements/games', { mode: 'all' });
  await save(({ config }) => { config.supporters.items = [{ ...config.supporters.items[0], isEnabled: false }]; });
  assert.ok(!(await call(200, 'GET', '/elementario/games/infinito', undefined, null)).supporters.codes.some(({ code }) => code === two.code));
  await save(({ config }) => { config.supporters = { inFooter: false, hasScreen: false, items: [] }; });
  assert.deepEqual((await call(200, 'GET', '/elementario/games/infinito', undefined, null)).supporters.codes, []);
});

test('parachutes are opened like the songs, and go along when two accounts are joined', options, async () => {
  const layer = { key: 'x-a', name: 'Nuvens', imageUrl: '/uploads/images/n.webp', isEnabled: true, speed: 20, drift: 6, rise: 10, sway: 0, height: 40, bottom: 50, gap: 0, opacity: 90 };
  const art = 'https://fortnite-api.com/images/cosmetics/br/glider_id_001/icon.png';
  await save(({ config }) => {
    config.gliders = [{ key: 'asa', name: 'Asa', isEnabled: true, unlock: 'price', amount: 50 }, { key: 'guarda-chuva', name: 'Guarda-chuva', isEnabled: true, unlock: 'free', amount: 1 }];
    config.assets = { ...config.assets, 'gliders/asa': art, 'gliders/guarda-chuva': '/uploads/images/g.webp' };
    config.sprites = { 'gliders/guarda-chuva': { frames: 4, fps: 8, size: 110 } };
    config.scenes = { gelo: [layer] };
  });
  const site = await call(200, 'GET', '/elementario/games/infinito', undefined, null);
  assert.deepEqual([site.gliders.map(({ key }) => key), site.assets['gliders/asa'], site.sprites['gliders/guarda-chuva'].frames, site.scenes.gelo[0].asset, site.assets['scenes/gelo/layer-x-a']], [['asa', 'guarda-chuva'], art, 4, 'scenes/gelo/layer-x-a', layer.imageUrl]);
  const [lia, leo] = [await newPerson('Lia'), await newPerson('Leo')];
  assert.deepEqual((await mine(lia)).gliders, ['guarda-chuva']);
  await call(409, 'POST', `${GAME}/gliders`, { glider: 'asa' }, lia.token);
  await pool.query(`INSERT INTO gamification.tb_game_player (fk_id_user, points) VALUES ($1, 60), ($2, 60) ON CONFLICT (fk_id_user) DO UPDATE SET points = 60`, [lia.userId, leo.userId]);
  const bought = await call(200, 'POST', `${GAME}/gliders`, { glider: 'asa' }, lia.token);
  assert.deepEqual([bought.points, bought.gliders], [10, ['asa', 'guarda-chuva']]);
  await call(409, 'POST', `${GAME}/gliders`, { glider: 'asa' }, lia.token);
  await call(200, 'POST', `${GAME}/gliders`, { glider: 'asa' }, leo.token);
  const { transaction } = require('../dist/infra/database/transaction.js');
  const { eraseGames, mergeGames } = require('../dist/modules/games/games.store.js');
  await transaction((client) => mergeGames(client, lia.userId, leo.userId));
  const joined = await mine(leo);
  assert.deepEqual([joined.points, joined.gliders], [70, ['asa', 'guarda-chuva']]);
  await transaction((client) => eraseGames(client, leo.userId));
  assert.deepEqual((await mine(leo)).gliders, ['guarda-chuva']);
  await call(400, 'PUT', '/games/infinito', { ...(({ title, description, config }) => ({ title, description, config: { ...config, scenes: { gelo: [layer, layer] } } }))(await call(200, 'GET', '/games/infinito')), imageUrl: null, isEnabled: true });
  await save(({ config }) => { config.gliders = []; config.scenes = {}; config.sprites = {}; config.assets = {}; });
});

const PHONE = 'Mozilla/5.0 (Linux; Android 14) Mobile';
const PC = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';
/** Uma corrida aprovada, com o aparelho dito pelo navegador no começo e no fim. */
async function raceOn(person, agent, { start, finish } = {}) {
  const response = await fetch(`${base}${GAME}/runs`, { method: 'POST', headers: { authorization: `Bearer ${person.token}`, 'content-type': 'application/json', 'user-agent': agent }, body: JSON.stringify({ engineRevision: ENGINE_REVISION, ...(start ? { device: start } : {}) }) });
  assert.equal(response.status, 201);
  const run = await response.json();
  const { inputs, result } = playAs(run.rules, run.seed, 2, 60 * 9, run.rivals);
  await pool.query(`UPDATE gamification.tb_game_run SET started_at = NOW() - $2 * INTERVAL '1 second' WHERE id_run = $1`, [run.id, result.ticks / 60 + 2]);
  const outcome = await call(200, 'POST', `/elementario/me/game-runs/${run.id}/finish`, { ticks: result.ticks, score: result.score, inputs, pausedMs: 0, pauses: 0, ...(finish ? { device: finish } : {}) }, person.token);
  assert.equal(outcome.status, 'approved');
  return { id: run.id, outcome, ...(await pool.query('SELECT device, is_ranked FROM gamification.tb_game_run WHERE id_run = $1', [run.id])).rows[0] };
}

test('a run on a computer stays out of the ranking of a group, and the site has its own', options, async () => {
  await useTelegram();
  const place = groupOf();
  const [phone, computer, keyboard, visitor] = [await open(await newPerson('Fone'), place), await open(await newPerson('Mesa'), place), await open(await newPerson('Teclado'), place), await newPerson('Visita')];
  scores.length = 0;
  const first = await raceOn(phone, PHONE, { start: 'mobile', finish: 'mobile' });
  const second = await raceOn(computer, PC, { start: 'mobile', finish: 'mobile' });
  const third = await raceOn(keyboard, PHONE, { start: 'mobile', finish: 'desktop' });
  const fourth = await raceOn(visitor, PC);
  assert.deepEqual([first, second, third, fourth].map(({ device, is_ranked, outcome }) => [device, is_ranked, outcome.isRanked]), [['mobile', true, true], ['desktop', false, false], ['desktop', false, false], ['desktop', true, true]]);
  assert.ok(second.outcome.points > 0, 'continua valendo pontos');
  const ranking = await chatRanking(computer);
  assert.deepEqual([ranking.isPhoneOnly, ranking.entries.map(({ name, device }) => [name, device])], [true, [['Fone', 'mobile']]]);
  await until(() => scores.length);
  assert.deepEqual([...new Set(scores.map(({ userId }) => userId))], [phone.telegramUserId]);

  const names = async (query) => (await call(200, 'GET', `/elementario/games/infinito/ranking?period=all&${query}`, undefined, null)).map(({ name }) => name);
  const [site, telegram] = [await names('place=site'), await names('place=telegram')];
  assert.ok(site.includes('Visita') && !site.includes('Fone'));
  assert.ok(telegram.includes('Fone') && !telegram.includes('Visita') && !telegram.includes('Mesa'));
  const onComputer = await call(200, 'GET', `/game-runs?game=infinito&device=desktop&search=Teclado`);
  assert.deepEqual(onComputer.items.map(({ device, isRanked, origin }) => [device, isRanked, origin]), [['desktop', false, 'telegram']]);
  const board = (await call(200, 'GET', '/games/infinito/groups'))[0];
  assert.deepEqual([board.kind, board.botId, board.chatInstance, board.chatId], ['site', 'site', 'site', null]);
  assert.ok((await call(200, 'GET', '/game-runs?botId=site&chatInstance=site&search=Visita')).items.some(({ origin }) => origin === 'site'));

  await save((input) => { input.config.ranking.groupDevice = 'all'; });
  assert.equal((await raceOn(computer, PC)).is_ranked, true);
  assert.equal((await chatRanking(computer)).isPhoneOnly, false);
  await save((input) => { input.config.ranking.groupDevice = 'mobile'; });
});

test('resetting the site and a new season clear every ranking and record, and can be undone', options, async () => {
  const place = groupOf();
  const [talker, visitor] = [await open(await newPerson('Conversa'), place), await newPerson('Temporada')];
  const [there, here] = [await raceOn(talker, PHONE), await raceOn(visitor, PHONE)];
  const names = async (where) => (await call(200, 'GET', `/elementario/games/infinito/ranking?period=all&place=${where}`, undefined, null)).map(({ name }) => name);
  const reset = await call(200, 'POST', '/games/infinito/groups/site/site/reset');
  assert.deepEqual([reset.kind, reset.runs, (await mine(visitor)).best, await names('site')], ['site', 0, 0, []]);
  assert.ok((await names('telegram')).includes('Conversa'), 'os grupos não mudam');
  const [closed] = await call(200, 'GET', '/games/infinito/groups/site/site/history');
  await call(200, 'POST', `/games/infinito/groups/site/site/history/${closed.id}/restore`, { updatesTelegram: false });
  assert.equal((await mine(visitor)).best, here.outcome.score);

  const before = [(await mine(talker)).points, (await mine(visitor)).points];
  assert.ok(before.every((points) => points > 0));
  const season = await call(201, 'POST', '/games/infinito/seasons', { clearsPoints: true });
  assert.ok(season.boards >= 2 && season.people >= 2 && season.points >= before[0] + before[1]);
  for (const person of [talker, visitor]) { const now = await mine(person); assert.deepEqual([now.points, now.best, now.earnedPoints > 0], [0, 0, true]); }
  assert.deepEqual([await names('site'), await names('telegram')], [[], []]);
  await until(() => scores.some(({ userId, score, force }) => userId === talker.telegramUserId && score === 0 && force));

  const undone = await call(200, 'POST', `/games/infinito/seasons/${season.id}/restore`);
  assert.notEqual(undone.restoredAt, null);
  await call(409, 'POST', `/games/infinito/seasons/${season.id}/restore`);
  assert.deepEqual([(await mine(talker)).points, (await mine(visitor)).points], before);
  assert.deepEqual([(await mine(talker)).best, (await mine(visitor)).best], [there.outcome.score, here.outcome.score]);
  const kept = await call(201, 'POST', '/games/infinito/seasons', { clearsPoints: false });
  assert.deepEqual([kept.people, (await mine(talker)).points], [0, before[0]]);
  assert.equal((await call(200, 'GET', '/games/infinito/seasons'))[0].id, kept.id);
});

test('the team sees what other values would give to the last runs, without changing them', options, async () => {
  const { config: { rules, rewards } } = await call(200, 'GET', '/games/infinito');
  const same = await call(200, 'POST', '/games/infinito/score-trial', { rules, rewards });
  assert.ok(same.runs > 0);
  const double = await call(200, 'POST', '/games/infinito/score-trial', { rules: { ...rules, pointsPerMetre: rules.pointsPerMetre * 2, startSpeed: 700, maxSpeed: 1000 }, rewards });
  assert.equal(double.runs, same.runs);
  assert.ok(double.after.top > same.after.top && double.before.top === same.before.top);
  assert.equal(double.parts.distance + double.parts.haul + double.parts.style, 100);
  assert.deepEqual(double.examples.map(({ metres }) => metres > 0), double.examples.map(() => true));
});

test('a partida guarda como a tela estava, e o painel liga e desliga o bloqueio do celular deitado', options, async () => {
  const vera = await newPerson('Vera');
  const run = await race(vera, { maxTicks: 600, changes: { orientation: 'mixed' } });
  const old = await race(vera, { maxTicks: 600 });
  const { items } = await call(200, 'GET', `/game-runs?search=Vera`);
  assert.deepEqual([run, old].map(({ id }) => items.find((item) => item.id === id).orientation), ['mixed', null]);
  assert.equal((await call(200, 'GET', '/elementario/games/infinito', undefined, null)).portraitOnly, true);
  const { title, description, imageUrl, isEnabled, config } = await call(200, 'GET', '/games/infinito');
  const save = (ranking) => call(200, 'PUT', '/games/infinito', { title, description, imageUrl, isEnabled, config: { ...config, ranking } });
  assert.deepEqual((await save({ groupDevice: 'all', portraitOnly: false })).config.ranking, { groupDevice: 'all', portraitOnly: false });
  // Um painel de antes não manda a opção: ela fica como estava.
  assert.deepEqual((await save({ groupDevice: 'mobile' })).config.ranking, { groupDevice: 'mobile', portraitOnly: false });
  assert.equal((await call(200, 'GET', '/elementario/games/infinito', undefined, null)).portraitOnly, false);
  await save(config.ranking);
});
