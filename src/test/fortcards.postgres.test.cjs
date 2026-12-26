// FortCards: pacotinhos, álbum, missões, trocas e painel. Requer um banco local descartável criado por `npm run db:reset`:
// CORE_TEST_DATABASE=<nome igual a DB_NAME> node --test test/fortcards.postgres.test.cjs
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { once } = require('node:events');
const http = require('node:http');
const { after, before, test } = require('node:test');

const enabled = Boolean(process.env.CORE_TEST_DATABASE) && process.env.CORE_TEST_DATABASE === process.env.DB_NAME
  && ['127.0.0.1', 'localhost'].includes(process.env.DB_HOST);
const options = { skip: !enabled && 'CORE_TEST_DATABASE não configurado' };

const unique = () => 800000000 + crypto.randomInt(90_000_000);
const tag = `fc${unique()}`;
let pool; let server; let gateway; let base; let admin; let messageId = 1000; let joined = [];
let cards;

async function call(status, method, url, body, token = admin) {
  const response = await fetch(base + url, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
  const text = await response.text();
  assert.equal(response.status, status, `${method} ${url}: ${text.slice(0, 500)}`);
  return text ? JSON.parse(text) : undefined;
}
const person = (displayName) => { const id = unique(); return { telegramUserId: id, displayName, username: `u${id}` }; };
const raw = (path, user, extra) => call(200, 'POST', `/fortcards-bot${path}`, {
  botId: 'fortcards', correlationId: crypto.randomUUID(), telegramMessageId: ++messageId, telegramChatId: user.telegramUserId, chatType: 'private', ...user, ...extra }, 'service-test');
const send = async (command, user, extra) => (await raw(`/commands/${command}`, user, extra)).response;
const press = async (callbackData, user, extra) => (await raw('/callbacks', user, { callbackData, ...extra })).response;
const button = (reply, prefix) => reply.replyMarkup.inline_keyboard.flat().map((item) => item.callback_data).find((data) => data.startsWith(prefix));
const idOf = async (user) => (await pool.query(`SELECT fk_id_user AS id FROM iam.tb_user_identity WHERE provider = 'telegram' AND provider_user_id = $1`, [String(user.telegramUserId)])).rows[0].id;
const player = async (user) => call(200, 'GET', `/fortcards/players/${await idOf(user)}`);
const own = async (user, ids) => { for (const id of ids) await pool.query('INSERT INTO gamification.tb_fortcards_album (fk_id_user, fk_id_card) VALUES ($1, $2) ON CONFLICT DO NOTHING', [await idOf(user), id]); };
const albumOf = async (user) => Object.fromEntries((await player(user)).album.map((item) => [item.id, item.amount]));
/** Conta com álbum e os cards pedidos. */
async function collector(name, ids = []) {
  const user = person(name);
  await send('start', user);
  await pool.query('UPDATE gamification.tb_fortcards_player SET album_at = NOW() WHERE fk_id_user = $1', [await idOf(user)]);
  await own(user, ids);
  return user;
}
const inGroup = (chat, partner) => ({ telegramChatId: chat, chatType: 'supergroup', chatTitle: 'Grupo', ...(partner ? {
  repliedMessageId: 5, repliedUserId: partner.telegramUserId, repliedUserIsBot: false, repliedDisplayName: partner.displayName, repliedUsername: partner.username } : {}) });

before(async () => {
  if (!enabled) return;
  gateway = http.createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify(request.url.endsWith('/memberships') ? { joined } : { ok: true }));
  }).listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  Object.assign(process.env, {
    NODE_ENV: 'development', JWT_SECRET: 'fortcards-test', FNBR_API_TOKEN: 'service-test', OPENAPI_VALIDATE_RESPONSES: '1',
    GATEWAY_URL: `http://127.0.0.1:${gateway.address().port}`, GATEWAY_SECRET: 'x' });
  ({ pool } = require('../dist/infra/database/postgres.config.js'));
  await pool.query(`UPDATE bot_engine.tb_bot SET status = 'online', is_active = TRUE WHERE id_bot = 'fortcards'`);
  await require('../dist/modules/render/render.service.js').renderService.ensureAllDefaults();
  server = require('../dist/apifnbr.js').default.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  admin = (await (await fetch(`${base}/auth/mock`, { method: 'POST' })).json()).token;
  // Skins próprias do teste: cinco com card criado pelo painel e uma sem.
  await pool.query(`INSERT INTO cosmetics.tb_cosmetic_family (code, name) VALUES ('br', 'br') ON CONFLICT DO NOTHING`);
  await pool.query(`INSERT INTO cosmetics.tb_cosmetic_type (fk_id_family, code) SELECT id_family, 'outfit' FROM cosmetics.tb_cosmetic_family WHERE code = 'br' ON CONFLICT DO NOTHING`);
  const { rows } = await pool.query(
    `INSERT INTO cosmetics.tb_cosmetic (fk_id_family, fk_id_type, game_id, name, featured_url, intro_chapter, intro_season)
     SELECT f.id_family, t.id_type, $1 || n, 'Skin ' || $1 || n, 'https://fortnite-api.com/' || n || '.png', 1, '2'
     FROM GENERATE_SERIES(1, 6) n, cosmetics.tb_cosmetic_family f JOIN cosmetics.tb_cosmetic_type t ON t.fk_id_family = f.id_family AND t.code = 'outfit' WHERE f.code = 'br'
     RETURNING id_cosmetic AS id`, [tag]);
  cards = [];
  for (const [index, { id }] of rows.slice(0, 5).entries()) {
    cards.push((await call(201, 'POST', '/fortcards/cards', { cosmeticId: id, source: index === 4 ? 'battlepass' : 'itemshop', status: 'available', price: 800 })).id);
  }
  await call(409, 'POST', '/fortcards/cards', { cosmeticId: rows[0].id, source: 'crew', status: 'pending' });
  await pool.query(`DELETE FROM bot_engine.tb_bot_channel WHERE fk_id_bot = 'fortcards'`);
  await call(200, 'PUT', '/fortcards/settings', { startCoupons: 4, freeCouponTimes: [], couponLimit: 12, couponsPerStar: 4, starLimit: 1, tradeCards: 3, tradeMinutes: 30, offerDays: 7 });
});
after(async () => {
  if (!enabled) return;
  await new Promise((resolve) => server.close(resolve));
  await new Promise((resolve) => gateway.close(resolve));
  await pool.end();
});

