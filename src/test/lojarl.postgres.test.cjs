// Loja do Rocket League: comandos, histórico, publicação e alertas. Requer um banco local descartável criado por `npm run db:reset`:
// CORE_TEST_DATABASE=<nome igual a DB_NAME> node --test test/lojarl.postgres.test.cjs
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { once } = require('node:events');
const http = require('node:http');
const jwt = require('jsonwebtoken');
const { after, before, test } = require('node:test');

const enabled = Boolean(process.env.CORE_TEST_DATABASE) && process.env.CORE_TEST_DATABASE === process.env.DB_NAME
  && ['127.0.0.1', 'localhost'].includes(process.env.DB_HOST);
const options = { skip: !enabled && 'CORE_TEST_DATABASE não configurado' };

const unique = () => 800000000 + crypto.randomInt(90_000_000);
const realFetch = globalThis.fetch;
const item = (itemKey, name, fields = {}) => ({
  id: itemKey, itemKey, name, type: 'Body', rarity: { name: 'Import', color: '#ef4444' }, price: { amount: 700, label: null, currency: 'Credits' },
  images: { card: 'https://cdn.source.gs/a.webp', render: null }, badge: null, availability: { from: null, until: null, untilLabel: null },
  bundle: null, contents: [], soldOut: false, sourceUrl: null, paint: null, ...fields });
const shopOf = (items, shopDate = '2026-12-28') => ({ game: 'rocket-league', shopDate, updatedAt: '2026-12-28T00:00:00Z', expiresAt: '2099-01-01T20:00:00Z', stale: false,
  itemCount: items.length, images: [], sections: [{ title: 'Featured & Shop', upcoming: false, endsAt: null, items }] });

let pool; let server; let gateway; let base; let admin; let client; let shop; let fingerprint; let posts = []; let told = []; let refuse = false; let drawing; let stopped = false;
let messageId = 1000;

