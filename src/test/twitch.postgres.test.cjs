// Twitch: login, canal, recompensas, resgates e overlay, com uma Twitch de mentira. Requer o mesmo banco local descartável de fortcards.postgres.test.cjs.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { once } = require('node:events');
const http = require('node:http');
const jwt = require('jsonwebtoken');
const { after, before, test } = require('node:test');

const enabled = Boolean(process.env.CORE_TEST_DATABASE) && process.env.CORE_TEST_DATABASE === process.env.DB_NAME
  && ['127.0.0.1', 'localhost'].includes(process.env.DB_HOST);
const options = { skip: !enabled && 'CORE_TEST_DATABASE não configurado' };
const SECRET = 'segredo-do-webhook';
const SCOPE = 'channel:manage:redemptions';
const FOLLOWS = 'moderator:read:followers';
const unique = () => String(800000000 + crypto.randomInt(90_000_000));

let pool; let server; let fake; let base; let admin; let vips; let streamers; let redemptions; let plan; let card;
/** O que a Twitch de mentira guarda. */
const twitch = { users: new Map(), live: new Map(), rewards: new Map(), redemptions: new Map(), subscriptions: new Map(), tokens: new Map(), follows: new Set(), codes: new Map(), revoked: [], refreshes: 0, down: false };

async function answer(request, url, body) {
  const path = url.pathname;
  if (twitch.down) return [503, { message: 'fora do ar' }];
  if (path === '/auth/token') {
    const form = new URLSearchParams(body);
    if (form.get('client_id') !== 'cliente' || form.get('client_secret') !== 'segredo') return [403, { message: 'invalid client secret' }];
    const kind = form.get('grant_type');
    if (kind === 'client_credentials') return [200, { access_token: 'app', expires_in: 5000 }];
    const old = kind === 'refresh_token' ? twitch.tokens.get(form.get('refresh_token')) : twitch.codes.get(form.get('code'));
    if (!old) return [400, { message: 'Invalid refresh token' }];
    if (kind === 'refresh_token') { twitch.refreshes++; twitch.tokens.delete(form.get('refresh_token')); } else twitch.codes.delete(form.get('code'));
    const [access, refresh] = [`a-${crypto.randomUUID()}`, `r-${crypto.randomUUID()}`];
    twitch.tokens.set(access, old); twitch.tokens.set(refresh, old);
    return [200, { access_token: access, refresh_token: refresh, expires_in: 14400, scope: old.scopes }];
  }
  if (path === '/auth/revoke') { twitch.revoked.push(new URLSearchParams(body).get('token')); return [200, {}]; }
  const token = (request.headers.authorization ?? '').split(' ')[1];
  const owner = twitch.tokens.get(token);
  if (path === '/auth/validate') return owner ? [200, { user_id: owner.id }] : [401, { message: 'invalid access token' }];
  const data = body ? JSON.parse(body) : undefined;
  const query = url.searchParams;
  if (path === '/api/eventsub/subscriptions') {
    if (token !== 'app') return [401, { message: 'app token' }];
    if (request.method === 'GET') return [200, { data: [...twitch.subscriptions.values()].filter((item) => query.get('type') ? item.type === query.get('type') : item.condition.broadcaster_user_id === query.get('user_id')) }];
    if (request.method === 'DELETE') { twitch.subscriptions.delete(query.get('id')); return [204]; }
    const id = crypto.randomUUID();
    assert.equal(data.transport.secret, SECRET);
    twitch.subscriptions.set(id, { id, ...data, transport: { method: 'webhook', callback: data.transport.callback }, status: 'enabled' });
    return [202, { data: [{ id }] }];
  }
  if (path === '/api/streams') {
    const startedAt = twitch.live.get(query.get('user_id'));
    return token === 'app' ? [200, { data: startedAt ? [{ type: 'live', started_at: startedAt }] : [] }] : [401, { message: 'app token' }];
  }
  if (!owner) return [401, { message: 'Invalid OAuth token' }];
  if (path === '/api/users') { const user = twitch.users.get(owner.id); return [200, { data: [user] }]; }
  if (query.get('broadcaster_id') !== owner.id) return [401, { message: 'broadcaster' }];
  if (path === '/api/channels/followers') {
    if (!owner.scopes.includes(FOLLOWS)) return [200, { total: 0, data: [] }];
    const user = query.get('user_id');
    return [200, { data: twitch.follows.has(`${user}>${owner.id}`) ? [{ user_id: user }] : [] }];
  }
  if (path === '/api/channel_points/custom_rewards') {
    const reward = twitch.rewards.get(query.get('id'));
    if (request.method === 'POST') {
      if ([...twitch.rewards.values()].some((item) => item.owner === owner.id && item.title === data.title)) return [400, { message: 'CREATE_CUSTOM_REWARD_DUPLICATE_REWARD' }];
      const id = crypto.randomUUID();
      twitch.rewards.set(id, { id, owner: owner.id, is_paused: false, ...data });
      return [200, { data: [{ id }] }];
    }
    if (!reward) return [404, { message: 'not found' }];
    if (request.method === 'GET') {
      return [200, { data: [{ ...reward, max_per_user_per_stream_setting: { is_enabled: reward.is_max_per_user_per_stream_enabled, max_per_user_per_stream: reward.max_per_user_per_stream },
        max_per_stream_setting: { is_enabled: reward.is_max_per_stream_enabled, max_per_stream: reward.max_per_stream } }] }];
    }
    if (request.method === 'DELETE') { twitch.rewards.delete(reward.id); return [204]; }
    Object.assign(reward, data);
    return [200, { data: [reward] }];
  }
  if (path === '/api/channel_points/custom_rewards/redemptions') {
    if (request.method === 'GET') {
      const all = [...twitch.redemptions.values()].filter((item) => item.reward.id === query.get('reward_id') && (query.get('id') ? item.id === query.get('id') : item.status === query.get('status')));
      return query.get('id') && !all.length ? [404, { message: 'not found' }] : [200, { data: all }];
    }
    const redemption = twitch.redemptions.get(query.get('id'));
    if (redemption?.status !== 'UNFULFILLED') return [404, { message: 'not unfulfilled' }];
    redemption.status = data.status;
    return [200, { data: [redemption] }];
  }
  return [404, { message: path }];
}

