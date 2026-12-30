// Requer um banco local descartável criado por `npm run db:reset`:
// CORE_TEST_DATABASE=<nome igual a DB_NAME> node --test test/elementario.postgres.test.cjs
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { after, before, test } = require('node:test');
const jwt = require('jsonwebtoken');

const enabled = Boolean(process.env.CORE_TEST_DATABASE)
  && process.env.CORE_TEST_DATABASE === process.env.DB_NAME
  && ['127.0.0.1', 'localhost'].includes(process.env.DB_HOST);
const options = { skip: !enabled && 'CORE_TEST_DATABASE não configurado' };

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const BOT_TOKEN = '4242:site-test';
const google = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const realFetch = globalThis.fetch;
const unique = () => 800000000 + crypto.randomInt(90_000_000);

let server; let base; let pool; let admin; let uploads; let season; let elemental;

async function call(method, url, body, token) {
  const response = await realFetch(base + url, {
    method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body && JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined };
}
async function expect(status, method, url, body, token) {
  const result = await call(method, url, body, token);
  assert.equal(result.status, status, `${method} ${url} ${JSON.stringify(result.body)}`);
  return result.body;
}

function telegramLogin(id, extra = {}) {
  const data = { id, first_name: `Pessoa ${id}`, auth_date: Math.floor(Date.now() / 1000), ...extra };
  const signed = Object.entries(data).map(([key, value]) => `${key}=${value}`).sort().join('\n');
  return { ...data, hash: crypto.createHmac('sha256', crypto.createHash('sha256').update(BOT_TOKEN).digest()).update(signed).digest('hex') };
}
const googleLogin = (sub, claims = {}, key = google.privateKey) => jwt.sign(
  { sub, name: `Google ${sub}`, picture: 'https://lh3.googleusercontent.com/foto', aud: 'cliente-teste', iss: 'https://accounts.google.com', ...claims },
  key, { algorithm: 'RS256', keyid: 'chave', expiresIn: '5m' });
const enter = async (id, extra) => (await expect(200, 'POST', '/auth/telegram', telegramLogin(id, extra))).token;
const enterGoogle = async (sub) => (await expect(200, 'POST', '/auth/google', { credential: googleLogin(sub) })).token;
const mark = (token, variant, body = {}) => expect(200, 'PUT', `/elementario/me/collection/${season.id}/${variant.id}`, body, token);

before(async () => {
  if (!enabled) return;
  uploads = fs.mkdtempSync(path.join(os.tmpdir(), 'fnbr-site-'));
  Object.assign(process.env, {
    NODE_ENV: 'development', JWT_SECRET: 'site-test', FNBR_API_TOKEN: 'service-test', OPENAPI_VALIDATE_RESPONSES: '1', UPLOADS_DIR: uploads,
    ELEMENTARIO_BOT_TOKEN: BOT_TOKEN, GOOGLE_CLIENT_ID: 'cliente-teste', TWITCH_CLIENT_ID: '',
  });
  // A API busca as chaves do Google com fetch: aqui ela recebe a chave gerada no teste.
  globalThis.fetch = async (url, init) => String(url).startsWith('https://www.googleapis.com/')
    ? new Response(JSON.stringify({ keys: [{ ...google.publicKey.export({ format: 'jwk' }), kid: 'chave' }] }), { headers: { 'cache-control': 'max-age=3600' } })
    : realFetch(url, init);
  ({ pool } = require('../dist/infra/database/postgres.config.js'));
  server = require('../dist/apifnbr.js').default.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  admin = (await call('POST', '/auth/mock')).body.token;
  season = await expect(201, 'POST', '/elemental-seasons', { code: `S${unique()}`, name: 'Infinito', chapter: 9, seasonNumber: 1 }, admin);
  const categories = await expect(200, 'GET', '/elemental-categories', undefined, admin);
  elemental = await expect(201, 'POST', '/contents/elementals', {
    name: `Nox ${unique()}`, imageUrl: PNG,
    variants: categories.slice(0, 3).map((category, index) => ({ categoryId: category.id, name: category.name, rarity: ['comum', 'epico', 'raro'][index], isAvailable: index < 2 })),
  }, admin);
});

after(async () => {
  if (!enabled) return;
  globalThis.fetch = realFetch;
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
  fs.rmSync(uploads, { recursive: true, force: true });
});

test('the catalogue is public and hides what is in the vault', options, async () => {
  const settings = await expect(200, 'GET', '/elementario/settings');
  assert.deepEqual(settings, { telegramBotId: '4242', googleClientId: 'cliente-teste', twitchClientId: null });
  const seasons = await expect(200, 'GET', '/elementario/seasons');
  assert.equal(seasons[0].id, season.id);
  assert.deepEqual([seasons[0].elementals, seasons[0].variants, seasons[0].artworks.length], [1, 2, 1]);
  const [item] = await expect(200, 'GET', `/elementario/seasons/${season.id}/elementals`);
  assert.deepEqual(item.variants.map(({ rarity }) => rarity), ['comum', 'epico']);
  assert.deepEqual(item.variants.map(({ id }) => id), elemental.variants.slice(0, 2).map(({ id }) => id));
  await expect(404, 'GET', '/elementario/seasons/999999/elementals');
  await expect(401, 'GET', '/elementario/me');
});

test('a member builds the collection used by the bot and decides who sees it', options, async () => {
  const id = unique();
  const token = await enter(id, { username: `Nebulosa${id}` });
  const me = await expect(200, 'GET', '/elementario/me', undefined, token);
  assert.deepEqual([me.handle, me.isPublic, me.rankingEnabled, me.providers], [`nebulosa${id}`, false, true, ['telegram']]);

  const [first, second, vaulted] = elemental.variants;
  await mark(token, first);
  assert.deepEqual(await mark(token, first, { isDominated: true }), { variantId: first.id, isDominated: true });
  // Marcar de novo sem dizer nada não tira a dominação.
  assert.equal((await mark(token, first)).isDominated, true);
  await mark(token, second);
  await expect(204, 'DELETE', `/elementario/me/collection/${season.id}/${second.id}`, undefined, token);
  await expect(404, 'PUT', `/elementario/me/collection/${season.id}/${vaulted.id}`, {}, token);
  assert.deepEqual(await expect(200, 'GET', `/elementario/me/collection?seasonId=${season.id}`, undefined, token), [{ variantId: first.id, isDominated: true }]);

  await expect(404, 'GET', `/elementario/collectors/${me.handle}`);
  await expect(404, 'GET', `/elementario/collectors/${me.handle}/collection?seasonId=${season.id}`);
  const entry = async () => (await expect(200, 'GET', `/elementario/ranking?seasonId=${season.id}&limit=100`)).items.find((item) => item.name === (changed?.name ?? me.name));
  let changed;
  assert.equal((await entry()).handle, null);

  changed = await expect(200, 'PATCH', '/elementario/me', { name: `Nebulosa ${id}`, handle: `NEBULOSA_${id}`, isPublic: true, avatar: PNG, defaultSeasonId: season.id }, token);
  assert.deepEqual([changed.handle, changed.isPublic, changed.defaultSeasonId], [`nebulosa_${id}`, true, season.id]);
  const file = path.join(uploads, changed.avatarUrl.replace('/uploads/', ''));
  assert.ok(fs.existsSync(file));
  assert.deepEqual(await entry().then(({ handle, collected, points }) => ({ handle, collected, points })), { handle: changed.handle, collected: 1, points: 20 });
  const profile = await expect(200, 'GET', `/elementario/collectors/${changed.handle}`);
  assert.equal(profile.collected, 1);
  assert.ok(!JSON.stringify(profile).includes(String(id).repeat(2)) && !('id' in profile) && !('telegramId' in profile));
  assert.equal((await expect(200, 'GET', `/elementario/collectors/${changed.handle}/collection?seasonId=${season.id}`)).length, 1);

  await expect(200, 'PATCH', '/elementario/me', { rankingEnabled: false, avatar: null }, token);
  assert.equal(await entry(), undefined);
  assert.equal((await expect(200, 'GET', `/elementario/collectors/${changed.handle}`)).position, null);
  assert.ok(!fs.existsSync(file));

  const other = await enter(unique());
  await expect(409, 'PATCH', '/elementario/me', { handle: changed.handle }, other);
  await expect(400, 'PATCH', '/elementario/me', { handle: 'com espaço' }, other);
  await expect(415, 'PATCH', '/elementario/me', { avatar: 'https://example.com/rastreador.png' }, other);
  await expect(400, 'PATCH', '/elementario/me', { role: 'Admin' }, other);
});

test('the Google login checks signature, audience and expiry', options, async () => {
  const stranger = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  for (const credential of [
    'invalido', googleLogin('1', {}, stranger), googleLogin('1', { aud: 'outro' }), googleLogin('1', { iss: 'https://example.com' }),
    jwt.sign({ sub: '1', aud: 'cliente-teste', iss: 'https://accounts.google.com' }, google.publicKey.export({ type: 'spki', format: 'pem' }).slice(0, 60), { algorithm: 'HS256', keyid: 'chave' }),
  ]) await expect(401, 'POST', '/auth/google', { credential });
  const token = await enterGoogle(String(unique()));
  const me = await expect(200, 'GET', '/elementario/me', undefined, token);
  assert.deepEqual(me.providers, ['google']);
  assert.match(me.name, /^Google /);
  assert.equal(me.avatarUrl, 'https://lh3.googleusercontent.com/foto');
  // A conta criada pelo site não ganha acesso ao painel.
  await expect(403, 'GET', '/elemental-news', undefined, token);
});

test('linking providers keeps a single account and its collection', options, async () => {
  const [sub, id] = [String(unique()), unique()];
  const fromGoogle = await enterGoogle(sub);
  await mark(fromGoogle, elemental.variants[0], { isDominated: true });
  await expect(200, 'PATCH', '/elementario/me', { handle: `g_${sub}`, isPublic: true }, fromGoogle);
  const fromTelegram = await enter(id);
  await mark(fromTelegram, elemental.variants[0]);
  await mark(fromTelegram, elemental.variants[1]);

  const { token } = await expect(200, 'POST', '/elementario/me/identities/telegram', telegramLogin(id), fromGoogle);
  const me = await expect(200, 'GET', '/elementario/me', undefined, token);
  assert.deepEqual([me.providers, me.handle], [['google', 'telegram'], `g_${sub}`]);
  assert.deepEqual((await expect(200, 'GET', `/elementario/me/collection?seasonId=${season.id}`, undefined, token)).map((item) => item.isDominated), [true, false]);
  assert.equal((await expect(200, 'GET', '/elementario/me', undefined, await enterGoogle(sub))).handle, me.handle);
  await expect(403, 'GET', '/elementario/me', undefined, fromGoogle);

  // Uma segunda conta do Telegram não pode tomar o Google já ligado, nem o contrário.
  const other = await enter(unique());
  await expect(409, 'POST', '/elementario/me/identities/google', { credential: googleLogin(sub) }, other);
  await expect(409, 'POST', '/elementario/me/identities/google', { credential: googleLogin(String(unique())) }, token);
  await expect(401, 'POST', '/elementario/me/identities/telegram', { ...telegramLogin(unique()), hash: 'ab'.repeat(32) }, other);

  const freshSub = String(unique());
  const linked = await expect(200, 'POST', '/elementario/me/identities/google', { credential: googleLogin(freshSub) }, other);
  assert.deepEqual((await expect(200, 'GET', '/elementario/me', undefined, linked.token)).providers, ['google', 'telegram']);
});

test('deleting the profile removes the site data and keeps the Telegram account', options, async () => {
  const id = unique();
  const token = await enter(id);
  await mark(token, elemental.variants[0]);
  await expect(204, 'DELETE', '/elementario/me', undefined, token);
  assert.deepEqual(await expect(200, 'GET', `/elementario/me/collection?seasonId=${season.id}`, undefined, token), []);
  const account = await pool.query(`SELECT COUNT(*)::int AS total FROM iam.tb_user_identity WHERE provider_user_id = $1`, [String(id)]);
  assert.equal(account.rows[0].total, 1);

  const sub = String(unique());
  const googleOnly = await enterGoogle(sub);
  await expect(204, 'DELETE', '/elementario/me', undefined, googleOnly);
  await expect(403, 'GET', '/elementario/me', undefined, googleOnly);
  assert.equal((await pool.query(`SELECT COUNT(*)::int AS total FROM iam.tb_user_identity WHERE provider_user_id = $1`, [sub])).rows[0].total, 0);
});

test('deleting the Elementario data keeps the FortCards of the same account, unless the whole account goes', options, async () => {
  const sub = String(unique());
  const token = await enterGoogle(sub);
  await mark(token, elemental.variants[0]);
  assert.equal((await expect(200, 'GET', '/elementario/me', undefined, token)).hasFortcards, false);
  const { rows: [{ id }] } = await pool.query('SELECT fk_id_user AS id FROM iam.tb_user_identity WHERE provider_user_id = $1', [sub]);
  await pool.query('INSERT INTO gamification.tb_fortcards_player (fk_id_user, coupons) VALUES ($1, 7)', [id]);
  await expect(200, 'PATCH', '/elementario/me', { name: 'Fica', handle: `f_${sub}`.slice(0, 30), helpEnabled: false }, token);
  await expect(204, 'DELETE', '/elementario/me', undefined, token);
  const kept = await expect(200, 'GET', '/elementario/me', undefined, token);
  assert.deepEqual([kept.name, kept.providers, kept.hasFortcards, kept.helpEnabled], ['Fica', ['google'], true, true]);
  assert.deepEqual(await expect(200, 'GET', `/elementario/me/collection?seasonId=${season.id}`, undefined, token), []);
  const coupons = async () => (await pool.query('SELECT coupons FROM gamification.tb_fortcards_player WHERE fk_id_user = $1', [id])).rows[0]?.coupons;
  assert.equal(await coupons(), 7);
  await expect(204, 'DELETE', '/elementario/me?account=true', undefined, token);
  await expect(403, 'GET', '/elementario/me', undefined, token);
  assert.equal(await coupons(), undefined);
});

test('news and events written in the panel reach the site and the notifications', options, async () => {
  const title = `Novidade ${unique()}`;
  const draft = await expect(201, 'POST', '/elemental-news', { title, summary: 'Resumo', body: 'Texto', category: 'temporada' }, admin);
  await expect(404, 'GET', `/elementario/news/${draft.slug}`);
  const scheduled = { ...draft, isPublished: true, publishedAt: new Date(Date.now() + 86_400_000).toISOString() };
  await expect(200, 'PUT', `/elemental-news/${draft.id}`, scheduled, admin);
  await expect(404, 'GET', `/elementario/news/${draft.slug}`);

  const token = await enter(unique());
  const before = (await expect(200, 'GET', '/elementario/me', undefined, token)).unreadNotifications;
  await expect(200, 'PUT', `/elemental-news/${draft.id}`, { ...draft, isPublished: true, publishedAt: new Date(Date.now() - 1000).toISOString() }, admin);
  assert.equal((await expect(200, 'GET', `/elementario/news/${draft.slug}`)).views, 1);
  const page = await expect(200, 'GET', `/elementario/news?category=temporada&search=${encodeURIComponent(title.toUpperCase())}`);
  assert.deepEqual([page.total, page.items[0].title, 'body' in page.items[0]], [1, title, false]);

  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  const event = await expect(201, 'POST', '/elemental-events', { title: `Retorno ${unique()}`, kind: 'retorno', startsOn: today, mysteryCount: 2, elementalIds: [elemental.id] }, admin);
  const listed = (await expect(200, 'GET', '/elementario/events')).find((item) => item.id === event.id);
  assert.deepEqual([listed.startsOn, listed.elementals.map(({ id }) => id)], [today, [elemental.id]]);
  await expect(400, 'PUT', `/elemental-events/${event.id}`, { ...event, endsOn: '2020-01-01' }, admin);

  const notifications = await expect(200, 'GET', '/elementario/me/notifications', undefined, token);
  assert.ok(notifications.some((item) => item.path === `/noticias/${draft.slug}` && item.isUnread));
  assert.ok(notifications.length > before && notifications.some((item) => item.kind === 'event'));
  await expect(204, 'POST', '/elementario/me/notifications/read', undefined, token);
  assert.equal((await expect(200, 'GET', '/elementario/me', undefined, token)).unreadNotifications, 0);
  await expect(204, 'DELETE', `/elemental-news/${draft.id}`, undefined, admin);
  await expect(204, 'DELETE', `/elemental-events/${event.id}`, undefined, admin);
});

test('a season theme is drafted, published and reverted without activating the season', options, async () => {
  const url = `/elemental-seasons/${season.id}/themes`;
  const onSite = async () => (await expect(200, 'GET', '/elementario/seasons')).find((item) => item.id === season.id);
  const before = await onSite();
  assert.equal(before.siteTheme, null);

  const neon = { preset: 'neon', tagline: ' Assuma o controle ', focus: 60, characters: true };
  const draft = await expect(201, 'POST', url, neon, admin);
  assert.deepEqual([draft.publishedVersion, draft.versions[0].version, draft.versions[0].config.tagline], [null, 1, 'Assuma o controle']);
  assert.equal((await onSite()).siteTheme, null);
  await expect(201, 'POST', url, { ...neon, preset: 'tesouro', tagline: null }, admin);

  assert.equal((await expect(200, 'PUT', `${url}/published`, { version: 2 }, admin)).publishedVersion, 2);
  await expect(404, 'PUT', `${url}/published`, { version: 99 }, admin);
  const published = await onSite();
  assert.deepEqual([published.siteTheme.preset, published.isActive, published.variants], ['tesouro', before.isActive, before.variants]);
  await expect(200, 'PUT', `${url}/published`, { version: 1 }, admin);
  assert.equal((await onSite()).siteTheme.preset, 'neon');
  assert.equal((await expect(200, 'PUT', `${url}/published`, { version: null }, admin)).versions.length, 2);
  assert.equal((await onSite()).siteTheme, null);

  await expect(400, 'POST', url, { ...neon, preset: 'outro' }, admin);
  await expect(404, 'GET', '/elemental-seasons/999999/themes', undefined, admin);
  await expect(401, 'GET', url);
});

test('the season appearance is edited without changing the active season', options, async () => {
  const updated = await expect(200, 'PUT', `/elemental-seasons/${season.id}`, { name: 'Infinito', chapter: 9, seasonNumber: 1, themeColor: '#8B2CF5', description: 'Colecione todos' }, admin);
  assert.deepEqual([updated.isActive, updated.themeColor], [true, '#8B2CF5']);
  await expect(400, 'PUT', `/elemental-seasons/${season.id}`, { name: 'Infinito', themeColor: 'roxo' }, admin);
});