async function call(status, method, url, body, token = admin) {
  const response = await realFetch(base + url, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
  const text = await response.text();
  assert.equal(response.status, status, `${method} ${url}: ${text.slice(0, 500)}`);
  return text ? JSON.parse(text) : undefined;
}
const person = () => { const id = unique(); return { telegramUserId: id, displayName: 'Ana', username: `u${id}` }; };
const raw = (path, user, extra) => call(200, 'POST', `/lojarl-bot${path}`, {
  botId: 'lojarl', correlationId: crypto.randomUUID(), telegramMessageId: ++messageId, telegramChatId: user.telegramUserId, chatType: 'private', ...user, ...extra }, 'service-test');
const send = (command, user, args) => raw(`/commands/${command}`, user, { arguments: args });
const press = (callbackData, user) => raw('/callbacks', user, { callbackData });
const check = () => call(200, 'POST', '/lojarl-bot/rotation-check', { botId: 'lojarl' }, 'service-test');
const record = (body) => call(200, 'POST', '/lojarl-bot/rotation-results', { botId: 'lojarl', fingerprint, targets: [], alerts: [], ...body }, 'service-test');
const rotate = (value, items, shopDate) => { fingerprint = value; shop = shopOf(items, shopDate); client.clearCache(); };

before(async () => {
  if (!enabled) return;
  gateway = http.createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const data = JSON.parse(body);
    response.setHeader('content-type', 'application/json');
    if (request.url.endsWith('/message')) { told.push(data); return response.end('{"sent":true}'); }
    if (!request.url.endsWith('/lojarl-post')) return response.end('{"ok":true}');
    posts.push(data);
    const results = data.targets.map(({ key }) => ({ key, ok: !refuse }));
    response.end(JSON.stringify({ delivered: refuse ? 0 : results.length, failed: refuse ? results.length : 0, results }));
  }).listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  Object.assign(process.env, {
    NODE_ENV: 'development', JWT_SECRET: 'lojarl-test', FNBR_API_TOKEN: 'service-test', OPENAPI_VALIDATE_RESPONSES: '1', ITEMSHOP_API_KEY: 'isg_test',
    GATEWAY_URL: `http://127.0.0.1:${gateway.address().port}`, GATEWAY_SECRET: 'x' });
  globalThis.fetch = async (url, init) => {
    if (!String(url).startsWith('https://itemshop.gg/')) return realFetch(url, init);
    const path = String(url).replace('https://itemshop.gg/api/v1', '');
    const data = {
      '/shop/rocket-league': shop, '/rotations': { 'rocket-league': { fingerprint, changedAt: null } },
      '/games': [{ slug: 'rocket-league', name: 'Rocket League', reset: { hourUtc: 12, minuteUtc: 0, weekday: null, timeZone: 'America/Los_Angeles' } }],
      '/history/rocket-league': ['2026-12-27', '2026-12-26'],
      // Como na documentação: a loja do dia vem dentro de `shop`.
      '/history/rocket-league/2026-12-25': { date: '2026-12-25', shopDate: '2026-12-24', exact: false, shop: shopOf([item('rl:1', 'Octane')]) },
      '/items/rocket-league/rl%3A4284': { item: item('rl:4284', 'Fennec'), stays: [
        { start: '2026-12-27T20:00:00Z', end: null, shop: 'Shop', price: 700, currency: null, state: 'now', days: 1 },
        { start: '2026-12-01T20:00:00Z', end: '2026-12-03T20:00:00Z', shop: null, price: null, currency: null, state: 'past', days: 2 }] },
    }[path];
    const meta = { attribution: { text: 'Data from itemshop.gg', url: 'https://itemshop.gg/rocket-league' } };
    return data ? Response.json({ data, meta }) : Response.json({ error: { code: 'unknown_item' } }, { status: 404 });
  };
  ({ pool } = require('../dist/infra/database/postgres.config.js'));
  ({ itemShopClient: client } = require('../dist/modules/lojarl/itemshop.client.js'));
  await pool.query(`UPDATE bot_engine.tb_bot SET status = 'online' WHERE id_bot = 'lojarl'`);
  await require('../dist/modules/render/render.service.js').renderService.ensureAllDefaults();
  // No lugar do image-worker.
  drawing = (async () => {
    while (!stopped) {
      await pool.query(`UPDATE bot_engine.tb_render_preview SET status = 'done', image = '\\xffd8'::bytea WHERE status <> 'done' AND payload->>'layout' = 'shop'`);
      await new Promise((resolve) => { setTimeout(resolve, 50); });
    }
  })();
  server = require('../dist/apifnbr.js').default.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  admin = (await (await realFetch(`${base}/auth/mock`, { method: 'POST' })).json()).token;
  await pool.query(`DELETE FROM bot_engine.tb_lojarl_alert`);
  await pool.query(`DELETE FROM bot_engine.tb_lojarl_post_log`);
  await pool.query(`INSERT INTO bot_engine.tb_bot_channel (fk_id_bot, purpose, chat_id) VALUES ('lojarl', 'shop:post', -100777) ON CONFLICT (fk_id_bot, purpose) DO UPDATE SET chat_id = EXCLUDED.chat_id`);
  rotate('a', [item('rl:4284:12', 'Fennec', { paint: { name: 'Titanium White', color: '#e7e7e7' } }), item('rl:7', 'Cristiano', { type: 'Wheels' })]);
});
after(async () => {
  if (!enabled) return;
  stopped = true;
  await drawing;
  globalThis.fetch = realFetch;
  await new Promise((resolve) => { server.close(resolve); });
  await new Promise((resolve) => { gateway.close(resolve); });
  await pool.end();
});

