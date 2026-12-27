// Requer um banco local descartável criado por `npm run db:reset`:
// CORE_TEST_DATABASE=<nome igual a DB_NAME> node --test test/groups.postgres.test.cjs
// As respostas também são conferidas com o OpenAPI (OPENAPI_VALIDATE_RESPONSES).
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { after, before, test } = require('node:test');

const enabled = Boolean(process.env.CORE_TEST_DATABASE)
  && process.env.CORE_TEST_DATABASE === process.env.DB_NAME
  && ['127.0.0.1', 'localhost'].includes(process.env.DB_HOST);
const options = { skip: !enabled && 'CORE_TEST_DATABASE não configurado' };

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const OWNER = 121823278;
const unique = () => 700000000 + crypto.randomInt(90_000_000);

let server; let gateway; let base; let pool; let adminToken; let uploads;
const gatewayCalls = [];
let gatewayReply = () => ({ status: 200, body: {} });

async function call(method, url, body, token) {
  const isForm = body instanceof FormData;
  const response = await fetch(base + url, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body && !isForm ? { 'content-type': 'application/json' } : {}) },
    body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined };
}
async function expect(status, promise) {
  const result = await promise;
  assert.equal(result.status, status, JSON.stringify(result.body));
  return result.body;
}
const panel = (status, method, url, body) => expect(status, call(method, url, body, adminToken));
const bot = (status, method, url, body) => expect(status, call(method, url, body, process.env.FNBR_API_TOKEN));
const group = async (extra = {}) => panel(201, 'POST', '/groups', { name: 'Grupo', platformId: `-100${unique()}`, type: 'supergroup', ...extra });

before(async () => {
  if (!enabled) return;
  uploads = fs.mkdtempSync(path.join(os.tmpdir(), 'fnbr-uploads-'));
  gateway = http.createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk)).on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
      gatewayCalls.push({ url: request.url, body, authorization: request.headers.authorization });
      const reply = gatewayReply(request.url, body);
      response.writeHead(reply.status, { 'content-type': 'application/json' }).end(JSON.stringify(reply.body));
    });
  }).listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  Object.assign(process.env, {
    NODE_ENV: 'development', JWT_SECRET: 'groups-test', FNBR_API_TOKEN: 'service-test', OPENAPI_VALIDATE_RESPONSES: '1',
    GATEWAY_URL: `http://127.0.0.1:${gateway.address().port}`, GATEWAY_SECRET: 'gateway-test', UPLOADS_DIR: uploads,
  });
  ({ pool } = require('../dist/infra/database/postgres.config.js'));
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
  fs.rmSync(uploads, { recursive: true, force: true });
});

const chat = (place) => ({ id: Number(place.platformId), type: 'supergroup' });
const context = (botId, place, user, command) => bot(200, 'POST', `/bot-runtime/${botId}/context`, { user, chat: chat(place), command });
const presence = (botId, place, body) => bot(200, 'PUT', `/bot-runtime/${botId}/communities/${place.platformId}/presence`, body);
const at = (seconds) => new Date(Date.now() + seconds * 1000).toISOString();
const permissions = (place, botId = 'fortme') => panel(200, 'GET', `/bots/${botId}/groups/${place.id}/permissions`);
const commandIn = (matrix, trigger) => matrix.modules.flatMap((module) => module.commands).find((command) => command.trigger === trigger);

