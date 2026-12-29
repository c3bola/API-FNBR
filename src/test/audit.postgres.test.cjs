// Requer um banco local descartável criado por `npm run db:reset`:
// CORE_TEST_DATABASE=<nome igual a DB_NAME> node --test test/audit.postgres.test.cjs
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const { once } = require('node:events');
const { after, before, test } = require('node:test');

const enabled = Boolean(process.env.CORE_TEST_DATABASE)
  && process.env.CORE_TEST_DATABASE === process.env.DB_NAME
  && ['127.0.0.1', 'localhost'].includes(process.env.DB_HOST);
const options = { skip: !enabled && 'CORE_TEST_DATABASE não configurado' };
const OWNER = 121823278;

let server; let gateway; let base; let pool; let adminToken; let settled;
const gatewayCalls = [];

async function call(method, url, body, token, headers = {}) {
  const response = await fetch(base + url, {
    method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body && JSON.stringify(body) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined };
}
async function expect(status, promise) {
  const result = await promise;
  assert.equal(result.status, status, JSON.stringify(result.body));
  await settled();
  return result.body;
}
const panel = (status, method, url, body) => expect(status, call(method, url, body, adminToken));
const bot = (status, method, url, body, headers) => expect(status, call(method, url, body, process.env.FNBR_API_TOKEN, headers));
const latest = async (query = '') => (await panel(200, 'GET', `/audit/events${query}`)).events[0];
const newGroup = () => panel(201, 'POST', '/groups', { name: `Grupo ${crypto.randomUUID().slice(0, 8)}`, platformId: `-100${700000000 + crypto.randomInt(90_000_000)}`, type: 'supergroup' });
const today = async (back = 0) => (await pool.query(`SELECT ((CURRENT_TIMESTAMP AT TIME ZONE 'America/Sao_Paulo')::date - $1::int)::text AS day`, [back])).rows[0].day;

before(async () => {
  if (!enabled) return;
  gateway = http.createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk)).on('end', () => {
      gatewayCalls.push({ url: request.url, body: JSON.parse(Buffer.concat(chunks).toString() || '{}') });
      response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    });
  }).listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  Object.assign(process.env, {
    NODE_ENV: 'development', JWT_SECRET: 'audit-test', FNBR_API_TOKEN: 'service-test', OPENAPI_VALIDATE_RESPONSES: '1',
    GATEWAY_URL: `http://127.0.0.1:${gateway.address().port}`, GATEWAY_SECRET: 'gateway-test' });
  ({ pool } = require('../dist/infra/database/postgres.config.js'));
  ({ auditSettled: settled } = require('../dist/modules/audit/audit.middleware.js'));
  server = require('../dist/apifnbr.js').default.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  adminToken = (await call('POST', '/auth/mock')).body.token;
});

after(async () => {
  if (!enabled) return;
  await new Promise((resolve) => server.close(resolve));
  await new Promise((resolve) => gateway.close(resolve));
  await pool.end();
});

test('the state of every rule can be read from the database', options, async () => {
  const { AUDIT_RULES } = require('../dist/modules/audit/audit.rules.js');
  for (const { method, path, target } of AUDIT_RULES.filter((rule) => rule.target)) {
    await pool.query(target.sql, target.params.map(() => '1')).catch((error) => assert.fail(`${method} ${path}: ${error.message}`));
  }
});

test('a change in the panel keeps who, what, before and after, and a refused one is not recorded', options, async () => {
  const command = (await pool.query(`SELECT c.id_command AS id, c.is_ephemeral AS "isEphemeral" FROM bot_engine.tb_command c JOIN bot_engine.tb_module m ON m.id_module = c.fk_id_module
    WHERE m.fk_id_bot = 'fortme' ORDER BY c.id_command LIMIT 1`)).rows[0];
  await panel(200, 'PUT', `/commands/${command.id}`, { isEphemeral: !command.isEphemeral });
  const event = await latest();
  assert.equal(event.summary, 'Alterou o comando');
  assert.equal(event.origin, 'panel');
  assert.ok(event.actorName && event.actorId);
  assert.match(event.target, /\(fortme\)$/);
  assert.deepEqual(event.changes, [{ field: 'resposta efêmera', before: command.isEphemeral ? 'sim' : 'não', after: command.isEphemeral ? 'não' : 'sim' }]);
  await panel(200, 'PUT', `/commands/${command.id}`, { isEphemeral: command.isEphemeral });

  const { id } = await latest();
  await panel(404, 'PUT', '/commands/999999', { isEphemeral: true });
  await panel(400, 'PUT', `/commands/${command.id}`, { isEphemeral: 'talvez' });
  assert.equal((await latest()).id, id);
});