test('every command answers with the link to the source, and images go through the queue as in the other bots', options, async () => {
  const ana = person();
  for (const [command, args] of [['help'], ['start'], ['secoes'], ['reset'], ['historico'], ['historico', '25/12/2026'], ['aparicoes', 'fennec'], ['buscar', 'nada disso']]) {
    const { response } = await send(command, ana, args);
    assert.match(response.text, /href="https:\/\/itemshop\.gg\/rocket-league">Data from itemshop\.gg/, `${command} ${args ?? ''}`);
    assert.doesNotMatch(response.text, /{{/, command);
  }
  for (const [command, args, kind] of [['loja', undefined, 'mosaic'], ['buscar', 'fennec', 'card']]) {
    const reply = await send(command, ana, args);
    // `processing` é o que faz o gateway trocar a mensagem de espera pela imagem.
    assert.equal(reply.status, 'processing', command);
    const { rows: [job] } = await pool.query('SELECT kind, caption FROM gamification.tb_fortme_async_job WHERE id_job = $1', [reply.jobId]);
    assert.equal(job.kind, kind);
    assert.match(job.caption, /Data from itemshop\.gg/);
  }
  assert.match((await send('reset', ana)).response.text, /1[67]:00/);
});

test('a past day and the stays of a painted item are read as the API sends them', options, async () => {
  const ana = person();
  const day = (await send('historico', ana, '2026-12-25')).response;
  assert.match(day.text, /Octane/);
  assert.match(day.text, /não mudou em 25\/12\/2026/);
  const stays = (await press(`rl_ih_rl:4284:12_${ana.telegramUserId}`, ana)).response;
  assert.match(stays.text, /na loja agora · 700 Credits/);
  assert.match(stays.text, /01\/12\/2026 → 03\/12\/2026/);
  assert.equal((await press(`rl_sec_${ana.telegramUserId}`, person())).response.callbackAnswer.showAlert, true);
});

test('the text written in the panel is used, and the link stays', options, async () => {
  const update = (config) => pool.query(
    `UPDATE bot_engine.tb_command c SET response_config = $1 FROM bot_engine.tb_module m WHERE m.id_module = c.fk_id_module AND m.fk_id_bot = 'lojarl' AND c.command_trigger = '/secoes'`, [config]);
  await update({ text: 'Minha loja de {{date}}' });
  const { text } = (await send('secoes', person())).response;
  await update({});
  assert.match(text, /^Minha loja de 28\/12\/2026\n\n.*itemshop/);
});

test('a post is offered until the gateway confirms it, and once per shop', options, async () => {
  rotate('b', [item('rl:7', 'Cristiano')]);
  const first = await check();
  assert.deepEqual(first.targets.map(({ chatId }) => chatId), [-100777]);
  assert.equal(first.imagesBase64.length, 1);
  assert.match(first.caption, /Featured &amp; Shop/);
  assert.equal((await check()).targets.length, 1);
  await record({ targets: [first.targets[0].key] });
  assert.equal((await check()).changed, false);

  // Publicar pelo painel também conta para a rotina, mas só o que chegou.
  rotate('c', [item('rl:8', 'Octane')]);
  refuse = true;
  assert.equal((await call(200, 'POST', '/lojarl/post-now?botId=lojarl')).failed, 1);
  refuse = false;
  assert.equal((await check()).targets.length, 1);
  assert.equal((await call(200, 'POST', '/lojarl/post-now?botId=lojarl')).delivered, 1);
  assert.equal((await check()).changed, false);
});

test('on the same day only a new item is worth another post, whatever the fingerprint says', options, async () => {
  const day = '2026-12-20';
  rotate('day-1', [item('rl:7', 'Cristiano'), item('rl:8', 'Octane')], day);
  await record({ shopDate: day, targets: [(await check()).targets[0].key] });
  // Só o preço, a ordem ou a saída de um item: nada a publicar, por mais que o fingerprint mude.
  for (const [value, items] of [['day-2', [item('rl:8', 'Octane'), item('rl:7', 'Cristiano', { soldOut: true })]], ['day-3', [item('rl:7', 'Cristiano')]], ['day-4', [item('rl:7', 'Cristiano'), item('rl:8', 'Octane')]]]) {
    rotate(value, items, day);
    assert.deepEqual((await check()).targets, [], value);
  }
  rotate('day-5', [item('rl:7', 'Cristiano'), item('rl:9', 'Fennec')], day);
  assert.equal((await check()).targets.length, 1);
  await record({ shopDate: day, targets: [(await check()).targets[0].key] });
  // O que uma postagem anterior já mostrou não volta a ser novidade.
  rotate('day-6', [item('rl:8', 'Octane'), item('rl:9', 'Fennec')], day);
  assert.equal((await check()).targets.length, 0);
  // A loja do dia seguinte sai mesmo com os mesmos itens.
  rotate('day-7', [item('rl:8', 'Octane'), item('rl:9', 'Fennec')], '2026-12-21');
  assert.equal((await check()).targets.length, 1);
});

test('the panel chooses where the shop goes and what the caption says', options, async () => {
  const chat = String(-100000000000 - unique());
  const { rows: [{ id }] } = await pool.query(`INSERT INTO community.tb_comunidade (platform, platform_id, name, type, status, fk_id_mode) SELECT 'telegram', $1, 'Grupo B', 'supergroup', 'active', MIN(id_mode) FROM community.tb_mode RETURNING id_comunidade AS id`, [chat]);
  await pool.query(`INSERT INTO bot_engine.tb_comunidade_bot_setting (fk_id_comunidade, fk_id_bot, presence) VALUES ($1, 'lojarl', 'present')`, [id]);
  const summary = () => call(200, 'GET', '/lojarl/summary?botId=lojarl');
  const save = (status, changes) => call(status, 'PUT', '/lojarl/settings?botId=lojarl', { autoPostChannel: true, autoPostGroups: true, postAllPages: false, ...changes });
  const post = (status, body) => call(status, 'POST', '/lojarl/post-now?botId=lojarl', body);
  rotate('p', [item('rl:70', 'Cristiano <3')]);
  const [channel, group] = (await summary()).targets;
  assert.deepEqual([channel.enabled, group.enabled, group.label], [true, true, 'Grupo B']);

  // Um grupo desligado sai da rotina, mas ainda pode ser escolhido na hora.
  await save(200, { targets: { [group.key]: false }, caption: 'Loja de {{date}}\n{{highlights}}' });
  const after = await summary();
  assert.deepEqual([after.targetsCount, after.targets.length], [1, 2]);
  assert.match(after.captionVariables.find(({ name }) => name === 'highlights').sample, /Cristiano &lt;3/);
  const routine = await check();
  assert.deepEqual(routine.targets.map(({ key }) => key), [channel.key]);
  assert.match(routine.caption, /^Loja de 28\/12\/2026\n• <b>Cristiano &lt;3<\/b> — 700 Credits\n\n.*itemshop/);

  // As escolhas de uma publicação não mudam as salvas.
  posts = [];
  await post(200, { targets: [group.key], caption: 'Só hoje', postAllPages: true });
  assert.deepEqual(posts[0].targets.map(({ key }) => key), [group.key]);
  assert.match(posts[0].caption, /^Só hoje\n\n.*itemshop/);
  assert.equal((await check()).targets.length, 1);
  await post(200);
  assert.match(posts[1].caption, /^Loja de/);
  assert.deepEqual(posts[1].targets.map(({ key }) => key), [channel.key]);
  await post(409, { targets: [] });
  await post(409, { targets: [channel.key, 'group:1:0'] });

  // O que o Telegram recusaria não é salvo, e a padrão não vira texto próprio.
  for (const caption of ['<b>aberto', 'Oi {{nada}}', 'x'.repeat(1100), '{{button:Site|https://a.com}}']) await save(400, { caption });
  assert.equal((await save(200, { caption: after.defaultCaption })).caption, null);
  // O link da fonte fica onde o texto o põe, e só uma vez.
  await post(200, { caption: '{{source}}\nLoja de {{date}}' });
  assert.match(posts.at(-1).caption, /^<a href="[^"]+">Data from itemshop\.gg<\/a>\nLoja de 28\/12\/2026$/);
  // O código de apoiador do bot entra na postagem e no fim do /loja, e some quando é desligado.
  const support = (isActive) => call(200, 'PUT', '/contents/supporter-bots/lojarl', { isActive, mode: 'all', message: 'Apoie com {{code}}', commands: ['/reset'] });
  await support(true);
  await post(200);
  assert.match(posts.at(-1).caption, /\n\nApoie com <code>[^\n]+\n\n📊 <a href=/);
  assert.match((await send('reset', person())).response.text, /Apoie com <code>[^\n]+\n\n📊/);
  await support(false);
  await post(200);
  assert.ok(!/Apoie|{{|\n{3}/.test(posts.at(-1).caption));
  assert.ok(!(await send('reset', person())).response.text.includes('Apoie'));
  // Desligado para os novos, quem já foi marcado continua.
  assert.equal((await save(200, { autoPostGroups: false, targets: { [group.key]: true } })).targets[group.key], true);
  assert.equal((await summary()).targetsCount, 2);
  await pool.query(`UPDATE bot_engine.tb_bot SET config_data = config_data - 'postTargets' - 'postCaption' || '{"autoPostGroups": true}' WHERE id_bot = 'lojarl'`);
  await pool.query(`UPDATE bot_engine.tb_comunidade_bot_setting SET presence = 'absent' WHERE fk_id_comunidade = $1`, [id]);
});

test('an alert is sent when the item enters, and not again while it stays', options, async () => {
  const ana = person();
  rotate('d', [item('rl:8', 'Octane')], '2026-12-22');
  await record({ shopDate: '2026-12-22', targets: [(await check()).targets[0].key] });
  await send('alertas', ana, 'add Fênnec');
  assert.equal((await check()).alerts.length, 0);

  rotate('e', [item('rl:8', 'Octane'), item('rl:4284', 'Fennec')], '2026-12-22');
  const { alerts, targets } = await check();
  assert.deepEqual(alerts.map(({ telegramUserId, items }) => [telegramUserId, items.map(({ name }) => name)]), [[ana.telegramUserId, ['Fennec']]]);
  // Sem a confirmação, volta.
  assert.equal((await check()).alerts.length, 1);
  await record({ targets: targets.map(({ key }) => key), alerts: alerts[0].matches });
  assert.equal((await check()).changed, false);

  rotate('f', [item('rl:4284', 'Fennec')]);
  assert.equal((await check()).alerts.length, 0);
  rotate('g', [item('rl:8', 'Octane')]);
  await check();
  rotate('h', [item('rl:4284', 'Fennec')]);
  assert.equal((await check()).alerts.length, 1);
});

test('a group is not posted to twice, nor after the bot left', options, async () => {
  const chat = String(-100000000000 - unique());
  const { rows: [{ id }] } = await pool.query(`INSERT INTO community.tb_comunidade (platform, platform_id, name, type, status, fk_id_mode) SELECT 'telegram', $1, 'Grupo RL', 'supergroup', 'active', MIN(id_mode) FROM community.tb_mode RETURNING id_comunidade AS id`, [chat]);
  await pool.query(`INSERT INTO bot_engine.tb_comunidade_bot_setting (fk_id_comunidade, fk_id_bot, presence) VALUES ($1, 'lojarl', 'present')`, [id]);
  const targets = async () => (await call(200, 'GET', '/lojarl/summary?botId=lojarl')).targets.filter(({ chatId }) => String(chatId) === chat).length;
  assert.equal(await targets(), 1);
  await pool.query(`UPDATE bot_engine.tb_bot_channel SET chat_id = $1 WHERE fk_id_bot = 'lojarl'`, [chat]);
  assert.equal(await targets(), 1);
  await pool.query(`UPDATE bot_engine.tb_bot_channel SET chat_id = -100777 WHERE fk_id_bot = 'lojarl'`);
  await pool.query(`UPDATE bot_engine.tb_comunidade_bot_setting SET presence = 'absent' WHERE fk_id_comunidade = $1`, [id]);
  assert.equal(await targets(), 0);
});

test('the panel only reaches bots of this kind, and only the ones the person manages', options, async () => {
  const before = (await pool.query(`SELECT config_data FROM bot_engine.tb_bot WHERE id_bot = 'guardaoi'`)).rows[0];
  await call(404, 'PUT', '/lojarl/settings?botId=guardaoi', { autoPostChannel: false, autoPostGroups: false, postAllPages: true });
  assert.deepEqual((await pool.query(`SELECT config_data FROM bot_engine.tb_bot WHERE id_bot = 'guardaoi'`)).rows[0], before);

  const { rows: [{ id }] } = await pool.query(
    `INSERT INTO iam.tb_user (fk_id_role, status) SELECT id_role, 'active' FROM iam.tb_role WHERE is_admin AND NOT is_owner LIMIT 1 RETURNING id_user AS id`);
  await pool.query(`INSERT INTO iam.tb_user_permission (fk_id_user, fk_id_permission, target_type, target_id) SELECT $1, id_permission, 'bot', 'guardaoi' FROM iam.tb_permission WHERE code = 'bots.manage'`, [id]);
  const token = jwt.sign({ sub: id, role: 'Administrador' }, 'lojarl-test');
  await call(403, 'GET', '/lojarl/summary?botId=lojarl', undefined, token);
  await call(403, 'GET', '/lojarl/summary', undefined, token);
  await pool.query(`UPDATE iam.tb_user_permission SET target_id = 'lojarl' WHERE fk_id_user = $1`, [id]);
  await call(200, 'GET', '/lojarl/summary?botId=lojarl', undefined, token);
});