test('the first contact credits the coupons once, and the album is needed to open packs', options, async () => {
  const ana = person('Ana');
  const first = await send('start', ana);
  assert.match(first.text, /<b>4<\/b> cupom/);
  assert.match(first.directMessages[0].text, /Missão concluída/);
  assert.match((await send('start', ana)).text, /já iniciou/);
  assert.match((await send('card', ana)).text, /ainda não tem um álbum/);
  const detail = await player(ana);
  assert.deepEqual([detail.coupons, detail.vbucks, detail.cards], [4, 800, 0]);
  // Sem capas cadastradas, o /capa cria o álbum direto.
  await pool.query('UPDATE gamification.tb_fortcards_cover SET is_active = FALSE');
  assert.match((await send('capa', ana)).text, /álbum foi criado/);
  assert.equal((await player(ana)).vbucks, 1600);
});

test('a cover is chosen by its owner and creates the album', options, async () => {
  const cover = await call(201, 'POST', '/fortcards/covers', { name: 'Capa', imageUrl: 'https://example.com/capa.png' });
  const [bia, other] = [person('Bia'), person('Outra')];
  const gallery = await send('capa', bia);
  assert.equal(gallery.type, 'photo');
  const choose = button(gallery, 'fc_set_');
  assert.equal((await press(choose, other)).callbackAnswer.showAlert, true);
  assert.match((await press(choose, bia)).text, /álbum foi criado/);
  assert.equal((await call(200, 'GET', '/fortcards/covers')).find((item) => item.id === cover.id).usedBy, 1);
  await own(bia, [cards[0]]);
  const album = await send('album', bia);
  assert.deepEqual([album.type, album.fileUrl], ['photo', 'https://example.com/capa.png']);
  await call(204, 'DELETE', `/fortcards/covers/${cover.id}`);
  assert.equal((await send('album', bia)).type, 'text');
});

test('packs spend coupons even when pressed at the same time, and the fourth of the day gives one star', options, async () => {
  const caio = await collector('Caio');
  const replies = await Promise.all(Array.from({ length: 6 }, () => raw('/commands/card', caio)));
  assert.equal(replies.filter((reply) => reply.status === 'processing').length, 4);
  assert.equal(replies.filter((reply) => /não possui Cupom/.test(reply.response.text)).length, 2);
  let detail = await player(caio);
  assert.deepEqual([detail.coupons, detail.stars, detail.totalCards], [0, 1, 4]);
  const { rows: [job] } = await pool.query(`SELECT payload, caption FROM gamification.tb_fortme_async_job WHERE bot_id = 'fortcards' ORDER BY created_at DESC LIMIT 1`);
  assert.doesNotMatch(JSON.stringify(job.payload), /Caio/);
  assert.match(job.caption, /Caio/);
  assert.equal((await raw('/commands/estrela', caio)).status, 'processing');
  detail = await player(caio);
  assert.deepEqual([detail.stars, detail.totalCards], [0, 5]);
  assert.ok(detail.statement.some((entry) => entry.origin === 'quest' && /estrela/.test(entry.note)));
  // A estrela do dia não volta com mais cupons.
  await call(200, 'POST', `/fortcards/players/${await idOf(caio)}/bonus`, { coin: 'coupon', amount: 4, note: 'Evento' });
  for (let index = 0; index < 4; index++) await send('card', caio);
  assert.equal((await player(caio)).stars, 0);
});