async function call(status, method, url, body, token = admin) {
  const response = await fetch(base + url, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
  const text = await response.text();
  assert.equal(response.status, status, `${method} ${url}: ${text.slice(0, 600)}`);
  return text ? JSON.parse(text) : undefined;
}

/** Uma pessoa na Twitch, ainda sem conta aqui. */
function onTwitch(name, broadcaster_type = '') {
  const id = unique();
  twitch.users.set(id, { id, login: name.toLowerCase(), display_name: name, profile_image_url: `https://static-cdn.jtvnw.net/${id}.png`, broadcaster_type });
  return { id, name };
}
function code(user, scopes = []) {
  const value = crypto.randomUUID();
  twitch.codes.set(value, { id: user.id, scopes });
  return { code: value, redirectUri: 'https://fortcards.me/twitch/retorno' };
}
const enter = async (user) => (await call(200, 'POST', '/auth/twitch', code(user), null)).token;
const idOf = (token) => jwt.decode(token).sub;
/** Conta criada pelo bot, com o Telegram. */
async function onTelegram(name) {
  const { rows: [{ id }] } = await pool.query(`INSERT INTO iam.tb_user (fk_id_role, status) SELECT id_role, 'active' FROM iam.tb_role WHERE name = 'Membro' RETURNING id_user AS id`);
  await pool.query(`INSERT INTO iam.tb_user_identity (fk_id_user, provider, provider_user_id, provider_data) VALUES ($1, 'telegram', $2, $3)`, [id, unique(), JSON.stringify({ first_name: name })]);
  return { id, token: jwt.sign({ sub: id, role: 'Membro' }, 'twitch-test') };
}
/** Assinante com o canal conectado e os dois resgates ligados. */
async function streamer(name) {
  const account = await onTelegram(name);
  await vips.registerPayment({ months: 1, paymentMethod: 'pix', amount: 3, registeredBy: null, userId: account.id, planId: plan.id });
  const channel = onTwitch(name, 'affiliate');
  twitch.live.set(channel.id, new Date(Date.now() - 60 * 60_000).toISOString());
  await call(200, 'POST', '/fortcards-site/me/streamer/connection', code(channel, [SCOPE]), account.token);
  const view = await call(200, 'PUT', '/fortcards-site/me/streamer', { rewards: [
    { coin: 'coupon', isEnabled: true, cost: 500, title: `Cupom ${name}` }, { coin: 'star', isEnabled: true, cost: 1500, title: `Estrela ${name}` }] }, account.token);
  const rewards = Object.fromEntries([...twitch.rewards.values()].filter((item) => item.owner === channel.id).map((item) => [item.title.startsWith('Cupom') ? 'coupon' : 'star', item]));
  return { ...account, channel, view, rewards };
}

async function webhook(type, body, { kind = 'notification', at = new Date().toISOString(), secret = SECRET, id = crypto.randomUUID() } = {}) {
  const text = JSON.stringify({ subscription: { type, status: 'enabled' }, ...body });
  const response = await fetch(`${base}/webhooks/twitch`, { method: 'POST', body: text, headers: {
    'content-type': 'application/json', 'twitch-eventsub-message-id': id, 'twitch-eventsub-message-timestamp': at, 'twitch-eventsub-message-type': kind,
    'twitch-eventsub-message-signature': `sha256=${crypto.createHmac('sha256', secret).update(id + at + text).digest('hex')}` } });
  return { status: response.status, type: response.headers.get('content-type'), text: await response.text() };
}
/** Alguém resgata na live: a Twitch guarda e avisa. */
async function redeem(reward, viewer, { cost = reward.cost, redeemedAt = new Date().toISOString(), isLost = false } = {}) {
  const id = crypto.randomUUID();
  const event = { id, user_id: viewer.id, user_name: viewer.name, redeemed_at: redeemedAt, status: 'UNFULFILLED', reward: { id: reward.id, cost, title: reward.title } };
  twitch.redemptions.set(id, event);
  if (!isLost) {
    const { status, text } = await webhook('channel.channel_points_custom_reward_redemption.add', { event });
    assert.ok(status < 300, text);
    await redemptions.processRedemptions();
  }
  return id;
}
const stored = async (id) => (await pool.query('SELECT status, reason, is_settled AS "isSettled", fk_id_user AS "userId", fk_id_card AS "cardId" FROM gamification.tb_fortcards_stream_redemption WHERE id_redemption = $1', [id])).rows[0];
const outcome = async (id) => { const { status, reason } = await stored(id); return [status, reason, twitch.redemptions.get(id).status]; };
const albumOf = async (userId) => (await pool.query('SELECT COALESCE(SUM(amount), 0)::int AS total FROM gamification.tb_fortcards_album WHERE fk_id_user = $1', [userId])).rows[0].total;

before(async () => {
  if (!enabled) return;
  fake = http.createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const [status, data] = await answer(request, new URL(request.url, 'http://x'), body).catch((error) => [500, { message: String(error) }]);
    response.writeHead(status, { 'content-type': 'application/json' }).end(data && JSON.stringify(data));
  }).listen(0, '127.0.0.1');
  await once(fake, 'listening');
  const address = `http://127.0.0.1:${fake.address().port}`;
  Object.assign(process.env, {
    NODE_ENV: 'development', JWT_SECRET: 'twitch-test', FNBR_API_TOKEN: 'service-test', OPENAPI_VALIDATE_RESPONSES: '1', GATEWAY_URL: address, GATEWAY_SECRET: 'x',
    TWITCH_CLIENT_ID: 'cliente', TWITCH_CLIENT_SECRET: 'segredo', TWITCH_WEBHOOK_SECRET: SECRET, TWITCH_API_URL: `${address}/api`, TWITCH_AUTH_URL: `${address}/auth`,
    TWITCH_CALLBACK_URL: 'https://api.exemplo.com/api/v1/webhooks/twitch' });
  ({ pool } = require('../dist/infra/database/postgres.config.js'));
  ({ vipsService: vips } = require('../dist/modules/vips/vips.service.js'));
  ({ twitchStreamers: streamers } = require('../dist/modules/twitch/twitch.streamers.js'));
  redemptions = require('../dist/modules/twitch/twitch.redemptions.js');
  await pool.query(`UPDATE bot_engine.tb_bot SET status = 'online', is_active = TRUE WHERE id_bot = 'fortcards'`);
  server = require('../dist/apifnbr.js').default.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  admin = (await call(200, 'POST', '/auth/mock', undefined, null)).token;
  await pool.query(`INSERT INTO cosmetics.tb_cosmetic_family (code, name) VALUES ('br', 'br') ON CONFLICT DO NOTHING`);
  await pool.query(`INSERT INTO cosmetics.tb_cosmetic_type (fk_id_family, code) SELECT id_family, 'outfit' FROM cosmetics.tb_cosmetic_family WHERE code = 'br' ON CONFLICT DO NOTHING`);
  const { rows } = await pool.query(
    `INSERT INTO cosmetics.tb_cosmetic (fk_id_family, fk_id_type, game_id, name, featured_url, intro_chapter, intro_season)
     SELECT f.id_family, t.id_type, $1 || n, 'Skin ' || $1 || n, 'https://fortnite-api.com/' || n || '.png', 1, '2'
     FROM GENERATE_SERIES(1, 2) n, cosmetics.tb_cosmetic_family f JOIN cosmetics.tb_cosmetic_type t ON t.fk_id_family = f.id_family AND t.code = 'outfit' WHERE f.code = 'br' RETURNING id_cosmetic AS id`, [`tw${unique()}`]);
  card = (await call(201, 'POST', '/fortcards/cards', { cosmeticId: rows[0].id, source: 'itemshop', status: 'available', price: 800 })).id;
  await call(201, 'POST', '/fortcards/cards', { cosmeticId: rows[1].id, source: 'battlepass', status: 'available', price: 800 });
  const [{ benefits }] = await call(200, 'GET', '/club-plans');
  plan = await call(201, 'POST', '/club-plans', { name: `Live ${unique()}`, monthlyPrice: null, groupQuota: 0, channelQuota: 0, cycleDays: 30, streamCouponQuota: 2, streamStarQuota: 1, benefits: { ...benefits, cardsLive: true } });
});
after(async () => {
  if (!enabled) return;
  await new Promise((resolve) => server.close(resolve));
  await new Promise((resolve) => fake.close(resolve));
  await pool.end();
});

