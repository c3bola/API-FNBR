// Requer um banco local descartável criado por `npm run db:reset`:
// CORE_TEST_DATABASE=<nome igual a DB_NAME> node --test test/core.postgres.test.cjs
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { once } = require('node:events');
const { after, before, test } = require('node:test');

const enabled = Boolean(process.env.CORE_TEST_DATABASE)
  && process.env.CORE_TEST_DATABASE === process.env.DB_NAME
  && ['127.0.0.1', 'localhost'].includes(process.env.DB_HOST);
const options = { skip: !enabled && 'CORE_TEST_DATABASE não configurado' };

let server;
let base;
let pool;
let savedEnv;

const request = async (path, { method = 'GET', body, token } = {}) => {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined, text };
};

const telegramLogin = (fields, botToken = process.env.TELEGRAM_BOT_TOKEN) => {
  const data = { auth_date: Math.floor(Date.now() / 1000), first_name: 'Teste', ...fields };
  const secret = crypto.createHash('sha256').update(botToken).digest();
  const hash = crypto.createHmac('sha256', secret)
    .update(Object.keys(data).sort().map((key) => `${key}=${data[key]}`).join('\n')).digest('hex');
  return { ...data, hash };
};

before(async () => {
  if (!enabled) return;
  savedEnv = { ...process.env };
  Object.assign(process.env, { NODE_ENV: 'development', JWT_SECRET: 'core-test', TELEGRAM_BOT_TOKEN: '1:test' });
  ({ pool } = require('../dist/infra/database/postgres.config.js'));
  const app = require('../dist/apifnbr.js').default;
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
});

after(async () => {
  if (!enabled) return;
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
  Object.assign(process.env, savedEnv);
});

test('a new Telegram login is a common member, and only the stored role opens the panel', options, async () => {
  const id = 900000000 + crypto.randomInt(1_000_000);
  const login = await request('/auth/telegram', { method: 'POST', body: telegramLogin({ id }) });
  assert.equal(login.status, 200);
  assert.equal(login.body.user.role, 'Membro');
  const { token } = login.body;
  assert.equal((await request('/groups', { token })).status, 403);

  // O papel é lido a cada requisição: o mesmo token passa a valer depois da promoção.
  await pool.query(`UPDATE iam.tb_user SET fk_id_role = (SELECT id_role FROM iam.tb_role WHERE name = 'Admin') WHERE id_user = $1`, [login.body.user.id]);
  assert.equal((await request('/groups', { token })).status, 403, 'administrador novo não vê nada até alguém liberar');
  await pool.query(`INSERT INTO iam.tb_user_permission (fk_id_user, fk_id_permission) SELECT $1, id_permission FROM iam.tb_permission WHERE code = 'groups.view'`, [login.body.user.id]);
  assert.equal((await request('/groups', { token })).status, 200);
  assert.equal((await request('/tickets', { token })).status, 403);
  await pool.query(`UPDATE iam.tb_user SET status = 'suspended' WHERE id_user = $1`, [login.body.user.id]);
  assert.equal((await request('/groups', { token })).status, 403);
  assert.equal((await request('/auth/telegram', { method: 'POST', body: telegramLogin({ id }) })).status, 403);
});

test('forged, expired and unconfigured Telegram logins are refused', options, async () => {
  const post = (body) => request('/auth/telegram', { method: 'POST', body });
  assert.equal((await post(telegramLogin({ id: 1 }, 'outro-token'))).status, 401);
  assert.equal((await post({ ...telegramLogin({ id: 1 }), id: 121823278 })).status, 401);
  assert.equal((await post(telegramLogin({ id: 1, auth_date: 1_700_000_000 }))).status, 401);
  assert.equal((await post({})).status, 401);
  process.env.TELEGRAM_BOT_TOKEN = '';
  try {
    assert.equal((await post(telegramLogin({ id: 121823278 }, ''))).status, 503);
  } finally {
    process.env.TELEGRAM_BOT_TOKEN = '1:test';
  }
});

test('the development login uses the seeded account and never exposes bot tokens', options, async () => {
  const login = await request('/auth/mock', { method: 'POST' });
  assert.equal(login.body.user.role, 'SuperAdmin');
  const me = await request('/auth/me', { token: login.body.token });
  assert.equal(me.status, 200);
  assert.equal(me.body.user.is_admin, true);
  assert.ok(me.body.bots_access.some((bot) => bot.id === 'sorteio'));
  assert.doesNotMatch(me.text, /TOKEN_/);
});

test('concurrent first contacts create a single Telegram account', options, async () => {
  const { ensureTelegramUser, ensureTelegramCommunity } = require('../dist/shared/telegram/telegram-identity.js');
  const id = 800000000 + crypto.randomInt(1_000_000);
  const accounts = await Promise.all(Array.from({ length: 6 }, () => ensureTelegramUser(pool, { id, firstName: 'Ana' })));
  assert.equal(new Set(accounts.map((account) => account.userId)).size, 1);
  await ensureTelegramUser(pool, { id, username: 'ana' });
  const { rows } = await pool.query(`SELECT provider_data FROM iam.tb_user_identity WHERE provider_user_id = $1`, [String(id)]);
  assert.deepEqual(rows[0].provider_data, { first_name: 'Ana', username: 'ana' });

  const chat = { id: -id, title: 'Grupo', type: 'supergroup' };
  const [first, second] = await Promise.all([ensureTelegramCommunity(pool, chat), ensureTelegramCommunity(pool, chat)]);
  assert.equal(first.communityId, second.communityId);
});
