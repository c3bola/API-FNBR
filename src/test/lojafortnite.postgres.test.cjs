// Loja Fortnite: comandos, espelho da loja, publicação, avisos e previsão. Requer um banco local descartável criado por `npm run db:reset`:
// CORE_TEST_DATABASE=<nome igual a DB_NAME> node --test test/lojafortnite.postgres.test.cjs
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { once } = require('node:events');
const http = require('node:http');
const { after, before, test } = require('node:test');

const enabled = Boolean(process.env.CORE_TEST_DATABASE) && process.env.CORE_TEST_DATABASE === process.env.DB_NAME
  && ['127.0.0.1', 'localhost'].includes(process.env.DB_HOST);
const options = { skip: !enabled && 'CORE_TEST_DATABASE não configurado' };

const DAY = 86_400_000;
const today = Math.floor(Date.now() / DAY);
const iso = (day) => new Date(day * DAY).toISOString();
const date = (day) => iso(day).slice(0, 10);
const NAMES = ['Hulk', 'Rubi', 'Peixoto', 'Rubi Sombria', 'Faísca', 'Dínamo', 'Caronte', 'Galaxy', 'Cavaleira', 'Banana', 'Meowscles', 'Midas'];
const gameId = (name) => `CID_${name.replace(' ', '_')}`;
const skin = (name, index) => ({ id: gameId(name), name, type: { value: 'outfit', displayValue: 'Traje', backendValue: 'AthenaCharacter' }, rarity: { value: 'epic', displayValue: 'Épico', backendValue: 'E' },
  images: { icon: 'https://fortnite-api.com/i.png' }, added: iso(today - 900 + index),
  // Cada uma volta num ritmo próprio; a última passagem terminou há mais de um dia.
  shopHistory: Array.from({ length: 12 }, (_, turn) => iso(today - (name === 'Midas' ? 45 : 3 + index) - turn * (28 + index))) });
const entry = (name, fields = {}) => ({ finalPrice: 1200, regularPrice: 1200, inDate: iso(today), outDate: iso(today + 3), layout: { name: 'Destaques', rank: 9 },
  brItems: [{ id: gameId(name), name, type: { value: 'outfit', displayValue: 'Traje' } }], ...fields });

let pool; let server; let gateway; let base; let admin; let mirror; let predictions; let posts = []; let told = []; let drawing; let stopped = false; let messageId = 1000;