test('free coupons arrive on the next visit and stop at the limit', options, async () => {
  const davi = await collector('Davi');
  const settings = await call(200, 'GET', '/fortcards/settings');
  await call(200, 'PUT', '/fortcards/settings', { ...settings, freeCouponTimes: ['00:00', '06:00', '12:00', '18:00'], couponLimit: 7 });
  await pool.query(`UPDATE gamification.tb_fortcards_player SET free_until = NOW() - INTERVAL '12 hours' WHERE fk_id_user = $1`, [await idOf(davi)]);
  assert.match((await send('saldo', davi)).text, /Cupom de skin: <b>6<\/b>/);
  await pool.query(`UPDATE gamification.tb_fortcards_player SET free_until = NOW() - INTERVAL '2 days' WHERE fk_id_user = $1`, [await idOf(davi)]);
  assert.match((await send('saldo', davi)).text, /<b>7<\/b>/);
  assert.match((await send('saldo', davi)).text, /<b>7<\/b>/);
  await call(200, 'PUT', '/fortcards/settings', settings);
  await call(400, 'PUT', '/fortcards/settings', { ...settings, couponLimit: 0 });
});

test('a direct trade moves both sides at once and only the other person accepts', options, async () => {
  const [eva, fabio, gil] = [await collector('Eva', [cards[0], cards[1]]), await collector('Fábio', [cards[2]]), await collector('Gil')];
  const group = inGroup(-1000000 - unique());
  const place = { ...group, ...inGroup(group.telegramChatId, fabio) };
  assert.match((await send('trocar', eva, { ...group, arguments: '1 > 2' })).text, /Responda à mensagem/);
  assert.match((await send('trocar', eva, { ...place, arguments: `${cards[3]} > ${cards[2]}` })).text, /Você não tem/);
  const offer = await send('trocar', eva, { ...place, arguments: `${cards[0]},${cards[1]} > ${cards[2]}` });
  const accept = button(offer, 'fc_ok_');
  assert.match((await press(accept, gil, group)).callbackAnswer.text, /Só Fábio/);
  // Dois toques: só um faz a troca.
  const results = await Promise.all([press(accept, fabio, group), press(accept, fabio, group)]);
  assert.equal(results.filter((reply) => /Troca Royale/.test(reply.text ?? '')).length, 1);
  assert.deepEqual(await albumOf(eva), { [cards[2]]: 1 });
  assert.deepEqual(await albumOf(fabio), { [cards[0]]: 1, [cards[1]]: 1 });

  const second = await send('trocar', eva, { ...place, arguments: `${cards[2]} > ${cards[0]}` });
  await pool.query('DELETE FROM gamification.tb_fortcards_album WHERE fk_id_user = $1 AND fk_id_card = $2', [await idOf(eva), cards[2]]);
  assert.match((await press(button(second, 'fc_ok_'), fabio, group)).callbackAnswer.text, /não tem mais/);
  assert.deepEqual(await albumOf(fabio), { [cards[0]]: 1, [cards[1]]: 1 }, 'nada muda quando a troca falha');
  assert.match((await press(button(second, 'fc_no_'), gil, group)).callbackAnswer.text, /Só quem participa/);
  assert.match((await press(button(second, 'fc_no_'), fabio, group)).text, /recusou/);
  assert.match((await press(button(second, 'fc_ok_'), fabio, group)).callbackAnswer.text, /cancelada/);
});

