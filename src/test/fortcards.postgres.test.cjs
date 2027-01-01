// FortCards: pacotinhos, álbum, missões, trocas e painel. Requer um banco local descartável criado por `npm run db:reset`:
// CORE_TEST_DATABASE=<nome igual a DB_NAME> node --test test/fortcards.postgres.test.cjs
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const jwt = require('jsonwebtoken');
const { after, before, test } = require('node:test');

const enabled = Boolean(process.env.CORE_TEST_DATABASE) && process.env.CORE_TEST_DATABASE === process.env.DB_NAME
  && ['127.0.0.1', 'localhost'].includes(process.env.DB_HOST);
const options = { skip: !enabled && 'CORE_TEST_DATABASE não configurado' };

const unique = () => 800000000 + crypto.randomInt(90_000_000);
const tag = `fc${unique()}`;
let pool; let server; let gateway; let base; let admin; let messageId = 1000; let joined = []; let left; let told = []; let drawn = []; let delivery = { sent: true };
let cards; let vips;
const plan = { months: 1, paymentMethod: 'pix', amount: 3, registeredBy: null };

async function call(status, method, url, body, token = admin) {
  const response = await fetch(base + url, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
  const text = await response.text();
  assert.equal(response.status, status, `${method} ${url}: ${text.slice(0, 500)}`);
  return text ? JSON.parse(text) : undefined;
}
const person = (displayName) => { const id = unique(); return { telegramUserId: id, displayName, username: `u${id}` }; };
const raw = (path, user, extra) => call(200, 'POST', `/fortcards-bot${path}`, {
  botId: 'fortcards', correlationId: crypto.randomUUID(), telegramMessageId: ++messageId, telegramChatId: user.telegramUserId, chatType: 'private', ...user, ...extra }, 'service-test');
/** `text` é o que a pessoa lê, seja mensagem ou legenda de uma foto. */
const read = ({ response }) => response && { ...response, text: response.text ?? response.caption };
const send = async (command, user, extra) => read(await raw(`/commands/${command}`, user, extra));
/** Com o modelo da troca publicado, a proposta sai na fila do image-worker: o texto e os botões vão com a imagem. */
const propose = async (user, extra) => {
  const reply = await raw('/commands/trocar', user, extra);
  if (reply.status !== 'processing') return read(reply);
  const { rows: [job] } = await pool.query('SELECT caption, buttons, payload, cache_key AS "cacheKey" FROM gamification.tb_fortme_async_job WHERE id_job = $1', [reply.jobId]);
  return { text: job.caption, replyMarkup: { inline_keyboard: job.buttons }, payload: job.payload, cacheKey: job.cacheKey };
};
const press = async (callbackData, user, extra) => read(await raw('/callbacks', user, { callbackData, ...extra }));
const button = (reply, prefix) => reply.replyMarkup.inline_keyboard.flat().map((item) => item.callback_data).find((data) => data?.startsWith(prefix));
const signSession = (userId) => jwt.sign({ sub: userId, role: 'Membro' }, 'fortcards-test');
const subscribe = async (user) => vips.registerPayment({ ...plan, userId: await idOf(user) });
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
  gateway = http.createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const isMessage = request.url.endsWith('/message');
    if (isMessage) told.push(JSON.parse(body));
    response.setHeader('content-type', 'application/json');
    if (isMessage && !delivery) response.statusCode = 503;
    response.end(JSON.stringify(request.url.endsWith('/memberships') ? { joined, left } : isMessage ? delivery ?? { message: 'O bot não está ativo.' } : { ok: true }));
  }).listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  Object.assign(process.env, {
    NODE_ENV: 'development', JWT_SECRET: 'fortcards-test', FNBR_API_TOKEN: 'service-test', OPENAPI_VALIDATE_RESPONSES: '1',
    GATEWAY_URL: `http://127.0.0.1:${gateway.address().port}`, GATEWAY_SECRET: 'x' });
  ({ pool } = require('../dist/infra/database/postgres.config.js'));
  ({ vipsService: vips } = require('../dist/modules/vips/vips.service.js'));
  await pool.query(`UPDATE bot_engine.tb_bot SET status = 'online', is_active = TRUE WHERE id_bot IN ('fortcards', 'fortme', 'sorteio', 'guardaoi')`);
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
  assert.equal((await send('album', bia)).type, 'photo');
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
  const offer = await propose(eva, { ...place, arguments: `${cards[0]},${cards[1]} > ${cards[2]}` });
  const accept = button(offer, 'fc_ok_');
  // As skins dos dois lados vão para a arte, sem nada das pessoas.
  assert.deepEqual(['trade.give.image', 'trade.give.2.image', 'trade.take.image'].map((field) => /^https/.test(offer.payload.images[field])), [true, true, true]);
  assert.doesNotMatch(JSON.stringify(offer.payload), /Eva|Fábio/);
  assert.match((await press(accept, gil, group)).callbackAnswer.text, /Só Fábio/);
  // Dois toques: só um faz a troca.
  const results = await Promise.all([press(accept, fabio, group), press(accept, fabio, group)]);
  assert.equal(results.filter((reply) => /Troca Royale/.test(reply.text ?? '')).length, 1);
  assert.deepEqual(await albumOf(eva), { [cards[2]]: 1 });
  assert.deepEqual(await albumOf(fabio), { [cards[0]]: 1, [cards[1]]: 1 });

  const second = await propose(eva, { ...place, arguments: `${cards[2]} > ${cards[0]}` });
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
  assert.match(done.text, /Troca Royale/);
  assert.deepEqual([await albumOf(hugo), await albumOf(iris)], [{ [cards[1]]: 1 }, { [cards[0]]: 1 }]);
  const listed = await call(200, 'GET', '/fortcards/trades?status=done');
  assert.ok(listed.items.some((trade) => trade.owner.name === 'Hugo' && trade.partner.name === 'Íris'));
});

test('an open request: the person says what they want and who accepts picks among the marked cards', options, async () => {
  const site = (status, method, path, user, body) => idOf(user).then((id) => call(status, method, `/fortcards-site/me${path}`, body, signSession(id)));
  const [nina, otto, zeca] = [await collector('Nina', [cards[0], cards[1]]), await collector('Otto', [cards[2]]), await collector('Zeca', [cards[2]])];
  const place = inGroup(-7000000 - unique(), otto);
  const ask = { ...place, arguments: `> ${cards[2]}` };
  assert.match((await send('trocar', nina, ask)).text, /paratroca/, 'sem card marcado não há o que escolher');
  assert.match((await send('paratroca', nina)).text, /ainda não marcou/);
  assert.match((await send('paratroca', nina, { arguments: `${cards[0]} ${cards[3]}` })).text, /Você não tem/);
  assert.match((await send('paratroca', nina, { arguments: `${cards[0]},${cards[1]}` })).text, /\(2\)/);
  assert.match((await send('paratroca', nina, { arguments: String(cards[1]) })).text, /\(1\)/, 'marcado de novo, sai da lista');

  const request = await propose(nina, ask);
  assert.match(request.text, /Pedido de troca/);
  const link = request.replyMarkup.inline_keyboard[0][0].url;
  assert.match(link, /^https:\/\/t\.me\/\w+\?start=t_[0-9a-f-]{36}$/);
  const payload = link.split('start=')[1];
  const id = payload.slice(2);
  assert.match((await send('start', zeca, { arguments: payload })).text, /Só Otto/);
  assert.match((await press(`fc_ok_${id}`, otto)).callbackAnswer.text, /Escolha primeiro/);
  const picker = await send('start', otto, { arguments: payload });
  assert.match(picker.text, /marcou 1 card/);
  assert.equal(button(picker, `fc_pc_${id}_${cards[1]}`), undefined, 'o que não está marcado não aparece');
  const confirm = await press(button(picker, `fc_pc_${id}_${cards[0]}`), otto);
  assert.match(confirm.text, /Confirme a troca/);
  assert.match((await press(`fc_py_${id}_${cards[1]}`, otto)).callbackAnswer.text, /marcado para troca/);
  assert.match((await press(`fc_py_${id}_${cards[0]}`, zeca)).callbackAnswer.text, /Só Otto/);
  const results = await Promise.all([1, 2].map(() => press(button(confirm, 'fc_py_'), otto)));
  assert.equal(results.filter((reply) => /Troca Royale/.test(reply.text ?? '')).length, 1);
  assert.deepEqual([await albumOf(nina), await albumOf(otto)], [{ [cards[1]]: 1, [cards[2]]: 1 }, { [cards[0]]: 1 }]);
  const { rows: [notice] } = await pool.query(`SELECT body FROM gamification.tb_fortcards_notice WHERE fk_id_user = $1 AND kind = 'trade'`, [await idOf(nina)]);
  assert.match(notice.body, /atendeu o seu pedido/);

  // No site: marcar, pedir e escolher.
  await site(409, 'PUT', `/cards/${cards[3]}/trade`, nina, { isForTrade: true });
  assert.equal((await site(200, 'PUT', `/cards/${cards[1]}/trade`, nina, { isForTrade: true })).isForTrade, true);
  assert.deepEqual((await site(200, 'GET', '/album', nina)).items.map((item) => [item.id, item.isForTrade]), [[cards[1], true], [cards[2], false]]);
  await site(400, 'POST', '/offers', nina, { give: [], take: [cards[0], cards[3]] });
  const offer = await site(201, 'POST', '/offers', nina, { give: [], take: [cards[0]] });
  const listed = (await call(200, 'GET', '/fortcards-site/offers')).items.find((trade) => trade.id === offer.id);
  assert.deepEqual([listed.isWanted, listed.give, listed.take[0].id], [true, [], cards[0]]);
  assert.ok((await call(200, 'GET', '/fortcards/trades?status=open')).items.some((trade) => trade.id === offer.id && !trade.give.length));
  await site(409, 'GET', `/trades/${offer.id}/choices`, nina);
  assert.deepEqual((await site(200, 'GET', `/trades/${offer.id}/choices`, otto)).items.map((card) => card.id), [cards[1]]);
  await site(409, 'POST', `/trades/${offer.id}/accept`, otto);
  await site(204, 'POST', `/trades/${offer.id}/accept`, otto, { cardId: cards[1] });
  assert.deepEqual(await albumOf(otto), { [cards[1]]: 1 });
  const { rows: [kept] } = await pool.query('SELECT BOOL_OR(is_for_trade) AS marked FROM gamification.tb_fortcards_album WHERE fk_id_user = $1', [await idOf(otto)]);
  assert.equal(kept.marked, false, 'a marca é de quem tinha o card');
});

test('an open request lets who accepts pick up to the amount its owner chose, on the site and in the bot', options, async () => {
  const site = (status, method, path, user, body) => idOf(user).then((id) => call(status, method, `/fortcards-site/me${path}`, body, signSession(id)));
  const [nina, otto] = [await collector('Nina', [cards[0], cards[1], cards[3]]), await collector('Otto', [cards[2]])];
  await send('paratroca', nina, { arguments: [cards[0], cards[1], cards[3]].join(',') });
  await site(400, 'POST', '/offers', nina, { give: [], take: [cards[2]], giveLimit: 4 });
  const { id } = await site(201, 'POST', '/offers', nina, { give: [], take: [cards[2]], giveLimit: 2 });
  assert.equal((await call(200, 'GET', '/fortcards-site/offers')).items.find((trade) => trade.id === id).giveLimit, 2);
  await site(409, 'POST', `/trades/${id}/accept`, otto, { cardIds: [cards[0], cards[1], cards[3]] });
  await site(409, 'POST', `/trades/${id}/accept`, otto, { cardIds: [cards[0], cards[2]] });
  assert.deepEqual(await albumOf(otto), { [cards[2]]: 1 }, 'recusada, nada muda de lado');
  await site(204, 'POST', `/trades/${id}/accept`, otto, { cardIds: [cards[0], cards[1]] });
  assert.deepEqual([await albumOf(otto), await albumOf(nina)], [{ [cards[0]]: 1, [cards[1]]: 1 }, { [cards[2]]: 1, [cards[3]]: 1 }]);

  // No bot: x2 antes do >, e cada toque marca ou desmarca um card.
  const [rui, zoe] = [await collector('Rui', [cards[0], cards[1], cards[3]]), await collector('Zoe', [cards[2]])];
  await send('paratroca', rui, { arguments: [cards[0], cards[1], cards[3]].join(',') });
  const request = await propose(rui, { ...inGroup(-7100000 - unique(), zoe), arguments: `x2 > ${cards[2]}` });
  assert.match(request.text, /até 2 deles/);
  const payload = request.replyMarkup.inline_keyboard[0][0].url.split('start=')[1];
  const trade = payload.slice(2);
  let picker = await send('start', zoe, { arguments: payload });
  assert.equal(button(picker, 'fc_pr_'), undefined, 'sem escolha não há o que confirmar');
  picker = await press(button(picker, `fc_pt_${trade}_${cards[0]}_`), zoe);
  picker = await press(button(picker, `fc_pt_${trade}_${cards[0]}_`), zoe);
  assert.equal(button(picker, 'fc_pr_'), undefined, 'tocado de novo, o card sai');
  for (const card of [cards[0], cards[1]]) picker = await press(button(picker, `fc_pt_${trade}_${card}_`), zoe);
  assert.match((await press(button(picker, `fc_pt_${trade}_${cards[3]}_`), zoe)).callbackAnswer.text, /2/);
  const confirm = await press(button(picker, 'fc_pr_'), zoe);
  assert.match((await press(button(confirm, 'fc_pz_'), zoe)).text, /Troca Royale/);
  assert.deepEqual(await albumOf(zoe), { [cards[0]]: 1, [cards[1]]: 1 });
});

test('the list says which offers the person can accept, and those come first', options, async () => {
  const site = (status, method, path, user, body) => idOf(user).then((id) => call(status, method, `/fortcards-site/me${path}`, body, signSession(id)));
  const [ana, bia] = [await collector('Ana', [cards[0], cards[1]]), await collector('Bia', [cards[2]])];
  const ready = (await site(201, 'POST', '/offers', ana, { give: [cards[0]], take: [cards[2]] })).id;
  const missing = (await site(201, 'POST', '/offers', ana, { give: [cards[1]], take: [cards[3]] })).id;
  const { items } = await site(200, 'GET', '/offers?pageSize=60', bia);
  const [first, second] = [ready, missing].map((id) => items.find((trade) => trade.id === id));
  assert.deepEqual([first.fit, first.missing, second.fit, second.missing], ['ready', [], 'missing', [cards[3]]]);
  const order = items.map((trade) => trade.fit === 'ready');
  assert.deepEqual(order, [...order].sort((a, b) => Number(b) - Number(a)), 'as que dão certo vêm antes');
  const possible = (await site(200, 'GET', '/offers?pageSize=60&possible=true', bia)).items;
  assert.ok(possible.some((trade) => trade.id === ready) && possible.every((trade) => trade.fit === 'ready'));
  assert.deepEqual((await site(200, 'GET', `/offers?gives=${cards[1]}&pageSize=60`, bia)).items.filter((trade) => [ready, missing].includes(trade.id)).map((trade) => trade.id), [missing]);
  assert.equal((await site(200, 'GET', '/offers?pageSize=60', ana)).items.find((trade) => trade.id === ready).fit, 'own');
  assert.equal((await call(200, 'GET', '/fortcards-site/offers?pageSize=60')).items.find((trade) => trade.id === ready).fit, undefined, 'a lista pública não é de ninguém');
  // Quem publicou ficou sem o card.
  await pool.query('UPDATE gamification.tb_fortcards_album SET amount = 0 WHERE fk_id_user = $1 AND fk_id_card = $2', [await idOf(ana), cards[0]]);
  assert.equal((await site(200, 'GET', '/offers?pageSize=60', bia)).items.find((trade) => trade.id === ready).fit, 'gone');
  await site(409, 'POST', `/trades/${ready}/accept`, bia);
});

test('who has a card in the wish list is told when it enters for trade, once a day for each owner', options, async () => {
  const site = (status, method, path, user, body) => idOf(user).then((id) => call(status, method, `/fortcards-site/me${path}`, body, signSession(id)));
  const notices = async (user) => (await pool.query(`SELECT title, body, link FROM gamification.tb_fortcards_notice WHERE fk_id_user = $1 AND kind = 'wish' ORDER BY 1`, [await idOf(user)])).rows;
  const [dona, quer, semNada] = [await collector('Dona', [cards[0], cards[1], cards[3]]), await collector('Quer', [cards[2]]), await collector('Sem nada')];
  assert.match((await send('desejos', quer)).text, /\/desejos/);
  assert.match((await send('desejos', quer, { arguments: `${cards[0]}` })).text, new RegExp(`#?${cards[0]}`));
  assert.match((await send('desejos', quer, { arguments: '999999999' })).text, /Não encontrei/);
  assert.equal((await site(200, 'PUT', `/cards/${cards[1]}/wish`, quer, { isWished: true })).isWished, true);
  await site(200, 'PUT', `/cards/${cards[1]}/wish`, semNada, { isWished: true });
  await site(200, 'PUT', `/cards/${cards[0]}/wish`, dona, { isWished: true });

  const { id } = await site(201, 'POST', '/offers', dona, { give: [cards[0]], take: [cards[2]] });
  const [notice, ...rest] = await notices(quer);
  assert.deepEqual([rest.length, notice.link], [0, `/trocas?recebo=${cards[0]}`]);
  assert.match(notice.body, /Dona oferece/);
  assert.deepEqual([(await notices(dona)).length, (await notices(semNada)).length], [0, 0], 'nem quem publica, nem quem quer outro card');
  await site(204, 'POST', `/trades/${id}/cancel`, dona);
  const again = await site(201, 'POST', '/offers', dona, { give: [cards[0]], take: [cards[2]] });
  assert.equal((await notices(quer)).length, 1, 'o mesmo card da mesma pessoa não avisa de novo no dia');

  // Pedido em aberto: marcar depois de publicar também avisa, e só quem tem o card pedido.
  await site(200, 'PUT', `/cards/${cards[3]}/trade`, dona, { isForTrade: true });
  await site(201, 'POST', '/offers', dona, { give: [], take: [cards[2]] });
  assert.equal((await notices(quer)).length, 1);
  await site(200, 'PUT', `/cards/${cards[1]}/trade`, dona, { isForTrade: true });
  assert.deepEqual([(await notices(quer)).length, (await notices(semNada)).length], [2, 0]);

  const list = await site(200, 'GET', '/wishes', quer);
  assert.equal(list.total, 2);
  assert.ok(list.items.find((card) => card.id === cards[0]).offers >= 1);
  await site(204, 'POST', `/trades/${again.id}/accept`, quer);
  assert.deepEqual((await site(200, 'GET', '/wishes', quer)).items.map((card) => card.id), [cards[1]], 'o card que chegou sai da lista');
  assert.equal((await site(200, 'PUT', `/cards/${cards[1]}/wish`, quer, { isWished: false })).isWished, false);
});

test('in the collection the member marks favorites and how many copies are for trade', options, async () => {
  const [ines, raul] = [await collector('Ines', [cards[0], cards[1]]), await collector('Raul', [cards[2]])];
  const inesId = await idOf(ines);
  const mine = (status, method, url, body) => call(status, method, `/fortcards-site/me${url}`, body, signSession(inesId));
  const ids = async (query) => (await mine(200, 'GET', `/album?${query}`)).items.map((card) => card.id);
  const state = async () => { const { amount, isForTrade, forTradeAmount } = await mine(200, 'GET', `/cards/${cards[0]}`); return [amount, isForTrade, forTradeAmount]; };
  await pool.query('UPDATE gamification.tb_fortcards_album SET amount = 4 WHERE fk_id_user = $1 AND fk_id_card = $2', [inesId, cards[0]]);

  assert.equal((await mine(200, 'PUT', `/cards/${cards[1]}/favorite`, { isFavorite: true })).isFavorite, true);
  await mine(409, 'PUT', `/cards/${cards[3]}/favorite`, { isFavorite: true });
  assert.deepEqual(await ids('favorite=true'), [cards[1]]);
  assert.deepEqual(await ids('forTrade=true'), []);

  await mine(409, 'PUT', `/cards/${cards[0]}/trade`, { isForTrade: true, amount: 5 });
  await mine(400, 'PUT', `/cards/${cards[0]}/trade`, { isForTrade: true, amount: 0 });
  assert.equal((await mine(200, 'PUT', `/cards/${cards[0]}/trade`, { isForTrade: true })).forTradeAmount, 4, 'sem quantidade, valem todas');
  assert.equal((await mine(200, 'PUT', `/cards/${cards[0]}/trade`, { isForTrade: true, amount: 2 })).forTradeAmount, 2);
  assert.deepEqual(await ids('forTrade=true'), [cards[0]]);
  assert.match((await send('paratroca', ines)).text, /×2/);

  // Cada cópia entregue sai das disponíveis; a última desmarca o card, e as guardadas ficam.
  for (const expected of [[3, true, 1], [2, false, 0]]) {
    await own(raul, [cards[2]]);
    const offer = await mine(201, 'POST', '/offers', { give: [], take: [cards[2]] });
    await call(204, 'POST', `/fortcards-site/me/trades/${offer.id}/accept`, { cardId: cards[0] }, signSession(await idOf(raul)));
    assert.deepEqual(await state(), expected);
  }

  // Quem gasta cópias de outro jeito não fica com mais disponíveis do que tem.
  await mine(200, 'PUT', `/cards/${cards[0]}/trade`, { isForTrade: true, amount: 2 });
  await pool.query('UPDATE gamification.tb_fortcards_album SET amount = 1 WHERE fk_id_user = $1 AND fk_id_card = $2', [inesId, cards[0]]);
  assert.deepEqual(await state(), [1, true, 1]);

  await pool.query(`UPDATE gamification.tb_elemental_user_config SET is_public = TRUE WHERE fk_id_user = $1`, [inesId]);
  const { rows: [config] } = await pool.query('SELECT handle FROM gamification.tb_elemental_user_config WHERE fk_id_user = $1', [inesId]);
  if (config?.handle) {
    const { album } = await call(200, 'GET', `/fortcards-site/collectors/${config.handle}`);
    assert.ok(album.items.length && album.items.every((card) => !('isFavorite' in card) && !('forTradeAmount' in card)), 'as marcas são só de quem tem o álbum');
  }
});