async function call(status, method, url, body, token = admin) {
  const response = await fetch(base + url, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
  const text = await response.text();
  assert.equal(response.status, status, `${method} ${url}: ${text.slice(0, 500)}`);
  return text ? JSON.parse(text) : undefined;
}
const person = () => { const id = 800000000 + crypto.randomInt(90_000_000); return { telegramUserId: id, displayName: 'Ana', username: `u${id}` }; };
const raw = (path, user, extra) => call(200, 'POST', `/lojafortnite-bot${path}`, {
  botId: 'lojafortnite', correlationId: crypto.randomUUID(), telegramMessageId: ++messageId, telegramChatId: user.telegramUserId, chatType: 'private', ...user, ...extra }, 'service-test');
const send = async (command, user, args) => (await raw(`/commands/${command}`, user, { arguments: args })).response;
const press = async (callbackData, user) => (await raw('/callbacks', user, { callbackData })).response;
const check = () => call(200, 'POST', '/lojafortnite-bot/check', { botId: 'lojafortnite' }, 'service-test');
const record = (body) => call(200, 'POST', '/lojafortnite-bot/results', { botId: 'lojafortnite', ...body }, 'service-test');
const settings = (body) => call(200, 'PUT', '/lojafortnite/settings', body);
const settle = () => pool.query(`UPDATE cosmetics.tb_shop_day SET changed_at = NOW() - INTERVAL '10 minutes'`);
const delivered = ({ kind, shopDate, revision, targets }, fields = {}) => record({ post: { kind, shopDate, revision, targets: targets.map(({ key }) => ({ key, messageId: 5, ...fields })) } });
const buttons = (response) => (response.replyMarkup?.inline_keyboard ?? []).flat();
const id = async (name) => (await pool.query('SELECT id_cosmetic AS id FROM cosmetics.tb_cosmetic WHERE game_id = $1', [gameId(name)])).rows[0].id;

before(async () => {
  if (!enabled) return;
  gateway = http.createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const data = JSON.parse(body);
    response.setHeader('content-type', 'application/json');
    if (request.url.endsWith('/message')) { told.push(data); return response.end('{"sent":true}'); }
    if (!request.url.endsWith('/fortnite-shop-post')) return response.end('{"ok":true}');
    posts.push(data);
    response.end(JSON.stringify({ results: data.targets.map(({ key }) => ({ key, ok: true, messageId: 9, ...(data.fileMode === 'off' ? {} : { fileStatus: 'fallback' }) })) }));
  }).listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  Object.assign(process.env, { NODE_ENV: 'development', JWT_SECRET: 'lojafortnite-test', FNBR_API_TOKEN: 'service-test', OPENAPI_VALIDATE_RESPONSES: '1',
    GATEWAY_URL: `http://127.0.0.1:${gateway.address().port}`, GATEWAY_SECRET: 'x' });
  // No fuso do servidor, a loja das 21h ainda é "ontem": nenhuma conta pode depender dele.
  process.env.PGOPTIONS = '-c timezone=America/Sao_Paulo';
  ({ pool } = require('../dist/infra/database/postgres.config.js'));
  const { shopMirror, historyWindows } = require('../dist/modules/lojafortnite/shop.mirror.js');
  mirror = shopMirror;
  ({ predictionService: predictions } = require('../dist/modules/lojafortnite/prediction.service.js'));
  const catalog = { br: NAMES.map(skin) };
  const client = await pool.connect();
  await require('../database/import-cosmetics.cjs').run(client, Buffer.from(JSON.stringify({ status: 200, data: catalog })));
  client.release();
  assert.equal(await mirror.needsHistory(new Date()), true);
  await mirror.saveHistory(historyWindows(catalog));
  await mirror.replace(iso(today), [entry('Hulk'), entry('Rubi', { finalPrice: 900 }), entry('Hulk', { bundle: { name: 'Pacotão Hulk' }, finalPrice: 1800, regularPrice: 2600 })]);
  await pool.query(`UPDATE bot_engine.tb_bot SET status = 'online' WHERE id_bot = 'lojafortnite'`);
  await require('../dist/modules/render/render.service.js').renderService.ensureAllDefaults();
  drawing = (async () => {
    while (!stopped) {
      await pool.query(`UPDATE bot_engine.tb_render_preview SET status = 'done', image = '\\xffd8'::bytea WHERE status <> 'done' AND payload->>'layout' = 'shop'`);
      await new Promise((resolve) => { setTimeout(resolve, 50); });
    }
  })();
  server = require('../dist/apifnbr.js').default.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  admin = (await (await fetch(`${base}/auth/mock`, { method: 'POST' })).json()).token;
  await pool.query(`INSERT INTO bot_engine.tb_bot_channel (fk_id_bot, purpose, chat_id) VALUES ('lojafortnite', 'shop:post', -100888) ON CONFLICT (fk_id_bot, purpose) DO UPDATE SET chat_id = EXCLUDED.chat_id`);
});
after(async () => {
  if (!enabled) return;
  stopped = true;
  await drawing;
  await new Promise((resolve) => { server.close(resolve); });
  await new Promise((resolve) => { gateway.close(resolve); });
  await pool.end();
});