test('each bot has its own presence in a group, and an old event never undoes a newer one', options, async () => {
  const place = await group();
  const user = { id: unique(), firstName: 'Nina' };
  await context('fortme', place, user);
  await context('sorteio', place, user);
  const event = (presenceValue, seconds) => presence('fortme', place, { source: 'event', at: at(seconds), presence: presenceValue, botStatus: presenceValue === 'present' ? 'member' : 'kicked' });
  assert.deepEqual(await event('absent', 0), { applied: true, presence: 'absent' });
  assert.deepEqual(await event('present', -60), { applied: false, presence: 'absent' });

  const find = async (botId) => (await panel(200, 'GET', `/bots/${botId}/groups/presence`)).groups.find((item) => item.id === place.id);
  assert.deepEqual([(await find('fortme')).presence, (await find('sorteio')).presence], ['absent', 'present']);
  assert.equal((await find('fortme')).isEnabled, true, 'sair do grupo não muda a decisão do operador');

  // Uma falha do Telegram não vira saída.
  assert.deepEqual(await presence('sorteio', place, { source: 'check', at: at(1), error: '429 Too Many Requests' }), { applied: false, presence: 'present' });
  assert.equal((await find('sorteio')).error, '429 Too Many Requests');
  assert.deepEqual(await event('present', 5), { applied: true, presence: 'present' });
  assert.ok((await bot(200, 'GET', '/bot-runtime/fortme/presence')).some((item) => item.chatId === Number(place.platformId)));
});

test('only staff of the group can punish, and staff cannot be punished', options, async () => {
  const place = await group();
  const other = await group();
  for (const item of [place, other]) await panel(204, 'PUT', `/groups/${item.id}/moderation-bots/guardaoi/status`, { isEnabled: true });
  const [target, moderator, stranger] = [unique(), unique(), unique()];
  for (const id of [target, moderator, stranger]) await context('guardaoi', place, { id, firstName: 'P' });
  await bot(201, 'POST', '/bot-runtime/guardaoi/admins', { user: { id: moderator }, role: 'moderator', chatId: Number(place.platformId), requestedBy: OWNER });
  const punish = (status, where, moderatorId, id = target, type = 'mute') => bot(status, 'POST', '/bot-runtime/guardaoi/moderation', {
    type, user: { id }, chatId: Number(where.platformId), source: 'manual', moderatorId });
  await punish(403, place, stranger);
  await punish(403, place, undefined);
  await punish(403, other, moderator);
  await punish(403, place, moderator, OWNER);
  // Banir direto pelo bot é só do SuperAdmin da aplicação.
  for (const by of [moderator, stranger, undefined]) await punish(403, place, by, target, 'ban');
  await punish(201, place, OWNER, target, 'ban');
  await bot(200, 'POST', '/bot-runtime/guardaoi/moderation/revoke', { type: 'ban', userId: target, chatId: Number(place.platformId), moderatorId: moderator });
  const { action } = await punish(201, place, moderator);
  await bot(403, 'POST', '/bot-runtime/guardaoi/moderation/revoke', { type: 'mute', userId: target, chatId: Number(place.platformId), moderatorId: stranger });

  // O Telegram recusou: a punição não pode continuar valendo só no banco.
  await bot(200, 'PATCH', `/bot-runtime/guardaoi/moderation/${action.id}`, { executionError: 'not enough rights' });
  assert.deepEqual((await bot(200, 'GET', `/bot-runtime/guardaoi/moderation/members/${target}`)).actions, []);

  // Botão de log: vale o papel no grupo de origem, e não no grupo da equipe.
  const authorize = (userId, where) => bot(200, 'POST', '/bot-runtime/guardaoi/authorize', { userId, chatId: Number(where.platformId), command: 'unban' });
  assert.equal((await authorize(moderator, place)).allowed, true);
  assert.equal((await authorize(moderator, other)).allowed, false);
  assert.equal((await authorize(stranger, place)).allowed, false);
});

test('critical commands keep a minimum level that the panel cannot loosen', options, async () => {
  const place = await group();
  await context('guardaoi', place, { id: unique() });
  const ban = commandIn(await permissions(place, 'guardaoi'), '/ban');
  assert.deepEqual([ban.accessLevel, ban.minAccessLevel], ['admin', 'admin']);
  await panel(409, 'PUT', `/commands/${ban.id}/permissions`, { accessLevel: 'community', authorizedGroupIds: [] });
});