test('what was created and deleted keeps its name, also after it is gone', options, async () => {
  const quest = await panel(201, 'POST', '/fortcards/quests', { code: `aud_${crypto.randomInt(1e6)}`, title: 'Missão da auditoria', description: '', kind: 'trade', rewardCoin: 'star', rewardAmount: 1, isActive: false, displayOrder: 1 })
    .catch((error) => assert.fail(error.message));
  assert.deepEqual([(await latest()).summary, (await latest()).target], ['Criou uma missão', 'Missão da auditoria']);
  await panel(204, 'DELETE', `/fortcards/quests/${quest.id}`);
  const removed = await latest('?area=fortcards');
  assert.deepEqual([removed.summary, removed.target], ['Excluiu uma missão', 'Missão da auditoria']);
  assert.ok(removed.changes.some((change) => change.before === 'Missão da auditoria' && change.after === null));
});

test('a command of the staff is recorded with its author; the routines of the bot are not', options, async () => {
  const group = await newGroup();
  const chatId = Number((await pool.query('SELECT platform_id FROM community.tb_comunidade WHERE id_comunidade = $1', [group.id])).rows[0].platform_id);
  await bot(200, 'PUT', `/bot-runtime/guardaoi/communities/${chatId}`, { id: chatId, type: 'supergroup', title: group.name });
  const { id } = await latest();
  await bot(200, 'PATCH', `/bot-runtime/guardaoi/communities/${chatId}`, { state: { isClosed: true } }, { 'x-telegram-actor': String(OWNER) });
  await bot(200, 'PATCH', `/bot-runtime/guardaoi/communities/${chatId}`, { config: { banVote: { status: true } } });
  assert.equal((await latest()).id, id);
  await bot(200, 'PATCH', `/bot-runtime/guardaoi/communities/${chatId}`, { config: { banVote: { status: false } } }, { 'x-telegram-actor': String(OWNER) });
  const event = await latest('?origin=bot');
  assert.deepEqual([event.summary, event.target, event.botId], ['Alterou o grupo pelo bot', group.name, 'guardaoi']);
  assert.ok(event.actorId);
  assert.ok(event.changes.some((change) => /banVote/.test(change.field) && change.before === 'sim' && change.after === 'não'), JSON.stringify(event.changes));
});

test('filters, access and the areas sent to Telegram', options, async () => {
  assert.equal((await panel(200, 'GET', '/audit/events?search=nada-com-este-nome')).events.length, 0);
  assert.equal((await panel(200, 'GET', `/audit/events?to=${await today(1)}`)).events.length, 0);
  assert.ok((await panel(200, 'GET', `/audit/events?from=${await today()}&to=${await today()}`)).events.length > 0);
  await panel(400, 'GET', '/audit/events?area=nao-existe');
  assert.equal((await call('GET', '/audit/events', undefined, 'x')).status, 401);

  await panel(200, 'PUT', '/audit/settings', { telegramAreas: ['groups'] });
  gatewayCalls.length = 0;
  const group = await newGroup();
  const sent = gatewayCalls.find((item) => item.url === '/internal/bots/guardaoi/log');
  assert.equal(sent.body.kind, 'auditoria');
  assert.ok(sent.body.html.includes(group.name));
  await panel(200, 'PUT', '/audit/settings', { telegramAreas: [] });
  gatewayCalls.length = 0;
  await newGroup();
  assert.ok(!gatewayCalls.some((item) => item.url.endsWith('/log')));
  const choices = await panel(200, 'GET', '/audit/options');
  assert.ok(choices.actors.length > 0 && choices.areas.length === 14);
});