test('every command answers, and images go through the Fabric queue', options, async () => {
  const ana = person();
  for (const [command, args] of [['help'], ['start'], ['secoes'], ['item'], ['item', 'nada disso'], ['avisos'], ['tenho'], ['previsao'], ['placar']]) {
    const response = await send(command, ana, args);
    assert.ok(response.text, command);
    assert.doesNotMatch(response.text, /{{|undefined|null/, `${command}: ${response.text}`);
  }
  for (const [command, args, kind, caption] of [['loja', undefined, 'mosaic', /3 ofertas/], ['item', 'hulk', 'card', /Na loja agora.*1\.200/]]) {
    const { jobId } = await raw(`/commands/${command}`, ana, { arguments: args });
    const { rows: [job] } = await pool.query('SELECT kind, caption FROM gamification.tb_fortme_async_job WHERE id_job = $1', [jobId]);
    assert.equal(job.kind, kind);
    assert.match(job.caption, caption);
    assert.doesNotMatch(job.caption, /{{|undefined/);
  }
  assert.match((await send('item', ana, 'rubi')).text, /Resultados para "rubi".*2/s);
});

test('people mark the skins they own and the alerts they want, by name or by button', options, async () => {
  const ana = person();
  assert.match((await send('tenho', ana, 'hulk, Rubi, naoexiste')).text, /Marcadas:<\/b> Hulk, Rubi\n.*naoexiste/s);
  assert.match((await send('tenho', ana)).text, /Suas skins<\/b> \(2\)/);
  const list = await send('tenho', ana);
  const removal = buttons(list).find(({ text }) => text.includes('Hulk'));
  assert.match((await press(removal.callback_data, ana)).text, /Suas skins<\/b> \(1\)/);
  // Um nome que começa outros também é encontrado inteiro.
  assert.match((await send('avisos', ana, 'rubi')).text, /Seus avisos<\/b> \(1\)/);
  const choice = await send('avisos', ana, 'a');
  assert.match(choice.text, /Não encontrei/);
  assert.match((await send('avisos', ana, 'rub')).text, /Qual destes/);
  const peixoto = await id('Peixoto');
  const uid = ana.telegramUserId;
  const pressed = await press(`lf_t_a_${peixoto}_1_${uid}`, ana);
  assert.match(JSON.stringify(pressed), /Tirar aviso/);
  assert.match((await send('avisos', ana)).text, /\(2\)/);
  const other = person();
  assert.doesNotMatch(JSON.stringify(await press(`lf_r_a_${peixoto}_0_${uid}`, other)), /Aviso retirado/);
  assert.match((await send('avisos', ana)).text, /\(2\)/);
});

test('the shop goes once to each destination, and only what entered during the day goes later', options, async () => {
  assert.equal((await check()).post, null);
  await settle();
  const { post } = await check();
  assert.deepEqual([post.kind, post.shopDate, post.revision, post.fileMode, post.targets.length], ['shop', date(today), 1, 'off', 1]);
  assert.equal(post.targets[0].chatId, -100888);
  assert.match(post.caption, /3 ofertas/);
  assert.equal(post.imagesBase64.length, 1);
  // Sem a confirmação, volta.
  assert.equal((await check()).post.revision, 1);
  // Como o gateway confirma sem arquivo a enviar: um nulo recusado fazia a mesma loja sair a cada minuto.
  await delivered(post, { fileStatus: null });
  assert.equal((await check()).post, null);

  await settings({ fileMode: 'comment' });
  await mirror.replace(iso(today), [entry('Hulk'), entry('Rubi', { finalPrice: 900 }), entry('Peixoto')]);
  await settle();
  const later = (await check()).post;
  assert.deepEqual([later.revision, later.fileMode], [2, 'comment']);
  assert.match(later.caption, /Entrou agora[\s\S]*Peixoto/);
  assert.doesNotMatch(later.caption, /Hulk/);
  await delivered(later, { fileStatus: 'failed' });
  assert.equal((await check()).post, null);
  const summary = await call(200, 'GET', '/lojafortnite/summary');
  assert.equal(summary.lastPost.failedFiles, 1);
  // Um preço que volta ao que era não é novidade, e uma oferta que sai também não.
  await mirror.replace(iso(today), [entry('Hulk'), entry('Peixoto')]);
  await settle();
  assert.equal((await check()).post, null);
});

test('who asked is told once when the skin returns, with the price', options, async () => {
  const bia = person();
  await send('avisos', bia, 'midas');
  const mine = async () => (await check()).alerts.find(({ telegramUserId }) => telegramUserId === bia.telegramUserId);
  assert.equal(await mine(), undefined);
  await mirror.replace(iso(today), [entry('Hulk'), entry('Peixoto'), entry('Midas', { finalPrice: 1500 })]);
  await settle();
  const alert = await mine();
  assert.deepEqual([alert.items[0].name, alert.items[0].price], ['Midas', '1.500']);
  await record({ alertIds: alert.alertIds });
  assert.equal(await mine(), undefined);
  await mirror.replace(iso(today), [entry('Hulk'), entry('Peixoto'), entry('Midas', { finalPrice: 1500 })]);
  assert.equal(await mine(), undefined);
});

test('the prediction is made once, checked after the turn and used to learn', options, async () => {
  await pool.query('DELETE FROM cosmetics.tb_shop_prediction');
  await predictions.advance({ shopDay: today - 1, predict: true, size: 5 });
  const [made] = await predictions.list({ shopDate: date(today), includeSimulated: true });
  assert.ok(made.items.length > 0 && made.items.length <= 5);
  const nights = await predictions.trainedNights();
  await predictions.advance({ shopDay: today - 1, predict: true, size: 5 });
  assert.equal(await predictions.trainedNights(), nights);
  await predictions.advance({ shopDay: today, predict: true, size: 5 });
  assert.equal(await predictions.trainedNights(), nights + 1);
  const [checked] = await predictions.list({ shopDate: date(today) });
  // Hulk, Rubi, Peixoto e Midas entraram hoje.
  const inShop = new Set((await Promise.all(['Hulk', 'Rubi', 'Peixoto', 'Midas'].map(id))));
  assert.equal(checked.hitsNight, made.items.filter((item) => inShop.has(item.id)).length);
  const [next] = await predictions.list();
  assert.deepEqual([next.shopDate, next.hitsNight], [date(today + 1), null]);

  const ana = person();
  assert.doesNotMatch(JSON.stringify(await send('previsao', ana)), /{{/);
  assert.match((await send('placar', ana)).text, /Placar da previsão/);

  // O que entrou na loja no teste anterior sai antes da previsão.
  const { post: pending } = await check();
  assert.equal(pending.kind, 'shop');
  await delivered(pending);
  assert.equal((await check()).post, null);
  await settings({ postPrediction: true, postPredictionResult: true });
  for (const [kind, day] of [['result', today], ['prediction', today + 1]]) {
    const { post } = await check();
    assert.deepEqual([post.kind, post.shopDate, post.fileMode], [kind, date(day), 'off']);
    assert.doesNotMatch(post.caption, /{{/);
    await delivered(post);
  }
  assert.equal((await check()).post, null);
  await settings({ postPrediction: false, postPredictionResult: false });
});

test('the panel shows the shop, previews, saves only what changed and posts on demand', options, async () => {
  const summary = await call(200, 'GET', '/lojafortnite/summary');
  assert.equal(summary.shop.shopDate, date(today));
  assert.equal(summary.settings.fileMode, 'comment');
  assert.ok(summary.prediction.nights > 0 && summary.prediction.history.length > 0);
  assert.ok(summary.captionVariables.every(({ sample }) => !sample.includes('undefined')));
  assert.match(summary.captionVariables.find(({ name }) => name === 'returning').sample, /Midas<\/b> — após 45 dias/);
  // A passagem de hoje começa na virada, como quando a loja é lida às 21h.
  await pool.query(`UPDATE cosmetics.tb_cosmetic_shop_appearance SET in_at = $1 WHERE in_at > $1`, [iso(today)]);
  assert.match((await call(200, 'GET', '/lojafortnite/summary')).captionVariables.find(({ name }) => name === 'returning').sample, /Midas<\/b> — após 45 dias/);
  assert.match((await call(200, 'GET', '/lojafortnite/preview?page=1')).image, /^data:image\/jpeg/);
  assert.match((await call(200, 'GET', '/lojafortnite/preview?kind=prediction')).image, /^data:image\/jpeg/);
  await call(400, 'PUT', '/lojafortnite/settings', { caption: '<b>aberta' });
  await call(400, 'PUT', '/lojafortnite/settings', { predictionHour: 23 });
  assert.equal((await settings({ caption: summary.defaultCaption })).caption, null);
  assert.equal((await settings({ caption: 'Loja {{date}}' })).fileMode, 'comment');
  posts = [];
  const result = await call(200, 'POST', '/lojafortnite/post-now', { fileMode: 'message', postAllPages: false });
  assert.deepEqual([result.delivered, result.failed, result.fallbackFiles], [summary.targetsCount, 0, summary.targetsCount]);
  assert.equal(posts[0].fileMode, 'message');
  assert.match(posts[0].caption, /^Loja \d\d\//);
  assert.equal((await call(200, 'GET', '/lojafortnite/summary')).settings.fileMode, 'comment');
  await call(409, 'POST', '/lojafortnite/post-now', { targets: ['nada'] });
  await call(401, 'POST', '/lojafortnite-bot/check', { botId: 'lojafortnite' });
});