test('group policies block by module or command, with a message or in silence', options, async () => {
  const place = await group({ isOfficial: false });
  const user = { id: unique(), firstName: 'Duda' };
  await context('fortme', place, user);
  const initial = await permissions(place);
  const module = initial.modules.find((item) => item.commands.some((command) => command.trigger === '/x1'));
  const skin = commandIn(initial, '/x1');
  assert.deepEqual([skin.state, skin.effectiveAllowed], ['inherit', true]);
  const save = (status, body) => panel(status, 'PUT', `/bots/fortme/groups/${place.id}/permissions`, { modules: [], commands: [], ...body });

  const blocked = await save(200, { revision: initial.revision, commands: [{ id: skin.id, state: 'block', blockMessage: 'Use no grupo oficial.' }] });
  assert.equal(commandIn(blocked, '/x1').effectiveReason, 'command_blocked');
  const access = async (command) => (await context('fortme', place, user, command)).command;
  assert.deepEqual([(await access('x1')).allowed, (await access('x1')).blockMessage], [false, 'Use no grupo oficial.']);

  // Quem abriu a tela antes não sobrescreve o que foi salvo depois.
  await save(409, { revision: initial.revision });
  // O módulo bloqueado prevalece até sobre um comando liberado.
  await save(200, { revision: blocked.revision, modules: [{ id: module.id, state: 'block' }], commands: [{ id: skin.id, state: 'allow' }] });
  assert.deepEqual([(await access('x1')).allowed, (await access('x1')).blockMessage, (await access('x1')).blockSource], [false, null, 'module']);
  await save(400, { revision: blocked.revision + 1, commands: [{ id: 99999999, state: 'block' }] });
  // Grupo bloqueado não afeta outro.
  assert.equal((await context('fortme', await group(), user, 'x1')).command.allowed, true);
});

test('an emptied group list keeps denying by default', options, async () => {
  const [allowed, outside] = [await group(), await group()];
  const user = { id: unique(), firstName: 'Leo' };
  for (const place of [allowed, outside]) await context('fortme', place, user);
  const skin = commandIn(await permissions(allowed), '/x1');
  await panel(200, 'PUT', `/commands/${skin.id}/permissions`, { accessLevel: 'community', authorizedGroupIds: [allowed.id] });
  const can = async (place) => (await context('fortme', place, user, 'x1')).command.allowed;
  try {
    assert.deepEqual([await can(allowed), await can(outside)], [true, false]);
    await pool.query('DELETE FROM bot_engine.tb_command_authorized_group WHERE fk_id_command = $1', [skin.id]);
    assert.deepEqual([await can(allowed), await can(outside)], [false, false]);
  } finally {
    await panel(200, 'PUT', `/commands/${skin.id}/permissions`, { accessLevel: 'community', authorizedGroupIds: [] });
  }
  assert.equal(await can(outside), true);
});