test('an offer needs the showcase, is previewed in private and accepted by anyone', options, async () => {
  const [hugo, iris] = [await collector('Hugo', [cards[0]]), await collector('Íris', [cards[1]])];
  assert.match((await send('trocar', hugo, { arguments: `${cards[0]} > ${cards[1]}` })).text, /vitrine de trocas ainda não/);
  await call(200, 'PUT', '/bots/fortcards/channels/trocas', { chatId: -1009876, threadId: 7 });
  const queued = await raw('/commands/trocar', hugo, { arguments: `${cards[0]} > ${cards[1]}` });
  assert.equal(queued.status, 'processing');
  const { rows: [job] } = await pool.query('SELECT buttons, cache_key, payload FROM gamification.tb_fortme_async_job WHERE id_job = $1', [queued.jobId]);
  assert.doesNotMatch(JSON.stringify(job.payload), /Hugo/);
  const publish = job.buttons.flat().find((item) => item.callback_data.startsWith('fc_pub_')).callback_data;
  assert.match((await press(publish, iris)).callbackAnswer.text, /outra pessoa/);
  await pool.query(`INSERT INTO gamification.tb_render_cache (bot_id, cache_key, telegram_file_id) VALUES ('fortcards', $1, 'arquivo-pronto') ON CONFLICT DO NOTHING`, [job.cache_key]);
  const accept = publish.replace('fc_pub_', 'fc_ok_');
  assert.match((await press(accept, iris)).callbackAnswer.text, /ainda não foi publicada/);
  const [message] = (await press(publish, hugo)).directMessages;
  assert.deepEqual([message.chatId, message.threadId, message.type, message.fileId], [-1009876, 7, 'photo', 'arquivo-pronto']);
  assert.match((await press(accept, hugo)).callbackAnswer.text, /própria oferta/);
  const done = await press(accept, iris, inGroup(-1009876));
  assert.equal(done.directMessages[0].chatId, hugo.telegramUserId);
  assert.deepEqual([await albumOf(hugo), await albumOf(iris)], [{ [cards[1]]: 1 }, { [cards[0]]: 1 }]);
  const listed = await call(200, 'GET', '/fortcards/trades?status=done');
  assert.ok(listed.items.some((trade) => trade.owner.name === 'Hugo' && trade.partner.name === 'Íris'));
});

test('join quests are checked on Telegram and pay once', options, async () => {
  const joao = await collector('João');
  const chat = `@canal${unique()}`;
  await call(400, 'POST', '/fortcards/quests', { kind: 'join', title: 'Entrar', rewardCoin: 'coupon', rewardAmount: 2, chat: 'canal' });
  const quest = await call(201, 'POST', '/fortcards/quests', { kind: 'join', title: `Entrar no ${chat}`, rewardCoin: 'coupon', rewardAmount: 2, chat });
  joined = [];
  assert.match((await send('tarefas', joao)).text, new RegExp(`🔄 <b>Entrar no ${chat}`));
  joined = [chat];
  assert.match((await send('tarefas', joao)).text, new RegExp(`✅ <b>Entrar no ${chat}`));
  await send('tarefas', joao);
  assert.equal((await player(joao)).coupons, 6);
  await call(409, 'DELETE', `/fortcards/quests/${quest.id}`);
  await call(200, 'PUT', `/fortcards/quests/${quest.id}`, { ...{ kind: 'join', title: 'x', rewardCoin: 'coupon', rewardAmount: 2, chat }, isActive: false });
});

test('the panel manages cards, bonuses and trades', options, async () => {
  const before = (await call(200, 'GET', `/fortcards/cards?search=${tag}`));
  assert.equal(before.total, 5);
  assert.ok((await call(200, 'POST', '/fortcards/cards/sync')).created >= 1);
  assert.equal((await call(200, 'POST', '/fortcards/cards/sync')).created, 0);
  const pending = await call(200, 'GET', `/fortcards/cards?search=${tag}&status=pending`);
  assert.equal(pending.total, 1);
  assert.deepEqual(await call(200, 'POST', '/fortcards/cards/status', { cardIds: [pending.items[0].id], status: 'hidden' }), { updated: 1 });
  assert.equal((await call(200, 'PUT', `/fortcards/cards/${pending.items[0].id}`, { source: 'crew', status: 'hidden', price: null, imageUrl: null })).source, 'crew');
  const lia = await collector('Lia', [cards[0]]);
  const url = `/fortcards/players/${await idOf(lia)}/bonus`;
  assert.equal((await call(200, 'POST', url, { coin: 'star', amount: 3 })).stars, 3);
  await call(409, 'POST', url, { coin: 'star', amount: -4 });
  await call(400, 'POST', url, { coin: 'star', amount: 0 });
  await call(404, 'POST', `/fortcards/players/${crypto.randomUUID()}/bonus`, { coin: 'star', amount: 1 });
  assert.ok((await call(200, 'GET', '/fortcards/summary')).players > 0);
  assert.ok((await call(200, 'GET', `/fortcards/players?search=${lia.telegramUserId}`)).total === 1);
});

test('the bot stays quiet where it should', options, async () => {
  const mara = person('Mara');
  const group = inGroup(-2000000 - unique());
  assert.equal((await send('ajuda', mara, group)).type, 'none', 'o FortMe também tem /ajuda');
  assert.match((await send('card', mara, group)).text, /privado/);
  assert.match((await send('tutorial', mara)).text, /Bem-vindo/);
  await call(404, 'POST', '/fortcards-bot/commands/naoexiste', { botId: 'fortcards', correlationId: crypto.randomUUID(), telegramChatId: 1, telegramUserId: 1, chatType: 'private' }, 'service-test');
  await call(400, 'POST', '/fortcards-bot/callbacks', { botId: 'fortcards', correlationId: crypto.randomUUID(), telegramChatId: 1, telegramUserId: 1, chatType: 'private', callbackData: 'fc_nada' }, 'service-test');
});
