// Acesso individual ao painel. Requer um banco local descartável criado por `npm run db:reset`:
// CORE_TEST_DATABASE=<nome igual a DB_NAME> node --test test/access.postgres.test.cjs
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const { once } = require('node:events');
const { after, before, test } = require('node:test');
const jwt = require('jsonwebtoken');

const enabled = Boolean(process.env.CORE_TEST_DATABASE)
  && process.env.CORE_TEST_DATABASE === process.env.DB_NAME
  && ['127.0.0.1', 'localhost'].includes(process.env.DB_HOST);
const options = { skip: !enabled && 'CORE_TEST_DATABASE não configurado' };

let server; let gateway; let base; let pool; let owner; let reply = { status: 200, body: {} };
const sent = [];
const unique = () => 600000000 + crypto.randomInt(90_000_000);

async function call(status, method, url, body, token) {
  const response = await fetch(base + url, {
    method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
  const text = await response.text();
  assert.equal(response.status, status, `${method} ${url}: ${text}`);
  return text ? JSON.parse(text) : undefined;
}
const admin = async (role = 'Admin') => {
  const telegramId = unique();
  const { rows: [{ id }] } = await pool.query(
    `WITH u AS (INSERT INTO iam.tb_user (fk_id_role) SELECT id_role FROM iam.tb_role WHERE name = $1 RETURNING id_user)
     INSERT INTO iam.tb_user_identity (fk_id_user, provider, provider_user_id, provider_data) SELECT id_user, 'telegram', $2, $3 FROM u RETURNING fk_id_user AS id`,
    [role, String(telegramId), JSON.stringify({ first_name: 'Pessoa', username: `Pessoa${telegramId}` })]);
  return { id, telegramId, username: `Pessoa${telegramId}`, token: jwt.sign({ sub: id }, process.env.JWT_SECRET, { expiresIn: '1h' }) };
};

before(async () => {
  if (!enabled) return;
  gateway = http.createServer((request, response) => {
    let text = '';
    request.on('data', (chunk) => { text += chunk; }).on('end', () => {
      sent.push({ url: request.url, body: JSON.parse(text || '{}') });
      response.writeHead(reply.status, { 'content-type': 'application/json' }).end(JSON.stringify(reply.body));
    });
  }).listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  Object.assign(process.env, {
    NODE_ENV: 'development', JWT_SECRET: 'access-test', FNBR_API_TOKEN: 'service-test', OPENAPI_VALIDATE_RESPONSES: '1',
    GATEWAY_URL: `http://127.0.0.1:${gateway.address().port}`, GATEWAY_SECRET: 'x',
  });
  ({ pool } = require('../dist/infra/database/postgres.config.js'));
  server = require('../dist/apifnbr.js').default.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  owner = (await call(200, 'POST', '/auth/mock')).token;
});
after(async () => {
  if (!enabled) return;
  await new Promise((resolve) => server.close(resolve));
  await new Promise((resolve) => gateway.close(resolve));
  await pool.end();
});

test('an administrator sees only what a SuperAdmin released', options, async () => {
  const person = await admin();
  for (const url of ['/groups', '/members', '/tickets', '/bots/sorteio', '/dashboard']) await call(403, 'GET', url, undefined, person.token);
  await call(403, 'GET', `/members/${person.id}/access`, undefined, person.token);
  await call(403, 'PUT', `/members/${person.id}/access`, { permissions: ['groups.view'], bots: [] }, person.token);

  await call(200, 'PUT', `/members/${person.id}/access`, { permissions: ['support.view'], bots: ['sorteio'] }, owner);
  await call(200, 'GET', '/tickets', undefined, person.token);
  await call(200, 'GET', '/bots/sorteio', undefined, person.token);
  assert.deepEqual((await call(200, 'GET', '/bots', undefined, person.token)).map((bot) => bot.id), ['sorteio']);
  await call(200, 'GET', '/modules?botId=sorteio', undefined, person.token);
  for (const url of ['/bots/guardaoi', '/BOTS/guardaoi', '/bots/guardaoi/', '/modules?botId=guardaoi', '/groups/modes', '/vips', '/Members/x', `/members/${person.id}`]) {
    await call(403, 'GET', url, undefined, person.token);
  }
  await call(403, 'POST', '/bots/guardaoi/admins', { telegramId: person.telegramId, role: 'admin' }, person.token);
  const session = await call(200, 'GET', '/auth/me', undefined, person.token);
  assert.deepEqual(session.bots_access.map((bot) => bot.id), ['sorteio']);

  // Retirar vale na próxima requisição, com o mesmo token.
  await call(200, 'PUT', `/members/${person.id}/access`, { permissions: [], bots: [] }, owner);
  await call(403, 'GET', '/tickets', undefined, person.token);
  await call(400, 'PUT', `/members/${person.id}/access`, { permissions: ['nao.existe'], bots: [] }, owner);
  await call(409, 'PUT', `/members/${(await admin('Membro')).id}/access`, { permissions: [], bots: [] }, owner);
});

test('a bot administrator is added by id or @, and unknown people are explained', options, async () => {
  const person = await admin('Membro');
  const byName = await call(201, 'POST', '/bots/guardaoi/admins', { username: `@${person.username.toUpperCase()}`, role: 'moderator' }, owner);
  assert.deepEqual([byName.user.telegramId, byName.role], [person.telegramId, 'moderator']);
  const byId = await call(201, 'POST', '/bots/guardaoi/admins', { telegramId: person.telegramId, role: 'admin' }, owner);
  assert.deepEqual([byId.id, byId.role], [byName.id, 'admin'], 'cadastrar de novo só troca o papel');
  assert.match((await call(404, 'POST', '/bots/guardaoi/admins', { username: '@ninguem_aqui', role: 'admin' }, owner)).message, /\/start/);
  await call(400, 'POST', '/bots/guardaoi/admins', { role: 'admin' }, owner);
  await call(404, 'POST', '/bots/guardaoi/admins', { telegramId: person.telegramId, role: 'admin', groupId: crypto.randomUUID() }, owner);
  assert.ok((await call(200, 'GET', '/bots/guardaoi/admins', undefined, owner)).some((item) => item.id === byId.id));
  await call(204, 'DELETE', `/bots/guardaoi/admins/${byId.id}`, undefined, owner);
});

test('a published log can be corrected, and only after Telegram accepts it', options, async () => {
  const event = { kind: 'ban', summary: 'Antes', delivery: 'delivered', destinationChatId: -5, destinationMessageId: 77, messageHtml: '<b>Antes</b>', messageMarkup: { inline_keyboard: [] } };
  const record = (body) => call(204, 'POST', '/bot-runtime/guardaoi/events', body, 'service-test');
  await record(event);
  await record({ ...event, kind: 'erro', destinationMessageId: 78 });
  await record({ kind: 'mute', summary: 'Sem canal', delivery: 'no_channel', messageHtml: 'x' });
  const list = async () => (await call(200, 'GET', '/bots/guardaoi/events', undefined, owner)).events;
  const [none, error, ban] = await list();
  assert.deepEqual([none.isEditable, error.isEditable, ban.isEditable, ban.messageHtml], [false, false, true, '<b>Antes</b>']);
  const edit = (status, id) => call(status, 'PATCH', `/bots/guardaoi/events/${id}`, { messageHtml: '<b>Depois</b>' }, owner);
  await edit(409, none.id);
  await edit(409, error.id);
  await edit(404, 999999);
  reply = { status: 502, body: { message: "can't parse entities" } };
  await edit(502, ban.id);
  assert.equal((await list())[2].messageHtml, '<b>Antes</b>');
  reply = { status: 200, body: {} };
  await edit(204, ban.id);
  assert.deepEqual(sent.at(-1), { url: '/internal/bots/guardaoi/log-edit', body: { chatId: -5, messageId: 77, html: '<b>Depois</b>', markup: { inline_keyboard: [] } } });
  const after = (await list())[2];
  assert.deepEqual([after.messageHtml, after.summary, Boolean(after.editedAt && after.editedBy)], ['<b>Depois</b>', 'Depois', true]);
});