test('the Clubinho group lists only who subscribes now, and people are shown by name', options, async () => {
  const [club, common] = [await group({ name: 'Clubinho teste', isVip: true }), await group({ name: 'Comum teste' })];
  await pool.query('UPDATE community.tb_comunidade SET is_vip = TRUE WHERE id_comunidade = $1', [club.id]);
  const telegramId = unique();
  const { userId } = await context('sorteio', club, { id: telegramId });
  await context('sorteio', common, { id: telegramId });
  const detail = () => panel(200, 'GET', `/members/${userId}`);
  const groups = async () => (await detail()).registrations.map((item) => item.name);
  assert.deepEqual(await groups(), ['Comum teste']);
  assert.match((await detail()).name, /^Usuário #\d{4}$/);

  await bot(201, 'POST', '/bot-runtime/sorteio/subscriptions/payments', { user: { id: telegramId, firstName: 'Íris' }, requestedBy: OWNER, amount: 3, receiptFileId: 'f', receiptUniqueId: `g${telegramId}` });
  assert.deepEqual((await groups()).sort(), ['Clubinho teste', 'Comum teste']);
  assert.equal((await detail()).name, 'Íris');
  await pool.query(`UPDATE economy.tb_subscription SET end_date = CURRENT_DATE - 5, start_date = CURRENT_DATE - 40 WHERE fk_id_user = $1`, [userId]);
  assert.deepEqual(await groups(), ['Comum teste']);
  assert.equal((await panel(200, 'GET', `/members?groupId=${club.id}`)).data.length, 0);

  // Saída confirmada no Telegram; falha de consulta não remove ninguém.
  const report = (status) => bot(200, 'POST', '/bot-runtime/sorteio/memberships/report', { items: [{ telegramUserId: telegramId, chatId: Number(common.platformId), status }] });
  await report('unknown');
  assert.deepEqual(await groups(), ['Comum teste']);
  await report('left');
  assert.deepEqual(await groups(), []);
});

test('members never receive the community share of the cash', options, async () => {
  const stranger = unique();
  await context('sorteio', await group(), { id: stranger });
  const common = await bot(200, 'GET', `/bot-runtime/sorteio/cash?requestedBy=${stranger}`);
  assert.equal(common.audience, 'member');
  assert.doesNotMatch(JSON.stringify(common), /community|"income"|"total"/);
  assert.equal((await bot(200, 'GET', `/bot-runtime/sorteio/cash?requestedBy=${OWNER}`)).audience, 'staff');
});

test('events are kept without secrets and destinations show what is missing', options, async () => {
  await bot(204, 'POST', '/bot-runtime/guardaoi/events', {
    kind: 'ban', outcome: 'failed', summary: '<b>Ban</b> 123456789:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', delivery: 'failed', deliveryError: 'topic closed' });
  const log = await panel(200, 'GET', '/bots/guardaoi/events?kind=ban');
  assert.deepEqual([log.events[0].summary, log.events[0].deliveryError], ['Ban [token]', 'topic closed']);
  assert.ok(log.destinations.some((item) => item.purpose === 'log:ban'));
  gatewayReply = () => ({ status: 200, body: { chatId: -1, messageId: 7 } });
  await panel(200, 'POST', '/bots/guardaoi/events/test', { purpose: 'log:ban' });
  assert.equal(gatewayCalls.at(-1).url, '/internal/bots/guardaoi/log-test');
});

const commandOf = async (botId, trigger) => (await pool.query(
  `SELECT c.id_command AS id FROM bot_engine.tb_command c JOIN bot_engine.tb_module m ON m.id_module = c.fk_id_module WHERE m.fk_id_bot = $1 AND c.command_trigger = $2`, [botId, trigger])).rows[0].id;

test('the preview composes drafts with samples and changes nothing', options, async () => {
  const snapshot = async () => (await pool.query(`SELECT (SELECT COUNT(*) FROM bot_engine.tb_command_usage) AS usage, (SELECT COUNT(*) FROM gamification.tb_fortme_async_job) AS jobs,
    (SELECT md5(string_agg(response_config::text, '' ORDER BY id_command)) FROM bot_engine.tb_command) AS config`)).rows[0];
  const before_ = await snapshot();
  const garden = await commandOf('fortme', '/jardim');
  const preview = (id, body, status = 200) => panel(status, 'POST', `/commands/${id}/preview`, body);
  const capabilities = await panel(200, 'GET', `/commands/${garden}/capabilities`);
  assert.equal(capabilities.defaultTemplate, 'garden_cover');
  assert.ok(capabilities.variants[0].variables.some((item) => item.tag === 'season_rows'));
  assert.equal(capabilities.variants[0].scenarios.length, 8);
  for (const { code } of capabilities.variants[0].scenarios) {
    const native = await preview(garden, { responseConfig: {}, scenario: code });
    assert.deepEqual([native.origin, native.errors, native.image.kind], ['default', [], 'template'], code);
    assert.doesNotMatch(native.text, /{{/);
  }
  const draft = await preview(garden, { responseConfig: { text: '{{dominated}}/{{owned}} {{nada}}\n{{season_rows}}', rowText: '{{season_code}}={{owned}}' }, scenario: 'member' });
  assert.match(draft.text, /^20\/72 {{nada}}\nC6T4=30\nC7T1=72$/);
  assert.match(draft.errors[0], /nada/);
  const long = await preview(garden, { responseConfig: { text: 'x'.repeat(1025), imageEnabled: true }, scenario: 'member' });
  assert.deepEqual([long.limit, long.length], [1024, 1025]);
  assert.match(long.errors[0], /1024/);
  assert.equal((await preview(garden, { responseConfig: { imageEnabled: false } })).image, null);
  assert.deepEqual(await snapshot(), before_);
});

test('/warn uses the group text, then the panel response, then the native text', options, async () => {
  const target = await group();
  const warn = await commandOf('guardaoi', '/warn');
  await pool.query(`INSERT INTO bot_engine.tb_comunidade_bot_setting (fk_id_comunidade, fk_id_bot, is_enabled) VALUES ($1, 'guardaoi', TRUE) ON CONFLICT DO NOTHING`, [target.id]);
  const body = { chatId: Number(target.chatId ?? target.platformId), values: { username: 'Ana &lt;x&gt;', warns: 1, limit: 3, reason: 'Spam' }, suffix: '\nfim' };
  const compose = () => bot(200, 'POST', '/bot-runtime/guardaoi/commands/warn/response', body);
  assert.deepEqual(await compose().then(({ origin, text }) => [origin, text.includes('Ana &lt;x&gt;') && text.endsWith('Spam\nfim')]), ['default', true]);
  await panel(200, 'PUT', `/commands/${warn}`, { responseConfig: { text: 'Painel {{warns}}/{{limit}}' } });
  assert.equal((await compose()).text, 'Painel 1/3\nfim');
  await pool.query(`UPDATE bot_engine.tb_comunidade_bot_setting SET config_data = '{"messages":{"warn":"Grupo {{username}}"}}' WHERE fk_id_comunidade = $1 AND fk_id_bot = 'guardaoi'`, [target.id]);
  assert.equal((await compose()).text, 'Grupo Ana &lt;x&gt;\nfim');
  const preview = await panel(200, 'POST', `/commands/${warn}/preview`, { responseConfig: { text: 'Painel' }, groupId: target.id });
  assert.deepEqual([preview.origin, preview.text], ['group', 'Grupo Ana']);
  await panel(200, 'PUT', `/commands/${warn}`, { responseConfig: {} });
});

test('/caixa has one text per audience and an outdated edit is refused', options, async () => {
  const id = await commandOf('sorteio', '/caixa');
  const { variants } = await panel(200, 'GET', `/commands/${id}/capabilities`);
  assert.deepEqual(variants.map((item) => item.code), ['main', 'member']);
  assert.ok(!variants[1].variables.some((item) => /community|total/.test(item.tag)));
  const opened = await panel(200, 'GET', `/commands/${id}`);
  await panel(400, 'PUT', `/commands/${id}`, { responseConfig: { variants: { member: '<b>aberto' } } });
  const responseConfig = { variants: { member: 'Saldo {{raffle_balance}} {{community_income}}' } };
  await panel(200, 'PUT', `/commands/${id}`, { responseConfig, expectedUpdatedAt: opened.updatedAt });
  await panel(409, 'PUT', `/commands/${id}`, { responseConfig: {}, expectedUpdatedAt: opened.updatedAt });
  const member = await bot(200, 'POST', '/bot-runtime/sorteio/commands/caixa/response', { variant: 'member', values: { raffle_balance: 'R$ 1,00' } });
  assert.equal(member.text, 'Saldo R$ 1,00 {{community_income}}');
  const staff = await bot(200, 'POST', '/bot-runtime/sorteio/commands/caixa/response', { values: { community_income: 'R$ 2,00' } });
  assert.equal(staff.origin, 'default');
  await panel(200, 'PUT', `/commands/${id}`, { responseConfig: {} });
  const ban = await commandOf('guardaoi', '/ban');
  assert.equal((await panel(200, 'GET', `/commands/${ban}/capabilities`)).text, false);
  await panel(409, 'POST', `/commands/${ban}/preview`, { responseConfig: {} });
});

test('a blocked chat loses every bot, cannot be registered again and comes back as it was', options, async () => {
  const place = await group({ isOfficial: false });
  await context('fortme', place, { id: unique(), firstName: 'Spam' });
  await context('sorteio', place, { id: unique(), firstName: 'Spam' });
  gatewayReply = (url) => url === '/internal/chats/leave'
    ? { status: 200, body: { results: [{ botId: 'fortme', status: 'left', error: null }, { botId: 'sorteio', status: 'failed', error: 'Bad Request' }] } } : { status: 200, body: {} };
  gatewayCalls.length = 0;
  const result = await panel(201, 'POST', '/groups/blocked', { chatId: place.platformId, reason: ' Spam ' });
  assert.deepEqual([result.chat.name, result.chat.reason, result.error], ['Grupo', 'Spam', null]);
  assert.deepEqual(result.bots.map(({ botId, status }) => [botId, status]), [['fortme', 'left'], ['sorteio', 'failed']]);
  assert.deepEqual(gatewayCalls.find((item) => item.url === '/internal/chats/leave').body, { chatId: Number(place.platformId) });
  const settings = await pool.query('SELECT fk_id_bot AS bot, presence FROM bot_engine.tb_comunidade_bot_setting WHERE fk_id_comunidade = $1 ORDER BY 1', [place.id]);
  assert.deepEqual(settings.rows, [{ bot: 'fortme', presence: 'absent' }, { bot: 'sorteio', presence: 'present' }]);

  assert.ok((await panel(200, 'GET', '/groups/blocked')).some((item) => item.chatId === place.platformId));
  assert.ok(!(await panel(200, 'GET', '/groups')).some((item) => item.id === place.id));
  assert.ok((await bot(200, 'GET', '/bot-runtime/fortme/blocked-chats')).includes(Number(place.platformId)));
  await panel(409, 'POST', '/groups/blocked', { chatId: place.platformId });
  await panel(409, 'POST', '/groups', { name: 'De novo', platformId: place.platformId, type: 'group' });
  await bot(403, 'PUT', `/bot-runtime/guardaoi/communities/${place.platformId}`, chat(place));

  await panel(204, 'DELETE', `/groups/blocked/${place.platformId}`);
  await panel(404, 'DELETE', `/groups/blocked/${place.platformId}`);
  assert.ok((await panel(200, 'GET', '/groups')).some((item) => item.id === place.id));
  gatewayReply = () => ({ status: 200, body: {} });
});

test('a chat never seen can be blocked, with the gateway down too; official groups and staff chats cannot', options, async () => {
  gatewayReply = () => ({ status: 500, body: { message: 'Fora do ar' } });
  const chatId = `-100${unique()}`;
  const result = await panel(201, 'POST', '/groups/blocked', { chatId });
  assert.deepEqual([result.chat.name, result.bots, result.error], [null, [], 'Fora do ar']);
  gatewayReply = () => ({ status: 200, body: {} });
  await panel(204, 'DELETE', `/groups/blocked/${chatId}`);
  await panel(400, 'POST', '/groups/blocked', { chatId: '12345' });
  await panel(409, 'POST', '/groups/blocked', { chatId: (await group({ isOfficial: true })).platformId });
  const staff = `-100${unique()}`;
  await bot(200, 'PUT', '/bot-runtime/guardaoi/channels/log%3Ateste-bloqueio', { chatId: Number(staff), threadId: null });
  await panel(409, 'POST', '/groups/blocked', { chatId: staff });
});