test('message counts add up, a repeated batch counts once, and people are counted once a day', options, async () => {
  const [first, second] = [await newGroup(), await newGroup()];
  const chat = async (group) => Number((await pool.query('SELECT platform_id FROM community.tb_comunidade WHERE id_comunidade = $1', [group.id])).rows[0].platform_id);
  const [a, b] = [await chat(first), await chat(second)];
  const [day, yesterday] = [await today(), await today(1)];
  const [ana, bia] = [900000000 + crypto.randomInt(1e6), 910000000 + crypto.randomInt(1e6)];
  const member = (chatId, userId, name, when, messages) => ({ chatId, userId, name, day: when, messages, spacedMessages: 1 });
  const batch = {
    batchId: crypto.randomUUID(),
    groups: [{ chatId: a, day, hour: 0, messages: 5, joins: 2, leaves: 1 }, { chatId: b, day, hour: 0, messages: 3, joins: 0, leaves: 0 }, { chatId: a, day: yesterday, hour: 20, messages: 4, joins: 0, leaves: 0 }],
    members: [member(a, ana, 'Ana', day, 4), member(a, bia, 'Bia', day, 1), member(b, ana, 'Ana', day, 3), member(a, ana, 'Ana', yesterday, 4)] };
  assert.deepEqual(await bot(200, 'POST', '/bot-runtime/guardaoi/metrics', batch), { accepted: true });
  assert.deepEqual(await bot(200, 'POST', '/bot-runtime/guardaoi/metrics', batch), { accepted: false });
  await bot(200, 'POST', '/bot-runtime/guardaoi/metrics', { batchId: crypto.randomUUID(), groups: [{ chatId: a, day, hour: 0, messages: 1, joins: 0, leaves: 0 }], members: [member(a, ana, 'Ana Nova', day, 1)] });

  const one = await panel(200, 'GET', `/metrics/groups?days=7&groupId=${first.id}`);
  assert.deepEqual(one.totals, { messages: 10, previousMessages: null, activeMembers: 2, joins: 2, leaves: 1 });
  assert.equal(one.since, yesterday);
  assert.deepEqual(one.daily.map((item) => [item.date, item.messages, item.activeMembers]), [[yesterday, 4, 1], [day, 6, 2]]);
  assert.deepEqual(one.topMembers.map((item) => [item.name, item.messages, item.activeDays]), [['Ana Nova', 9, 2], ['Bia', 1, 1]]);
  assert.equal(one.hours.reduce((total, item) => total + item.messages, 0), 10);
  const all = await panel(200, 'GET', '/metrics/groups?days=7');
  assert.equal(all.topMembers.find((item) => item.telegramId === ana).messages, 12);
  assert.equal(all.groups.find((item) => item.id === second.id).messages, 3);
  assert.equal(all.daily.at(-1).activeMembers >= 2, true);
  await panel(404, 'GET', `/metrics/groups?groupId=${crypto.randomUUID()}`);
  await bot(400, 'POST', '/bot-runtime/guardaoi/metrics', { ...batch, members: [{ ...batch.members[0], text: 'conteúdo' }] });
});

test('the retention deletes what passed 12 months and keeps the totals of the group', options, async () => {
  const { applyRetention } = require('../dist/modules/audit/retention.js');
  const chat = -crypto.randomInt(1e9);
  await pool.query(`INSERT INTO audit.tb_event (origin, area, action, summary, created_at) VALUES ('system', 'system', 'teste', 'antigo', NOW() - INTERVAL '366 days'), ('system', 'system', 'teste', 'recente', NOW() - INTERVAL '300 days')`);
  await pool.query(`INSERT INTO metrics.tb_member_day VALUES ($1, 1, CURRENT_DATE - 370, 5, 1), ($1, 2, CURRENT_DATE - 300, 5, 1)`, [chat]);
  await pool.query(`INSERT INTO metrics.tb_group_hour VALUES ($1, CURRENT_DATE - 370, 1, 5, 0, 0)`, [chat]);
  await pool.query(`INSERT INTO metrics.tb_person VALUES (1, 'Antiga') ON CONFLICT DO NOTHING`);
  await applyRetention();
  assert.deepEqual((await pool.query(`SELECT summary FROM audit.tb_event WHERE action = 'teste'`)).rows, [{ summary: 'recente' }]);
  assert.deepEqual((await pool.query('SELECT telegram_user_id::int AS id FROM metrics.tb_member_day WHERE chat_id = $1', [chat])).rows, [{ id: 2 }]);
  assert.equal((await pool.query('SELECT 1 FROM metrics.tb_group_hour WHERE chat_id = $1', [chat])).rowCount, 1);
  assert.equal((await pool.query('SELECT 1 FROM metrics.tb_person WHERE telegram_user_id = 1')).rowCount, 0);
  await pool.query(`DELETE FROM audit.tb_event WHERE action = 'teste'`);
});