test('the panel turns the integration on and sets the minimum costs', options, async () => {
  const settings = await call(200, 'GET', '/streamers/settings');
  assert.equal(settings.isConfigured, true);
  assert.equal(settings.callbackUrl, 'https://api.exemplo.com/api/v1/webhooks/twitch');
  const saved = await call(200, 'PUT', '/streamers/settings', { isEnabled: true, coupon: { minCost: 500 }, star: { minCost: 1500 } });
  assert.equal(saved.isEnabled, true);
  await call(400, 'PUT', '/streamers/settings', { isEnabled: true, coupon: { minCost: 0 }, star: { minCost: 1500 } });
  assert.equal(plan.streamCouponQuota, 2);
});

test('Twitch creates an account, and links to an existing one', options, async () => {
  const viewer = onTwitch('Nina');
  const token = await enter(viewer);
  const me = await call(200, 'GET', '/fortcards-site/me', undefined, token);
  assert.equal(me.name, 'Nina');
  assert.deepEqual(me.providers, ['twitch']);
  assert.equal(idOf(await enter(viewer)), idOf(token), 'entra na mesma conta');
  await call(401, 'POST', '/auth/twitch', { code: 'usado', redirectUri: 'https://fortcards.me/twitch/retorno' }, null);
  const ana = await onTelegram('Ana');
  const linked = await call(200, 'POST', '/elementario/me/identities/twitch', code(onTwitch('AnaTv')), ana.token);
  assert.equal(idOf(linked.token), ana.id);
  assert.deepEqual((await call(200, 'GET', '/elementario/me', undefined, ana.token)).providers, ['telegram', 'twitch']);
  await call(409, 'POST', '/fortcards-site/me/identities/twitch', code(onTwitch('OutraTv')), ana.token);
});

test('a Twitch account joins the Telegram one with its cards and its subscription', options, async () => {
  const viewer = onTwitch('Junta');
  const token = await enter(viewer);
  await call(200, 'GET', '/fortcards-site/me', undefined, token);
  await pool.query('INSERT INTO gamification.tb_fortcards_album (fk_id_user, fk_id_card, amount) VALUES ($1, $2, 2)', [idOf(token), card]);
  const main = await onTelegram('Junta');
  await call(200, 'POST', '/fortcards-site/me/identities/twitch', code(viewer), main.token);
  assert.equal(await albumOf(main.id), 2);
  assert.equal((await pool.query('SELECT 1 FROM iam.tb_user WHERE id_user = $1', [idOf(token)])).rowCount, 0);
  const paying = onTwitch('Paga');
  const paid = idOf(await enter(paying));
  await vips.registerPayment({ months: 1, paymentMethod: 'pix', amount: 3, registeredBy: null, userId: paid, planId: plan.id });
  const ends = async (id) => (await pool.query(`SELECT end_date - (NOW() AT TIME ZONE 'America/Sao_Paulo')::date AS days FROM economy.tb_subscription WHERE fk_id_user = $1 AND status = 'active'`, [id])).rows.map((row) => row.days);
  const free = await onTelegram('Sem');
  await call(200, 'POST', '/fortcards-site/me/identities/twitch', code(paying), free.token);
  assert.deepEqual(await ends(free.id), [30], 'a assinatura foi junto');
  assert.equal((await vips.payments(free.id)).length, 1);
  assert.equal((await pool.query('SELECT 1 FROM iam.tb_user WHERE id_user = $1', [paid])).rowCount, 0);
  // Com as duas assinando, o tempo se soma.
  const [both, extra] = [await onTelegram('Dupla'), onTwitch('Dupla')];
  const other = idOf(await enter(extra));
  const usual = (await call(200, 'GET', '/club-plans')).find((item) => item.id !== plan.id);
  await vips.registerPayment({ months: 1, paymentMethod: 'pix', amount: 3, registeredBy: null, userId: both.id, planId: plan.id });
  await vips.registerPayment({ months: 2, paymentMethod: 'pix', amount: 6, registeredBy: null, userId: other, planId: usual.id });
  await call(200, 'POST', '/fortcards-site/me/identities/twitch', code(extra), both.token);
  assert.deepEqual(await ends(both.id), [90]);
  const { rows: [{ schedule }] } = await pool.query(`SELECT plan_schedule AS schedule FROM economy.tb_subscription WHERE fk_id_user = $1 AND status = 'active'`, [both.id]);
  assert.equal(schedule.length, 2, 'cada parte no plano em que foi paga');
  assert.equal((await vips.payments(both.id)).length, 2);
});

test('any two logins become one account, and each one adds its cards once', options, async () => {
  const give = (id, amount) => pool.query('INSERT INTO gamification.tb_fortcards_album (fk_id_user, fk_id_card, amount) VALUES ($1, $2, $3)', [id, card, amount]);
  const holds = async (id) => (await pool.query('SELECT provider::text FROM iam.tb_user_identity WHERE fk_id_user = $1 ORDER BY 1', [id])).rows.map((row) => row.provider);
  /** Conta criada só pelo Google. */
  const onGoogle = async (name, amount) => {
    const { rows: [{ id }] } = await pool.query(`INSERT INTO iam.tb_user (fk_id_role, status) SELECT id_role, 'active' FROM iam.tb_role WHERE name = 'Membro' RETURNING id_user AS id`);
    await pool.query(`INSERT INTO iam.tb_user_identity (fk_id_user, provider, provider_user_id, provider_data) VALUES ($1, 'google', $2, $3)`, [id, unique(), JSON.stringify({ first_name: name })]);
    const token = jwt.sign({ sub: id, role: 'Membro' }, 'twitch-test');
    await call(200, 'GET', '/fortcards-site/me', undefined, token);
    await give(id, amount);
    return { id, token };
  };
  const playing = async (name, amount) => {
    const user = onTwitch(name);
    const token = await enter(user);
    await call(200, 'GET', '/fortcards-site/me', undefined, token);
    await give(idOf(token), amount);
    return { user, id: idOf(token), token };
  };
  const link = (user, token, status = 200) => call(status, 'POST', '/fortcards-site/me/identities/twitch', code(user), token);
  const { transaction } = require('../dist/infra/database/transaction.js');
  const { joinCollections } = require('../dist/modules/fortcards/fortcards.merge.js');
  const join = (from, into) => transaction(async (client) => {
    await joinCollections(client, from, into);
    await client.query('UPDATE iam.tb_user_identity SET fk_id_user = $2 WHERE fk_id_user = $1', [from, into]);
    await client.query('DELETE FROM iam.tb_user WHERE id_user = $1', [from]);
  });
  // Google e Twitch, sem Telegram: fica a conta em uso.
  const [gil, gilTv] = [await onGoogle('Gil', 1), await playing('Gil', 2)];
  assert.equal(idOf((await link(gilTv.user, gil.token)).token), gil.id);
  assert.deepEqual([await holds(gil.id), await albumOf(gil.id)], [['google', 'twitch'], 3]);
  // A conta já unida ainda soma tudo ao Telegram.
  const tele = await onTelegram('Gil');
  await call(200, 'GET', '/fortcards-site/me', undefined, tele.token);
  await join(gil.id, tele.id);
  assert.deepEqual([await holds(tele.id), await albumOf(tele.id)], [['google', 'telegram', 'twitch'], 3]);
  // O Google somado antes não impede a primeira Twitch.
  const [ana, anaGoogle, anaTv] = [await onTelegram('Lia'), await onGoogle('Lia', 1), await playing('Lia', 2)];
  await call(200, 'GET', '/fortcards-site/me', undefined, ana.token);
  await join(anaGoogle.id, ana.id);
  await link(anaTv.user, ana.token);
  assert.equal(await albumOf(ana.id), 3);
  // Soltar a Twitch e entrar com outra não soma de novo: vai para a equipe.
  await pool.query(`DELETE FROM iam.tb_user_identity WHERE fk_id_user = $1 AND provider = 'twitch'`, [ana.id]);
  await link((await playing('Farm', 5)).user, ana.token);
  assert.equal(await albumOf(ana.id), 3);
  assert.equal((await pool.query(`SELECT 1 FROM gamification.tb_fortcards_merge WHERE fk_id_user = $1 AND status = 'held'`, [ana.id])).rowCount, 1);
  // Duas contas com o mesmo tipo de login continuam separadas.
  await link((await playing('Outra', 1)).user, ana.token, 409);
});