test('trade limits count what the person opens, by kind of trade and by plan', options, async () => {
  const [rosa, leandro] = [await collector('Rosa', [cards[0], cards[1]]), await collector('Leandro', [cards[2], cards[3]])];
  const place = inGroup(-8000000 - unique(), leandro);
  const exact = (give, take) => propose(rosa, { ...place, arguments: `${give} > ${take}` });
  const quota = async (user) => call(200, 'GET', '/fortcards-site/me/trade-quota', undefined, signSession(await idOf(user)));
  const free = await call(200, 'GET', '/fortcards/trade-limits');
  assert.deepEqual([free.period, free.groups[0].planId, free.groups.every(({ exact, wanted }) => exact === null && wanted === null)], ['month', null, true]);
  assert.doesNotMatch((await send('trocar', rosa)).text, /📊/);
  const groups = free.groups.map(({ planId }) => ({ planId, exact: planId === null ? 1 : 2, wanted: planId === null ? 0 : null }));
  await call(400, 'PUT', '/fortcards/trade-limits', { period: 'month', groups: groups.slice(1) });
  try {
    await call(200, 'PUT', '/fortcards/trade-limits', { period: 'month', groups });
    await send('paratroca', rosa, { arguments: String(cards[1]) });
    assert.match((await propose(rosa, { ...place, arguments: `> ${cards[2]}` })).text, /não está liberado/);
    // Dois pedidos ao mesmo tempo ocupam uma vez só.
    const both = await Promise.all([exact(cards[0], cards[2]), exact(cards[1], cards[3])]);
    const opened = both.filter((reply) => reply.replyMarkup);
    assert.deepEqual([opened.length, both.filter((reply) => /única vez/.test(reply.text)).length], [1, 1]);
    assert.deepEqual((await quota(rosa)).exact, { limit: 1, used: 1 });
    assert.match((await send('trocar', rosa)).text, /1 de 1/);
    // A recusada devolve a vez.
    await press(button(opened[0], 'fc_no_'), leandro, place);
    assert.equal((await quota(rosa)).exact.used, 0);
    const accepted = await exact(cards[0], cards[2]);
    assert.match((await press(button(accepted, 'fc_ok_'), leandro, place)).text, /Troca Royale/);
    assert.deepEqual([(await quota(rosa)).exact.used, (await quota(leandro)).exact.used], [1, 0], 'aceitar não conta');
    await call(409, 'POST', '/fortcards-site/me/offers', { give: [cards[2]], take: [cards[0]] }, signSession(await idOf(rosa)));
    // Com o Clubinho valem os números do plano.
    await subscribe(rosa);
    const club = await quota(rosa);
    assert.deepEqual([club.exact, club.wanted], [{ limit: 2, used: 1 }, { limit: null, used: 0 }]);
    assert.ok((await exact(cards[2], cards[0])).replyMarkup);
    // O mês passado não conta.
    await pool.query(`UPDATE gamification.tb_fortcards_trade SET created_at = created_at - INTERVAL '32 days' WHERE fk_id_user = $1`, [await idOf(rosa)]);
    assert.equal((await quota(rosa)).exact.used, 0);
  } finally {
    await call(200, 'PUT', '/fortcards/trade-limits', { period: 'month', groups: free.groups.map(({ planId }) => ({ planId, exact: null, wanted: null })) });
  }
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

/** Uma missão de canal que paga em V-Bucks e uma pessoa que já entrou nele, com saldo só da missão. */
async function joinedPlayer(name, amount) {
  const user = await collector(name);
  // As missões de começar e de criar o álbum pagam antes, para não se misturarem.
  [joined, left] = [[], []];
  await send('tarefas', user);
  const chat = `@canal${unique()}`;
  const quest = await call(201, 'POST', '/fortcards/quests', { kind: 'join', title: `Entrar no ${chat}`, rewardCoin: 'vbuck', rewardAmount: amount, chat });
  await pool.query('UPDATE gamification.tb_fortcards_player SET vbucks = 0 WHERE fk_id_user = $1', [await idOf(user)]);
  [joined, left] = [[chat], []];
  await send('tarefas', user);
  assert.equal((await player(user)).vbucks, amount);
  return { user, chat, quest, id: await idOf(user) };
}
/** Uma compra da loja, sem depender da loja do dia. */
const purchase = async (userId, cardId, price) => {
  const wallet = require('../dist/modules/fortcards/fortcards.wallet.js');
  const { transaction } = require('../dist/infra/database/transaction.js');
  await transaction(async (client) => {
    await wallet.credit(client, userId, 'vbuck', -price, 'shop', { reference: String(cardId) });
    await wallet.addCard(client, userId, cardId);
  });
};
const closeQuest = ({ quest, chat }) => call(200, 'PUT', `/fortcards/quests/${quest.id}`, { kind: 'join', title: quest.title, rewardCoin: 'vbuck', rewardAmount: quest.rewardAmount, chat, isActive: false });

test('who leaves the chat of a quest loses the balance, and gets it back on returning', options, async () => {
  const it = await joinedPlayer('Saiu', 800);
  // O bot sem acesso ao canal, ou um gateway anterior, não pune ninguém.
  [joined, left] = [[], []];
  await send('tarefas', it.user);
  left = undefined;
  await send('tarefas', it.user);
  assert.equal((await player(it.user)).vbucks, 800);

  [joined, left] = [[], [it.chat]];
  assert.match((await send('tarefas', it.user)).text, new RegExp(`🔒 <b>Entrar no ${it.chat}`));
  await send('tarefas', it.user);
  const gone = await player(it.user);
  assert.deepEqual([gone.vbucks, gone.statement.filter((entry) => entry.origin === 'left').map((entry) => entry.amount)], [0, [-800]], 'uma vez só');
  [joined, left] = [[it.chat], []];
  assert.match((await send('tarefas', it.user)).text, new RegExp(`✅ <b>Entrar no ${it.chat}`));
  await send('tarefas', it.user);
  assert.equal((await player(it.user)).vbucks, 800, 'devolve sem pagar de novo');
  await closeQuest(it);
});

test('a card bought with the reward is locked out of the album until the person returns', options, async () => {
  const it = await joinedPlayer('Comprou', 800);
  const token = signSession(it.id);
  const locked = () => call(200, 'GET', '/fortcards-site/me/locked-cards', undefined, token);
  await own(it.user, [cards[1]]);
  await purchase(it.id, cards[0], 700);
  await closeQuest(it);
  [joined, left] = [[], [it.chat]];
  const { checkMemberships, membershipChanged } = require('../dist/modules/fortcards/fortcards.membership.js');
  assert.deepEqual(await locked(), []);
  // A saída chega pelo aviso do gateway, mesmo com a missão já desativada.
  await call(204, 'POST', '/fortcards-bot/membership-changes', { telegramUserId: it.user.telegramUserId }, 'service-test');
  assert.ok(await checkMemberships(1000) >= 1);
  assert.deepEqual([(await player(it.user)).vbucks, await albumOf(it.user)], [0, { [cards[1]]: 1 }]);
  const [item, ...others] = await locked();
  assert.deepEqual([item.card.id, item.amount, item.chats.map((chat) => [chat.chatName, chat.chatUrl]), others.length], [cards[0], 1, [[it.chat, `https://t.me/${it.chat.slice(1)}`]], 0]);
  assert.match((await send('album', it.user)).text, /Cards bloqueados/);
  assert.match((await send('album', it.user, { argument: String(cards[0]) })).text, new RegExp(it.chat));
  const review = await call(200, 'POST', '/fortcards-site/me/quests/review', undefined, token);
  assert.deepEqual(review.quests.filter((quest) => quest.id === it.quest.id).map(({ isDone, hasLeft, owed }) => [isDone, hasLeft, owed]), [[false, true, 0]]);

  [joined, left] = [[it.chat], []];
  await membershipChanged(it.user.telegramUserId);
  await checkMemberships(1000);
  assert.deepEqual([(await player(it.user)).vbucks, await albumOf(it.user), await locked()], [100, { [cards[0]]: 1, [cards[1]]: 1 }, []]);
});

test('a card held by two quests returns only when both are fulfilled, and what cannot be found becomes a debt', options, async () => {
  const it = await joinedPlayer('Deve', 800);
  const other = `@canal${unique()}`;
  const second = await call(201, 'POST', '/fortcards/quests', { kind: 'join', title: `Entrar no ${other}`, rewardCoin: 'vbuck', rewardAmount: 800, chat: other });
  joined = [it.chat, other];
  await send('tarefas', it.user);
  await purchase(it.id, cards[0], 1500);
  [joined, left] = [[], [it.chat, other]];
  await send('tarefas', it.user);
  const status = async () => (await pool.query('SELECT taken, owed FROM gamification.tb_fortcards_quest_done WHERE fk_id_user = $1 AND chat IS NOT NULL ORDER BY fk_id_quest', [it.id])).rows.map((row) => [row.taken, row.owed]);
  // 1600 de recompensa: 100 do saldo e o card de 1500 cobrem as duas.
  assert.deepEqual([await status(), (await player(it.user)).vbucks, await albumOf(it.user)], [[[100, 0], [0, 0]], 0, {}]);
  [joined, left] = [[it.chat], [other]];
  await send('tarefas', it.user);
  assert.deepEqual(await albumOf(it.user), {}, 'a outra missão ainda segura o card');
  joined = [it.chat, other]; left = [];
  await send('tarefas', it.user);
  assert.deepEqual([await albumOf(it.user), (await player(it.user)).vbucks], [{ [cards[0]]: 1 }, 100]);

  // Trocou o card antes de sair: a recompensa sai dos próximos ganhos, e volta com a pessoa.
  await pool.query('DELETE FROM gamification.tb_fortcards_album WHERE fk_id_user = $1', [it.id]);
  [joined, left] = [[other], [it.chat]];
  await send('tarefas', it.user);
  assert.deepEqual(await status(), [[100, 700], [0, 0]]);
  await call(200, 'POST', `/fortcards/players/${it.id}/bonus`, { coin: 'vbuck', amount: 1000 });
  await send('saldo', it.user);
  assert.deepEqual([await status(), (await player(it.user)).vbucks], [[[800, 0], [0, 0]], 300]);
  [joined, left] = [[it.chat, other], []];
  await send('tarefas', it.user);
  assert.equal((await player(it.user)).vbucks, 1100);

  // Quem apaga a coleção já perdeu tudo: sair depois não cria dívida.
  await call(204, 'DELETE', '/fortcards-site/me/collection', undefined, signSession(it.id));
  [joined, left] = [[], [it.chat, other]];
  await send('tarefas', it.user);
  assert.deepEqual(await status(), [[0, 0], [0, 0]]);
  await closeQuest(it);
  await closeQuest({ quest: second, chat: other });
  [joined, left] = [[], undefined];
});

test('the panel manages cards, bonuses and trades', options, async () => {
  const before = (await call(200, 'GET', `/fortcards/cards?search=${tag}`));
  assert.equal(before.total, 5);
  const synced = await call(200, 'POST', '/fortcards/cards/sync');
  assert.ok(synced.created >= 1 && synced.released >= 1);
  assert.deepEqual(await call(200, 'POST', '/fortcards/cards/sync'), { created: 0, released: 0 });
  const pending = await call(200, 'GET', `/fortcards/cards?search=${tag}6`);
  assert.deepEqual(pending.items.map((card) => card.status), ['available'], 'uma skin lançada já sai liberada');
  assert.equal((await call(200, 'POST', '/fortcards/cards/status', { cardIds: [pending.items[0].id], status: 'hidden' })).updated, 1);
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
  assert.equal((await send('ajuda', mara, { ...group, isAddressed: false })).type, 'none', 'o FortMe também tem /ajuda: sem o @ ninguém responde');
  const help = await send('ajuda', mara, { ...group, isAddressed: true });
  assert.deepEqual([help.type, help.ephemeral], ['photo', true], 'com o @ a resposta só aparece para quem pediu');
  assert.notEqual((await send('ajuda', mara, { isAddressed: false })).type, 'none', 'no privado só há este bot');
  assert.notEqual((await send('card', mara, { ...group, isAddressed: false })).type, 'none', '/card é só do FortCards');
  for (const name of ['start', 'ajuda', 'apoie', 'sobre', 'saldo', 'album', 'paratroca', 'card', 'trocar', 'desejos']) {
    assert.equal((await send(name, mara, { ...group, isAddressed: true })).ephemeral, true, `/${name} sem uma troca só interessa a quem pediu`);
  }
  await pool.query(`UPDATE bot_engine.tb_bot SET status = 'offline' WHERE id_bot IN ('fortme', 'sorteio', 'guardaoi')`);
  assert.equal((await send('ajuda', mara, { ...group, isAddressed: false })).type, 'photo', 'sem outro bot no ar, o comando não é disputado');
  await pool.query(`UPDATE bot_engine.tb_bot SET status = 'online' WHERE id_bot IN ('fortme', 'sorteio', 'guardaoi')`);
  const setPrivate = (value) => pool.query(`UPDATE bot_engine.tb_command c SET is_private_only = $1 FROM bot_engine.tb_module m WHERE m.id_module = c.fk_id_module AND m.fk_id_bot = 'fortcards' AND c.command_trigger = '/card'`, [value]);
  await setPrivate(true);
  const refused = await send('card', mara, group);
  assert.deepEqual([/privado/.test(refused.text), refused.ephemeral], [true, true], 'só no privado quando o painel manda');
  assert.doesNotMatch((await send('card', mara)).text ?? '', /só funciona no privado/);
  await setPrivate(false);
  for (const name of ['card', 'estrela', 'clube', 'capa', 'tarefas', 'evoluir']) {
    const answer = await send(name, mara, group);
    assert.equal(answer.ephemeral, true, `/${name} responde no grupo só para quem pediu`);
    assert.doesNotMatch(answer.text ?? answer.caption ?? '', /só funciona no privado/);
  }
  assert.match((await send('tutorial', mara)).caption, /Bem-vindo/);
  await call(404, 'POST', '/fortcards-bot/commands/naoexiste', { botId: 'fortcards', correlationId: crypto.randomUUID(), telegramChatId: 1, telegramUserId: 1, chatType: 'private' }, 'service-test');
  await call(400, 'POST', '/fortcards-bot/callbacks', { botId: 'fortcards', correlationId: crypto.randomUUID(), telegramChatId: 1, telegramUserId: 1, chatType: 'private', callbackData: 'fc_nada' }, 'service-test');
});

/** Skin da série do Clube do Fortnite, criada como card pela sincronização. */
async function crewCards(total) {
  await pool.query(`INSERT INTO cosmetics.tb_cosmetic_series (code, name) VALUES ('CrewSeries', 'Série do Clube') ON CONFLICT DO NOTHING`);
  const name = `Clube ${unique()}`;
  await pool.query(
    `INSERT INTO cosmetics.tb_cosmetic (fk_id_family, fk_id_type, fk_id_series, game_id, name, featured_url)
     SELECT t.fk_id_family, t.id_type, s.id_series, $1 || n, $1 || ' ' || n, 'https://fortnite-api.com/c.png' FROM GENERATE_SERIES(1, $2::int) n
     CROSS JOIN cosmetics.tb_cosmetic_type t JOIN cosmetics.tb_cosmetic_series s ON s.code = 'CrewSeries' WHERE t.code = 'outfit'`, [name, total]);
  await call(200, 'POST', '/fortcards/cards/sync');
  return (await call(200, 'GET', `/fortcards/cards?search=${encodeURIComponent(name)}`)).items;
}

test('crew outfits only come from /clube, for subscribers, within the monthly quota', options, async () => {
  const created = await crewCards(2);
  assert.deepEqual(created.map((card) => [card.source, card.status]), [['crew', 'available'], ['crew', 'available']]);
  await call(409, 'PUT', `/fortcards/cards/${created[0].id}`, { source: 'itemshop', status: 'available', price: 800, imageUrl: null });
  const [nina, otto] = [await collector('Nina'), await collector('Otto')];
  assert.match((await send('clube', otto)).text, /Clubinho/, 'sem assinatura');
  await subscribe(nina);
  const results = await Promise.all([raw('/commands/clube', nina), raw('/commands/clube', nina)]);
  assert.equal(results.filter((reply) => reply.status === 'processing').length, 1, 'dois toques, uma skin');
  assert.equal((await player(nina)).totalCards, 1);
  const owned = Number(Object.keys(await albumOf(nina))[0]);
  const { rows } = await pool.query('SELECT source FROM gamification.tb_fortcards_card WHERE id_card = $1', [owned]);
  assert.equal(rows[0].source, 'crew');
  // Os pacotinhos nunca entregam skin do Clube.
  await call(200, 'POST', `/fortcards/players/${await idOf(otto)}/bonus`, { coin: 'coupon', amount: 8, note: 'Teste' });
  for (let index = 0; index < 12; index++) await send('card', otto);
  const drawn = await pool.query(`SELECT COUNT(*)::int AS total FROM gamification.tb_fortcards_album a JOIN gamification.tb_fortcards_card k ON k.id_card = a.fk_id_card
    WHERE a.fk_id_user = $1 AND k.source = 'crew'`, [await idOf(otto)]);
  assert.equal(drawn.rows[0].total, 0);
});

test('crew outfits are only traded between active subscribers, also when the subscription ends in between', options, async () => {
  const [crew] = await crewCards(1);
  const [paula, rui] = [await collector('Paula', [crew.id]), await collector('Rui', [cards[0]])];
  await subscribe(paula);
  const chat = -3000000 - unique();
  const place = inGroup(chat, rui);
  const input = { ...place, arguments: `${crew.id} > ${cards[0]}` };
  assert.match((await send('trocar', paula, input)).text, /Rui não é um/);
  await subscribe(rui);
  const accept = button(await propose(paula, input), 'fc_ok_');
  await pool.query('UPDATE economy.tb_subscription SET start_date = start_date - 60, end_date = end_date - 60 WHERE fk_id_user = $1', [await idOf(rui)]);
  assert.match((await press(accept, rui, inGroup(chat))).callbackAnswer.text, /Clubinho/);
  assert.deepEqual(await albumOf(paula), { [crew.id]: 1 }, 'nada muda');
  await subscribe(rui);
  assert.match((await press(accept, rui, inGroup(chat))).text, /Troca Royale/);
  assert.deepEqual([await albumOf(paula), await albumOf(rui)], [{ [cards[0]]: 1 }, { [crew.id]: 1 }]);
});

test('the site reads the same data and acts only on who is in the token', options, async () => {
  const site = (status, method, path, body, token) => call(status, method, `/fortcards-site${path}`, body, token ?? 'nenhum');
  const [sara, tom] = [await collector('Sara', [cards[0], cards[1]]), await collector('Tom', [cards[2]])];
  const [saraToken, tomToken] = await Promise.all([sara, tom].map(async (user) => signSession(await idOf(user))));

  assert.ok((await site(200, 'GET', '/overview')).cards >= 5);
  assert.equal((await site(200, 'GET', '/settings')).tradeCards, 3);
  assert.equal((await site(200, 'GET', `/cards?search=${tag}`)).total, 5);
  assert.equal((await site(200, 'GET', `/cards?search=${tag}&rarity=Epic`)).total, 0);
  assert.equal((await site(200, 'GET', `/cards?search=%23${cards[0]}`)).items[0].id, cards[0]);
  assert.equal((await site(200, 'GET', `/cards/${cards[0]}`)).id, cards[0]);
  await site(404, 'GET', '/cards/2147483647');
  await site(400, 'GET', '/cards?rarity=Outra');
  await site(200, 'GET', '/covers');
  await site(401, 'GET', '/me');

  const me = await site(200, 'GET', '/me', undefined, saraToken);
  assert.deepEqual([me.name, me.cards, me.isClubMember, me.crewAvailable], ['Sara', 2, false, 0]);
  await site(404, 'GET', `/collectors/${me.handle}`, undefined, saraToken);
  await site(200, 'PATCH', '/me', { isPublic: true }, saraToken);
  assert.equal((await site(200, 'GET', `/collectors/${me.handle}`)).album.total, 2);
  assert.ok((await site(200, 'GET', '/ranking?limit=100')).some((entry) => entry.person.handle === me.handle));
  await site(200, 'PATCH', '/me', { rankingEnabled: false }, saraToken);
  assert.ok(!(await site(200, 'GET', '/ranking?limit=100')).some((entry) => entry.person.handle === me.handle));

  const pack = await site(201, 'POST', '/me/packs', { coin: 'coupon' }, saraToken);
  assert.ok(pack.pack.design && pack.pack.waitMs, 'o site recebe o pacotinho que vai rasgar');
  assert.ok(pack.card.id && !pack.card.isCrew);
  await site(409, 'POST', '/me/packs', { coin: 'star' }, saraToken);
  await site(409, 'POST', '/me/crew-card', undefined, saraToken);
  assert.ok((await site(200, 'POST', '/me/quests/review', undefined, saraToken)).quests.length);

  await site(400, 'POST', '/me/offers', { give: [cards[0]], take: [cards[0]] }, saraToken);
  const { id } = await site(201, 'POST', '/me/offers', { give: [cards[0]], take: [cards[2]] }, saraToken);
  const open = (await site(200, 'GET', '/offers')).items.find((trade) => trade.id === id);
  assert.deepEqual([open.isMine, open.give[0].id, open.take[0].id], [false, cards[0], cards[2]]);
  await site(409, 'POST', `/me/trades/${id}/accept`, undefined, saraToken);
  await site(204, 'POST', `/me/trades/${id}/accept`, undefined, tomToken);
  assert.equal((await albumOf(tom))[cards[0]], 1);
  const [done] = (await site(200, 'GET', '/me/trades', undefined, saraToken)).items;
  assert.deepEqual([done.id, done.status, done.isMine, done.partner.name], [id, 'done', true, 'Tom']);
  const other = await site(201, 'POST', '/me/offers', { give: [cards[1]], take: [cards[3]] }, saraToken);
  await site(409, 'POST', `/me/trades/${other.id}/cancel`, undefined, tomToken);
  await site(204, 'POST', `/me/trades/${other.id}/cancel`, undefined, saraToken);
});

test('an account made with Google opens packs but only trades with Telegram, and takes the album along when linked', options, async () => {
  const { transaction } = require('../dist/infra/database/transaction.js');
  const { mergeFortcards } = require('../dist/modules/fortcards/fortcards.merge.js');
  const { rows: [{ id: google }] } = await pool.query(`INSERT INTO iam.tb_user (fk_id_role) SELECT id_role FROM iam.tb_role WHERE NOT is_admin LIMIT 1 RETURNING id_user AS id`);
  await pool.query(`INSERT INTO iam.tb_user_identity (fk_id_user, provider, provider_user_id, provider_data) VALUES ($1, 'google', $2, '{"first_name":"Uli"}')`, [google, `g${unique()}`]);
  const token = signSession(google);
  const before = await call(200, 'GET', '/fortcards-site/me', undefined, token);
  assert.deepEqual([before.hasAlbum, before.wallet.coupons], [false, 4]);
  const { card } = await call(201, 'POST', '/fortcards-site/me/packs', { coin: 'coupon' }, token);
  await call(403, 'POST', '/fortcards-site/me/offers', { give: [card.id], take: [cards.find((id) => id !== card.id)] }, token);
  const vera = await collector('Vera', [card.id]);
  const veraId = await idOf(vera);
  await transaction((client) => mergeFortcards(client, google, veraId));
  const merged = await player(vera);
  // Boas-vindas não contam em dobro: 4 dela, menos o cupom gasto na outra conta.
  assert.deepEqual([merged.coupons, (await albumOf(vera))[card.id]], [3, 2]);
  assert.equal((await pool.query('SELECT 1 FROM gamification.tb_fortcards_player WHERE fk_id_user = $1', [google])).rowCount, 0);
});

test('cards are filtered and released in batch by season, rarity, event or own group', options, async () => {
  const groups = async () => Object.fromEntries((await call(200, 'GET', '/fortcards/groups')).map((group) => [group.name, group]));
  const { rows: [family] } = await pool.query(`SELECT f.id_family, t.id_type FROM cosmetics.tb_cosmetic_family f JOIN cosmetics.tb_cosmetic_type t ON t.fk_id_family = f.id_family AND t.code = 'outfit' WHERE f.code = 'br'`);
  const mark = `ev${unique()}`;
  await pool.query(
    `INSERT INTO cosmetics.tb_cosmetic (fk_id_family, fk_id_type, game_id, name, featured_url, intro_chapter, intro_season)
     SELECT $1, $2, $3 || '_' || n, name || ' ' || $3, 'https://fortnite-api.com/' || n || '.png', 9, season
     FROM (VALUES (1, 'Coelho da Páscoa', '3'), (2, 'Papai Noel', '3'), (3, 'Skin comum', 'Remix')) AS v(n, name, season)`, [family.id_family, family.id_type, mark]);
  assert.equal((await call(200, 'POST', '/fortcards/cards/sync')).created, 3);
  const found = async (query) => (await call(200, 'GET', `/fortcards/cards?search=${mark}${query}`)).items;
  const [easter, santa, plain] = await Promise.all(['Páscoa', 'Noel', 'comum'].map(async (name) => (await found('')).find((card) => card.name.includes(name))));

  // A classificação é automática ao trazer as skins.
  const { Páscoa: easterGroup, Natal: xmas } = await groups();
  assert.ok(easterGroup.isAutomatic && easterGroup.kind === 'event');
  assert.deepEqual((await found(`&groupId=${easterGroup.id}`)).map((card) => card.id), [easter.id]);
  assert.deepEqual(santa.groupIds, [xmas.id]);
  assert.equal((await found('&chapter=9&season=Remix'))[0].id, plain.id);
  assert.equal((await found('&chapter=9')).length, 3);
  assert.equal((await found('&chapter=8')).length, 0);
  assert.ok((await call(200, 'GET', '/fortcards/seasons')).some((item) => item.chapter === 9 && item.season === '3' && item.cards >= 2 && item.availableCards >= 2));
  await call(200, 'POST', '/fortcards/cards/status', { filter: { search: mark }, status: 'hidden' });

  // Em lote pelo filtro: só os que ele alcança mudam.
  assert.equal((await call(200, 'POST', '/fortcards/cards/status', { filter: { chapter: 9, season: '3', search: mark }, status: 'available' })).updated, 2);
  assert.deepEqual((await found('&status=available')).map((card) => card.id).sort(), [easter.id, santa.id].sort());
  await call(400, 'POST', '/fortcards/cards/status', { status: 'hidden' });
  await call(400, 'POST', '/fortcards/cards/status', { cardIds: [easter.id], filter: {}, status: 'hidden' });
  const events = await call(200, 'GET', '/fortcards-site/events');
  assert.ok(events.some((event) => event.id === easterGroup.id && event.cards >= 1));
  assert.deepEqual((await call(200, 'GET', `/fortcards-site/cards?search=${mark}&event=${easterGroup.id}`)).items.map((card) => card.id), [easter.id]);

  // Grupo próprio: não aparece no site.
  const own = await call(201, 'POST', '/fortcards/groups', { name: ` Grupo ${mark} `, kind: 'custom' });
  assert.deepEqual([own.name, own.isAutomatic, own.cards], [`Grupo ${mark}`, false, 0]);
  await call(409, 'POST', '/fortcards/groups', { name: `grupo ${mark}`, kind: 'custom' });
  assert.equal((await call(200, 'POST', `/fortcards/groups/${own.id}/cards`, { filter: { search: mark }, isMember: true })).updated, 3);
  assert.equal((await call(200, 'POST', `/fortcards/groups/${own.id}/cards`, { cardIds: [plain.id], isMember: false })).updated, 1);
  assert.equal((await call(200, 'POST', '/fortcards/cards/status', { filter: { groupId: own.id }, status: 'hidden' })).updated, 2);
  assert.equal((await call(200, 'PUT', `/fortcards/groups/${own.id}`, { name: `Outro ${mark}`, kind: 'custom' })).cards, 2);
  assert.ok(!(await call(200, 'GET', '/fortcards-site/events')).some((event) => event.id === own.id));

  // O que alguém pôs ou tirou à mão sobrevive à próxima classificação.
  await call(200, 'POST', `/fortcards/groups/${easterGroup.id}/cards`, { cardIds: [easter.id], isMember: false });
  await call(200, 'POST', `/fortcards/groups/${easterGroup.id}/cards`, { cardIds: [plain.id], isMember: true });
  const { fortcardsGroups } = require('../dist/modules/fortcards/fortcards.groups.js');
  await Promise.all([fortcardsGroups.classify(), fortcardsGroups.classify()]);
  assert.deepEqual((await found(`&groupId=${easterGroup.id}`)).map((card) => card.id), [plain.id]);
  await call(204, 'DELETE', `/fortcards/groups/${own.id}`);
  await call(404, 'DELETE', `/fortcards/groups/${own.id}`);
  assert.equal((await found('')).length, 3, 'os cards continuam');
});

test('only one chapter stays available, and new outfits do not bring the others back', options, async () => {
  const { rows: [family] } = await pool.query(`SELECT f.id_family, t.id_type FROM cosmetics.tb_cosmetic_family f JOIN cosmetics.tb_cosmetic_type t ON t.fk_id_family = f.id_family AND t.code = 'outfit' WHERE f.code = 'br'`);
  const { rows: [series] } = await pool.query(`INSERT INTO cosmetics.tb_cosmetic_series (code, name) VALUES ('CrewSeries', 'Clube') ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name RETURNING id_series`);
  const mark = `so${unique()}`;
  const add = (name, chapter, season, isCrew = false) => pool.query(
    `INSERT INTO cosmetics.tb_cosmetic (fk_id_family, fk_id_type, game_id, name, featured_url, intro_chapter, intro_season, fk_id_series) VALUES ($1, $2, $3, $4, 'https://fortnite-api.com/a.png', $5, $6, $7)`,
    [family.id_family, family.id_type, `${mark}_${name}`, `${name} ${mark}`, chapter, season, isCrew ? series.id_series : null]);
  await add('Alfa', 71, '1'); await add('Beta', 71, '2'); await add('TBD', 71, '2'); await add('Gama', 72, '1'); await add('Clube', 72, '1', true);
  await call(200, 'POST', '/fortcards/cards/sync');
  const state = async () => Object.fromEntries((await call(200, 'GET', `/fortcards/cards?search=${mark}`)).items.map((card) => [card.name.split(' ')[0], card.status]));
  assert.deepEqual(await state(), { Alfa: 'available', Beta: 'available', TBD: 'pending', Gama: 'available', Clube: 'available' });
  // O resto do banco de teste volta ao que era no fim.
  const { rows: before } = await pool.query('SELECT id_card AS id, status, is_auto AS auto FROM gamification.tb_fortcards_card');
  try {
    await call(400, 'POST', '/fortcards/cards/only', {});
    await call(409, 'POST', '/fortcards/cards/only', { chapter: 88 });
    assert.equal((await call(200, 'GET', '/fortcards/settings')).autoRelease, 'all', 'uma recusa não muda nada');

    await call(200, 'POST', '/fortcards/cards/only', { chapter: 71, season: '1', keepCrew: true });
    assert.deepEqual(await state(), { Alfa: 'available', Beta: 'hidden', TBD: 'pending', Gama: 'hidden', Clube: 'available' });
    assert.equal((await call(200, 'GET', '/fortcards/settings')).autoRelease, 'crew');

    const { released, hidden } = await call(200, 'POST', '/fortcards/cards/only', { chapter: 71 });
    assert.ok(released === 1 && hidden >= 1, 'volta a Beta e sai o Clube, com o de outros testes');
    await add('Nova', 72, '1'); await add('Clube2', 72, '1', true);
    await call(200, 'POST', '/fortcards/cards/sync');
    assert.deepEqual(await state(), { Alfa: 'available', Beta: 'available', TBD: 'pending', Gama: 'hidden', Clube: 'hidden', Nova: 'pending', Clube2: 'pending' });
    assert.equal((await pool.query(`SELECT COUNT(*)::int AS n FROM gamification.tb_fortcards_card k JOIN cosmetics.tb_cosmetic c ON c.id_cosmetic = k.fk_id_cosmetic
      WHERE k.status = 'available' AND c.intro_chapter IS DISTINCT FROM 71`)).rows[0].n, 0);
    const season = (await call(200, 'GET', '/fortcards/seasons')).find((item) => item.chapter === 71 && item.season === '2');
    assert.deepEqual([season.cards, season.availableCards, season.pendingCards], [2, 1, 1]);

    // Um painel anterior não manda o ajuste, e ele fica.
    const { autoRelease: _release, ...settings } = await call(200, 'GET', '/fortcards/settings');
    assert.equal((await call(200, 'PUT', '/fortcards/settings', settings)).autoRelease, 'none');
    await call(200, 'PUT', '/fortcards/settings', { ...settings, autoRelease: 'all' });
    await call(200, 'POST', '/fortcards/cards/sync');
    assert.deepEqual([(await state()).Nova, (await state()).Gama], ['available', 'hidden']);
  } finally {
    await pool.query(`UPDATE bot_engine.tb_bot SET config_data = config_data #- '{cards,autoRelease}' WHERE id_bot = 'fortcards'`);
    await pool.query(`UPDATE gamification.tb_fortcards_card k SET status = b.status, is_auto = b.auto FROM UNNEST($1::int[], $2::text[], $3::bool[]) AS b(id, status, auto) WHERE b.id = k.id_card`,
      [before.map((row) => row.id), before.map((row) => row.status), before.map((row) => row.auto)]);
  }
});

test('a join quest can use a chat of the community, by its name', options, async () => {
  const [chat, name] = [`-100${unique()}`, `Canal ${unique()}`];
  await pool.query(`INSERT INTO community.tb_comunidade (platform, platform_id, name, username, type, fk_id_mode) SELECT 'telegram', $1, $2, 'canalteste', 'channel', MIN(id_mode) FROM community.tb_mode`, [chat, name]);
  const listed = (await call(200, 'GET', '/fortcards/chats')).find((item) => item.chat === chat);
  assert.deepEqual([listed.name, listed.type, listed.isBotAdmin], [name, 'channel', false]);
  const quest = await call(201, 'POST', '/fortcards/quests', { kind: 'join', title: `Entrar no ${name}`, rewardCoin: 'coupon', rewardAmount: 1, chat });
  joined = [];
  const rui = await collector('Rui');
  const review = await call(200, 'POST', '/fortcards-site/me/quests/review', undefined, signSession(await idOf(rui)));
  const seen = review.quests.find((item) => item.id === quest.id);
  assert.deepEqual([seen.chatName, seen.chatUrl, seen.isDone], [name, 'https://t.me/canalteste', false]);
  await pool.query('DELETE FROM gamification.tb_fortcards_quest WHERE id_quest = $1', [quest.id]);
});

test('the sync finds the origin, releases what was launched and never undoes a person', options, async () => {
  const { rows: [type] } = await pool.query(`SELECT f.id_family AS family, t.id_type AS type FROM cosmetics.tb_cosmetic_family f JOIN cosmetics.tb_cosmetic_type t ON t.fk_id_family = f.id_family AND t.code = 'outfit' WHERE f.code = 'br'`);
  const [mark, season] = [`sy${unique()}`, `S${crypto.randomInt(1e6)}`];
  const add = (gameId, name, chapter, day) => pool.query(
    `INSERT INTO cosmetics.tb_cosmetic (fk_id_family, fk_id_type, game_id, name, featured_url, intro_chapter, intro_season, added_at) VALUES ($1, $2, $3, $4, 'https://fortnite-api.com/x.png', $5, $6, $7)
     ON CONFLICT DO NOTHING`, [type.family, type.type, gameId, name, chapter, chapter && season, day]);
  // Cinco no mesmo dia abrem a temporada; a seguinte veio depois.
  for (let index = 1; index <= 5; index++) await add(`${mark}_open${index}`, `Abertura ${mark}`, 9, '2031-01-01');
  await add(`${mark}_shop`, `Depois ${mark}`, 9, '2031-01-09');
  await add(`${mark}_NPC`, `Guarda ${mark}`, 9, '2031-01-09');
  await add(`${mark}_tbd`, `TBD ${mark}`, 9, '2031-01-09');
  await add(`${mark}_none`, `Sem temporada ${mark}`, null, '2031-01-09');
  await add('CID_017_Athena_Commando_M', 'Patrulheiro de Assalto Aéreo', 1, '2019-11-20');
  await add('CID_010_Athena_Commando_M', 'Guarda', 1, '2019-11-20');
  await call(200, 'POST', '/fortcards/cards/sync');
  const find = async (search) => (await call(200, 'GET', `/fortcards/cards?pageSize=100&search=${search}`)).items;
  const card = async (gameId) => (await find(gameId)).find((item) => item.gameId.toLowerCase() === gameId.toLowerCase());
  assert.equal((await card('CID_017_Athena_Commando_M')).source, 'battlepass');
  assert.deepEqual([(await card('CID_010_Athena_Commando_M')).source, (await card('CID_010_Athena_Commando_M')).price], ['itemshop', 800]);
  const status = Object.fromEntries((await find(mark)).map((item) => [item.gameId.replace(`${mark}_`, ''), [item.status, item.needsReview]]));
  assert.deepEqual(status, {
    ...Object.fromEntries([1, 2, 3, 4, 5].map((index) => [`open${index}`, ['available', true]])),
    shop: ['available', false], NPC: ['pending', false], tbd: ['pending', false], none: ['pending', false] });

  // Origem em lote, também para confirmar a que já estava.
  const review = (await call(200, 'GET', `/fortcards/cards?search=${mark}&needsReview=true`)).items;
  assert.equal(review.length, 5);
  assert.equal((await call(200, 'POST', '/fortcards/cards/status', { cardIds: [review[0].id, review[1].id], source: 'battlepass' })).updated, 2);
  assert.equal((await call(200, 'POST', '/fortcards/cards/status', { filter: { search: mark, needsReview: true }, source: 'itemshop' })).updated, 3);
  await call(400, 'POST', '/fortcards/cards/status', { cardIds: [review[0].id] });
  await call(200, 'POST', '/fortcards/cards/status', { cardIds: [review[2].id], status: 'pending' });
  assert.deepEqual(await call(200, 'POST', '/fortcards/cards/sync'), { created: 0, released: 0 });
  const after = await find(mark);
  assert.equal(after.find((item) => item.id === review[0].id).source, 'battlepass');
  assert.equal(after.find((item) => item.id === review[2].id).status, 'pending');
  assert.ok(after.every((item) => !item.needsReview));

  // Uma skin do Clube nunca muda de origem.
  const [crew] = await crewCards(1);
  assert.equal((await call(200, 'POST', '/fortcards/cards/status', { cardIds: [crew.id], source: 'itemshop' })).updated, 0);
});

test('a schedule releases and takes back its cards on time, once', options, async () => {
  const { fortcardsSchedules } = require('../dist/modules/fortcards/fortcards.schedules.js');
  const [first, second] = [cards[0], cards[1]];
  await call(200, 'POST', '/fortcards/cards/status', { cardIds: [first, second], status: 'available' });
  const statuses = async () => (await pool.query('SELECT status FROM gamification.tb_fortcards_card WHERE id_card = ANY($1::int[]) ORDER BY id_card', [[first, second]])).rows.map((row) => row.status);
  const inDays = (days) => new Date(Date.now() + days * 86_400_000).toISOString();
  const make = (status, input) => call(status, 'POST', '/fortcards/schedules', { name: 'Natal', cardIds: [first, second], ...input });
  await make(400, {});
  await make(400, { startsAt: inDays(-1) });
  await make(400, { startsAt: inDays(3), endsAt: inDays(2) });
  const kept = await make(201, { startsAt: inDays(5) });
  assert.deepEqual(await statuses(), ['available', 'available'], 'sem pedir, nada muda antes da data');
  await call(204, 'DELETE', `/fortcards/schedules/${kept.id}`);
  await call(404, 'DELETE', `/fortcards/schedules/${kept.id}`);

  const schedule = await make(201, { startsAt: inDays(1), endsAt: inDays(2), hideUntilStart: true });
  assert.deepEqual([schedule.cards, schedule.state], [2, 'waiting']);
  assert.deepEqual(await statuses(), ['hidden', 'hidden']);
  assert.ok((await call(200, 'GET', `/fortcards/cards?search=%23${first}`)).items[0].scheduledFor);
  await call(200, 'POST', '/fortcards/cards/sync');
  assert.deepEqual(await statuses(), ['hidden', 'hidden'], 'a sincronização espera a data');
  assert.equal(await fortcardsSchedules.runDue(), 0);

  const state = async () => (await call(200, 'GET', '/fortcards/schedules')).find((item) => item.id === schedule.id).state;
  await pool.query(`UPDATE gamification.tb_fortcards_schedule SET starts_at = NOW() - INTERVAL '1 minute' WHERE id_schedule = $1`, [schedule.id]);
  const runs = await Promise.all([fortcardsSchedules.runDue(), fortcardsSchedules.runDue()]);
  assert.equal(runs[0] + runs[1], 1, 'duas instâncias, uma execução');
  assert.deepEqual([await statuses(), await state()], [['available', 'available'], 'running']);
  await pool.query(`UPDATE gamification.tb_fortcards_schedule SET starts_at = NOW() - INTERVAL '2 minutes', ends_at = NOW() - INTERVAL '1 minute' WHERE id_schedule = $1`, [schedule.id]);
  await fortcardsSchedules.runDue();
  assert.deepEqual([await statuses(), await state()], [['hidden', 'hidden'], 'done']);

  // Fora do ar durante o período todo: entra e sai, na ordem.
  const missed = await make(201, { startsAt: inDays(1), endsAt: inDays(2) });
  await pool.query(`UPDATE gamification.tb_fortcards_schedule SET starts_at = NOW() - INTERVAL '2 minutes', ends_at = NOW() - INTERVAL '1 minute' WHERE id_schedule = $1`, [missed.id]);
  assert.equal(await fortcardsSchedules.runDue(), 2);
  assert.deepEqual(await statuses(), ['hidden', 'hidden']);

  // Quem já tem o card continua abrindo a página dele no site.
  await collector('Sol', [first]);
  await call(200, 'GET', `/fortcards-site/cards/${first}`);
  await call(200, 'POST', '/fortcards/cards/status', { cardIds: [first, second], status: 'available' });
});

test('the shop of the day sells cards for V-Bucks of the collection', options, async () => {
  const { fortcardsShop } = require('../dist/modules/fortcards/fortcards.shop.js');
  const entry = (id, finalPrice, days = 1) => ({ finalPrice, inDate: new Date(Date.now() - 3_600_000).toISOString(), outDate: new Date(Date.now() + days * 86_400_000).toISOString(),
    layout: { name: 'Destaques', rank: 1 }, brItems: [{ id, type: { value: 'outfit' } }] });
  assert.equal(await fortcardsShop.replace('2026-12-26T00:00:00Z', [entry(`${tag}1`, 800), entry(`${tag}2`, 1200), entry(`${tag}3`, 500, -1), entry('CID_inexistente', 100)]), 3);

  const lia = await collector('Lia');
  const token = signSession(await idOf(lia));
  const shop = await call(200, 'GET', '/fortcards-site/shop');
  assert.deepEqual(shop.items.map((item) => [item.card.id, item.price]), [[cards[0], 800], [cards[1], 1200]], 'o que já saiu da loja não aparece');
  const { vbucks } = await player(lia);
  assert.ok(vbucks >= 800 && vbucks < 2000);
  await call(201, 'POST', `/fortcards-site/me/shop/${cards[0]}`, undefined, token);
  assert.equal((await albumOf(lia))[cards[0]], 1);
  // A compra pode concluir uma missão, que também mexe no saldo: vale o extrato.
  const paid = await pool.query(`SELECT amount FROM gamification.tb_fortcards_statement WHERE fk_id_user = $1 AND origin = 'shop'`, [await idOf(lia)]);
  assert.deepEqual(paid.rows.map((row) => Number(row.amount)), [-800]);
  await pool.query('UPDATE gamification.tb_fortcards_player SET vbucks = 100 WHERE fk_id_user = $1', [await idOf(lia)]);
  await call(404, 'POST', `/fortcards-site/me/shop/${cards[2]}`, undefined, token);
  const refused = await fetch(`${base}/fortcards-site/me/shop/${cards[1]}`, { method: 'POST', headers: { authorization: `Bearer ${token}` } });
  assert.equal(refused.status, 409);
  assert.match(await refused.text(), /Faltam/);
  assert.equal((await albumOf(lia))[cards[1]], undefined, 'sem saldo, nada muda');
});

test('erasing the collection keeps the account and never pays the welcome again', options, async () => {
  const gil = await collector('Gil', [cards[0], cards[1]]);
  const token = signSession(await idOf(gil));
  await call(200, 'PATCH', '/fortcards-site/me', { dmEnabled: false, mentionsEnabled: false }, token);
  const before = await call(200, 'GET', '/fortcards-site/me', undefined, token);
  assert.deepEqual([before.dmEnabled, before.mentionsEnabled], [false, false]);
  await call(204, 'DELETE', '/fortcards-site/me/collection', undefined, token);
  assert.deepEqual(await albumOf(gil), {});
  await send('start', gil);
  const after = await player(gil);
  assert.deepEqual([after.coupons, after.vbucks, after.cards], [0, 0, 0]);
});

test('a card can have its own template, which must be a published card template', options, async () => {
  const templates = await call(200, 'GET', '/render-templates?botId=fortcards');
  const special = templates.find((item) => item.code === 'fortcards_card_orbita');
  await call(400, 'PUT', `/fortcards/cards/${cards[0]}`, { source: 'itemshop', status: 'available', price: 800, templateCode: 'fortcards_trade' });
  await call(200, 'PUT', `/fortcards/cards/${cards[0]}`, { source: 'itemshop', status: 'available', price: 800, templateCode: special.code });
  assert.equal((await call(200, 'GET', `/fortcards-site/cards/${cards[0]}`)).isSpecial, true);
  const rui = await collector('Rui', [cards[0], cards[1]]);
  const versionOf = async (id) => (await pool.query(
    `SELECT t.code FROM gamification.tb_fortme_async_job j JOIN bot_engine.tb_render_template_version v ON v.id_version = j.fk_id_template_version
     JOIN bot_engine.tb_render_template t ON t.id_template = v.fk_id_template WHERE j.id_job = $1`, [id])).rows[0].code;
  assert.equal(await versionOf((await raw('/commands/album', rui, { arguments: String(cards[0]) })).jobId), special.code);
  assert.equal(await versionOf((await raw('/commands/album', rui, { arguments: String(cards[1]) })).jobId), 'fortcards_card');
  await call(200, 'PUT', `/fortcards/cards/${cards[0]}`, { source: 'itemshop', status: 'available', price: 800, templateCode: null });
});

test('the panel text reaches the command and the screens opened by its buttons', options, async () => {
  const { rows } = await pool.query(`SELECT c.id_command AS id, c.command_trigger AS trigger FROM bot_engine.tb_command c JOIN bot_engine.tb_module m ON m.id_module = c.fk_id_module WHERE m.fk_id_bot = 'fortcards'`);
  const id = (trigger) => rows.find((row) => row.trigger === trigger).id;
  const { variants } = await call(200, 'GET', `/commands/${id('/ajuda')}/capabilities`);
  assert.equal(variants.length, 11);
  assert.match(variants[1].defaultText, /O álbum/);
  const preview = await call(200, 'POST', `/commands/${id('/card')}/preview`, { responseConfig: {} });
  assert.match(preview.text, /rasgou um pacotinho[\s\S]*Bola Amarela/);
  await call(200, 'PUT', `/commands/${id('/ajuda')}`, { responseConfig: { variants: { album: 'Passo dois de {{name}}' } } });
  const nina = person('Nina');
  const first = await send('ajuda', nina);
  assert.deepEqual([first.type, first.fileUrl], ['photo', '/uploads/fortcards/tutorial/sobre.webp']);
  assert.equal((await press(button(first, 'fc_tut_1_'), nina)).caption, 'Passo dois de Nina');
  await call(200, 'PUT', `/commands/${id('/ajuda')}`, { responseConfig: {} });
  // O último passo lista os comandos ligados, e cabe na legenda da foto.
  const list = await press(button(first, 'fc_tut_10'), nina);
  assert.equal(list.type, 'photo');
  assert.match(list.caption, /\/paratroca - /);
  assert.equal((await raw('/commands/ajuda', nina, { arguments: 'comandos' })).response.caption, list.caption);
  const lessons = await Promise.all([2, 3, 6].map(async (step) => (await press(`fc_tut_${step}_${nina.telegramUserId}`, nina)).caption));
  assert.match(lessons[0], /Ele traz 1 card/); assert.match(lessons[1], /no máximo 1 por dia/); assert.match(lessons[2], /até 3 cards/);

  // Cada passo mostra a arte do comando de que fala.
  const steps = Object.fromEntries(require('../dist/modules/fortcards/fortcards.responses.js').FORTCARDS_RESPONSES.ajuda.map((variant) => [variant.code, variant]));
  for (const [code, command, image] of [['stars', '/estrela', 'estrela'], ['crew', '/clube', 'clube'], ['evolution', '/evoluir', 'evoluir'], ['support', '/apoie', 'apoie']]) {
    assert.ok(steps[code].defaultText.includes(command), code);
    assert.equal(steps[code].imageUrl, `/uploads/fortcards/tutorial/${image}.webp`);
    assert.ok(fs.existsSync(path.join(__dirname, '../public/fortcards/tutorial', `${image}.webp`)), image);
  }
});

test('the bot answers with the image and the text in its caption', options, async () => {
  const [ana, leo] = [await collector('Foto', [cards[0]]), await collector('Léo', [cards[1]])];
  const isPhoto = (reply, image) => assert.deepEqual([reply.type, reply.fileUrl, Boolean(reply.caption)], ['photo', `/uploads/fortcards/tutorial/${image}.webp`, true]);
  for (const [command, image] of [['start', 'sobre'], ['sobre', 'sobre'], ['apoie', 'apoie'], ['saldo', 'saldo'], ['tarefas', 'tarefas'], ['album', 'criaralbum'], ['evoluir', 'evoluir'], ['trocar', 'trocas']]) {
    isPhoto(await send(command, ana), image);
  }
  const place = inGroup(-5000000 - unique(), leo);
  // Outro teste pode já ter desenhado a mesma dupla de skins.
  await pool.query(`DELETE FROM gamification.tb_render_cache WHERE bot_id = 'fortcards'`);
  const offer = await propose(ana, { ...place, arguments: `${cards[0]} > ${cards[1]}` });
  isPhoto(await press(button(offer, 'fc_no_'), leo, place), 'trocas');
  // Depois de a arte sair uma vez, as outras telas da mesma troca a repetem.
  await pool.query(`INSERT INTO gamification.tb_render_cache (bot_id, cache_key, telegram_file_id) VALUES ('fortcards', $1, 'arte-da-troca') ON CONFLICT DO NOTHING`, [offer.cacheKey]);
  const again = await send('trocar', ana, { ...place, arguments: `${cards[0]} > ${cards[1]}` });
  assert.deepEqual([again.type, again.fileId], ['photo', 'arte-da-troca']);
  assert.equal((await press(button(again, 'fc_ok_'), leo, place)).fileId, 'arte-da-troca');
  // Um texto que não cabe na legenda sai inteiro, como mensagem comum.
  const { rows } = await pool.query(`INSERT INTO gamification.tb_fortcards_quest (kind, title, description, target, reward_coin, reward_amount)
    SELECT 'cards', 'Longa ' || n, REPEAT('palavra ', 22), 9999, 'coupon', 1 FROM GENERATE_SERIES(1, 7) n RETURNING id_quest AS id`);
  try {
    const long = await send('tarefas', ana);
    assert.deepEqual([long.type, long.text.length > 1024], ['text', true]);
  } finally {
    await pool.query('DELETE FROM gamification.tb_fortcards_quest WHERE id_quest = ANY($1::int[])', [rows.map((row) => row.id)]);
  }
});

test('each plan of the Clubinho gives its own amount and its own crew outfits', options, async () => {
  const plans = Object.fromEntries((await call(200, 'GET', '/club-plans')).map((item) => [item.code, item]));
  const change = ({ name, monthlyPrice, groupQuota, channelQuota, cycleDays, benefits, isActive, cardQuota }, input) => call(200, 'PUT', `/club-plans/${plans[input.code].id}`, {
    name, monthlyPrice, groupQuota, channelQuota, cycleDays, isActive, cardQuota, applyToCurrent: true, benefits: { ...benefits, ...input.benefits }, ...(input.cardQuota === undefined ? {} : { cardQuota: input.cardQuota }) });
  const crew = await crewCards(3);
  const others = (await pool.query(`UPDATE gamification.tb_fortcards_card SET status = 'hidden' WHERE status = 'available' AND source = 'crew' AND id_card <> ALL($1::int[]) RETURNING id_card AS id`, [crew.map((card) => card.id)])).rows;
  try {
    await change(plans.simples, { code: 'simples', benefits: { receberCards: false } });
    await change(plans.surreal, { code: 'surreal', cardQuota: 2 });
    const [basic, middle, top] = [await collector('Básica'), await collector('Meio'), await collector('Topo')];
    for (const [user, code] of [[basic, 'simples'], [middle, 'elite'], [top, 'surreal']]) await vips.registerPayment({ ...plan, planId: plans[code].id, userId: await idOf(user) });
    const audiences = await call(200, 'GET', '/fortcards/audiences');
    const audience = (code) => audiences.find((item) => item.code === 'plan' && item.name.endsWith(plans[code].name)).id;
    // A primeira é do Elite, a segunda do Surreal e a terceira, de qualquer assinante.
    await call(200, 'POST', '/fortcards/cards/audience', { cardIds: [crew[0].id], audienceIds: [audience('elite')] });
    await call(200, 'POST', '/fortcards/cards/audience', { cardIds: [crew[1].id], audienceIds: [audience('surreal')] });

    assert.match((await send('clube', basic)).text, /plano do Clubinho não inclui/);
    const site = async (user) => { const me = await call(200, 'GET', '/fortcards-site/me', undefined, signSession(await idOf(user))); return [me.crewQuota, me.crewAvailable]; };
    assert.deepEqual([await site(basic), await site(middle), await site(top)], [[0, 0], [1, 1], [2, 2]]);
    for (const user of [middle, top, top]) await call(201, 'POST', '/fortcards-site/me/crew-card', undefined, signSession(await idOf(user)));
    await call(409, 'POST', '/fortcards-site/me/crew-card', undefined, signSession(await idOf(middle)));
    await call(409, 'POST', '/fortcards-site/me/crew-card', undefined, signSession(await idOf(top)));
    assert.deepEqual(Object.keys(await albumOf(top)).map(Number).sort((a, b) => a - b), [crew[1].id, crew[2].id].sort((a, b) => a - b), 'só as do plano dela');
    assert.ok(!(await albumOf(middle))[crew[1].id]);
    // Trocar também exige o plano.
    await own(middle, [cards[0]]);
    assert.match((await send('trocar', top, { ...inGroup(-6000000 - unique(), middle), arguments: `${crew[1].id} > ${cards[0]}` })).text, /no plano Surreal/);
    assert.equal((await call(200, 'GET', '/fortcards-site/settings')).crewPerMonth, 2);
  } finally {
    await change(plans.simples, { code: 'simples' });
    await change(plans.surreal, { code: 'surreal' });
    await pool.query(`UPDATE gamification.tb_fortcards_card SET status = 'available' WHERE id_card = ANY($1::int[])`, [others.map((row) => row.id)]);
  }
});

test('the card guide shows one card per rarity', options, async () => {
  const guide = await call(200, 'GET', '/fortcards-site/card-guide');
  assert.ok(guide.sample.name);
  assert.equal(new Set(guide.rarities.map((item) => item.rarity)).size, guide.rarities.length);
  for (const { rarity, card, total } of guide.rarities) assert.ok(card.rarity === rarity && total > 0 && !card.isCrew);
});

test('only a super admin changes the logos, and null goes back to the community one', options, async () => {
  assert.deepEqual(await call(200, 'GET', '/elementario/app-logos'), { panel: null, elementario: null, fortcards: null });
  await call(200, 'PUT', '/app-logos/fortcards', { imageUrl: '/uploads/fortcards/fc-logo.webp' });
  assert.equal((await call(200, 'GET', '/elementario/app-logos')).fortcards, '/uploads/fortcards/fc-logo.webp');
  await call(400, 'PUT', '/app-logos/awards', { imageUrl: null });
  await call(403, 'PUT', '/app-logos/panel', { imageUrl: null }, signSession(await idOf(await collector('Zeca'))));
  await call(200, 'PUT', '/app-logos/fortcards', { imageUrl: null });
});

test('the panel chooses who receives each skin: everyone, the Clubinho or a group of people', options, async () => {
  const audiences = await call(200, 'GET', '/fortcards/audiences');
  const [all, club] = ['all', 'club'].map((code) => audiences.find((item) => item.code === code));
  const [crew] = await crewCards(1);
  const audienceOf = (id) => call(200, 'GET', `/fortcards-site/cards/${id}`).then((card) => card.exclusiveTo);
  assert.deepEqual([await audienceOf(crew.id), await audienceOf(cards[0])], ['club', null], 'regra automática');
  // Só o card do teste sai no cupom: assim o sorteio mostra quem pode receber.
  const available = (await pool.query(`SELECT id_card AS id FROM gamification.tb_fortcards_card WHERE status = 'available' AND id_card <> ALL($1::int[])`, [[cards[0], crew.id]])).rows.map((row) => row.id);
  const release = (status) => pool.query('UPDATE gamification.tb_fortcards_card SET status = $2 WHERE id_card = ANY($1::int[])', [available, status]);
  await release('hidden');
  try {
    const [member, outsider] = [await collector('Assinante'), await collector('Visitante')];
    await subscribe(member);
    const setAudience = (cardIds, audienceIds) => call(200, 'POST', '/fortcards/cards/audience', { cardIds, audienceIds });

    // Skin comum só para o Clubinho.
    assert.equal((await setAudience([cards[0]], [club.id])).updated, 1);
    assert.match((await send('card', outsider)).text, /não há cards liberados/);
    assert.equal((await player(outsider)).coupons, 4, 'nada foi gasto');
    assert.equal((await raw('/commands/card', member)).status, 'processing');
    assert.deepEqual(await albumOf(member), { [cards[0]]: 1 });
    await own(outsider, [cards[1]]);
    const chat = -4000000 - unique();
    assert.match((await send('trocar', member, { ...inGroup(chat, outsider), arguments: `${cards[0]} > ${cards[1]}` })).text, /Visitante não é um/);

    // Grupo montado no painel: vale para quem está nele, assine ou não.
    const group = await call(201, 'POST', '/fortcards/audiences', { name: `Campeões ${tag}` });
    await call(409, 'POST', '/fortcards/audiences', { name: `campeões ${tag}` });
    const outsiderId = await idOf(outsider);
    assert.deepEqual((await call(200, 'POST', `/fortcards/audiences/${group.id}/members`, { userId: outsiderId, isMember: true })).map((item) => item.id), [outsiderId]);
    await call(404, 'POST', `/fortcards/audiences/${group.id}/members`, { userId: crypto.randomUUID(), isMember: true });
    await call(409, 'POST', `/fortcards/audiences/${club.id}/members`, { userId: outsiderId, isMember: true });
    await setAudience([cards[0]], [group.id]);
    assert.equal(await audienceOf(cards[0]), 'group');
    assert.match((await send('card', member)).text, /não há cards liberados/);
    assert.equal((await raw('/commands/card', outsider)).status, 'processing');
    assert.equal((await albumOf(outsider))[cards[0]], 1);
    assert.deepEqual((await call(200, 'GET', `/fortcards/cards?audienceId=${group.id}`)).items.map((item) => [item.id, item.audienceIds]), [[cards[0], [group.id]]]);
    assert.ok((await call(200, 'GET', `/fortcards/cards?audienceId=${club.id}&pageSize=100`)).items.some((item) => item.id === crew.id), 'a regra automática conta no filtro');
    const { fortcardsShop } = require('../dist/modules/fortcards/fortcards.shop.js');
    await fortcardsShop.replace('2026-12-26T00:00:00Z', [{ finalPrice: 800, inDate: new Date(Date.now() - 3_600_000).toISOString(), layout: { name: 'x', rank: 1 }, brItems: [{ id: `${tag}1`, type: { value: 'outfit' } }] }]);
    await call(409, 'POST', `/fortcards-site/me/shop/${cards[0]}`, undefined, signSession(await idOf(member)));
    await call(201, 'POST', `/fortcards-site/me/shop/${cards[0]}`, undefined, signSession(outsiderId));

    // Um grupo em uso não some, senão os cards dele abririam para todos.
    await call(409, 'DELETE', `/fortcards/audiences/${group.id}`);
    await call(409, 'DELETE', `/fortcards/audiences/${all.id}`);

    // Skin do Clube liberada para todos: sai no cupom de quem não assina e troca à vontade.
    await setAudience([crew.id], [all.id, club.id]);
    assert.equal(await audienceOf(crew.id), null);
    assert.equal((await raw('/commands/card', member)).status, 'processing');
    assert.equal((await albumOf(member))[crew.id], 1);
    await setAudience([cards[0], crew.id], []);
    assert.deepEqual([await audienceOf(crew.id), await audienceOf(cards[0])], ['club', null]);
    await call(204, 'DELETE', `/fortcards/audiences/${group.id}`);
  } finally {
    await release('available');
  }
});

test('the staff delivers a card to anyone, and the person is told', options, async () => {
  const ivo = person('Ivo');
  await send('ajuda', ivo);
  const userId = await idOf(ivo);
  const [crew] = await crewCards(1);
  assert.deepEqual(await call(201, 'POST', '/fortcards/deliveries', { userId, cardId: crew.id, amount: 2, note: 'Campeão <da> semana' }), { total: 2, notified: true });
  assert.deepEqual(await call(201, 'POST', '/fortcards/deliveries', { userId, cardId: crew.id, notify: false }), { total: 3, notified: false });
  const detail = await player(ivo);
  assert.ok(detail.albumAt, 'quem nunca jogou ganha o álbum');
  assert.deepEqual(detail.deliveries.map((item) => [item.cardId, item.amount, item.note]), [[crew.id, 1, null], [crew.id, 2, 'Campeão <da> semana']]);
  assert.deepEqual(await albumOf(ivo), { [crew.id]: 3 });
  await call(404, 'POST', '/fortcards/deliveries', { userId, cardId: 2000000000 });
  await call(404, 'POST', '/fortcards/deliveries', { userId: crypto.randomUUID(), cardId: crew.id });
  await call(400, 'POST', '/fortcards/deliveries', { userId, cardId: crew.id, amount: 0 });
  await call(403, 'POST', '/fortcards/deliveries', { userId, cardId: crew.id }, signSession(userId));
});

test('the site shows the Fabric template chosen in the panel, and goes back to its own drawing', options, async () => {
  const { fortcardsSiteImages } = require('../dist/modules/fortcards/fortcards.site-images.js');
  let outcome = 'done'; let drawn = 0;
  const worker = setInterval(async () => {
    const { rowCount } = await pool.query(`UPDATE bot_engine.tb_render_preview SET status = $1, image = $2, error_message = 'camada inválida' WHERE status = 'queued'`, [outcome, Buffer.from(tag)]).catch(() => ({ rowCount: 0 }));
    drawn += rowCount;
  }, 20);
  const hidden = await pool.query(`UPDATE gamification.tb_fortcards_card k SET status = 'hidden' WHERE status = 'available' AND id_card <> ALL($1::int[])
    AND NOT EXISTS (SELECT 1 FROM gamification.tb_fortcards_album a WHERE a.fk_id_card = k.id_card) RETURNING id_card AS id`, [cards]);
  const modelOf = async (id) => (await call(200, 'GET', `/fortcards-site/cards/${id}`)).modelImageUrl;
  const place = async (code) => (await call(200, 'PUT', '/site-templates/fortcards_card', { templateCode: code })).find((item) => item.place === 'fortcards_card');
  try {
    assert.deepEqual((await call(200, 'GET', '/site-templates')).map((item) => [item.place, item.templateCode]), [['fortcards_card', null], ['elementario_combo', null], ['elementario_collection', null]]);
    await call(400, 'PUT', '/site-templates/fortcards_card', { templateCode: 'fortcards_trade' });
    const chosen = await place('fortcards_card_poster');
    assert.equal(chosen.templateCode, 'fortcards_card_poster');
    assert.ok(chosen.pending >= cards.length);
    assert.equal(await modelOf(cards[0]), null, 'até a imagem ficar pronta, o site desenha');

    assert.ok(await fortcardsSiteImages.drawPending() >= cards.length);
    const first = await modelOf(cards[0]);
    assert.match(first, new RegExp(`^/uploads/cards/${cards[0]}-[0-9a-f]{12}\\.jpg$`));
    assert.equal((await fetch(base.replace('/api/v1', first))).status, 200);
    drawn = 0;
    assert.equal(await fortcardsSiteImages.drawPending(), 0);
    assert.equal(drawn, 0, 'nada mudou, nada é refeito');

    // Um desenho recusado mantém a imagem anterior no ar.
    outcome = 'failed';
    await call(200, 'PUT', `/fortcards/cards/${cards[0]}`, { source: 'itemshop', status: 'available', price: 900 });
    assert.equal(await fortcardsSiteImages.drawPending(), 0);
    assert.equal(await modelOf(cards[0]), first);
    outcome = 'done';

    // Um modelo em uso no site não pode ser excluído.
    const poster = (await call(200, 'GET', '/render-templates?botId=fortcards')).find((item) => item.code === 'fortcards_card_poster');
    const copy = await call(201, 'POST', `/render-templates/${poster.id}/copy`, { name: `Cópia ${tag}`, source: 'latest' });
    await call(409, 'PUT', '/site-templates/fortcards_card', { templateCode: copy.code });
    await call(200, 'POST', `/render-templates/${copy.id}/publish`, { version: 1 });
    await place(copy.code);
    await call(409, 'DELETE', `/render-templates/${copy.id}`);

    assert.equal((await place(null)).templateCode, null);
    await fortcardsSiteImages.drawPending();
    assert.equal(await modelOf(cards[0]), null);
    assert.equal((await fetch(base.replace('/api/v1', first))).status, 404, 'a imagem antiga sai do disco');
    await call(204, 'DELETE', `/render-templates/${copy.id}`);
  } finally {
    clearInterval(worker);
    await pool.query(`UPDATE gamification.tb_fortcards_card SET status = 'available' WHERE id_card = ANY($1::int[])`, [hidden.rows.map((row) => row.id)]);
  }
});

/** Dá três estilos à skin de um card: o próprio e mais dois. */
async function withStyles(cardId) {
  const option = (n) => ({ tag: `Mat${n}`, name: `Estilo ${n}`, image: `https://fortnite-api.com/mat${n}.png` });
  await pool.query(`UPDATE cosmetics.tb_cosmetic SET attributes = COALESCE(attributes, '{}') || $2::jsonb WHERE id_cosmetic = (SELECT fk_id_cosmetic FROM gamification.tb_fortcards_card WHERE id_card = $1)`,
    [cardId, JSON.stringify({ variants: [{ channel: 'Material', type: 'ESTILO', options: [option(1), option(2), option(3)] }] })]);
  await require('../dist/modules/fortcards/fortcards.catalog.js').fortcardsCatalog.sync();
}
const copies = async (user, cardId, amount) => pool.query('UPDATE gamification.tb_fortcards_album SET amount = $3 WHERE fk_id_user = $1 AND fk_id_card = $2', [await idOf(user), cardId, amount]);

test('four copies of a card unlock the next style, and four of it the one after', options, async () => {
  const [cardId, plain] = cards;
  await withStyles(cardId);
  const noa = await collector('Noa', [cardId, plain]);
  const token = signSession(await idOf(noa));
  const site = (status, method, path, body) => call(status, method, `/fortcards-site${path}`, body, token);
  const evolve = (status, id = cardId, body = {}) => site(status, 'POST', `/me/evolutions/${id}`, body);
  const list = (query = '') => site(200, 'GET', `/me/evolutions${query}`);

  await copies(noa, cardId, 3);
  assert.match((await evolve(409)).message, /Falta 1 cópia/);
  assert.match((await evolve(409, plain)).message, /não tem evolução/);
  await evolve(409, cardId, { stage: 4 });
  const waiting = await list();
  assert.deepEqual([waiting.total, waiting.items[0].evolution.nextStage, waiting.items[0].evolution.stages.map((item) => [item.amount, item.isUnlocked])],
    [1, null, [[3, true], [0, false], [0, false]]]);
  assert.equal((await list('?ready=true')).total, 0);

  await copies(noa, cardId, 5);
  assert.equal((await list('?ready=true')).items[0].evolution.nextStage, 2);
  // Dois pedidos ao mesmo tempo gastam as cópias uma vez só.
  const both = await Promise.all([1, 2].map(() => fetch(`${base}/fortcards-site/me/evolutions/${cardId}`, {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{}' })));
  assert.deepEqual(both.map((response) => response.status).sort(), [201, 409]);
  const first = await both.find((response) => response.status === 201).json();
  assert.deepEqual([first.style.stage, first.style.name, first.effect.name, first.readyEffect], [2, 'Estilo 2', 'Ascensão', undefined]);
  assert.equal((await albumOf(noa))[cardId], 1);

  // Gastar todas as cópias não tira o card do álbum, mas ele não pode mais ser trocado.
  await copies(noa, cardId, 4);
  await evolve(201);
  assert.equal((await albumOf(noa))[cardId], 0);
  const album = await site(200, 'GET', `/me/album?search=${tag}1`);
  assert.deepEqual([album.items[0].amount, album.items[0].style.stage], [0, 2]);
  const leo = await collector('Léo', [cards[2]]);
  assert.match((await send('trocar', noa, { arguments: `${cardId} > ${cards[2]}`, ...inGroup(-100555, leo) })).text, /não tem/);

  await pool.query('UPDATE gamification.tb_fortcards_evolved SET amount = 4 WHERE fk_id_user = $1', [await idOf(noa)]);
  const second = await evolve(201);
  assert.deepEqual([second.style.stage, second.effect.name, second.evolution.stages.map((item) => [item.amount, item.isUnlocked])],
    [3, 'Tempestade', [[0, true], [0, true], [1, true]]]);
  await evolve(409, cardId, { stage: 4 });
  assert.equal((await pool.query('SELECT SUM(spent)::int AS total FROM gamification.tb_fortcards_evolution WHERE fk_id_user = $1', [await idOf(noa)])).rows[0].total, 12);

  // Desligada no painel, ela some do site e nada se perde.
  const settings = await call(200, 'GET', '/fortcards/settings');
  await call(200, 'PUT', '/fortcards/settings', { ...settings, evolutionEnabled: false });
  assert.equal((await list()).total, 0);
  await evolve(409);
  await call(200, 'PUT', '/fortcards/settings', { ...settings, evolutionEnabled: true });
  assert.equal((await list()).total, 1);

  await site(204, 'DELETE', '/me/collection');
  assert.equal((await list()).total, 0);
});

test('the bot evolves a card and tells when one is ready', options, async () => {
  const cardId = cards[0];
  await withStyles(cardId);
  const rui = await collector('Rui', [cardId]);
  assert.match((await send('evoluir', rui)).text, /ainda não tem/);
  await copies(rui, cardId, 3);
  // Só este card nos pacotinhos.
  const hidden = await pool.query(`UPDATE gamification.tb_fortcards_card SET status = 'hidden' WHERE status = 'available' AND id_card <> $1 RETURNING id_card AS id`, [cardId]);
  try {
    const pack = await send('card', rui);
    assert.ok(pack.directMessages.some((message) => /pode evoluir/.test(message.text)), JSON.stringify(pack.directMessages));
  } finally {
    await pool.query(`UPDATE gamification.tb_fortcards_card SET status = 'available' WHERE id_card = ANY($1::int[])`, [hidden.rows.map((row) => row.id)]);
  }
  assert.match((await send('evoluir', rui)).text, new RegExp(`<code>${cardId}</code>`));
  const reply = await send('evoluir', rui, { arguments: String(cardId) });
  assert.equal(reply.type, 'photo');
  assert.match(reply.caption, /Estilo 2.*estágio 2[\s\S]*Faltam 3 cópias/);
});

test('linking two accounts adds up the evolved copies', options, async () => {
  const { transaction } = require('../dist/infra/database/transaction.js');
  const { mergeFortcards } = require('../dist/modules/fortcards/fortcards.merge.js');
  const cardId = cards[0];
  await withStyles(cardId);
  const [from, into] = [await collector('De', [cardId]), await collector('Para', [cardId])];
  const [fromId, intoId] = [await idOf(from), await idOf(into)];
  for (const id of [fromId, intoId]) await pool.query('INSERT INTO gamification.tb_fortcards_evolved VALUES ($1, $2, 2, 2)', [id, cardId]);
  await transaction((client) => mergeFortcards(client, fromId, intoId));
  assert.equal((await pool.query('SELECT amount FROM gamification.tb_fortcards_evolved WHERE fk_id_user = $1', [intoId])).rows[0].amount, 4);
});

test('the rarity of a card can be changed, survives the catalogue and goes back to it', options, async () => {
  const [first, second] = cards;
  const cosmetic = (id) => pool.query('SELECT fk_id_cosmetic AS id FROM gamification.tb_fortcards_card WHERE id_card = $1', [id]).then(({ rows }) => rows[0].id);
  await pool.query(`INSERT INTO cosmetics.tb_cosmetic_rarity (code, backend_value) VALUES ('epic', 'EFortRarity::Epic') ON CONFLICT DO NOTHING`);
  await pool.query(`INSERT INTO cosmetics.tb_cosmetic_series (code, name) VALUES ('LavaSeries', 'Lava') ON CONFLICT DO NOTHING`);
  await pool.query(`UPDATE cosmetics.tb_cosmetic SET fk_id_rarity = (SELECT id_rarity FROM cosmetics.tb_cosmetic_rarity WHERE code = 'epic' LIMIT 1),
    fk_id_series = (SELECT id_series FROM cosmetics.tb_cosmetic_series WHERE code = 'LavaSeries' LIMIT 1) WHERE id_cosmetic = ANY($1)`, [[await cosmetic(first), await cosmetic(second)]]);
  await pool.query('UPDATE gamification.tb_fortcards_card SET is_auto = TRUE WHERE id_card = $1', [second]);
  const listed = async (rarity) => (await call(200, 'GET', `/fortcards/cards?rarity=${rarity}&search=${tag}&pageSize=100`)).items.map((card) => card.id);
  const input = { source: 'itemshop', status: 'available', price: 800 };
  const changed = await call(200, 'PUT', `/fortcards/cards/${first}`, { ...input, rarity: 'Legendary' });
  assert.deepEqual([changed.rarityKey, changed.catalogRarity, changed.hasCustomRarity], ['Legendary', 'LavaSeries', true]);
  const site = await call(200, 'GET', `/fortcards-site/cards/${first}`);
  assert.deepEqual([site.rarity, site.seal], ['Legendary', 'LENDÁRIO'], 'a série do catálogo deixa de valer');
  assert.ok((await listed('Legendary')).includes(first));
  assert.ok(!(await listed('LavaSeries')).includes(first));
  assert.equal((await call(200, 'PUT', `/fortcards/cards/${first}`, input)).rarityKey, 'Legendary', 'um painel anterior não apaga a escolha');
  await call(400, 'PUT', `/fortcards/cards/${first}`, { ...input, rarity: 'Mythic' });

  const batch = (body, status = 200) => call(status, 'POST', '/fortcards/cards/rarity', body);
  assert.equal((await batch({ cardIds: [first, second], rarity: 'Rare' })).updated, 2);
  assert.equal((await batch({ cardIds: [first, second], rarity: 'Rare' })).updated, 0);
  assert.equal((await pool.query('SELECT is_auto FROM gamification.tb_fortcards_card WHERE id_card = $1', [second])).rows[0].is_auto, true, 'a liberação automática continua');
  await batch({ cardIds: [first], rarity: 'Outra' }, 400);
  await batch({ rarity: 'Rare' }, 400);
  assert.equal((await batch({ filter: { rarity: 'Rare', search: tag }, rarity: null })).updated, 2);
  assert.ok((await listed('LavaSeries')).includes(first));
  await pool.query('UPDATE cosmetics.tb_cosmetic SET fk_id_rarity = NULL, fk_id_series = NULL WHERE id_cosmetic = ANY($1)', [[await cosmetic(first), await cosmetic(second)]]);
  await pool.query('UPDATE gamification.tb_fortcards_card SET is_auto = FALSE WHERE id_card = $1', [second]);
});

test('the panel edits a rarity, and the bot, the site and the images follow', options, async () => {
  const { cardPayload, cardLine, findCards } = require('../dist/modules/fortcards/fortcards.cards.js');
  const find = async () => (await call(200, 'GET', '/fortcards/rarities')).find((rarity) => rarity.key === 'SlurpSeries');
  await call(200, 'POST', '/fortcards/cards/rarity', { cardIds: [cards[2]], rarity: 'SlurpSeries' });
  const original = await find();
  assert.ok(!original.isCustomized && original.cards >= 1 && original.customCards >= 1);
  assert.deepEqual(original.style, original.defaults);
  const card = (await findCards([cards[2]])).get(cards[2]);
  assert.ok(!('colors' in cardPayload(card, '')), 'sem mudança, as imagens prontas continuam valendo');

  const style = { ...original.style, name: ' Aquática ', seal: 'ÁGUA', icon: '🌊', glow: '#ABCDEF', frameUrl: '/uploads/rarities/frame/Rare.webp' };
  const put = (body, status = 200, key = 'SlurpSeries') => call(status, 'PUT', `/fortcards/rarities/${key}`, body);
  const saved = await put(style);
  assert.deepEqual([saved.isCustomized, saved.style.name, saved.style.glow, saved.defaults.name], [true, 'Aquática', '#abcdef', original.defaults.name]);
  const stored = (await pool.query(`SELECT base, frame_url FROM gamification.tb_fortcards_rarity WHERE rarity_key = 'SlurpSeries'`)).rows[0];
  assert.deepEqual(stored, { base: null, frame_url: style.frameUrl }, 'só guarda o que mudou');
  const payload = cardPayload(card, '');
  assert.deepEqual([payload.colors, payload.fields['card.seal'], payload.images['card.frame']], [{ [original.defaults.glow]: '#abcdef' }, 'ÁGUA', style.frameUrl]);
  assert.match(cardLine(card), /^🌊 /);
  assert.equal((await call(200, 'GET', `/fortcards-site/cards/${cards[2]}`)).seal, 'ÁGUA');
  const site = (await call(200, 'GET', '/fortcards-site/rarities')).find((rarity) => rarity.key === 'SlurpSeries');
  assert.deepEqual([site.name, site.glow], ['Aquática', '#abcdef']);
  assert.equal((await call(200, 'GET', '/fortcards/effects')).moments.find((moment) => moment.code === 'rarity:SlurpSeries').label, 'Aquática');

  await put({ ...style, name: '   ' }, 400);
  await put({ ...style, glow: 'azul' }, 400);
  await put(style, 400, 'Mythic');
  const back = await call(200, 'DELETE', '/fortcards/rarities/SlurpSeries');
  assert.ok(!back.isCustomized && back.customCards === original.customCards, 'os cards continuam na raridade');
  await call(200, 'POST', '/fortcards/cards/rarity', { cardIds: [cards[2]], rarity: null });
});

test('the panel manages the effects, and the site gets the one of the moment', options, async () => {
  const { fortcardsEffects } = require('../dist/modules/fortcards/fortcards.effects.js');
  const before = await call(200, 'GET', '/fortcards/effects');
  assert.ok(before.effects.filter((effect) => effect.isBuiltin).length >= 10);
  const input = { name: `Meu efeito ${tag}`, description: '', designs: ['rays'], colors: ['#00E1E6'], intensity: 50, durationMs: 2000, entrance: 'zoom', hasShake: false, hasFlash: false, isActive: true };
  await call(400, 'POST', '/fortcards/effects', { ...input, designs: ['outro'] });
  await call(400, 'POST', '/fortcards/effects', { ...input, name: '   ' });
  const effect = await call(201, 'POST', '/fortcards/effects', input);
  assert.deepEqual([effect.isBuiltin, effect.colors], [false, ['#00e1e6']]);
  const rule = (moment, effectId, status = 200) => call(status, 'PUT', '/fortcards/effect-rules', { rules: [{ moment, effectId }] });
  const picked = async () => (await fortcardsEffects.pick(['rarity:SlurpSeries', 'new'])).name;
  const usual = await picked();
  await rule('outro', effect.id, 400);
  await rule('new', 2147483647, 404);
  const { moments } = await rule('rarity:SlurpSeries', effect.id);
  assert.equal(moments.find((moment) => moment.code === 'rarity:SlurpSeries').effectId, effect.id);
  assert.equal(await picked(), input.name);
  await call(409, 'DELETE', `/fortcards/effects/${effect.id}`);
  await call(200, 'PUT', `/fortcards/effects/${effect.id}`, { ...input, isActive: false });
  assert.equal(await picked(), usual, 'desligado, vale a regra geral');
  await rule('rarity:SlurpSeries', null);
  await call(204, 'DELETE', `/fortcards/effects/${effect.id}`);
  await call(404, 'PUT', `/fortcards/effects/${effect.id}`, input);
  await call(409, 'DELETE', `/fortcards/effects/${before.effects[0].id}`);
});

test('the panel sets the pack animation, and only the coupon and the star bring it', options, async () => {
  const usual = await call(200, 'GET', '/fortcards/pack-animation');
  assert.equal(usual.isEnabled, true, 'a animação padrão já vem ligada');
  await call(400, 'PUT', '/fortcards/pack-animation', { ...usual, waitMs: 1 });
  await call(400, 'PUT', '/fortcards/pack-animation', { ...usual, couponDesign: 'outro' });
  const saved = await call(200, 'PUT', '/fortcards/pack-animation', { ...usual, couponDesign: 'prism', shake: 0 });
  assert.deepEqual(saved, { ...usual, couponDesign: 'prism', shake: 0 });
  const { fortcardsPacks } = require('../dist/modules/fortcards/fortcards.packs.js');
  const { enterMs, waitMs, sparks, riseMs, fallMs, packSize, packY, sinkY, cardRise, cardSpread, leaveMs } = usual;
  assert.deepEqual((await fortcardsPacks.opening('coupon', 1, { min: 1, max: 1 })).pack, {
    design: 'prism', enterMs, waitMs, shake: 0, sparks, riseMs, fallMs, packSize, packY, sinkY, cardRise, cardSpread, leaveMs });
  // Cada faixa de quantidade tem o seu envelope e o seu texto.
  const tiers = [{ from: 1, to: 1, isMax: false, design: 'coin', text: '' }, { from: 2, to: 3, isMax: false, design: 'orbit', text: 'Boa!' }, { from: 1, to: 10, isMax: true, design: 'waves', text: 'Máximo!' }];
  await call(400, 'PUT', '/fortcards/pack-animation', { ...usual, tiers: [tiers[1], { ...tiers[1], from: 3, to: 5 }] });
  await call(200, 'PUT', '/fortcards/pack-animation', { ...usual, couponDesign: 'prism', tiers });
  const designOf = async (total) => (await fortcardsPacks.opening('coupon', total, { min: 1, max: 6 })).pack.design;
  assert.deepEqual([await designOf(1), await designOf(2), await designOf(6)], ['prism', 'orbit', 'waves']);
  // Um painel anterior não manda os ajustes novos: eles ficam como estavam.
  await call(200, 'PUT', '/fortcards/pack-animation', { ...usual, layout: 'fan', bonusText: 'Oba!' });
  const { layout: _layout, bonusText: _text, maxBonusText: _max, riseMs: _rise, ...older } = usual;
  const kept = await call(200, 'PUT', '/fortcards/pack-animation', older);
  assert.deepEqual([kept.layout, kept.bonusText], ['fan', 'Oba!']);
  await call(200, 'PUT', '/fortcards/pack-animation', { ...usual, isEnabled: false });
  assert.equal((await fortcardsPacks.opening('star', 1, { min: 1, max: 1 })).pack, undefined);
  await call(200, 'PUT', '/fortcards/pack-animation', usual);
});

/** Uma volta do envio, só para as pessoas do teste: o resto do banco não conta. */
async function deliverNotices() {
  const sender = require('../dist/modules/fortcards/fortcards.notice-sender.js');
  // Um image-worker de mentira, para as imagens das trocas.
  const worker = setInterval(async () => {
    const { rows } = await pool.query(`UPDATE bot_engine.tb_render_preview SET status = 'done', image = '\\x0102'::bytea WHERE status <> 'done' RETURNING payload`);
    drawn.push(...rows.map(({ payload }) => payload));
  }, 50);
  try {
    await sender.announceNews();
    while (await sender.startDue());
    while (await sender.sendNext());
  } finally { clearInterval(worker); }
}
const inbox = async (user) => call(200, 'GET', '/fortcards-site/me/notices?pageSize=60', undefined, signSession(await idOf(user)));
const toldTo = (user) => told.filter((item) => item.userId === user.telegramUserId);

test('accepted offers and bonuses reach the person on the site and in the bot, once', options, async () => {
  await deliverNotices();
  told = [];
  const [ana, beto] = [await collector('Ana <Avisos>', [cards[0]]), await collector('Beto', [cards[1]])];
  for (const user of [ana, beto]) await send('tarefas', user);
  const [anaToken, betoToken] = [signSession(await idOf(ana)), signSession(await idOf(beto))];
  const { id } = await call(201, 'POST', '/fortcards-site/me/offers', { give: [cards[0]], take: [cards[1]] }, anaToken);
  await call(204, 'POST', `/fortcards-site/me/trades/${id}/accept`, undefined, betoToken);
  await deliverNotices();
  let mine = await inbox(ana);
  assert.deepEqual([mine.unread, mine.items[0].kind, mine.items[0].link, mine.items[0].isUnread], [1, 'trade', '/conta/album', true]);
  assert.match(mine.items[0].body, /Beto aceitou/);
  assert.equal((await inbox(beto)).total, 0, 'quem aceitou já viu');
  assert.deepEqual(toldTo(ana).map((item) => item.link), [{ text: '🌐 Abrir no site', url: 'https://fortcards.me/conta/album' }]);

  const anaId = await idOf(ana);
  const bonus = (body) => call(200, 'POST', `/fortcards/players/${anaId}/bonus`, body);
  await bonus({ coin: 'coupon', amount: 2, note: 'Evento <1>' });
  await bonus({ coin: 'coupon', amount: -1 });
  await call(400, 'POST', `/fortcards/players/${anaId}/bonus`, { coin: 'coupon', amount: 0 });
  await call(201, 'POST', '/fortcards/deliveries', { userId: anaId, cardId: cards[2] });
  await deliverNotices();
  mine = await inbox(ana);
  assert.deepEqual(mine.items.map((item) => item.title), ['Você recebeu um card!', 'Você recebeu um bônus!', 'Sua troca foi aceita!']);
  assert.match(mine.items[1].body, /\+2 Cupons de skin\nEvento <1>/);
  assert.equal(toldTo(ana).length, 3, 'a entrega já manda a mensagem na hora');
  assert.match(toldTo(ana).at(-1).text, /Evento &lt;1&gt;/);

  await call(204, 'POST', '/fortcards-site/me/notices/read', { ids: [mine.items[0].id] }, anaToken);
  assert.equal((await inbox(ana)).unread, 2);
  await call(204, 'POST', '/fortcards-site/me/notices/read', { ids: [mine.items[1].id] }, betoToken);
  assert.equal((await inbox(ana)).unread, 2, 'ninguém lê pelos outros');
  await call(204, 'POST', '/fortcards-site/me/notices/read', {}, anaToken);
  assert.equal((await inbox(ana)).unread, 0);
  await deliverNotices();
  assert.equal(toldTo(ana).length, 3);
});

test('new quests are grouped in one notice, a new album has its own, and the panel chooses where they go', options, async () => {
  const eva = await collector('Eva');
  const quest = (title, isActive = true) => call(201, 'POST', '/fortcards/quests', { kind: 'cards', title, target: 9999, rewardCoin: 'vbuck', rewardAmount: 500, isActive });
  const created = [await quest(`Um ${tag}`), await quest(`Dois ${tag}`), await quest(`Escondida ${tag}`, false)];
  const about = async () => (await inbox(eva)).items.filter((item) => item.kind === 'quest');
  await deliverNotices();
  assert.equal((await about()).length, 0, 'espera quem ainda está cadastrando');
  await pool.query(`UPDATE gamification.tb_fortcards_quest SET created_at = NOW() - INTERVAL '10 minutes' WHERE id_quest = ANY($1::int[])`, [created.map((item) => item.id)]);
  await deliverNotices();
  await deliverNotices();
  const [notice, ...others] = await about();
  assert.equal(others.length, 0);
  assert.equal(notice.title, '2 novas missões disponíveis');
  assert.match(notice.body, new RegExp(`Um ${tag}: \\+500 V-Bucks\\n.*Dois ${tag}`));

  const settings = await call(200, 'GET', '/fortcards/notice-settings');
  assert.deepEqual(settings.rules.map((rule) => rule.kind).sort(), ['bonus', 'quest', 'story', 'trade', 'wish']);
  assert.ok(settings.all.people >= settings.all.bot && settings.all.bot > 0 && settings.club.people <= settings.all.people);
  await call(200, 'PUT', '/fortcards/notice-settings', { rules: [{ kind: 'quest', toSite: false, toBot: false }] });
  await call(200, 'PUT', `/fortcards/quests/${created[2].id}`, { kind: 'cards', title: `Escondida ${tag}`, target: 9999, rewardCoin: 'vbuck', rewardAmount: 500, isActive: true });
  await deliverNotices();
  const after = await call(200, 'PUT', '/fortcards/notice-settings', { rules: [{ kind: 'quest', toSite: true, toBot: true }] });
  assert.equal(after.rules.find((rule) => rule.kind === 'quest').toBot, true);
  await deliverNotices();
  assert.equal((await about()).length, 1, 'o que saiu com o aviso desligado não volta depois');
  for (const { id } of created) await call(204, 'DELETE', `/fortcards/quests/${id}`);

  const { rows: [story] } = await pool.query(`INSERT INTO gamification.tb_fortcards_story (code, title, description, chapter_label, is_published) VALUES ($1, 'Teste', 'Uma história', 'Teste', FALSE) RETURNING id_story AS id`, [tag]);
  try {
    await pool.query(`INSERT INTO gamification.tb_fortcards_story_page (fk_id_story, is_cover, position, published_version) VALUES ($1, TRUE, 0, 1)`, [story.id]);
    const albums = async () => (await inbox(eva)).items.filter((item) => item.link === `/album/${tag}`);
    await pool.query('UPDATE gamification.tb_fortcards_story SET is_published = TRUE WHERE id_story = $1', [story.id]);
    await deliverNotices();
    assert.equal((await albums()).length, 0, 'sem a capa desenhada o álbum ainda não abre');
    await pool.query(`UPDATE gamification.tb_fortcards_story_page SET live = '{"imageUrl":"/x.webp","slots":[],"content":{}}' WHERE fk_id_story = $1`, [story.id]);
    await deliverNotices();
    await deliverNotices();
    assert.deepEqual((await albums()).map((item) => item.title), ['Novo álbum: Teste']);
  } finally {
    await pool.query('DELETE FROM gamification.tb_fortcards_story WHERE id_story = $1', [story.id]);
  }
});

test('the panel writes, schedules and removes notices, and the bot respects refusals and pauses', options, async () => {
  await deliverNotices();
  const { sendNext, startDue } = require('../dist/modules/fortcards/fortcards.notice-sender.js');
  const [fia, gui] = [await collector('Fia'), await collector('Gui')];
  const [fiaId, guiId] = [await idOf(fia), await idOf(gui)];
  const input = { title: 'Aviso', body: 'Linha 1\nLinha 2', audience: 'user', userId: fiaId, toSite: true, toBot: true };
  const create = (status, changes = {}) => call(status, 'POST', '/fortcards/notices', { ...input, ...changes });
  const find = async (id) => (await call(200, 'GET', '/fortcards/notices?kind=manual&pageSize=60')).items.find((item) => item.id === id);

  for (const link of ['javascript:alert(1)', '//mal.com', '/\\mal.com', 'http://x.com', 'loja']) await create(400, { link });
  await create(400, { toSite: false, toBot: false });
  await create(400, { title: '   ' });
  await create(400, { userId: null });
  await create(400, { sendAt: new Date(Date.now() - 60_000).toISOString() });
  await create(404, { userId: crypto.randomUUID() });
  await call(403, 'POST', '/fortcards/notices', input, signSession(fiaId));

  // Pausa pedida pelo Telegram: volta depois, sem gastar tentativa. Gateway fora do ar: gasta.
  told = [];
  const { id } = await create(201, { link: 'https://example.com/a' });
  await startDue();
  const row = async () => (await pool.query('SELECT bot_status, attempts, next_at > NOW() AS waiting FROM gamification.tb_fortcards_notice_target WHERE fk_id_notice = $1', [id])).rows[0];
  const retry = () => pool.query('UPDATE gamification.tb_fortcards_notice_target SET next_at = NOW() WHERE fk_id_notice = $1', [id]);
  delivery = { sent: false, retryAfter: 9, error: 'Too Many Requests' };
  assert.equal(await sendNext(), false);
  assert.deepEqual(await row(), { bot_status: 'pending', attempts: 0, waiting: true });
  delivery = null;
  await retry();
  assert.equal(await sendNext(), false);
  assert.deepEqual(await row(), { bot_status: 'pending', attempts: 1, waiting: true });
  delivery = { sent: true };
  await retry();
  assert.equal(await sendNext(), true);
  const done = await find(id);
  assert.deepEqual([done.status, done.people, done.botSent, done.read, done.personName], ['sent', 1, 1, 0, 'Fia']);
  delivery = { sent: false, permanent: true, error: 'Forbidden: bot was blocked by the user' };
  const blocked = await create(201);
  await deliverNotices();
  assert.deepEqual([(await find(blocked.id)).botFailed, (await find(blocked.id)).botPending], [1, 0]);
  delivery = { sent: true };

  // Quem desliga os avisos do bot continua recebendo no site.
  const guiToken = signSession(guiId);
  assert.equal((await call(200, 'GET', '/fortcards-site/me', undefined, guiToken)).botNotices, true);
  assert.equal((await call(200, 'PATCH', '/fortcards-site/me', { botNotices: false }, guiToken)).botNotices, false);
  await create(409, { userId: guiId, toSite: false });
  told = [];
  const everyone = await create(201, { audience: 'all', userId: null, title: `Todos ${tag}` });
  await deliverNotices();
  assert.deepEqual([toldTo(gui).length, toldTo(fia).length], [0, 1]);
  assert.equal((await inbox(gui)).items[0].title, `Todos ${tag}`);
  const club = await create(201, { audience: 'club', userId: null, title: `Clube ${tag}` });
  await deliverNotices();
  assert.ok(!(await inbox(gui)).items.some((item) => item.title === `Clube ${tag}`));
  await call(204, 'DELETE', `/fortcards/notices/${club.id}`);

  const later = await create(201, { audience: 'all', userId: null, title: `Depois ${tag}`, sendAt: new Date(Date.now() + 3_600_000).toISOString() });
  assert.equal(later.status, 'scheduled');
  await deliverNotices();
  assert.ok(!(await inbox(gui)).items.some((item) => item.title === `Depois ${tag}`));
  await call(204, 'DELETE', `/fortcards/notices/${later.id}`);
  await call(204, 'DELETE', `/fortcards/notices/${everyone.id}`);
  assert.ok(!(await inbox(gui)).items.some((item) => item.title === `Todos ${tag}`), 'excluir tira do site');
  await call(404, 'DELETE', `/fortcards/notices/${everyone.id}`);
});

test('the album shows the unlocked styles and what can evolve, and the card page shows the way', options, async () => {
  const [cardId, plain] = [cards[0], cards[1]];
  await withStyles(cardId);
  const lia = await collector('Lia', [cardId, plain]);
  const token = signSession(await idOf(lia));
  const site = (status, method, path, body) => call(status, method, `/fortcards-site${path}`, body, token);
  const item = async (id) => (await site(200, 'GET', `/me/album?search=%23${id}`)).items[0];
  assert.deepEqual([(await item(plain)).canEvolve, (await item(cardId)).canEvolve, (await item(cardId)).stages], [false, false, undefined]);
  await copies(lia, cardId, 8);
  assert.equal((await item(cardId)).canEvolve, true);
  await site(201, 'POST', `/me/evolutions/${cardId}`, {});
  assert.deepEqual((await item(cardId)).stages.map((stage) => stage.stage), [1, 2]);
  assert.equal((await item(cardId)).style.stage, 2);

  assert.deepEqual((await site(200, 'GET', `/cards/${cardId}`)).styles.map((style) => style.name), ['Original', 'Estilo 2', 'Estilo 3']);
  assert.deepEqual((await site(200, 'GET', `/cards/${plain}`)).styles, []);
  const mine = await site(200, 'GET', `/me/cards/${cardId}`);
  assert.deepEqual([mine.amount, mine.evolution.nextStage], [4, 2]);
  assert.deepEqual(await site(200, 'GET', `/me/cards/${cards[3]}`), { amount: null, isForTrade: false, forTradeAmount: 0, isFavorite: false, isWished: false, origins: [] });

  const { handle } = await site(200, 'PATCH', '/me', { isPublic: true });
  const [seen] = (await call(200, 'GET', `/fortcards-site/collectors/${handle}?search=%23${cardId}`)).album.items;
  assert.deepEqual([seen.stages.length, 'canEvolve' in seen], [2, false]);

  await pool.query(`INSERT INTO gamification.tb_fortcards_shop (fk_id_cosmetic, price, section, position, in_at) SELECT fk_id_cosmetic, 800, 'Teste', 0, NOW() - INTERVAL '1 hour'
    FROM gamification.tb_fortcards_card WHERE id_card = ANY($1::int[]) ON CONFLICT DO NOTHING`, [[cardId, cards[3]]]);
  assert.deepEqual((await site(200, 'GET', '/me/shop')).filter((owned) => cards.includes(owned.id)), [{ id: cardId, amount: 4 }]);
});

test('the chances of the rarities decide what comes out, and a pack is never left without cards', options, async () => {
  const site = (path, token) => call(200, 'GET', `/fortcards-site${path}`, undefined, token);
  const before = await call(200, 'GET', '/fortcards/draw-chances');
  assert.equal(before.mode, 'equal');
  assert.deepEqual(before.packs.map((pack) => pack.source), ['itemshop', 'battlepass']);
  await call(200, 'POST', '/fortcards/cards/rarity', { cardIds: [cards[0]], rarity: 'Legendary' });
  assert.match((await call(400, 'PUT', '/fortcards/draw-chances', { mode: 'rarity', chances: [{ rarity: 'SlurpSeries', chance: 100 }] })).message, /Nenhum card sairia/);
  await call(400, 'PUT', '/fortcards/draw-chances', { mode: 'rarity', chances: [{ rarity: 'Rare', chance: 1 }, { rarity: 'Rare', chance: 2 }] });
  // O Passe precisa de uma raridade com chance: `rarities` diz qual ele tem.
  const pass = before.packs[1].rarities.map(({ rarity }) => ({ rarity, chance: 0.01 })).filter(({ rarity }) => rarity !== 'Legendary');
  const pool1 = await pool.query(`UPDATE gamification.tb_fortcards_card SET status = 'pending' WHERE source = 'itemshop' AND rarity_key IS DISTINCT FROM 'Legendary' AND status = 'available' RETURNING id_card`);
  try {
    const saved = await call(200, 'PUT', '/fortcards/draw-chances', { mode: 'rarity', chances: [{ rarity: 'Legendary', chance: 100 }, ...pass] });
    assert.deepEqual(saved.packs[0].rarities, [{ rarity: 'Legendary', cards: 1, chance: 100 }]);
    assert.deepEqual(await site('/draw-chances', ''), { mode: 'rarity', packs: saved.packs });
    const lia = await collector('Lia');
    const session = signSession(await idOf(lia));
    const pack = await call(201, 'POST', '/fortcards-site/me/packs', { coin: 'coupon' }, session);
    assert.equal(pack.card.id, cards[0]);
    const me = await site('/me', session);
    assert.deepEqual([me.packsToday, me.hasTodayStar], [1, false]);
    for (let index = 0; index < 3; index += 1) await call(201, 'POST', '/fortcards-site/me/packs', { coin: 'coupon' }, session);
    assert.deepEqual((({ packsToday, hasTodayStar }) => [packsToday, hasTodayStar])(await site('/me', session)), [4, true]);
  } finally {
    await call(200, 'PUT', '/fortcards/draw-chances', { mode: 'equal', chances: before.chances });
    await pool.query(`UPDATE gamification.tb_fortcards_card SET status = 'available' WHERE id_card = ANY($1::int[])`, [pool1.rows.map((row) => row.id_card)]);
    await call(200, 'POST', '/fortcards/cards/rarity', { cardIds: [cards[0]], rarity: null });
  }
});

test('the totals of the home page start hidden and saving the other settings keeps the choice', options, async () => {
  const shown = async () => (await call(200, 'GET', '/fortcards-site/settings')).homeStatsEnabled;
  assert.equal(await shown(), false);
  const { crewPerMonth: _old, homeStatsEnabled: _stats, ...settings } = await call(200, 'GET', '/fortcards/settings');
  await call(200, 'PUT', '/fortcards/settings', { ...settings, homeStatsEnabled: true });
  await call(200, 'PUT', '/fortcards/settings', settings);
  assert.equal(await shown(), true);
  await call(200, 'PUT', '/fortcards/settings', { ...settings, homeStatsEnabled: false });
});

const newQuest = (input) => call(201, 'POST', '/fortcards/quests', { rewardCoin: 'vbuck', rewardAmount: 100, target: 1, ...input, title: `${input.title} ${tag}` });
const paid = async (user, quest) => (await player(user)).statement.filter((entry) => entry.origin === 'quest' && entry.note === quest.title).length;
const statusOf = async (user, quest) => (await call(200, 'POST', '/fortcards-site/me/quests/review', undefined, signSession(await idOf(user)))).quests.find((item) => item.id === quest.id);

test('a quest that repeats is paid once in each period, and shows how much is missing', options, async () => {
  const rita = await collector('Rita');
  await call(400, 'POST', '/fortcards/quests', { kind: 'cards', title: 'x', rewardCoin: 'vbuck', rewardAmount: 1, repeatUnit: 'day' });
  const quest = await newQuest({ kind: 'pack', title: 'Dois pacotinhos', target: 2, repeatUnit: 'day' });
  await send('card', rita);
  const half = await statusOf(rita, quest);
  assert.deepEqual([half.isDone, half.progress, half.target, half.repeatUnit], [false, 1, 2, 'day']);
  assert.match((await send('tarefas', rita)).text, /1\/2 · todo dia/);
  await send('card', rita);
  await send('card', rita);
  assert.equal(await paid(rita, quest), 1);
  const done = await statusOf(rita, quest);
  assert.deepEqual([done.isDone, new Date(done.renewsAt) > new Date()], [true, true]);
  // No dia seguinte ela volta do zero: os pacotinhos de ontem não contam.
  const id = await idOf(rita);
  await pool.query(`UPDATE gamification.tb_fortcards_statement SET created_at = created_at - INTERVAL '1 day', reference = REPLACE(reference, '@', '@antes-') WHERE fk_id_user = $1`, [id]);
  await pool.query(`UPDATE gamification.tb_fortcards_quest_done SET period_at = period_at - INTERVAL '1 day', created_at = created_at - INTERVAL '1 day' WHERE fk_id_user = $1`, [id]);
  assert.equal((await statusOf(rita, quest)).progress, 0);
  await pool.query('UPDATE gamification.tb_fortcards_player SET coupons = 2 WHERE fk_id_user = $1', [id]);
  await send('card', rita);
  await send('card', rita);
  assert.equal(await paid(rita, quest), 2);
  assert.deepEqual((({ completedBy, completions }) => [completedBy, completions])((await call(200, 'GET', '/fortcards/quests')).find((item) => item.id === quest.id)), [1, 2]);
  // Um painel anterior não conhece a repetição e não a apaga.
  const kept = await call(200, 'PUT', `/fortcards/quests/${quest.id}`, { kind: 'pack', title: quest.title, target: 2, rewardCoin: 'vbuck', rewardAmount: 100, isActive: false });
  assert.equal(kept.repeatUnit, 'day');
});

test('the first people to finish a quest get another reward, each one only once', options, async () => {
  await call(400, 'POST', '/fortcards/quests', { kind: 'pack', title: 'x', rewardCoin: 'vbuck', rewardAmount: 0 });
  await call(400, 'POST', '/fortcards/quests', { kind: 'pack', title: 'x', rewardCoin: 'vbuck', rewardAmount: 0, firstCount: 1, firstCoin: 'star', firstAmount: 5, repeatUnit: 'day' });
  const quest = await newQuest({ kind: 'pack', title: 'Chegar antes', firstCount: 1, firstCoin: 'star', firstAmount: 5 });
  const only = await newQuest({ kind: 'pack', title: 'Só o primeiro', rewardAmount: 0, firstCount: 1, firstCoin: 'coupon', firstAmount: 9 });
  const people = [];
  for (const name of ['Ivo', 'Jade', 'Kika']) people.push(await collector(name));
  const open = await statusOf(people[2], quest);
  assert.deepEqual([open.firstReward, open.isFirst, open.rewardAmount], [{ coin: 'star', amount: 5, total: 1, left: 1 }, false, 100]);
  assert.match((await send('tarefas', people[2])).text, /Chegar antes.*🏆 .*5 .* para a primeira pessoa, e .*100 .* para as demais/);
  // Ao mesmo tempo: só uma leva.
  await Promise.all(people.slice(0, 2).map((person) => send('card', person)));
  const got = async (person, item) => (await player(person)).statement.filter((entry) => entry.origin === 'quest' && entry.note === item.title).map(({ coin, amount }) => [coin, amount]);
  const both = await Promise.all(people.slice(0, 2).map((person) => got(person, quest)));
  assert.deepEqual(both.flat().sort(), [['star', 5], ['vbuck', 100]]);
  assert.deepEqual((await Promise.all(people.slice(0, 2).map((person) => got(person, only)))).flat(), [['coupon', 9]]);
  const winner = people[both.findIndex(([entry]) => entry[0] === 'star')];
  const done = await statusOf(winner, quest);
  assert.deepEqual([done.isDone, done.isFirst, done.rewardCoin, done.rewardAmount, done.firstReward.left], [true, true, 'star', 5, 0]);
  // Os que vêm depois ficam com a comum, e a que só tinha o prêmio sai do ar.
  await send('card', people[2]);
  assert.deepEqual([await got(people[2], quest), await got(people[2], only), await statusOf(people[2], only)], [[['vbuck', 100]], [], undefined]);
  const saved = (await call(200, 'GET', '/fortcards/quests')).find(({ id }) => id === quest.id);
  assert.deepEqual([saved.firstGiven, saved.firstPeople.map(({ id }) => id), saved.completedBy], [1, [await idOf(winner)], 3]);
  // Um painel anterior não conhece o prêmio e não o apaga.
  const kept = await call(200, 'PUT', `/fortcards/quests/${quest.id}`, { kind: 'pack', title: quest.title, rewardCoin: 'vbuck', rewardAmount: 100, isActive: false });
  assert.deepEqual([kept.firstCount, kept.firstCoin, kept.firstAmount], [1, 'star', 5]);
  await pool.query('UPDATE gamification.tb_fortcards_quest SET is_active = FALSE WHERE id_quest = ANY($1)', [[quest.id, only.id]]);
});

test('a scheduled quest starts and ends on its own, and what was done before does not count', options, async () => {
  const beto = await collector('Beto');
  const inHours = (hours) => new Date(Date.now() + hours * 3600_000).toISOString();
  await call(400, 'POST', '/fortcards/quests', { kind: 'pack', title: 'x', rewardCoin: 'vbuck', rewardAmount: 1, startsAt: inHours(3), endsAt: inHours(2) });
  const quest = await newQuest({ kind: 'pack', title: 'Agendada', startsAt: inHours(1), endsAt: inHours(5) });
  await send('card', beto);
  assert.equal(await statusOf(beto, quest), undefined, 'ainda não aparece');
  const { upcoming } = await call(200, 'POST', '/fortcards-site/me/quests/review', undefined, signSession(await idOf(beto)));
  assert.ok(upcoming.some((item) => item.id === quest.id && item.startsAt), 'o site a mostra em "Em breve"');
  await pool.query('UPDATE gamification.tb_fortcards_quest SET starts_at = NOW() WHERE id_quest = $1', [quest.id]);
  assert.deepEqual((({ isDone, progress }) => [isDone, progress])(await statusOf(beto, quest)), [false, 0]);
  await send('card', beto);
  assert.equal(await paid(beto, quest), 1);
  await pool.query('UPDATE gamification.tb_fortcards_quest SET ends_at = NOW() WHERE id_quest = $1', [quest.id]);
  assert.equal(await statusOf(beto, quest), undefined);
});

test('each thing the bot does can be a quest', options, async () => {
  const [ana, leo] = [await collector('Ana', [cards[0], cards[2]]), await collector('Léo', [cards[1]])];
  const kinds = ['receive', 'shop', 'evolve', 'trade', 'offer', 'wanted', 'mark', 'favorite', 'like', 'liked', 'crew', 'star'];
  const quests = Object.fromEntries(await Promise.all(kinds.map(async (kind) => [kind, await newQuest({ kind, title: `Tipo ${kind}` })])));
  const token = signSession(await idOf(ana));
  const me = (status, method, path, body) => call(status, method, `/fortcards-site/me${path}`, body, token);
  const done = async (user) => { const ids = []; for (const kind of kinds) if (await paid(user, quests[kind])) ids.push(kind); return ids; };
  assert.deepEqual(await done(ana), []);
  await me(200, 'PUT', `/cards/${cards[0]}/favorite`, { isFavorite: true });
  await send('paratroca', ana, { arguments: String(cards[2]) });
  assert.deepEqual(await done(ana), ['mark', 'favorite']);
  await pool.query(`INSERT INTO bot_engine.tb_bot_channel (fk_id_bot, purpose, chat_id) VALUES ('fortcards', 'trocas', -100123) ON CONFLICT DO NOTHING`);
  const offer = await propose(ana, { arguments: `${cards[0]} > ${cards[1]}` });
  assert.ok(!(await done(ana)).includes('offer'), 'o rascunho não conta');
  await press(button(offer, 'fc_pub_'), ana);
  await press(button(offer, 'fc_ok_') ?? button(offer, 'fc_pub_').replace('pub', 'ok'), leo);
  assert.deepEqual([(await done(ana)).filter((kind) => ['offer', 'trade', 'receive'].includes(kind)), (await done(leo)).filter((kind) => ['offer', 'trade', 'receive'].includes(kind))], [['receive', 'trade', 'offer'], ['receive', 'trade']]);
  await pool.query(`DELETE FROM bot_engine.tb_bot_channel WHERE fk_id_bot = 'fortcards'`);
  const notices = (await me(200, 'GET', '/notices')).items ?? [];
  assert.ok(Array.isArray(notices));
  for (const quest of Object.values(quests)) await call(200, 'PUT', `/fortcards/quests/${quest.id}`, { kind: quest.kind, title: quest.title, rewardCoin: 'vbuck', rewardAmount: 100, isActive: false });
});

test('albums of public profiles can be liked once, by somebody else', options, async () => {
  const [fan, idol] = [await collector('Fã'), await collector('Ídolo', [cards[0]])];
  const [fanToken, idolToken] = [signSession(await idOf(fan)), signSession(await idOf(idol))];
  const { handle } = await call(200, 'GET', '/fortcards-site/me', undefined, idolToken);
  const like = (status, isLiked, token = fanToken) => call(status, 'PUT', `/fortcards-site/me/likes/${handle}`, { isLiked }, token);
  await like(404, true);
  assert.match((await send('album', idol)).text, /fortcards\.me\/conta\/album/);
  await call(200, 'PATCH', '/fortcards-site/me', { isPublic: true }, idolToken);
  assert.match((await send('album', idol)).text, new RegExp(`fortcards\\.me/colecionador/${handle}`));
  const [given, received] = [await newQuest({ kind: 'like', title: 'Curtir' }), await newQuest({ kind: 'liked', title: 'Ser curtido' })];
  await like(409, true, idolToken);
  assert.deepEqual(await like(200, true), { isMine: false, isLiked: true, likes: 1 });
  assert.equal((await like(200, true)).likes, 1);
  assert.deepEqual([await paid(fan, given), await paid(idol, received)], [1, 1]);
  assert.equal((await call(200, 'GET', `/fortcards-site/collectors/${handle}`)).likes, 1);
  assert.equal((await call(200, 'GET', '/fortcards-site/me', undefined, idolToken)).likes, 1);

  // A lista de colecionadores: só álbuns públicos, com cards e de quem está no ranking.
  await call(200, 'PATCH', '/fortcards-site/me', { isPublic: true, name: 'Fã sem cards' }, fanToken);
  const list = (query, token) => call(200, 'GET', `/fortcards-site/${token ? 'me/' : ''}collectors?${query}`, undefined, token);
  const visitor = await list(`search=${handle}`);
  assert.deepEqual([visitor.total, visitor.items[0].person.handle, visitor.items[0].cards, visitor.items[0].likes, 'isLiked' in visitor.items[0]], [1, handle, 1, 1, false]);
  assert.deepEqual((await list(`search=${handle}`, fanToken)).items.map(({ isMine, isLiked }) => [isMine, isLiked]), [[false, true]]);
  assert.deepEqual((await list(`search=${handle}`, idolToken)).items.map(({ isMine, isLiked }) => [isMine, isLiked]), [[true, false]]);
  assert.equal((await list(`search=${handle}&notLiked=true`, fanToken)).total, 0, 'já curtiu');
  assert.equal((await list(`search=${handle}&notLiked=true`, idolToken)).total, 0, 'o próprio');
  assert.ok(!(await list('pageSize=60&order=newest')).items.some((item) => item.person.name === 'Fã sem cards'));
  for (const order of ['likes', 'cards', 'name']) assert.ok((await list(`order=${order}`)).total >= 1);
  await call(200, 'PATCH', '/fortcards-site/me', { rankingEnabled: false }, idolToken);
  assert.equal((await list(`search=${handle}`)).total, 0, 'fora do ranking');
  await call(200, 'GET', `/fortcards-site/collectors/${handle}`);
  await call(200, 'PATCH', '/fortcards-site/me', { rankingEnabled: true }, idolToken);
  await call(200, 'PATCH', '/fortcards-site/me', { isPublic: false }, idolToken);
  assert.equal((await list(`search=${handle}`)).total, 0, 'privado');
  await call(200, 'PATCH', '/fortcards-site/me', { isPublic: true }, idolToken);
  assert.equal((await call(200, 'GET', `/elementario/collectors/${handle}`)).fortcards, 1);
  assert.equal((await call(200, 'GET', `/fortcards-site/collectors/${handle}`)).elementals, 0);
  assert.deepEqual(await like(200, false), { isMine: false, isLiked: false, likes: 0 });
  for (const { id, kind, title } of [given, received]) await call(200, 'PUT', `/fortcards/quests/${id}`, { kind, title, rewardCoin: 'vbuck', rewardAmount: 100, isActive: false });
});

test('the plan decides how many cards come in a pack, and leaving a chat takes all of them', options, async () => {
  const before = await call(200, 'GET', '/fortcards/pack-cards');
  const input = (groups) => ({ groups: groups.map(({ name: _name, ...group }) => group) });
  const member = await collector('Assinante');
  await subscribe(member);
  try {
    const three = { min: 3, max: 3 };
    await call(400, 'PUT', '/fortcards/pack-cards', { groups: [{ planId: null, coupon: { min: 3, max: 2 }, star: three }] });
    await call(200, 'PUT', '/fortcards/pack-cards', input(before.groups.map((group) => group.planId === null ? group : { ...group, coupon: three })));
    const outsider = await collector('Sem plano');
    const total = async (user) => (await player(user)).totalCards;
    await send('card', outsider);
    assert.equal(await total(outsider), 1);
    const reply = await raw('/commands/card', member);
    const { rows: [job] } = await pool.query('SELECT caption FROM gamification.tb_fortme_async_job WHERE id_job = $1', [reply.jobId ?? null]);
    assert.match(job?.caption ?? reply.response.caption ?? reply.response.text, /veio com <b>3<\/b> cards/);
    const received = await call(201, 'POST', '/fortcards-site/me/packs', { coin: 'coupon' }, signSession(await idOf(member)));
    assert.equal(received.extras.length, 2);
    assert.deepEqual([received.layout, received.bonus], ['side', { text: 'Bônus de cards!', isMax: false }]);
    assert.deepEqual([await total(member), (await player(member)).coupons], [6, 2]);
    assert.equal((await call(200, 'GET', '/fortcards-site/me', undefined, signSession(await idOf(member)))).packsToday, 2);

    // O pacotinho pago com a recompensa de um canal sai inteiro quando a pessoa deixa o canal, e volta inteiro.
    const it = await joinedPlayer('Três cards', 1);
    await subscribe(it.user);
    await pool.query('UPDATE gamification.tb_fortcards_player SET vbucks = 0, coupons = 1 WHERE fk_id_user = $1', [it.id]);
    await pool.query(`UPDATE gamification.tb_fortcards_statement SET coin = 'coupon' WHERE fk_id_user = $1 AND origin = 'quest' AND reference = $2`, [it.id, String(it.quest.id)]);
    await call(201, 'POST', '/fortcards-site/me/packs', { coin: 'coupon' }, signSession(it.id));
    [joined, left] = [[], [it.chat]];
    await send('tarefas', it.user);
    assert.equal(await total(it.user), 0);
    const locked = await call(200, 'GET', '/fortcards-site/me/locked-cards', undefined, signSession(it.id));
    assert.equal(locked.reduce((sum, item) => sum + item.amount, 0), 3);
    [joined, left] = [[it.chat], []];
    await send('tarefas', it.user);
    assert.equal(await total(it.user), 3);
    await closeQuest(it);
  } finally {
    await call(200, 'PUT', '/fortcards/pack-cards', input(before.groups));
  }
});

test('/loja lists the outfits of today and buys one after asking', options, async () => {
  const user = await collector('Cliente');
  await pool.query('DELETE FROM gamification.tb_fortcards_shop');
  assert.match((await send('loja', user)).text, /ainda não chegou/);
  await pool.query(`INSERT INTO gamification.tb_fortcards_shop (fk_id_cosmetic, price, section, position, in_at)
    SELECT fk_id_cosmetic, 700, 'Destaques', id_card, NOW() - INTERVAL '1 hour' FROM gamification.tb_fortcards_card WHERE id_card = ANY($1::int[])`, [cards.slice(0, 2)]);
  await pool.query('UPDATE gamification.tb_fortcards_player SET vbucks = 1000 WHERE fk_id_user = $1', [await idOf(user)]);
  const list = await send('loja', user);
  assert.match(list.text, new RegExp(`<code>${cards[0]}</code>.*700`));
  const ask = await press(button(list, `fc_lc_${cards[0]}_`), user);
  assert.match(ask.text, /Comprar este card/);
  const bought = await press(button(ask, 'fc_lb_'), user);
  assert.match(bought.text, /o card é seu/);
  assert.deepEqual([(await player(user)).vbucks, await albumOf(user)], [300, { [cards[0]]: 1 }]);
  const poor = await send('loja', user, { arguments: String(cards[1]) });
  assert.match(poor.text, /Faltam 400 V-Bucks/);
  assert.equal(button(poor, 'fc_lb_'), undefined);
  assert.match((await send('loja', user, { arguments: String(cards[2]) })).text, /não está na loja de hoje/);
  await pool.query('DELETE FROM gamification.tb_fortcards_shop');
});

test('a change made by mistake is undone, without touching what was changed later', options, async () => {
  const { fortcardsCatalog } = require('../dist/modules/fortcards/fortcards.catalog.js');
  const states = async () => (await pool.query(
    `SELECT id_card AS id, fk_id_cosmetic AS cosmetic, source, status, price, is_auto, needs_review, updated_at::text FROM gamification.tb_fortcards_card WHERE id_card = ANY($1::int[]) ORDER BY 1`, [cards])).rows;
  await pool.query(`UPDATE gamification.tb_fortcards_card SET is_auto = TRUE, needs_review = TRUE WHERE id_card = $1`, [cards[1]]);
  const before = await states();
  const wrong = await call(200, 'POST', '/fortcards/cards/status', { filter: { search: tag }, source: 'intel' });
  assert.ok(wrong.updated >= 5 && wrong.changeId);
  const entry = (await call(200, 'GET', '/fortcards/changes'))[0];
  assert.deepEqual([entry.id, entry.action, entry.undoneAt], [wrong.changeId, 'source', null]);
  assert.match(entry.summary, /Origem para “Intel”: busca/);
  // Alguém corrige um card depois: desfazer não apaga esse trabalho.
  await call(200, 'POST', '/fortcards/cards/status', { cardIds: [cards[0]], source: 'startpack' });
  // E muda a situação de outro: a origem volta, mas ele não volta a seguir o catálogo.
  await call(200, 'POST', '/fortcards/cards/status', { cardIds: [cards[1]], status: 'hidden' });
  const undone = await call(200, 'POST', `/fortcards/changes/${wrong.changeId}/undo`);
  assert.deepEqual([undone.updated, undone.skipped], [wrong.updated - 1, 1]);
  const after = await states();
  const first = after.find((card) => card.id === cards[0]);
  assert.equal(first.source, 'startpack');
  const second = after.find((card) => card.id === cards[1]);
  assert.deepEqual([second.source, second.status, second.is_auto], ['itemshop', 'hidden', false]);
  const rest = (list) => list.filter((card) => !cards.slice(0, 2).includes(card.id));
  assert.deepEqual(rest(after), rest(before));
  await call(409, 'POST', `/fortcards/changes/${wrong.changeId}/undo`);
  await call(404, 'POST', '/fortcards/changes/2147483647/undo');
  // Desfazer o desfazer refaz.
  await call(200, 'POST', `/fortcards/changes/${undone.changeId}/undo`);
  assert.equal((await states()).find((card) => card.id === cards[2]).source, 'intel');
  await pool.query(`UPDATE gamification.tb_fortcards_card k SET source = b.source, status = b.status, is_auto = b.is_auto, needs_review = b.needs_review
    FROM jsonb_to_recordset($1::jsonb) AS b(id int, source text, status text, is_auto boolean, needs_review boolean) WHERE k.id_card = b.id`, [JSON.stringify(before)]);
  assert.ok(fortcardsCatalog);
});

test('groups, audiences, rarities and the chapter kept alone are undone too', options, async () => {
  const group = await call(201, 'POST', '/fortcards/groups', { name: `Desfazer ${tag}`, kind: 'custom' });
  const audience = await call(201, 'POST', '/fortcards/audiences', { name: `Desfazer ${tag}` });
  const state = async () => { const { audienceIds, groupIds, rarityKey, hasCustomRarity } = (await call(200, 'GET', `/fortcards/cards?search=${cards[2]}`)).items.find((card) => card.id === cards[2]); return { audienceIds, groupIds, rarityKey, hasCustomRarity }; };
  const before = await state();
  const scope = { cardIds: [cards[2], cards[3]] };
  const changes = [
    await call(200, 'POST', `/fortcards/groups/${group.id}/cards`, { ...scope, isMember: true }),
    await call(200, 'POST', '/fortcards/cards/audience', { ...scope, audienceIds: [audience.id] }),
    await call(200, 'POST', '/fortcards/cards/rarity', { ...scope, rarity: 'Legendary' })];
  assert.deepEqual(await state(), { audienceIds: [audience.id], groupIds: [...before.groupIds, group.id], rarityKey: 'Legendary', hasCustomRarity: true });
  for (const { changeId } of changes) assert.equal((await call(200, 'POST', `/fortcards/changes/${changeId}/undo`)).updated, 2);
  assert.deepEqual(await state(), before);
  const all = async () => (await pool.query('SELECT id_card, status, is_auto FROM gamification.tb_fortcards_card ORDER BY 1')).rows;
  const [cardsBefore, { autoRelease }] = [await all(), await call(200, 'GET', '/fortcards/settings')];
  await pool.query(`UPDATE cosmetics.tb_cosmetic c SET intro_chapter = 2 FROM gamification.tb_fortcards_card k WHERE k.fk_id_cosmetic = c.id_cosmetic AND k.id_card = $1`, [cards[2]]);
  const only = await call(200, 'POST', '/fortcards/cards/only', { chapter: 2 });
  assert.equal((await call(200, 'GET', '/fortcards/settings')).autoRelease, 'none');
  await call(200, 'POST', `/fortcards/changes/${only.changeId}/undo`);
  assert.deepEqual(await all(), cardsBefore);
  assert.equal((await call(200, 'GET', '/fortcards/settings')).autoRelease, autoRelease);
  // Um card editado sozinho também volta.
  const { price } = (await pool.query('SELECT price FROM gamification.tb_fortcards_card WHERE id_card = $1', [cards[3]])).rows[0];
  await call(200, 'PUT', `/fortcards/cards/${cards[3]}`, { source: 'cash', status: 'hidden', price: 1 });
  await call(200, 'POST', `/fortcards/changes/${(await call(200, 'GET', '/fortcards/changes'))[0].id}/undo`);
  assert.deepEqual((await pool.query('SELECT source, status, price FROM gamification.tb_fortcards_card WHERE id_card = $1', [cards[3]])).rows[0], { source: 'itemshop', status: 'available', price });
});

test('the origins changed by mistake are recovered with the same numbers and albums', options, async () => {
  const { planRecovery, recoverSources } = require('../dist/modules/fortcards/fortcards.recover.js');
  const { ORIGINS } = require('../dist/modules/fortcards/fortcards.origins.js');
  const known = ORIGINS.find((item) => item.source === 'battlepass').gameId;
  const { rows } = await pool.query(
    `INSERT INTO cosmetics.tb_cosmetic (fk_id_family, fk_id_type, game_id, name, featured_url, intro_chapter, intro_season)
     SELECT f.id_family, t.id_type, item.game_id, item.name, 'https://fortnite-api.com/r.png', 7, '1' FROM UNNEST($1::text[], $2::text[]) AS item(game_id, name), cosmetics.tb_cosmetic_family f
     JOIN cosmetics.tb_cosmetic_type t ON t.fk_id_family = f.id_family AND t.code = 'outfit' WHERE f.code = 'br' RETURNING id_cosmetic AS id`,
    [[known, `${tag}sold`, `${tag}drawn`, `${tag}unknown`, ORIGINS.find((item) => item.source === 'intel').gameId], ['Passe', 'Vendida', 'Desenhada', 'Sem prova', 'Intel de verdade'].map((name) => `${name} ${tag}`)]);
  const made = [];
  for (const { id } of rows) made.push((await call(201, 'POST', '/fortcards/cards', { cosmeticId: id, source: 'intel', status: 'available' })).id);
  await pool.query(`INSERT INTO cosmetics.tb_cosmetic_shop_appearance (in_at, fk_id_cosmetic) VALUES (NOW() - INTERVAL '9 days', $1)`, [rows[1].id]);
  await pool.query(
    `INSERT INTO gamification.tb_fortme_async_job (bot_id, command, telegram_chat_id, telegram_user_id, payload, created_at) VALUES ('fortcards', 'card', 1, 1, $1, NOW() - INTERVAL '1 day')`,
    [JSON.stringify({ fields: { 'card.number': `#${made[2]}`, 'card.name': `Desenhada ${tag}` }, images: { 'card.type': '/uploads/fortcards/types/startpack.webp' } })]);
  const owner = await collector('Dona', [made[0], made[3]]);
  const plan = (await planRecovery('intel')).filter((card) => made.includes(card.id));
  assert.deepEqual(plan.map((card) => [card.id, card.source, card.evidence, card.needsReview, card.isAuto]), [
    [made[0], 'battlepass', 'catalog', false, true], [made[1], 'itemshop', 'catalog', false, true],
    [made[2], 'startpack', 'drawing', false, false], [made[3], 'itemshop', 'unproven', true, false]]);
  const backup = new Map([[rows[3].id, { source: 'twitch', isAuto: false, needsReview: false }]]);
  const withBackup = (await planRecovery('intel', backup)).filter((card) => made.includes(card.id));
  assert.deepEqual([withBackup[3].source, withBackup[3].evidence], ['twitch', 'backup']);
  assert.equal(await recoverSources('intel', withBackup), 4);
  const saved = (await pool.query('SELECT id_card AS id, fk_id_cosmetic AS cosmetic, source, status FROM gamification.tb_fortcards_card WHERE id_card = ANY($1::int[]) ORDER BY 1', [made])).rows;
  assert.deepEqual(saved.map((card) => [card.id, card.cosmetic, card.source, card.status]), made.map((id, index) => [id, rows[index].id, ['battlepass', 'itemshop', 'startpack', 'twitch', 'intel'][index], 'available']));
  assert.deepEqual(await albumOf(owner), { [made[0]]: 1, [made[3]]: 1 });
  assert.equal((await call(200, 'GET', '/fortcards/changes'))[0].action, 'recover');
});

test('the status of the bot decides who can use it and what the others read', options, async () => {
  const { botContextService } = require('../dist/modules/bot-runtime/bot-context.service.js');
  const visitor = { id: unique(), firstName: 'Visita' };
  const read = async () => { const { isEnabled, unavailableMessage } = await botContextService.resolve('fortcards', visitor); return [isEnabled, unavailableMessage]; };
  assert.deepEqual(await read(), [true, null]);
  const { statusMessages } = await call(200, 'PATCH', '/bots/fortcards', { status: 'maintenance', statusMessages: { maintenance: ' <b>Já volto</b> ' } });
  assert.equal(statusMessages.maintenance, '<b>Já volto</b>');
  assert.match(statusMessages.offline, /desligado/);
  assert.deepEqual(await read(), [false, '<b>Já volto</b>']);
  await call(200, 'PATCH', '/bots/fortcards', { status: 'offline' });
  assert.deepEqual(await read(), [false, statusMessages.offline]);
  assert.match((await call(200, 'PATCH', '/bots/fortcards', { status: 'online', statusMessages: { maintenance: '' } })).statusMessages.maintenance, /manutenção/);
});

test('the panel changes the coins, and the bot, the packs and the site follow', options, async () => {
  const before = await call(200, 'GET', '/fortcards/coins');
  const change = (coin, changes) => ({ coins: before.coins.map((item) => item.coin === coin ? { ...item, ...changes } : item) });
  try {
    await call(400, 'PUT', '/fortcards/coins', change('coupon', { sources: [] }));
    await call(400, 'PUT', '/fortcards/coins', change('coupon', { sources: ['crew'] }));
    await call(400, 'PUT', '/fortcards/coins', change('coupon', { name: '<b>x</b>' }));
    // O cupom passa a dar a única origem em que só existe um card do teste.
    await call(200, 'PUT', `/fortcards/cards/${cards[0]}`, { source: 'nvidia', status: 'available', price: 0 });
    await call(200, 'PUT', '/fortcards/coins', change('coupon', { name: 'Ficha', plural: 'Fichas', icon: '🪙', sources: ['nvidia'] }));
    const user = await collector('Fichas');
    assert.match((await send('saldo', user)).text, /🪙 Ficha: <b>4<\/b>/);
    const received = await call(201, 'POST', '/fortcards-site/me/packs', { coin: 'coupon' }, signSession(await idOf(user)));
    assert.equal(received.card.source, 'nvidia');
    const settings = await call(200, 'GET', '/fortcards-site/settings');
    assert.equal(settings.coins.find(({ coin }) => coin === 'coupon').plural, 'Fichas');
    const pack = (await call(200, 'GET', '/fortcards-site/draw-chances')).packs.find(({ coin }) => coin === 'coupon');
    assert.deepEqual([pack.source, pack.sources], ['itemshop', ['nvidia']]);
    await pool.query('UPDATE gamification.tb_fortcards_player SET coupons = 0 WHERE fk_id_user = $1', [await idOf(user)]);
    assert.match((await call(409, 'POST', '/fortcards-site/me/packs', { coin: 'coupon' }, signSession(await idOf(user)))).message, /🪙 Você não possui Ficha/);
  } finally {
    await call(200, 'PUT', '/fortcards/coins', before);
    await call(200, 'PUT', `/fortcards/cards/${cards[0]}`, { source: 'itemshop', status: 'available', price: 800 });
  }
});

test('each card of the album says how it was obtained, with the icons chosen in the panel', options, async () => {
  const S = 'gamification.tb_fortcards';
  const user = await collector('Origens');
  const [id, partner] = [await idOf(user), await idOf(await collector('Origens P'))];
  const site = (status, method, url, body) => call(status, method, `/fortcards-site${url}`, body, signSession(id));
  const at = (day) => `2026-01-${String(day).padStart(2, '0')}T12:00:00Z`;
  const buy = (card, coin, origin, day, extras = []) => pool.query(
    `INSERT INTO ${S}_statement (fk_id_user, coin, amount, origin, reference, extra_cards, created_at) VALUES ($1, $2, -1, $3, $4, $5, $6)`, [id, coin, origin, String(card), extras, at(day)]);
  const has = (card, amount) => pool.query(`INSERT INTO ${S}_album (fk_id_user, fk_id_card, amount) VALUES ($1, $2, $3)`, [id, card, amount]);
  const give = (card, day, amount = 1) => pool.query(`INSERT INTO ${S}_delivery (fk_id_user, fk_id_card, amount, created_at) VALUES ($1, $2, $3, $4)`, [id, card, amount, at(day)]);
  const trade = async (owner, other, side, card, day) => {
    const { rows: [row] } = await pool.query(`INSERT INTO ${S}_trade (fk_id_user, fk_id_partner, kind, status, expires_at, finished_at) VALUES ($1, $2, 'direct', 'done', $3, $3) RETURNING id_trade`, [owner, other, at(day)]);
    await pool.query(`INSERT INTO ${S}_trade_item (fk_id_trade, side, fk_id_card) VALUES ($1, $2, $3)`, [row.id_trade, side, card]);
  };
  // Quatro entradas e só duas cópias: saíram as mais antigas.
  await buy(cards[0], 'coupon', 'card', 1); await buy(cards[0], 'vbuck', 'shop', 2); await give(cards[0], 3); await trade(id, partner, 'take', cards[0], 4); await has(cards[0], 2);
  // O extra de um pacotinho de estrela, e uma troca em que a pessoa era o outro lado.
  await buy(cards[4], 'star', 'card', 1, [cards[1]]); await has(cards[1], 1); await trade(partner, id, 'give', cards[2], 2); await has(cards[2], 1);
  // O que a pessoa entregou não conta como recebido, e um card sem registro fica sem ícone.
  await trade(id, partner, 'give', cards[3], 2); await has(cards[3], 1);
  // Entregues três de uma vez, sobraram duas.
  await give(cards[4], 5, 3); await has(cards[4], 2);
  const origins = async () => Object.fromEntries((await site(200, 'GET', '/me/album?pageSize=50')).items.map((item) => [item.id, item.origins.map(({ key, amount }) => `${key}:${amount}`)]));
  assert.deepEqual(await origins(), { [cards[0]]: ['trade:1', 'delivery:1'], [cards[1]]: ['star:1'], [cards[2]]: ['trade:1'], [cards[3]]: [], [cards[4]]: ['delivery:2'] });
  assert.equal((await site(200, 'GET', `/me/cards/${cards[0]}`)).origins[0].lastAt.slice(0, 10), '2026-01-04');

  const before = await call(200, 'GET', '/fortcards/card-origins');
  assert.deepEqual([before.isEnabled, before.items.length, before.items.every(({ isOriginal }) => isOriginal)], [true, 8, true]);
  const change = (key, changes) => ({ ...before, items: before.items.map((item) => item.key === key ? { ...item, ...changes } : item) });
  try {
    await call(400, 'PUT', '/fortcards/card-origins', change('trade', { name: '<b>' }));
    await call(400, 'PUT', '/fortcards/card-origins', change('trade', { key: 'live' }));
    await call(400, 'PUT', '/fortcards/card-origins', change('trade', { imageUrl: 'javascript:x' }));
    await call(200, 'PUT', '/fortcards/card-origins', change('trade', { name: 'Escambo', icon: '🤝', isVisible: false }));
    const item = (list, key) => { const { key: _key, ...rest } = list.find((one) => one.key === key); return rest; };
    assert.deepEqual(item((await site(200, 'GET', '/settings')).cardOrigins.items, 'trade'), { name: 'Escambo', icon: '🤝', imageUrl: null, isVisible: false, isOriginal: false });
    // O nome da moeda não foi guardado: segue a aba Moedas.
    const coins = await call(200, 'GET', '/fortcards/coins');
    await call(200, 'PUT', '/fortcards/coins', { coins: coins.coins.map((coin) => coin.coin === 'coupon' ? { ...coin, name: 'Ficha' } : coin) });
    assert.equal(item((await call(200, 'GET', '/fortcards/card-origins')).items, 'coupon').name, 'Pacotinho: Ficha');
    await call(200, 'PUT', '/fortcards/coins', coins);
    await call(200, 'PUT', '/fortcards/card-origins', { ...before, isEnabled: false });
    assert.deepEqual((await origins())[cards[0]], []);
  } finally { await call(200, 'PUT', '/fortcards/card-origins', before); }
  // O perfil público não conta de onde vieram os cards.
  const handle = `origens${unique()}`;
  await site(200, 'PATCH', '/me', { handle, isPublic: true });
  assert.ok((await site(200, 'GET', `/collectors/${handle}`)).album.items.every((card) => !('origins' in card)));
});

test('who sees an offer can ask for other cards, and an accepted proposal closes the negotiation', options, async () => {
  const site = async (status, method, url, user, body) => call(status, method, `/fortcards-site/me${url}`, body, signSession(await idOf(user)));
  const notices = async (user) => (await pool.query(`SELECT title FROM gamification.tb_fortcards_notice WHERE fk_id_user = $1 AND kind = 'trade' ORDER BY id_notice`, [await idOf(user)])).rows.map((row) => row.title);
  const [dono, ana, bia] = [await collector('Dono', [cards[0], cards[1], cards[3]]), await collector('Ana P', [cards[2], cards[4]]), await collector('Bia P', [cards[2]])];
  const offer = (await site(201, 'POST', '/offers', dono, { give: [cards[0]], take: [cards[2]] })).id;
  const ids = async (user) => (await site(200, 'GET', `/trades/${offer}/cards`, user)).items.map((card) => card.id);

  // O link compartilhado abre só esta oferta, com ou sem conta.
  assert.deepEqual((await call(200, 'GET', `/fortcards-site/offers?id=${offer}`)).items.map((trade) => trade.id), [offer]);
  assert.deepEqual((await site(200, 'GET', `/offers?id=${offer}`, ana)).items.map((trade) => trade.id), [offer]);

  // Só o oferecido e o marcado, mesmo num álbum público. Pedir outro não revela se a pessoa tem.
  assert.deepEqual(await ids(ana), [cards[0]]);
  await site(200, 'PUT', `/cards/${cards[1]}/trade`, dono, { isForTrade: true });
  assert.deepEqual(await ids(ana), [cards[0], cards[1]]);
  await site(409, 'POST', `/trades/${offer}/proposals`, ana, { give: [cards[4]], take: [cards[3]] });
  await site(200, 'PATCH', '', dono, { isPublic: true });
  assert.deepEqual(await ids(ana), [cards[0], cards[1]]);
  await site(409, 'POST', `/trades/${offer}/proposals`, ana, { give: [cards[4]], take: [cards[3]] });
  // Os filtros valem para esta lista, e a quantidade é a que o dono deixou disponível.
  await pool.query('UPDATE gamification.tb_fortcards_album SET amount = 5 WHERE fk_id_user = $1 AND fk_id_card = ANY($2::int[])', [await idOf(dono), [cards[0], cards[1]]]);
  await site(200, 'PUT', `/cards/${cards[1]}/trade`, dono, { isForTrade: true, amount: 2 });
  const listed = async (query) => (await site(200, 'GET', `/trades/${offer}/cards?${query}`, ana)).items.map((card) => [card.id, card.available]);
  assert.deepEqual(await listed('order=newest'), [[cards[0], 1], [cards[1], 2]], 'os da oferta vêm antes');
  assert.deepEqual([await listed(`search=%23${cards[1]}`), await listed('source=battlepass')], [[[cards[1], 2]], []]);
  await pool.query('UPDATE gamification.tb_fortcards_album SET amount = 1 WHERE fk_id_user = $1', [await idOf(dono)]);
  await site(200, 'PUT', `/cards/${cards[3]}/trade`, dono, { isForTrade: true });
  await site(409, 'GET', `/trades/${offer}/cards`, dono);
  await site(409, 'POST', `/trades/${offer}/proposals`, dono, { give: [cards[3]], take: [cards[0]] });
  await site(409, 'POST', `/trades/${offer}/proposals`, bia, { give: [cards[4]], take: [cards[1]] });

  const first = (await site(201, 'POST', `/trades/${offer}/proposals`, ana, { give: [cards[4]], take: [cards[1]] })).id;
  await site(409, 'POST', `/trades/${offer}/proposals`, ana, { give: [cards[4]], take: [cards[3]] });
  const [received] = (await site(200, 'GET', '/trades?open=true', dono)).items.filter((trade) => trade.isCounter);
  assert.deepEqual([received.id, received.isMine, received.fit, received.give[0].id], [first, false, 'ready', cards[4]]);
  assert.ok(!(await call(200, 'GET', '/fortcards-site/offers?pageSize=60')).items.some((trade) => trade.id === first), 'a proposta não vai para a vitrine');
  await site(409, 'POST', `/trades/${first}/proposals`, dono, { give: [cards[3]], take: [cards[4]] });
  await site(409, 'POST', `/trades/${first}/cancel`, bia);
  await site(204, 'POST', `/trades/${first}/cancel`, dono);
  assert.deepEqual(await notices(ana), ['Sua proposta foi recusada']);
  assert.equal((await call(200, 'GET', `/fortcards-site/offers?id=${offer}`)).total, 1, 'recusar não tira a oferta');

  const second = (await site(201, 'POST', `/trades/${offer}/proposals`, ana, { give: [cards[4]], take: [cards[1], cards[3]] })).id;
  const other = (await site(201, 'POST', `/trades/${offer}/proposals`, bia, { give: [cards[2]], take: [cards[1]] })).id;
  await site(204, 'POST', `/trades/${second}/accept`, dono);
  assert.deepEqual([(await albumOf(ana))[cards[1]], (await albumOf(ana))[cards[3]], (await albumOf(dono))[cards[4]]], [1, 1, 1]);
  assert.equal((await call(200, 'GET', `/fortcards-site/offers?id=${offer}`)).total, 0);
  await site(409, 'POST', `/trades/${other}/accept`, dono);
  assert.deepEqual([(await notices(ana)).at(-1), await notices(bia)], ['Sua troca foi aceita!', ['A negociação terminou']]);
  for (const user of [dono, ana, bia]) assert.equal((await site(200, 'GET', '/trades?open=true', user)).total, 0, 'uma troca feita não fica na tela');
});

test('trade notices reach the private chat with the picture of the trade and, while it waits, coloured buttons', options, async () => {
  const site = async (status, method, url, user, body) => call(status, method, `/fortcards-site/me${url}`, body, signSession(await idOf(user)));
  await deliverNotices();
  told = [];
  const [dono, ana, bia] = [await collector('Dono <V>', [cards[0], cards[1]]), await collector('Ana V', [cards[2]]), await collector('Bia V', [cards[2]])];
  const offer = (await site(201, 'POST', '/offers', dono, { give: [cards[0]], take: [cards[2]] })).id;
  await site(200, 'PUT', `/cards/${cards[1]}/trade`, dono, { isForTrade: true });
  const proposal = (await site(201, 'POST', `/trades/${offer}/proposals`, ana, { give: [cards[2]], take: [cards[1]] })).id;
  const other = (await site(201, 'POST', `/trades/${offer}/proposals`, bia, { give: [cards[2]], take: [cards[1]] })).id;

  // O desenho pedido é o do /trocar, com as skins desta troca.
  drawn = [];
  delivery = { sent: true, fileId: `troca-${tag}` };
  try { await deliverNotices(); } finally { delivery = { sent: true }; }
  const about = (user) => toldTo(user).filter((item) => item.buttons);
  const [first, second] = about(dono);
  // Quem deseja o card da oferta também é avisado, com a imagem dela.
  drawn = drawn.filter(({ fields }) => fields['trade.give.name'] === `Skin ${tag}3` && fields['trade.take.name'] === `Skin ${tag}2`);
  assert.equal(drawn.length, 1, 'a segunda proposta tem os mesmos cards e reaproveita a imagem');
  assert.ok(drawn[0].images['trade.take.image']);
  assert.deepEqual([first.photo, second.photo], [{ image: 'AQI=' }, { fileId: `troca-${tag}` }]);
  assert.deepEqual(first.buttons, [[{ text: '✅ Aceitar', callback_data: `fc_ok_${proposal}`, style: 'success' }, { text: '❌ Recusar', callback_data: `fc_no_${proposal}`, style: 'danger' }]]);
  assert.match(first.text, new RegExp(`Ana V</a> quer negociar[\\s\\S]*Você recebe</b>\\n.*${cards[2]}[\\s\\S]*Você entrega</b>\\n.*${cards[1]}`));

  // Os botões do aviso valem ali mesmo, no privado.
  assert.match((await press(`fc_no_${other}`, dono)).text, /recus/i);
  assert.match((await press(`fc_ok_${proposal}`, dono)).text, /troca/i);
  assert.equal((await albumOf(dono))[cards[2]], 1);
  told = [];
  await deliverNotices();
  const [accepted] = about(ana);
  assert.deepEqual([accepted.buttons, accepted.photo], [[], { fileId: `troca-${tag}` }], 'nada mais a decidir');
  assert.match(accepted.text, new RegExp(`Você recebeu</b>\\n.*${cards[1]}[\\s\\S]*Você entregou</b>\\n.*${cards[2]}`));
  assert.match(about(bia)[0].text, /recusada/);
  await pool.query('DELETE FROM gamification.tb_render_cache WHERE telegram_file_id = $1', [`troca-${tag}`]);
});

test('/html shows the pack inside Telegram, only to administrators in private, and spends nothing', options, async () => {
  const ana = await collector('Ana W');
  assert.notEqual((await send('html', ana)).replyMarkup?.inline_keyboard.flat().length, 6);
  await pool.query('INSERT INTO bot_engine.tb_bot_admin (fk_id_bot, fk_id_user) VALUES ($1, $2)', ['fortcards', await idOf(ana)]);
  const before = await player(ana);
  const menu = (await send('html', ana)).replyMarkup.inline_keyboard.flat();
  assert.deepEqual(menu.map((item) => item.callback_data), [1, 2, 3, 4, 5, 6].map((amount) => `fc_h_${amount}_${ana.telegramUserId}`));
  for (const [index, { callback_data: data }] of menu.entries()) {
    const reply = (await raw('/callbacks', ana, { callbackData: data })).response;
    assert.deepEqual([reply.type, reply.text.match(/class="c"/g).length], ['widget', index + 1]);
    assert.ok(require('node:zlib').deflateSync(reply.text, { level: 9 }).length <= 4096);
    assert.ok(reply.caption.includes('tg-spoiler'));
  }
  assert.notEqual((await press(`fc_h_7_${ana.telegramUserId}`, ana)).type, 'widget');
  const after = await player(ana);
  assert.deepEqual([after.coupons, after.album], [before.coupons, before.album]);
});

test('a trade tells what the person has of what they hand over, and whether it is the last copy', options, async () => {
  const site = async (status, method, url, user, body) => call(status, method, `/fortcards-site/me${url}`, body, signSession(await idOf(user)));
  const [ana, bia] = [await collector('Ana C', [cards[0]]), await collector('Bia C', [cards[2], cards[3]])];
  const biaId = await idOf(bia);
  await pool.query('UPDATE gamification.tb_fortcards_album SET amount = 3 WHERE fk_id_user = $1 AND fk_id_card = $2', [biaId, cards[2]]);
  const { id } = await site(201, 'POST', '/offers', ana, { give: [cards[0]], take: [cards[2], cards[3]] });
  const copies = async (user) => (await site(200, 'GET', `/offers?id=${id}`, user)).items[0].myCopies;
  assert.deepEqual(await copies(ana), [{ cardId: cards[0], amount: 1, isLastCopy: true }]);
  assert.deepEqual(await copies(bia), [{ cardId: cards[2], amount: 3, isLastCopy: false }, { cardId: cards[3], amount: 1, isLastCopy: true }]);
  assert.equal((await call(200, 'GET', `/fortcards-site/offers?id=${id}`)).items[0].myCopies, undefined);
  const last = async () => (await site(200, 'GET', '/album', bia)).items.filter((card) => card.isLastCopy).map((card) => card.id);
  assert.deepEqual(await last(), [cards[3]]);
  // Evoluído, o card continua registrado no álbum mesmo sem cópias.
  await pool.query('INSERT INTO gamification.tb_fortcards_style (fk_id_card, stage, code, name, image_url) VALUES ($1, 2, $4, $2, $3)', [cards[3], 'Estilo', 'https://fortnite-api.com/2.png', 'Teste:1']);
  await pool.query('INSERT INTO gamification.tb_fortcards_evolved (fk_id_user, fk_id_card, stage, amount) VALUES ($1, $2, 2, 1)', [biaId, cards[3]]);
  assert.deepEqual([await last(), (await copies(bia))[1].isLastCopy], [[], false]);
  await pool.query('DELETE FROM gamification.tb_fortcards_evolved WHERE fk_id_card = $1', [cards[3]]);
  await pool.query('DELETE FROM gamification.tb_fortcards_style WHERE fk_id_card = $1', [cards[3]]);
});

test('the album level follows the different cards, and the collection only counts the available ones', options, async () => {
  const user = await collector('Nivel', [cards[0], cards[1]]);
  const me = async () => (await call(200, 'GET', '/fortcards-site/me', undefined, signSession(await idOf(user)))).albumLevel;
  const before = await me();
  assert.deepEqual([before.level, before.name, before.from, before.next.at, before.owned], [1, 'Novato', 0, 10, 2]);
  await pool.query(`UPDATE gamification.tb_fortcards_card SET status = 'hidden' WHERE id_card = $1`, [cards[1]]);
  const after = await me();
  await pool.query(`UPDATE gamification.tb_fortcards_card SET status = 'available' WHERE id_card = $1`, [cards[1]]);
  assert.deepEqual([after.owned, after.available], [1, before.available - 1]);
});

test('the panel changes what a proposal may ask for, and the site gets the options', options, async () => {
  const site = async (status, method, url, user, body) => call(status, method, `/fortcards-site/me${url}`, body, signSession(await idOf(user)));
  const [dono, ana] = [await collector('Dono O', [cards[0], cards[1], cards[3]]), await collector('Ana O', [cards[1], cards[2]])];
  await site(200, 'PUT', `/cards/${cards[1]}/trade`, dono, { isForTrade: true });
  await site(200, 'PATCH', '', dono, { isPublic: true });
  const offer = (await site(201, 'POST', '/offers', dono, { give: [cards[0]], take: [cards[2]] })).id;
  const ids = async (query = '') => (await site(200, 'GET', `/trades/${offer}/cards${query}`, ana)).items.map((card) => card.id);
  const original = await call(200, 'GET', '/fortcards/trade-options');
  assert.deepEqual(await ids(), [cards[0], cards[1]]);
  assert.deepEqual(await ids('?missing=true'), [cards[0]], 'só os que ela não tem');
  await call(200, 'PUT', '/fortcards/trade-options', { ...original, counterOffered: false });
  assert.deepEqual(await ids(), [cards[1]]);
  await site(409, 'POST', `/trades/${offer}/proposals`, ana, { give: [cards[2]], take: [cards[0]] });
  await call(200, 'PUT', '/fortcards/trade-options', { ...original, counterFrom: 'album', showCounts: false });
  assert.deepEqual(await ids(), [cards[0], cards[1], cards[3]]);
  assert.equal((await call(200, 'GET', '/fortcards-site/settings')).tradeOptions.showCounts, false);
  await call(400, 'PUT', '/fortcards/trade-options', { ...original, counterFrom: 'x' });
  await call(200, 'PUT', '/fortcards/trade-options', original);

  const picks = async (query) => (await site(200, 'GET', `/cards?pageSize=60&search=${tag}${query}`, ana)).items.map((card) => card.id);
  assert.deepEqual([(await picks('')).includes(cards[1]), (await picks('&missing=true')).filter((id) => [cards[1], cards[2]].includes(id))], [true, []]);
});

test('the panel manages the levels of the album and, when turned on, of each season', options, async () => {
  const user = await collector('Niveis', [cards[0], cards[1]]);
  const site = async (url) => call(200, 'GET', `/fortcards-site/me${url}`, undefined, signSession(await idOf(user)));
  const { current, original } = await call(200, 'GET', '/fortcards/album-levels');
  assert.deepEqual([current, await site('/album-seasons')], [original, []]);
  const save = (status, changes) => call(status, 'PUT', '/fortcards/album-levels', { ...original, ...changes });
  await save(400, { levels: [{ name: 'A', at: 1 }] });
  await save(400, { levels: [{ name: 'A', at: 0 }, { name: 'B', at: 5 }, { name: 'C', at: 5 }] });
  await save(400, { levels: [] });
  await save(200, { levels: [{ name: 'A', at: 0 }, { name: 'B', at: 2 }] });
  const { albumLevel } = await site('');
  assert.deepEqual([albumLevel.level, albumLevel.name, albumLevel.next], [2, 'B', null]);

  const seasons = { ...original.seasons, isEnabled: true };
  await save(200, { isEnabled: false, seasons });
  const mine = async () => (await site('/album-seasons')).find((item) => item.chapter === 1 && item.season === '2');
  const usual = await mine();
  const { rows: [{ total }] } = await pool.query(`SELECT COUNT(*)::int AS total FROM gamification.tb_fortcards_card k JOIN cosmetics.tb_cosmetic c ON c.id_cosmetic = k.fk_id_cosmetic
    WHERE k.status = 'available' AND c.intro_chapter = 1 AND c.intro_season = '2'`);
  assert.deepEqual([usual.owned, usual.available, total], [2, total, 4], 'os ocultos não contam');
  assert.deepEqual([usual.name, usual.next], ['Prata', { name: 'Ouro', at: 3 }]);
  const exception = { chapter: 1, season: '2', isHidden: false, levels: [{ name: 'Início', percent: 0 }, { name: 'Quase', percent: 1 }] };
  await save(400, { seasons: { ...seasons, exceptions: [exception, exception] } });
  await save(200, { seasons: { ...seasons, exceptions: [exception] } });
  assert.equal((await mine()).name, 'Quase');
  await save(200, { seasons: { ...seasons, exceptions: [{ ...exception, isHidden: true }] } });
  assert.equal(await mine(), undefined);
  await save(200, {});
  assert.deepEqual((await call(200, 'GET', '/fortcards/album-levels')).current, original);
});

test('a proposal follows its offer: cancelling the offer ends it, and nobody insists forever', options, async () => {
  const site = async (status, method, url, user, body) => call(status, method, `/fortcards-site/me${url}`, body, signSession(await idOf(user)));
  const [dono, ana] = [await collector('Dono 2', [cards[0]]), await collector('Ana 2', [cards[2], cards[3]])];
  const offer = (await site(201, 'POST', '/offers', dono, { give: [cards[0]], take: [cards[2]] })).id;
  const propose = (status) => site(status, 'POST', `/trades/${offer}/proposals`, ana, { give: [cards[3]], take: [cards[0]] });
  for (let turn = 0; turn < 2; turn++) await site(204, 'POST', `/trades/${(await propose(201)).id}/cancel`, ana);
  const { id } = await propose(201);
  const { rows } = await pool.query('SELECT COUNT(DISTINCT expires_at)::int AS total FROM gamification.tb_fortcards_trade WHERE id_trade = ANY($1::uuid[])', [[offer, id]]);
  assert.equal(rows[0].total, 1, 'vale até a oferta acabar');
  await site(204, 'POST', `/trades/${offer}/cancel`, dono);
  assert.equal((await site(200, 'GET', '/trades?open=true', ana)).total, 0);
  await propose(409);
});

test('the panel chooses the cards of the home page and the menus of the phone', options, async () => {
  const before = await call(200, 'GET', '/fortcards/site-options');
  const link = (path) => ({ label: 'Link', path, icon: 'link' });
  const menu = { top: [link('/trocas')], side: [], bottom: [link('/loja'), link('/album')], isDrawerEnabled: true, drawer: [link('https://t.me/FortniteBrasil')] };
  const save = (status, homeCards, value = menu) => call(status, 'PUT', '/fortcards/site-options', { homeCards, menu: value });
  try {
    await save(400, [2147483647]);
    await save(400, [], { ...menu, bottom: Array(6).fill(link('/loja')) });
    await save(400, [], { ...menu, drawer: [] });
    await save(400, [], { ...menu, top: Array(13).fill(link('/loja')) });
    await save(400, [], { ...menu, side: [link('//outro.com')] });
    await save(400, [], { ...menu, bottom: [link('/loja'), link('javascript:alert(1)')] });
    const saved = await save(200, [cards[2], cards[1]]);
    assert.deepEqual(saved.homeCards.map(({ id }) => id), [cards[2], cards[1]]);
    await call(200, 'PUT', `/fortcards/cards/${cards[2]}`, { source: 'itemshop', status: 'hidden', price: 800 });
    assert.deepEqual((await call(200, 'GET', '/fortcards-site/home-cards')).map(({ id }) => id), [cards[1]], 'um card escondido não aparece');
    assert.deepEqual((await call(200, 'GET', '/fortcards-site/settings')).menu, menu);
  } finally {
    await call(200, 'PUT', `/fortcards/cards/${cards[2]}`, { source: 'itemshop', status: 'available', price: 800 });
    await save(200, before.homeCards.map(({ id }) => id), before.menu);
  }
});

test('the order of the quests is the same in the panel and on the site', options, async () => {
  const user = await collector('Ordem');
  const session = signSession(await idOf(user));
  const quest = { kind: 'trade', description: '', target: 5, chat: null, rewardCoin: 'coupon', rewardAmount: 1, isActive: true };
  const made = [];
  for (const [title, displayOrder] of [['Ordem A', 900], ['Ordem B', 800]]) made.push((await call(201, 'POST', '/fortcards/quests', { ...quest, title, displayOrder })).id);
  const [a, b] = made;
  const listed = async () => [
    (await call(200, 'GET', '/fortcards/quests')).map(({ id }) => id).filter((id) => made.includes(id)),
    (await call(200, 'POST', '/fortcards-site/me/quests/review', undefined, session)).quests.map(({ id }) => id).filter((id) => made.includes(id))];
  try {
    for (const [by, direction, expected] of [['position', 'asc', [b, a]], ['position', 'desc', [a, b]], ['created', 'asc', [a, b]], ['created', 'desc', [b, a]]]) {
      await call(200, 'PUT', '/fortcards/quest-order', { by, direction });
      assert.deepEqual(await listed(), [expected, expected], `${by} ${direction}`);
    }
  } finally {
    await call(200, 'PUT', '/fortcards/quest-order', { by: 'position', direction: 'asc' });
    for (const id of made) await call(204, 'DELETE', `/fortcards/quests/${id}`);
  }
});

test('the site session lasts, renews itself and never opens the panel', options, async () => {
  const owner = jwt.decode(admin).sub;
  const { token } = await call(200, 'POST', '/fortcards-site/me/session', undefined, jwt.sign({ sub: owner, provider: 'google', role: 'SuperAdmin' }, 'fortcards-test', { expiresIn: '8h' }));
  const claims = jwt.decode(token);
  assert.deepEqual([claims.sub, claims.scope, claims.provider, claims.exp - claims.iat], [owner, 'site', 'google', 365 * 86400]);
  await call(200, 'GET', '/fortcards-site/me', undefined, token);
  assert.equal(jwt.decode((await call(200, 'POST', '/fortcards-site/me/session', undefined, token)).token).scope, 'site');
  await call(200, 'GET', '/fortcards/settings', undefined, admin);
  await call(401, 'GET', '/fortcards/settings', undefined, token);
  await call(401, 'GET', '/auth/me', undefined, token);
});

test('the suspense of an effect reaches the site, and an older panel does not erase it', options, async () => {
  const { effects } = await call(200, 'GET', '/fortcards/effects');
  const gold = effects.find((effect) => effect.isBuiltin && effect.name === 'Ouro lendário');
  assert.ok(gold.suspenseMs > 0 && gold.designs.includes('supernova'), 'a migração reforçou o lendário');
  const { id, isBuiltin: _builtin, suspenseMs, ...older } = gold;
  assert.equal((await call(200, 'PUT', `/fortcards/effects/${id}`, older)).suspenseMs, suspenseMs);
  await call(400, 'PUT', `/fortcards/effects/${id}`, { ...older, suspenseMs: 9000 });
});

// O que dava para repetir sem fim -----------------------------------------------------------------------------------
const google = async () => {
  const providerId = `g${unique()}`;
  return { providerId, async join() {
    const { rows: [{ id }] } = await pool.query(`INSERT INTO iam.tb_user (fk_id_role) SELECT id_role FROM iam.tb_role WHERE NOT is_admin LIMIT 1 RETURNING id_user AS id`);
    await pool.query(`INSERT INTO iam.tb_user_identity (fk_id_user, provider, provider_user_id, provider_data) VALUES ($1, 'google', $2, '{"first_name":"Gu"}')`, [id, providerId]);
    const { card } = await call(201, 'POST', '/fortcards-site/me/packs', { coin: 'coupon' }, signSession(id));
    return { id, cardId: card.id };
  } };
};
/** O que `link` faz ao ligar o Google de uma conta ao Telegram de outra. */
async function linkGoogle(from, into, providerId) {
  const { transaction } = require('../dist/infra/database/transaction.js');
  const { joinCollections } = require('../dist/modules/fortcards/fortcards.merge.js');
  await transaction(async (client) => {
    await joinCollections(client, from, into, providerId);
    await client.query('DELETE FROM iam.tb_user_identity WHERE fk_id_user = $1', [from]);
    await client.query('DELETE FROM iam.tb_user WHERE id_user = $1', [from]);
  });
}
const issuesOf = async (user, status = 'open') => {
  await call(200, 'POST', '/fortcards/issues/scan');
  const id = await idOf(user);
  return (await call(200, 'GET', `/fortcards/issues?status=${status}&pageSize=100`)).items.filter((item) => item.user.id === id);
};
const totalCopies = async (user) => Object.values(await albumOf(user)).reduce((sum, amount) => sum + amount, 0);

test('a Google account is added to a collection only once, and the staff decides about the others', options, async () => {
  const [zoe, max] = [await collector('Zoe'), await collector('Max')];
  const account = await google();
  const first = await account.join();
  await linkGoogle(first.id, await idOf(zoe), account.providerId);
  assert.equal(await totalCopies(zoe), 1);
  assert.deepEqual(await issuesOf(zoe), [], 'a primeira união não é um problema');
  // Apagar os dados do site solta o Google; entrar de novo com ele e ligar não rende mais nada, nem em outro Telegram.
  for (const person of [zoe, max]) {
    const again = await account.join();
    await linkGoogle(again.id, await idOf(person), account.providerId);
    assert.equal(await totalCopies(person), person === zoe ? 1 : 0);
  }
  // Outro Google, no Telegram que já juntou um, também espera.
  const other = await google();
  await linkGoogle((await other.join()).id, await idOf(zoe), other.providerId);
  assert.equal(await totalCopies(zoe), 1);
  const held = await issuesOf(zoe);
  assert.deepEqual(held.map((item) => [item.kind, item.amount]), [['merge', 1], ['merge', 1]]);
  const decide = (item, body, status = 200) => call(status, 'POST', `/fortcards/issues/${item.id}/decision`, body);
  await decide(held[0], { action: 'apply', cards: [{ cardId: held[0].cards[0].cardId, amount: 5 }] }, 400);
  assert.equal((await decide(held[0], { action: 'apply', note: 'Conta antiga', notify: true })).status, 'applied');
  await decide(held[0], { action: 'apply' }, 409);
  assert.equal(await totalCopies(zoe), 2);
  assert.equal((await decide(held[1], { action: 'ignore' })).status, 'ignored');
  assert.deepEqual(await issuesOf(zoe), [], 'os cards entregues têm origem');
});

test('liking again keeps the first date, so a repeating quest does not count it twice', options, async () => {
  const [fan, idol] = [await collector('Fã 2'), await collector('Ídolo 2', [cards[0]])];
  const { likeState, setLike } = require('../dist/modules/fortcards/fortcards.likes.js');
  const [from, to] = [await idOf(fan), await idOf(idol)];
  const quest = await newQuest({ kind: 'like', title: 'Curtir todo dia', repeatUnit: 'day' });
  await setLike(from, to, true);
  assert.equal(await paid(fan, quest), 1);
  // No outro dia, a mesma curtida não paga de novo.
  await pool.query(`UPDATE gamification.tb_fortcards_album_like SET created_at = created_at - INTERVAL '2 days' WHERE fk_id_user = $1`, [from]);
  await pool.query(`UPDATE gamification.tb_fortcards_quest_done SET created_at = created_at - INTERVAL '2 days', period_at = period_at - INTERVAL '2 days' WHERE fk_id_user = $1 AND fk_id_quest = $2`, [from, quest.id]);
  await pool.query(`UPDATE gamification.tb_fortcards_statement SET reference = 'ontem' WHERE fk_id_user = $1 AND origin = 'quest' AND note = $2`, [from, quest.title]);
  await setLike(from, to, false);
  assert.equal((await likeState(from, to)).isLiked, false);
  await setLike(from, to, true);
  assert.equal((await likeState(from, to)).isLiked, true);
  assert.equal(await paid(fan, quest), 1);
  await call(200, 'PUT', `/fortcards/quests/${quest.id}`, { kind: 'like', title: quest.title, rewardCoin: 'vbuck', rewardAmount: 100, isActive: false });
});

test('the same cards going back and forth count once, and the panel shows the pair', options, async () => {
  const { acceptTrade, cancelTrade, openTrade } = require('../dist/modules/fortcards/fortcards.trades.js');
  const [a, b] = [await collector('Ida', [cards[0]]), await collector('Volta', [cards[1]])];
  const [first, second] = [{ userId: await idOf(a), name: 'Ida' }, { userId: await idOf(b), name: 'Volta' }];
  const quest = await newQuest({ kind: 'trade', title: 'Duas trocas', target: 2 });
  let [from, to, give, take] = [first, second, cards[0], cards[1]];
  for (let round = 0; round < 5; round += 1) {
    const trade = await openTrade({ userId: from.userId, partner: to, communityId: null, give: [give], take: [take] });
    await acceptTrade(trade.id, to.userId);
    [from, to] = [to, from];
  }
  assert.deepEqual([await paid(a, quest), await paid(b, quest)], [0, 0]);
  const pair = [...await issuesOf(a), ...await issuesOf(b)].filter((item) => item.kind === 'trades');
  assert.deepEqual(pair.map((item) => item.amount), [4]);
  await call(409, 'POST', `/fortcards/issues/${pair[0].id}/decision`, { action: 'apply' });
  await call(200, 'POST', `/fortcards/issues/${pair[0].id}/decision`, { action: 'ignore' });
  await own(a, [cards[2]]); await own(b, [cards[3]]);
  await acceptTrade((await openTrade({ userId: first.userId, partner: second, communityId: null, give: [cards[2]], take: [cards[3]] })).id, second.userId);
  assert.deepEqual([await paid(a, quest), await paid(b, quest)], [1, 1], 'cards novos contam');

  // Propostas diretas não se acumulam sem resposta.
  const pending = [];
  const mine = Object.keys(await albumOf(a)).map(Number)[0]; const theirs = Object.keys(await albumOf(b)).map(Number)[0];
  const propose = () => openTrade({ userId: first.userId, partner: second, communityId: null, give: [mine], take: [theirs] });
  for (let index = 0; index < 5; index += 1) pending.push(await propose());
  await assert.rejects(propose, /5 propostas esperando/);
  await cancelTrade(pending[0].id, first.userId);
  await cancelTrade((await propose()).id, first.userId);
  await call(200, 'PUT', `/fortcards/quests/${quest.id}`, { kind: 'trade', title: quest.title, rewardCoin: 'vbuck', rewardAmount: 100, isActive: false });
});

test('an offer pays its quest after an hour in the showcase, and not when canceled right away', options, async () => {
  const { cancelTrade, openTrade, publishOffer } = require('../dist/modules/fortcards/fortcards.trades.js');
  const eva = await collector('Eva', [cards[0]]);
  const userId = await idOf(eva);
  const quest = await newQuest({ kind: 'offer', title: 'Publicar oferta' });
  const publish = async () => { const { id } = await openTrade({ userId, partner: null, communityId: null, give: [cards[0]], take: [cards[1]] }); await publishOffer(id, userId); return id; };
  await cancelTrade(await publish(), userId);
  await send('start', eva);
  assert.equal(await paid(eva, quest), 0);
  const { qualifyDue } = require('../dist/modules/fortcards/fortcards.qualify.js');
  const kept = await publish();
  await qualifyDue();
  await pool.query(`UPDATE gamification.tb_fortcards_trade SET created_at = NOW() - INTERVAL '61 minutes' WHERE id_trade = $1`, [kept]);
  // Cumpriu a hora: cancelar depois não apaga o que já valeu, mesmo antes de a rotina passar.
  await cancelTrade(kept, userId);
  await send('start', eva);
  assert.equal(await paid(eva, quest), 1);
  await call(200, 'PUT', `/fortcards/quests/${quest.id}`, { kind: 'offer', title: quest.title, rewardCoin: 'vbuck', rewardAmount: 100, isActive: false });
});

test('a quest turned on now ignores what was done before, unless the panel says otherwise', options, async () => {
  const lua = await collector('Lua');
  await send('card', lua);
  const fresh = await newQuest({ kind: 'pack', title: 'Só daqui para a frente' });
  const past = await newQuest({ kind: 'pack', title: 'Vale o que já fez', isRetroactive: true });
  const daily = await newQuest({ kind: 'pack', title: 'Diária de agora', repeatUnit: 'day' });
  assert.deepEqual([fresh.isRetroactive, Boolean(fresh.activatedAt), past.isRetroactive], [false, true, true]);
  await send('saldo', lua);
  assert.deepEqual([await paid(lua, fresh), await paid(lua, past), await paid(lua, daily)], [0, 1, 0]);
  await send('card', lua);
  assert.deepEqual([await paid(lua, fresh), await paid(lua, past), await paid(lua, daily)], [1, 1, 1]);
  // Um painel anterior não envia o campo: a missão fica como estava.
  const input = (quest) => ({ kind: 'pack', title: quest.title, rewardCoin: 'vbuck', rewardAmount: 100, isActive: false });
  assert.equal((await call(200, 'PUT', `/fortcards/quests/${past.id}`, input(past))).isRetroactive, true);
  for (const quest of [fresh, daily]) await call(200, 'PUT', `/fortcards/quests/${quest.id}`, input(quest));
});

test('only the repeated card of a trade stops counting', options, async () => {
  const { acceptTrade, openTrade } = require('../dist/modules/fortcards/fortcards.trades.js');
  const [a, b] = [await collector('Nova', [cards[0], cards[2]]), await collector('Velha', [cards[1]])];
  const [first, second] = [{ userId: await idOf(a), name: 'Nova' }, { userId: await idOf(b), name: 'Velha' }];
  const swap = async (from, to, give, take) => acceptTrade((await openTrade({ userId: from.userId, partner: to, communityId: null, give, take })).id, to.userId);
  await swap(first, second, [cards[0]], [cards[1]]);
  const trades = await newQuest({ kind: 'trade', title: 'Trocar', target: 1 });
  const received = await newQuest({ kind: 'receive', title: 'Receber', target: 1 });
  await swap(second, first, [cards[0]], [cards[1]]);
  assert.deepEqual([await paid(a, trades), await paid(a, received), await paid(b, received)], [0, 0, 0], 'só o que já tinha sido trocado');
  await swap(first, second, [cards[0], cards[2]], [cards[1]]);
  assert.deepEqual([await paid(a, trades), await paid(b, trades), await paid(b, received), await paid(a, received)], [1, 1, 1, 0], 'o card novo vale para a troca e para quem o recebeu');
  const { items } = await call(200, 'GET', '/fortcards/trades?status=done&pageSize=1');
  assert.deepEqual([...items[0].repeatedCardIds].sort((x, y) => x - y), [cards[0], cards[1]].sort((x, y) => x - y));
  for (const quest of [trades, received]) await call(200, 'PUT', `/fortcards/quests/${quest.id}`, { kind: quest.kind, title: quest.title, rewardCoin: 'vbuck', rewardAmount: 100, isActive: false });
});

test('offers opened at the same time never pass the limit, and marks made together count once', options, async () => {
  const { openTrade, publishOffer } = require('../dist/modules/fortcards/fortcards.trades.js');
  const teo = await collector('Téo', [cards[0], cards[1], cards[2]]);
  const userId = await idOf(teo);
  const drafts = [];
  for (let index = 0; index < 8; index += 1) drafts.push((await openTrade({ userId, partner: null, communityId: null, give: [cards[0]], take: [cards[3]] }).catch(() => null))?.id);
  await Promise.allSettled(drafts.filter(Boolean).map((id) => publishOffer(id, userId)));
  await Promise.allSettled(Array.from({ length: 4 }, async () => publishOffer((await openTrade({ userId, partner: null, communityId: null, give: [cards[0]], take: [cards[3]] })).id, userId)));
  const { rows: [{ open }] } = await pool.query(`SELECT COUNT(*)::int AS open FROM gamification.tb_fortcards_trade WHERE fk_id_user = $1 AND status = 'open'`, [userId]);
  assert.ok(open >= 1 && open <= 5, `${open} ofertas abertas`);
  const quest = await newQuest({ kind: 'mark', title: 'Marcar três', target: 3 });
  const reply = await raw('/commands/paratroca', teo, { arguments: cards.slice(0, 3).join(',') });
  assert.equal(await paid(teo, quest), 1);
  assert.equal(reply.response.directMessages?.length ?? reply.directMessages?.length ?? 1, 1, 'um aviso só');
  await call(200, 'PUT', `/fortcards/quests/${quest.id}`, { kind: 'mark', title: quest.title, rewardCoin: 'vbuck', rewardAmount: 100, isActive: false });
});

test('erasing a collection with no balance also drops the reward of the channel', options, async () => {
  const it = await joinedPlayer('Zerou', 800);
  await purchase(it.id, cards[0], 800);
  await pool.query('UPDATE gamification.tb_fortcards_player SET coupons = 0, stars = 0 WHERE fk_id_user = $1', [it.id]);
  await call(204, 'DELETE', '/fortcards-site/me/collection', undefined, signSession(it.id));
  [joined, left] = [[], [it.chat]];
  await send('tarefas', it.user);
  await call(200, 'POST', `/fortcards/players/${it.id}/bonus`, { coin: 'vbuck', amount: 500 });
  await send('saldo', it.user);
  assert.equal((await player(it.user)).vbucks, 500, 'o que veio depois é da pessoa');
  [joined, left] = [[], []];
  await closeQuest(it);
});

test('coins of a repeated welcome spent before the union become an issue, with both sides kept', options, async () => {
  const ugo = await collector('Ugo');
  for (let index = 0; index < 4; index += 1) await send('card', ugo);
  const account = await google();
  const { id } = await account.join();
  for (let index = 0; index < 3; index += 1) await call(201, 'POST', '/fortcards-site/me/packs', { coin: 'coupon' }, signSession(id));
  await linkGoogle(id, await idOf(ugo), account.providerId);
  assert.deepEqual([(await player(ugo)).coupons, await totalCopies(ugo)], [0, 8]);
  const over = (await issuesOf(ugo)).find((item) => item.kind === 'overspent');
  assert.deepEqual([over.coin, over.amount, over.merge.from.copies, over.merge.into.copies, over.merge.after.copies], ['coupon', 4, 4, 4, 8]);
  await call(200, 'POST', `/fortcards/issues/${over.id}/decision`, { action: 'ignore' });
});

test('the How to play page is written in the panel, with the numbers of the settings', options, async () => {
  const site = () => call(200, 'GET', '/fortcards-site/guide', undefined, 'sem-login');
  const { heading, text, sections, defaults, parts, variables } = await call(200, 'GET', '/fortcards/guide');
  assert.deepEqual([heading, sections.map(({ id }) => id)], [defaults.heading, parts]);
  assert.ok(variables.every(({ value }) => typeof value === 'string'));
  const settings = await call(200, 'GET', '/fortcards/settings');
  await call(200, 'PUT', '/fortcards/settings', { ...settings, freeCouponTimes: ['09:15'] });
  assert.match(JSON.stringify(await site()), /09:15 \(Brasília\)[^"]*últimas 48 horas/);
  await call(200, 'PUT', '/fortcards/settings', settings);
  const usual = await site();
  assert.ok(!/{{/.test(JSON.stringify(usual)), 'nenhuma variável sobra no texto do site');
  const used = [...JSON.stringify(defaults).matchAll(/{{(\w+)}}/g)].map((match) => match[1]);
  assert.deepEqual(used.filter((tag) => !variables.some((item) => item.tag === tag)), []);

  const extra = { id: 'novidade', isVisible: true, heading: 'Novidade', text: 'São {{copies}} cópias.', items: [{ title: 'Veja', text: '', command: '/card', link: '/loja', imageUrl: null }] };
  const change = (list) => ({ heading, text, sections: list });
  const hidden = sections.map((item) => item.id === 'chances' ? { ...item, isVisible: false } : item);
  await call(400, 'PUT', '/fortcards/guide', change([...sections, { ...extra, items: [{ ...extra.items[0], link: 'javascript:alert(1)' }] }]));
  await call(400, 'PUT', '/fortcards/guide', change([...sections, sections[0]]));
  await call(200, 'PUT', '/fortcards/guide', change([extra, ...hidden]));
  const changed = await site();
  assert.deepEqual([changed.sections[0].text, changed.sections.some(({ id }) => id === 'chances')], ['São 4 cópias.', false]);
  const { rows: [{ saved }] } = await pool.query(`SELECT config_data->'guide' AS saved FROM bot_engine.tb_bot WHERE id_bot = 'fortcards'`);
  assert.deepEqual(saved.sections[1], { id: 'pacotinhos', isVisible: true }, 'só o que mudou é guardado');
  await call(200, 'PUT', '/fortcards/guide', change(sections));
  assert.deepEqual(await site(), usual);
});

test('what is missing, left over or overspent waits for the staff', options, async () => {
  const [ivo, bia] = [await collector('Ivo'), await collector('Bia')];
  const [ivoId, biaId] = [await idOf(ivo), await idOf(bia)];
  const decide = (item, body) => call(200, 'POST', `/fortcards/issues/${item.id}/decision`, body);
  await send('card', ivo);
  assert.deepEqual(await issuesOf(ivo), []);
  const [cardId] = Object.keys(await albumOf(ivo)).map(Number);
  // Pagou pelo pacotinho e o card sumiu; e apareceu um que ninguém deu.
  await pool.query('DELETE FROM gamification.tb_fortcards_album WHERE fk_id_user = $1', [ivoId]);
  const extra = cards.find((id) => id !== cardId);
  await pool.query('INSERT INTO gamification.tb_fortcards_album (fk_id_user, fk_id_card, amount) VALUES ($1, $2, 3)', [ivoId, extra]);
  const found = Object.fromEntries((await issuesOf(ivo)).map((item) => [item.kind, item]));
  assert.deepEqual([Object.keys(found).sort(), found.extra.cards[0].amount, found.missing.cards[0].cardId], [['extra', 'missing'], 3, cardId]);
  await decide(found.missing, { action: 'apply' });
  await decide(found.extra, { action: 'ignore' });
  assert.deepEqual(await issuesOf(ivo), [], 'ignorado não volta sozinho');
  await pool.query('UPDATE gamification.tb_fortcards_album SET amount = 4 WHERE fk_id_user = $1 AND fk_id_card = $2', [ivoId, extra]);
  const [grown] = await issuesOf(ivo);
  assert.deepEqual([grown.kind, grown.amount], ['extra', 4], 'volta quando cresce');
  await decide(grown, { action: 'apply' });
  assert.deepEqual([await albumOf(ivo), await issuesOf(ivo)], [{ [cardId]: 1 }, []]);

  // Apagar a coleção explica a falta dos cards.
  await call(204, 'DELETE', '/fortcards-site/me/collection', undefined, signSession(ivoId));
  assert.deepEqual(await issuesOf(ivo), []);

  // Abriu dois pacotinhos com cupons que nunca recebeu, como nas contas ligadas várias vezes.
  await send('card', bia); await send('card', bia);
  await pool.query(`DELETE FROM gamification.tb_fortcards_statement WHERE fk_id_user = $1 AND origin = 'start'`, [biaId]);
  const [over] = await issuesOf(bia);
  assert.deepEqual([over.kind, over.coin, over.amount], ['overspent', 'coupon', 4]);
  await decide(over, { action: 'apply', note: 'Contas repetidas' });
  assert.deepEqual([await totalCopies(bia), await issuesOf(bia)], [0, []]);
  // Saldo menor que o extrato: a correção devolve a diferença.
  await pool.query('UPDATE gamification.tb_fortcards_player SET coupons = 0 WHERE fk_id_user = $1', [biaId]);
  const [low] = await issuesOf(bia);
  assert.deepEqual([low.kind, low.amount], ['balance', 2]);
  await decide(low, { action: 'apply' });
  assert.deepEqual([(await player(bia)).coupons, await issuesOf(bia)], [2, []]);
});

test('erasing the collection does not erase what is owed to a channel quest', options, async () => {
  const bob = await collector('Bob');
  const userId = await idOf(bob);
  const quest = await newQuest({ kind: 'join', title: 'Canal da dívida', chat: '@canaldadivida' });
  await pool.query(`INSERT INTO gamification.tb_fortcards_quest_done (fk_id_user, fk_id_quest, chat, left_at, taken, owed) VALUES ($1, $2, '@canaldadivida', NOW(), 40, 60)`, [userId, quest.id]);
  await call(204, 'DELETE', '/fortcards-site/me/collection', undefined, signSession(userId));
  const { rows: [debt] } = await pool.query('SELECT taken, owed FROM gamification.tb_fortcards_quest_done WHERE fk_id_user = $1 AND fk_id_quest = $2', [userId, quest.id]);
  assert.deepEqual(debt, { taken: 0, owed: 60 });
  await pool.query('DELETE FROM gamification.tb_fortcards_quest WHERE id_quest = $1', [quest.id]);
});