test('only who has the benefit, an affiliate channel and the permission connects a channel', options, async () => {
  const common = await onTelegram('Comum');
  const view = await call(200, 'GET', '/fortcards-site/me/streamer', undefined, common.token);
  assert.deepEqual([view.isAvailable, view.isAllowed, view.channel, view.rewards.length], [true, false, null, 0]);
  await call(403, 'POST', '/fortcards-site/me/streamer/connection', code(onTwitch('Comum', 'affiliate'), [SCOPE]), common.token);
  await call(409, 'POST', '/fortcards-site/me/streamer/overlay-test', { coin: 'coupon' }, common.token);
  await vips.registerPayment({ months: 1, paymentMethod: 'pix', amount: 3, registeredBy: null, userId: common.id, planId: plan.id });
  await call(409, 'POST', '/fortcards-site/me/streamer/connection', code(onTwitch('Pequeno'), [SCOPE]), common.token);
  await call(409, 'POST', '/fortcards-site/me/streamer/connection', code(onTwitch('SemEscopo', 'partner')), common.token);
});

test('the channel gets the two rewards as configured, never below the minimum', options, async () => {
  const { view, rewards, token, channel, id } = await streamer('Bia');
  assert.equal(view.channel.status, 'connected');
  assert.deepEqual(view.quotas.map(({ coin, available }) => [coin, available]), [['coupon', 2], ['star', 1]]);
  assert.ok(view.rewards.every(({ isLive, isPaused, error }) => isLive && !isPaused && !error));
  assert.deepEqual([rewards.coupon.cost, rewards.star.cost, rewards.coupon.should_redemptions_skip_request_queue, rewards.coupon.max_per_user_per_stream], [500, 1500, false, 1]);
  assert.equal([...twitch.subscriptions.values()].filter((item) => item.condition.broadcaster_user_id === channel.id).length, 5);
  await call(400, 'PUT', '/fortcards-site/me/streamer', { rewards: [{ coin: 'star', isEnabled: true, cost: 1499, title: 'Barata' }] }, token);
  await call(400, 'PUT', '/fortcards-site/me/streamer', { rewards: [{ coin: 'star', isEnabled: true, cost: 1500, title: 'cupom bia' }] }, token);
  // Mexida pela Twitch: o nome vale, o preço baixo volta.
  Object.assign(rewards.coupon, { title: 'Meu cupom', cost: 1 });
  await webhook('channel.channel_points_custom_reward.update', { event: { id: rewards.coupon.id } });
  for (let tries = 0; rewards.coupon.cost === 1 && tries < 50; tries++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual([rewards.coupon.title, rewards.coupon.cost], ['Meu cupom', 500]);
  // Subir o mínimo sobe o preço no canal.
  await call(200, 'PUT', '/streamers/settings', { isEnabled: true, coupon: { minCost: 700 }, star: { minCost: 1500 } });
  for (let tries = 0; rewards.coupon.cost !== 700 && tries < 100; tries++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(rewards.coupon.cost, 700);
  await call(200, 'PUT', '/streamers/settings', { isEnabled: true, coupon: { minCost: 500 }, star: { minCost: 1500 } });
  const { items } = await call(200, 'GET', '/streamers?search=bia');
  assert.equal(items.find((item) => item.id === id).channelName, 'Bia');
  assert.ok(!JSON.stringify(items).includes('overlayToken'));
});

test('a redemption gives one card of the pack, uses the quota of the streamer and pauses at the end of it', options, async () => {
  const live = await streamer('Caio');
  const viewer = onTwitch('Vera');
  const viewerId = idOf(await enter(viewer));
  const first = await redeem(live.rewards.coupon, viewer);
  assert.deepEqual(await outcome(first), ['delivered', null, 'FULFILLED']);
  assert.deepEqual([(await stored(first)).userId, await albumOf(viewerId)], [viewerId, 1]);
  // O mesmo aviso de novo não dá outro card.
  await webhook('channel.channel_points_custom_reward_redemption.add', { event: twitch.redemptions.get(first) });
  await redemptions.processRedemptions();
  assert.equal(await albumOf(viewerId), 1);
  assert.equal(live.rewards.coupon.is_paused, false);
  await redeem(live.rewards.coupon, viewer);
  assert.equal(live.rewards.coupon.is_paused, true, 'cota no fim');
  assert.deepEqual(await outcome(await redeem(live.rewards.coupon, viewer)), ['refused', 'quota', 'CANCELED']);
  assert.deepEqual(await outcome(await redeem(live.rewards.star, viewer)), ['delivered', null, 'FULFILLED']);
  const view = await call(200, 'GET', '/fortcards-site/me/streamer', undefined, live.token);
  assert.deepEqual(view.quotas.map(({ used, available }) => [used, available]), [[2, 0], [1, 0]]);
  assert.equal(view.recent.length, 4);
  // O card tem origem no histórico: a conferência não o aponta.
  await call(200, 'POST', '/fortcards/issues/scan');
  assert.deepEqual((await call(200, 'GET', '/fortcards/issues?pageSize=100')).items.filter(({ user }) => [viewerId, live.id].includes(user.id)), []);
  assert.equal((await call(200, 'GET', '/streamers/redemptions?status=refused&search=caio')).items[0].reason, 'quota');
  // No ciclo seguinte a cota volta inteira e a recompensa também.
  await pool.query(`UPDATE gamification.tb_fortcards_stream_redemption SET decided_at = NOW() - INTERVAL '40 days' WHERE fk_id_streamer = $1`, [live.id]);
  await pool.query('UPDATE gamification.tb_fortcards_streamer SET checked_at = NULL WHERE fk_id_user = $1', [live.id]);
  await streamers.review();
  assert.equal(live.rewards.coupon.is_paused, false);
});

test('a redemption is a pack with the cards of the plan of who redeems, and takes one from the quota', options, async () => {
  const live = await streamer('Pablo');
  const [subscriber, common] = [onTwitch('Assina'), onTwitch('Comum')];
  const [subscriberId, commonId] = [idOf(await enter(subscriber)), idOf(await enter(common))];
  await vips.registerPayment({ months: 1, paymentMethod: 'pix', amount: 3, registeredBy: null, userId: subscriberId, planId: plan.id });
  const { groups } = await call(200, 'GET', '/fortcards/pack-cards');
  const one = { min: 1, max: 1 };
  const set = (cards) => call(200, 'PUT', '/fortcards/pack-cards', { groups: groups.map(({ planId }) => ({ planId, coupon: planId === plan.id ? cards : one, star: one })) });
  await set({ min: 6, max: 6 });
  try {
    const [big, small] = [await redeem(live.rewards.coupon, subscriber), await redeem(live.rewards.coupon, common)];
    assert.deepEqual([await albumOf(subscriberId), await albumOf(commonId)], [6, 1]);
    const view = await call(200, 'GET', '/fortcards-site/me/streamer', undefined, live.token);
    assert.equal(view.quotas[0].used, 2, 'um por resgate, e não por card');
    const extras = (id) => view.recent.find((item) => item.id === id).extraCards.length;
    assert.deepEqual([extras(big), extras(small)], [5, 0]);
    const events = (await call(200, 'GET', `/fortcards-site/overlay?token=${view.overlayToken}&after=0`, undefined, null)).events;
    assert.deepEqual(events.map(({ received }) => received.extras.length), [5, 0]);
    assert.deepEqual([events[0].received.amount, ...events[0].received.extras.map(({ amount }) => amount)], [1, 2, 3, 4, 5, 6], 'as cópias na ordem do sorteio');
    // O teste mostra o que o plano do próprio streamer dá, sem repetir card.
    await call(204, 'POST', '/fortcards-site/me/streamer/overlay-test', { coin: 'coupon' }, live.token);
    const tested = (await call(200, 'GET', `/fortcards-site/overlay?token=${view.overlayToken}&after=${events[1].id}`, undefined, null)).events[0];
    const available = (await pool.query(`SELECT COUNT(*)::int AS total FROM gamification.tb_fortcards_card WHERE status = 'available' AND source = 'itemshop'`)).rows[0].total;
    assert.deepEqual([tested.isTest, tested.received.extras.length], [true, Math.min(6, available) - 1]);
    // Os cards a mais também têm origem no histórico.
    await call(200, 'POST', '/fortcards/issues/scan');
    assert.deepEqual((await call(200, 'GET', '/fortcards/issues?pageSize=100')).items.filter(({ user }) => [subscriberId, commonId].includes(user.id)), []);
  } finally { await set(one); }
});

test('only who turns on being a streamer shows the channel on the public profiles', options, async () => {
  const live = await streamer('Rute');
  const { token } = live;
  const { handle } = await call(200, 'PATCH', '/elementario/me', { isPublic: true }, token);
  const links = async () => [(await call(200, 'GET', `/fortcards-site/collectors/${handle}`, undefined, null)).twitchUrl, (await call(200, 'GET', `/elementario/collectors/${handle}`, undefined, null)).twitchUrl];
  await call(200, 'GET', '/fortcards-site/me', undefined, token);
  assert.deepEqual(await links(), [null, null], 'só conectar não mostra');
  const turn = (isStreamer, status = 200, who = token) => call(status, 'PATCH', '/fortcards-site/me/streamer/profile', { isStreamer }, who);
  assert.deepEqual([(await turn(true)).isStreamer, (await turn(true)).twitchLogin], [true, 'rute']);
  assert.deepEqual(await links(), ['https://www.twitch.tv/rute', 'https://www.twitch.tv/rute']);
  await call(200, 'PATCH', `/streamers/${live.id}`, { isBlocked: true });
  assert.deepEqual(await links(), [null, null], 'bloqueado pela equipe');
  await turn(true, 403);
  await call(200, 'PATCH', `/streamers/${live.id}`, { isBlocked: false });
  await turn(false);
  assert.deepEqual(await links(), [null, null]);
  await turn(true, 409, (await onTelegram('Sem Twitch')).token);
  // Quem não assina também pode mostrar o canal.
  assert.equal((await turn(true, 200, await enter(onTwitch('Livre')))).isStreamer, true);
});

test('the quest of linking a Twitch is only done with a Twitch, whatever the other logins', options, async () => {
  const quest = await call(201, 'POST', '/fortcards/quests', { kind: 'twitch', title: `Conectar a Twitch ${unique()}`, target: 3, rewardCoin: 'coupon', rewardAmount: 1 });
  try {
    assert.equal(quest.target, 1);
    await call(400, 'PUT', `/fortcards/quests/${quest.id}`, { kind: 'twitch', title: 'x', target: 1, rewardCoin: 'coupon', rewardAmount: 1, repeatUnit: 'day', repeatEvery: 1 });
    const isDone = async (token) => (await call(200, 'POST', '/fortcards-site/me/quests/review', undefined, token)).quests.find(({ id }) => id === quest.id).isDone;
    const { token } = await onTelegram('Sem Twitch');
    await pool.query(`INSERT INTO iam.tb_user_identity (fk_id_user, provider, provider_user_id, provider_data) VALUES ($1, 'google', $2, '{}')`, [idOf(token), unique()]);
    assert.equal(await isDone(token), false, 'Telegram e Google não contam');
    assert.equal(await isDone(await enter(onTwitch('Com Twitch'))), true);
  } finally { await call(200, 'PUT', `/fortcards/quests/${quest.id}`, { kind: 'twitch', title: 'x', target: 1, rewardCoin: 'coupon', rewardAmount: 1, isActive: false }); }
});

test('quests of accounts, of live redemptions and of following a channel', options, async () => {
  const quests = (await call(200, 'GET', '/fortcards/quests')).filter(({ kind }) => ['accounts', 'live_coupon', 'live_star', 'follow'].includes(kind));
  assert.deepEqual(quests.map(({ isActive }) => isActive), [false, false, false, false], 'prontas e desligadas');
  const save = ({ id, ...quest }, changes) => {
    const { kind, title, description, target, rewardCoin, rewardAmount, displayOrder, isRetroactive } = quest;
    return call(200, 'PUT', `/fortcards/quests/${id}`, { kind, title, description, target, rewardCoin, rewardAmount, displayOrder, isRetroactive, ...changes });
  };
  for (const quest of quests) await save(quest, { isActive: true });
  try {
    const live = await streamer('Sara');
    const viewer = onTwitch('Tito');
    const token = await enter(viewer);
    const review = async () => new Map((await call(200, 'POST', '/fortcards-site/me/quests/review', undefined, token)).quests.map((quest) => [quest.kind, quest]));
    const reconnect = (scopes) => call(200, 'POST', '/fortcards-site/me/streamer/connection', code(live.channel, scopes), live.token);
    const listed = (map) => map.get('follow').channels.some(({ name }) => name === 'Sara');
    let state = await review();
    assert.deepEqual(['accounts', 'live_coupon', 'live_star', 'follow'].map((kind) => state.get(kind).isDone), [false, false, false, false]);
    assert.deepEqual([state.get('accounts').progress, listed(state)], [1, false], 'o streamer ainda não permitiu');
    assert.equal((await reconnect([SCOPE, FOLLOWS])).channel.canReadFollows, true);
    assert.equal(listed(await review()), false, 'nem ligou "Sou streamer"');
    await call(200, 'PATCH', '/fortcards-site/me/streamer/profile', { isStreamer: true }, live.token);
    assert.equal(listed(await review()), true);
    twitch.follows.add(`${viewer.id}>${live.channel.id}`);
    state = await review();
    assert.deepEqual([state.get('follow').isDone, state.get('follow').channels], [true, undefined]);
    await redeem(live.rewards.coupon, viewer);
    await redeem(live.rewards.star, viewer);
    await pool.query(`INSERT INTO iam.tb_user_identity (fk_id_user, provider, provider_user_id, provider_data) VALUES ($1, 'google', $2, '{}')`, [idOf(token), unique()]);
    state = await review();
    assert.deepEqual(['accounts', 'live_coupon', 'live_star'].map((kind) => state.get(kind).isDone), [true, true, true]);
    await call(400, 'PUT', `/fortcards/quests/${quests.find(({ kind }) => kind === 'accounts').id}`, { kind: 'accounts', title: 'x', target: 4, rewardCoin: 'coupon', rewardAmount: 1 });
  } finally { for (const quest of quests) await save(quest, { isActive: false }); }
});

test('a quest of following one channel accepts who is outside the Clubinho and takes the reward back from who leaves', options, async () => {
  const { checkMemberships } = require('../dist/modules/fortcards/fortcards.membership.js');
  const channels = async () => (await call(200, 'GET', '/fortcards/quest-channels'));
  const owner = onTwitch('Vera'); // Nem assinante, nem Afiliada.
  const streamerToken = await enter(owner);
  const chat = `twitch:${owner.id}`;
  const mine = async () => (await channels()).find((item) => item.chat === chat);
  const input = { kind: 'follow', title: 'Seguir a Vera', chat, target: 5, rewardCoin: 'vbuck', rewardAmount: 800 };
  const connect = (status, scopes) => call(status, 'POST', '/fortcards-site/me/streamer/connection', code(owner, scopes), streamerToken);
  assert.equal(await mine(), undefined, 'só aparece com "Sou streamer" ligado');
  await call(200, 'PATCH', '/fortcards-site/me/streamer/profile', { isStreamer: true }, streamerToken);
  assert.deepEqual([(await mine()).isMember, (await mine()).canCheck], [false, false]);
  await call(409, 'POST', '/fortcards/quests', input);
  await call(400, 'POST', '/fortcards/quests', { ...input, chat: '@vera' });
  await connect(403, [SCOPE, FOLLOWS]);
  await connect(409, []);
  const view = await connect(200, [FOLLOWS]);
  assert.deepEqual([view.channel.canReadFollows, view.channel.canGiveCards, view.rewards, view.overlayToken], [true, false, [], null]);
  await call(409, 'PUT', '/fortcards-site/me/streamer', { rewards: [{ coin: 'coupon', isEnabled: true, cost: 500, title: 'x' }] }, streamerToken);
  assert.equal((await mine()).canCheck, true);
  const quest = await call(201, 'POST', '/fortcards/quests', input);
  assert.deepEqual([quest.target, quest.chat], [1, chat]);
  try {
    const viewer = onTwitch('Xavier'); // Só com a Twitch, sem o Telegram.
    const token = await enter(viewer);
    const review = async () => (await call(200, 'POST', '/fortcards-site/me/quests/review', undefined, token)).quests.find(({ id }) => id === quest.id);
    const vbucks = async (who = token) => (await call(200, 'GET', '/fortcards-site/me', undefined, who)).wallet.vbucks;
    const recheck = async () => { await pool.query(`UPDATE gamification.tb_fortcards_quest_done SET checked_at = 'epoch' WHERE fk_id_quest = $1`, [quest.id]); await checkMemberships(500); };
    const follow = `${viewer.id}>${owner.id}`;
    let state = await review();
    assert.deepEqual([state.isDone, state.chatName, state.chatUrl, state.channels], [false, 'Vera', 'https://www.twitch.tv/vera', undefined]);
    twitch.follows.add(follow);
    const started = await vbucks();
    assert.equal((await review()).isDone, true);
    assert.equal(await vbucks(), started + 800);
    // Gasta a recompensa num card.
    await pool.query(`UPDATE gamification.tb_fortcards_player SET vbucks = 0 WHERE fk_id_user = $1`, [idOf(token)]);
    await pool.query(`INSERT INTO gamification.tb_fortcards_statement (fk_id_user, coin, amount, origin, reference) VALUES ($1, 'vbuck', -800, 'shop', $2)`, [idOf(token), String(card)]);
    await pool.query('INSERT INTO gamification.tb_fortcards_album (fk_id_user, fk_id_card) VALUES ($1, $2)', [idOf(token), card]);
    const album = async (who = token) => (await call(200, 'GET', '/fortcards-site/me/album', undefined, who)).items.map(({ id, origins }) => [id, origins.map(({ key }) => key)]);
    assert.deepEqual(await album(), [[card, ['shop']]]);
    twitch.follows.delete(follow);
    // A Twitch fora do ar não pune ninguém.
    twitch.down = true;
    await recheck();
    twitch.down = false;
    assert.equal((await album()).length, 1);
    await recheck();
    assert.deepEqual(await album(), []);
    state = await review();
    assert.deepEqual([state.isDone, state.hasLeft], [false, true]);
    const [locked] = await call(200, 'GET', '/fortcards-site/me/locked-cards', undefined, token);
    assert.deepEqual(locked.chats[0].chatUrl, 'https://www.twitch.tv/vera');
    // O que está bloqueado acompanha a pessoa para a conta do Telegram.
    const kept = await onTelegram('Xavier T');
    const { token: joined } = await call(200, 'POST', '/fortcards-site/me/identities/twitch', code(viewer), kept.token);
    assert.equal(idOf(joined), kept.id);
    twitch.follows.add(follow);
    await recheck();
    assert.deepEqual(await album(joined), [[card, ['shop']]]);
    // Sem a autorização do canal, ninguém perde nada.
    twitch.follows.delete(follow);
    await call(200, 'DELETE', '/fortcards-site/me/streamer', undefined, streamerToken);
    await recheck();
    assert.equal((await album(joined)).length, 1);
    assert.equal((await mine()).canCheck, false);
  } finally { twitch.down = false; await pool.query('UPDATE gamification.tb_fortcards_quest SET is_active = FALSE WHERE id_quest = $1', [quest.id]); }
});

const until = async (done) => { for (let tries = 0; !done() && tries < 100; tries++) await new Promise((resolve) => setTimeout(resolve, 20)); assert.ok(done()); };

test('each streamer chooses the limits of the own stream', options, async () => {
  const [{ token, rewards, view }, other] = [await streamer('Tati'), await streamer('Ugo')];
  assert.deepEqual(view.rewards.map(({ maxPerViewer, maxPerStream }) => [maxPerViewer, maxPerStream]), [[1, 0], [1, 0]]);
  const coupon = { coin: 'coupon', isEnabled: true, cost: 500, title: 'Cupom Tati' };
  const saved = await call(200, 'PUT', '/fortcards-site/me/streamer', { rewards: [{ ...coupon, maxPerViewer: 0, maxPerStream: 20 }] }, token);
  assert.deepEqual(saved.rewards.map(({ maxPerViewer, maxPerStream }) => [maxPerViewer, maxPerStream]), [[0, 20], [1, 0]]);
  const { is_max_per_user_per_stream_enabled: perViewer, is_max_per_stream_enabled: perStream, max_per_stream: most } = rewards.coupon;
  assert.deepEqual([perViewer, perStream, most], [false, true, 20]);
  assert.deepEqual([other.rewards.coupon.max_per_user_per_stream, other.rewards.coupon.is_max_per_stream_enabled], [1, false], 'o outro canal não muda');
  // O site de antes não manda os limites: eles ficam.
  assert.equal((await call(200, 'PUT', '/fortcards-site/me/streamer', { rewards: [coupon] }, token)).rewards[0].maxPerStream, 20);
  await call(400, 'PUT', '/fortcards-site/me/streamer', { rewards: [{ ...coupon, maxPerStream: -1 }] }, token);
  // Mudar pela Twitch também vale.
  Object.assign(rewards.coupon, { is_max_per_user_per_stream_enabled: true, max_per_user_per_stream: 3, is_max_per_stream_enabled: false });
  await webhook('channel.channel_points_custom_reward.update', { event: { id: rewards.coupon.id } });
  let limits;
  for (let tries = 0; limits?.[0] !== 3 && tries < 50; tries++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    limits = (({ maxPerViewer, maxPerStream }) => [maxPerViewer, maxPerStream])((await call(200, 'GET', '/fortcards-site/me/streamer', undefined, token)).rewards[0]);
  }
  assert.deepEqual(limits, [3, 0]);
  assert.deepEqual([rewards.coupon.max_per_user_per_stream, rewards.coupon.is_max_per_stream_enabled], [3, false], 'e não volta atrás');
});

test('packs are given only during the stream, unless the streamer wants otherwise', options, async () => {
  const { id, token, channel, rewards } = await streamer('Vivi');
  const viewer = onTwitch('Espectador');
  await enter(viewer);
  const event = { broadcaster_user_id: channel.id };
  const during = new Date().toISOString();
  // A live termina: os resgates pausam, mas o que foi pedido nela ainda vale.
  twitch.live.delete(channel.id);
  await webhook('stream.offline', { event });
  await until(() => rewards.coupon.is_paused && rewards.star.is_paused);
  let view = await call(200, 'GET', '/fortcards-site/me/streamer', undefined, token);
  assert.deepEqual([view.channel.onlyLive, view.channel.isOnAir, view.rewards[0].isPaused], [true, false, true]);
  assert.deepEqual(await outcome(await redeem(rewards.star, viewer, { redeemedAt: during })), ['delivered', null, 'FULFILLED']);
  assert.deepEqual(await outcome(await redeem(rewards.coupon, viewer)), ['refused', 'offline', 'CANCELED']);
  // Começa outra: tudo volta sozinho.
  const startedAt = new Date(Date.now() - 1000).toISOString();
  twitch.live.set(channel.id, startedAt);
  await webhook('stream.online', { event: { ...event, type: 'live', started_at: startedAt } });
  await until(() => !rewards.coupon.is_paused);
  assert.equal(rewards.star.is_paused, true, 'a cota da estrela acabou');
  assert.deepEqual(await outcome(await redeem(rewards.coupon, viewer)), ['delivered', null, 'FULFILLED']);
  // Um aviso perdido: a Twitch é consultada antes da recusa.
  await pool.query(`UPDATE gamification.tb_fortcards_streamer SET live_started_at = NOW() - INTERVAL '2 days', live_ended_at = NOW() - INTERVAL '1 day' WHERE fk_id_user = $1`, [id]);
  assert.equal((await outcome(await redeem(rewards.coupon, viewer)))[0], 'delivered');
  // Quem prefere dar a qualquer hora.
  const free = await streamer('Wal');
  twitch.live.delete(free.channel.id);
  await webhook('stream.offline', { event: { broadcaster_user_id: free.channel.id } });
  await until(() => free.rewards.coupon.is_paused);
  view = await call(200, 'PUT', '/fortcards-site/me/streamer', { onlyLive: false, rewards: [{ coin: 'coupon', isEnabled: true, cost: 500, title: 'Cupom Wal' }] }, free.token);
  assert.deepEqual([view.channel.onlyLive, free.rewards.coupon.is_paused], [false, false]);
  assert.equal((await outcome(await redeem(free.rewards.coupon, viewer)))[0], 'delivered');
});

test('two redemptions at the same time never pass the quota', options, async () => {
  const live = await streamer('Duda');
  const viewers = await Promise.all(['V1', 'V2', 'V3', 'V4'].map(async (name) => { const viewer = onTwitch(name); await enter(viewer); return viewer; }));
  const ids = await Promise.all(viewers.map((viewer) => redeem(live.rewards.coupon, viewer)));
  const states = (await Promise.all(ids.map(outcome))).map(([status, , onTwitchSide]) => `${status}/${onTwitchSide}`).sort();
  assert.deepEqual(states, ['delivered/FULFILLED', 'delivered/FULFILLED', 'refused/CANCELED', 'refused/CANCELED']);
});

test('who cannot receive gets the points back', options, async () => {
  const live = await streamer('Edu');
  const stranger = onTwitch('Estranho');
  assert.deepEqual(await outcome(await redeem(live.rewards.coupon, stranger)), ['refused', 'unlinked', 'CANCELED']);
  assert.deepEqual(await outcome(await redeem(live.rewards.coupon, live.channel)), ['refused', 'own', 'CANCELED']);
  const viewer = onTwitch('Zeca');
  const viewerId = idOf(await enter(viewer));
  assert.deepEqual(await outcome(await redeem(live.rewards.coupon, viewer, { cost: 1 })), ['refused', 'cost', 'CANCELED']);
  // Já resolvido à mão na Twitch enquanto a API estava fora do ar.
  const old = await redeem(live.rewards.coupon, viewer, { redeemedAt: new Date(Date.now() - 600_000).toISOString(), isLost: true });
  await redemptions.receive(twitch.redemptions.get(old));
  twitch.redemptions.get(old).status = 'CANCELED';
  await redemptions.processRedemptions();
  assert.deepEqual(await outcome(old), ['refused', 'gone', 'CANCELED']);
  await call(200, 'PATCH', `/streamers/${live.id}`, { isBlocked: true });
  assert.equal(live.rewards.coupon.is_enabled, false);
  assert.deepEqual(await outcome(await redeem(live.rewards.coupon, viewer)), ['refused', 'disabled', 'CANCELED']);
  assert.equal(await albumOf(viewerId), 0);
  await call(403, 'PUT', '/fortcards-site/me/streamer', { rewards: [{ coin: 'star', isEnabled: true, cost: 1500, title: 'X' }] }, live.token);
});

test('with Twitch down the card is given once, and the answer is sent later; a lost notice is recovered', options, async () => {
  const live = await streamer('Fabi');
  const viewer = onTwitch('Gil');
  const viewerId = idOf(await enter(viewer));
  twitch.down = true;
  const id = await redeem(live.rewards.coupon, viewer);
  twitch.down = false;
  assert.deepEqual([(await stored(id)).status, (await stored(id)).isSettled, twitch.redemptions.get(id).status], ['delivered', false, 'UNFULFILLED']);
  await pool.query('UPDATE gamification.tb_fortcards_stream_redemption SET next_at = NOW() WHERE id_redemption = $1', [id]);
  await redemptions.processRedemptions();
  assert.deepEqual([await outcome(id), await albumOf(viewerId)], [['delivered', null, 'FULFILLED'], 1]);
  const lost = await redeem(live.rewards.star, viewer, { isLost: true });
  await pool.query('UPDATE gamification.tb_fortcards_streamer SET checked_at = NULL WHERE fk_id_user = $1', [live.id]);
  await streamers.review();
  await redemptions.processRedemptions();
  assert.equal((await stored(lost)).status, 'delivered');
});

test('an expired token is renewed once, and a revoked one asks for a new connection', options, async () => {
  const live = await streamer('Hugo');
  const { callAsChannel } = require('../dist/modules/twitch/twitch.channel.js');
  await pool.query('UPDATE gamification.tb_fortcards_streamer SET token_expires_at = NOW() WHERE fk_id_user = $1', [live.id]);
  const before = twitch.refreshes;
  await Promise.all([1, 2, 3].map(() => callAsChannel(live.id, '/users')));
  assert.equal(twitch.refreshes, before + 1);
  const { rows: [saved] } = await pool.query('SELECT access_token AS a, refresh_token AS r FROM gamification.tb_fortcards_streamer WHERE fk_id_user = $1', [live.id]);
  assert.ok(![...twitch.tokens.keys()].some((token) => token === saved.a || token === saved.r), 'guardado cifrado');
  await webhook('user.authorization.revoke', { event: { user_id: live.channel.id } });
  assert.equal((await call(200, 'GET', '/fortcards-site/me/streamer', undefined, live.token)).channel.status, 'revoked');
  await call(200, 'POST', '/fortcards-site/me/streamer/connection', code(live.channel, [SCOPE]), live.token);
  assert.equal([...twitch.rewards.values()].filter((item) => item.owner === live.channel.id).length, 2, 'as mesmas recompensas');
});

test('the webhook answers the challenge and refuses what Twitch did not sign', options, async () => {
  const challenge = await webhook('x', { challenge: 'abc123' }, { kind: 'webhook_callback_verification' });
  assert.deepEqual([challenge.status, challenge.text], [200, 'abc123']);
  assert.match(challenge.type, /^text\/plain/);
  assert.equal((await webhook('x', {}, { secret: 'outro' })).status, 403);
  assert.equal((await webhook('x', {}, { at: new Date(Date.now() - 3_600_000).toISOString() })).status, 403);
});

test('the overlay plays what is new, in order, and its address can be changed', options, async () => {
  const live = await streamer('Iris');
  const feed = (token, after) => call(200, 'GET', `/fortcards-site/overlay?token=${token}${after === undefined ? '' : `&after=${after}`}`, undefined, null);
  const token = live.view.overlayToken;
  await call(204, 'POST', '/fortcards-site/me/streamer/overlay-test', { coin: 'coupon' }, live.token);
  const { cursor, events } = await feed(token);
  assert.deepEqual(events, [], 'ao abrir não repete o que passou');
  await call(204, 'POST', '/fortcards-site/me/streamer/overlay-test', { coin: 'star' }, live.token);
  const viewer = onTwitch('Joca');
  const viewerId = idOf(await enter(viewer));
  await redeem(live.rewards.coupon, viewer);
  const next = await feed(token, cursor);
  assert.deepEqual(next.events.map(({ viewer: name, isTest }) => [name, isTest]), [['Espectador de teste', true], ['Joca', false]]);
  assert.ok(next.events[1].received.pack && next.events[1].received.card.name);
  assert.deepEqual((await feed(token, next.cursor)).events, []);
  assert.equal(await albumOf(viewerId), 1);
  assert.equal(await albumOf(live.id), 0, 'o teste não dá card');
  assert.ok((await call(200, 'GET', `/streamers?search=iris`)).items[0].overlaySeenAt);
  const renewed = await call(200, 'POST', '/fortcards-site/me/streamer/overlay-token', undefined, live.token);
  await call(404, 'GET', `/fortcards-site/overlay?token=${token}`, undefined, null);
  await feed(renewed.overlayToken);
});

test('disconnecting settles what is pending, clears the channel and keeps the history', options, async () => {
  const live = await streamer('Kaua');
  const viewer = onTwitch('Lia');
  await enter(viewer);
  await redeem(live.rewards.star, viewer);
  const view = await call(200, 'DELETE', '/fortcards-site/me/streamer', undefined, live.token);
  assert.deepEqual([view.channel, view.overlayToken, view.recent.length], [null, null, 1]);
  assert.equal([...twitch.rewards.values()].filter((item) => item.owner === live.channel.id).length, 0);
  assert.equal([...twitch.subscriptions.values()].filter((item) => item.condition.broadcaster_user_id === live.channel.id).length, 0);
  const again = await call(200, 'POST', '/fortcards-site/me/streamer/connection', code(live.channel, [SCOPE]), live.token);
  assert.deepEqual(again.quotas.map(({ available }) => available), [2, 0], 'reconectar não devolve a cota');
  // Apagar os dados leva também a Twitch.
  await call(204, 'DELETE', '/elementario/me?account=true', undefined, live.token);
  assert.equal((await pool.query(`SELECT 1 FROM iam.tb_user_identity WHERE fk_id_user = $1 AND provider = 'twitch'`, [live.id])).rowCount, 0);
  assert.equal((await pool.query('SELECT 1 FROM gamification.tb_fortcards_streamer WHERE fk_id_user = $1', [live.id])).rowCount, 0);
});

test('the migration can run again without losing anything', options, async () => {
  for (const file of ['056_twitch', '058_stream_strategy']) await pool.query(require('node:fs').readFileSync(`database/migrations/${file}.sql`, 'utf8'));
  const { rows } = await pool.query(`SELECT COUNT(*)::int AS total FROM gamification.tb_fortcards_stream_redemption WHERE status = 'delivered'`);
  assert.ok(rows[0].total > 0);
});
