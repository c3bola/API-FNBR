// Combos do FortMe, códigos de apoiador e as páginas do site. Requer um banco local descartável criado por `npm run db:reset`:
// CORE_TEST_DATABASE=<nome igual a DB_NAME> node --test test/combos.postgres.test.cjs
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { once } = require('node:events');
const { after, before, test } = require('node:test');

const enabled = Boolean(process.env.CORE_TEST_DATABASE)
  && process.env.CORE_TEST_DATABASE === process.env.DB_NAME
  && ['127.0.0.1', 'localhost'].includes(process.env.DB_HOST);
const options = { skip: !enabled && 'CORE_TEST_DATABASE não configurado' };

const unique = () => 700000000 + crypto.randomInt(90_000_000);
const tag = `Zz${unique()}`;
const plan = { months: 1, paymentMethod: 'pix', amount: 3, registeredBy: null };
let pool; let server; let base; let admin; let vips; let messageId = 1000;

async function call(status, method, url, body, token) {
  const response = await fetch(base + url, {
    method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
  const text = await response.text();
  assert.equal(response.status, status, `${method} ${url}: ${text}`);
  return text ? JSON.parse(text) : undefined;
}
const person = (displayName) => { const id = unique(); return { telegramUserId: id, displayName, username: `u${id}` }; };
const send = async (path, user, extra) => (await call(200, 'POST', `/fortme${path}`, {
  botId: 'fortme', correlationId: crypto.randomUUID(), telegramMessageId: ++messageId, telegramChatId: user.telegramUserId, chatType: 'private', ...user, ...extra }, 'service-test')).response;
const combo = (user, text) => send('/commands/combo', user, { arguments: text });
const press = (user, callbackData) => send('/callbacks', user, { callbackData });
const button = (reply, prefix) => reply.replyMarkup.inline_keyboard.flat().map((item) => item.callback_data).find((data) => data.startsWith(prefix));
const idOf = async (user) => (await pool.query(`SELECT fk_id_user AS id FROM iam.tb_user_identity WHERE provider = 'telegram' AND provider_user_id = $1`, [String(user.telegramUserId)])).rows[0].id;
const comboId = (reply) => /_([0-9a-f-]{36})_/.exec(button(reply, 'cb_pub_') ?? button(reply, 'cb_del_'))[1];
const onSite = async () => (await call(200, 'GET', `/elementario/combos?search=${tag}`)).items;

before(async () => {
  if (!enabled) return;
  Object.assign(process.env, {
    NODE_ENV: 'development', JWT_SECRET: 'combos-test', FNBR_API_TOKEN: 'service-test', OPENAPI_VALIDATE_RESPONSES: '1', GATEWAY_URL: 'http://127.0.0.1:9', GATEWAY_SECRET: 'x' });
  ({ pool } = require('../dist/infra/database/postgres.config.js'));
  ({ vipsService: vips } = require('../dist/modules/vips/vips.service.js'));
  const app = require('../dist/apifnbr.js').default;
  await require('../dist/modules/replays/replays.bootstrap.js').registerReplayIngestion(app);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  admin = (await call(200, 'POST', '/auth/mock')).token;
  // Sem modelo publicado o bot responde na hora, em texto. O caminho com imagem tem um teste próprio.
  await pool.query(`UPDATE bot_engine.tb_render_template SET fk_id_published_version = NULL WHERE fk_id_bot = 'fortme' AND code = 'skin_combo'`);
  for (const type of ['outfit', 'backpack', 'pickaxe', 'glider', 'wrap']) for (const name of ['Um', 'Dois']) {
    await pool.query(
      `INSERT INTO cosmetics.tb_cosmetic (fk_id_family, fk_id_type, game_id, name, icon_url)
       SELECT t.fk_id_family, t.id_type, $2, $3, 'https://fortnite-api.com/x.png' FROM cosmetics.tb_cosmetic_type t
       JOIN cosmetics.tb_cosmetic_family f ON f.id_family = t.fk_id_family AND f.code = 'br' WHERE t.code = $1`, [type, `${tag}_${type}_${name}`, `${tag} ${type} ${name}`]);
  }
});

after(async () => {
  if (!enabled) return;
  await new Promise((resolve) => server.close(resolve));
  await pool.query('DELETE FROM cosmetics.tb_combo WHERE name LIKE $1', [`${tag}%`]);
  await pool.query('DELETE FROM cosmetics.tb_cosmetic WHERE name LIKE $1', [`${tag}%`]);
  await pool.end();
});

test('o bot monta o combo, completa o que falta e guarda tudo no histórico', options, async () => {
  const ana = person('Ana <b>');
  assert.match((await combo(ana, '')).text, /Monte o seu combo/);
  const reply = await combo(ana, `${tag} outfit um | ${tag} pickaxe Dois`);
  const shown = reply.text ?? reply.caption;
  assert.match(shown, /Ana &lt;b&gt;/);
  assert.match(shown, new RegExp(`Picareta: <b>${tag} pickaxe Dois`));
  for (const label of ['Acessório', 'Asa-delta', 'Envelopamento']) assert.match(shown, new RegExp(`${label}: <b>`));

  const mixed = await press(ana, button(reply, 'cb_mix_'));
  assert.match(mixed.text ?? mixed.caption, new RegExp(`Picareta: <b>${tag} pickaxe Dois`));
  assert.notEqual(comboId(mixed), comboId(reply));

  const { items, total } = await call(200, 'GET', `/contents/combos?search=${ana.username}`, undefined, admin);
  assert.deepEqual([total, items.every((item) => item.items.length === 5 && !item.publishedAt)], [2, true]);
});

test('só membros do Clubinho publicam, e o combo acompanha a assinatura', options, async () => {
  const [bia, caio] = [person('Bia'), person('Caio')];
  const reply = await combo(bia, `${tag} outfit um`);
  const id = comboId(reply);
  assert.match((await press(bia, button(reply, 'cb_pub_'))).callbackAnswer.text, /exclusivo/);
  // O botão de outra pessoa não funciona, nem com o dono trocado no texto do botão.
  await combo(caio, `${tag} outfit dois`);
  await press(caio, `cb_pub_${id}_${caio.telegramUserId}`);
  assert.equal((await pool.query('SELECT published_at FROM cosmetics.tb_combo WHERE id_combo = $1', [id])).rows[0].published_at, null);

  const userId = await idOf(bia);
  await vips.registerPayment({ ...plan, userId });
  const published = await press(bia, button(reply, 'cb_pub_'));
  assert.match(published.callbackAnswer.text, /publicado/);
  assert.equal((await onSite()).length, 0, 'sem imagem ainda não aparece');
  await pool.query(`UPDATE cosmetics.tb_combo SET image_url = '/uploads/assets/teste' WHERE id_combo = $1`, [id]);
  const [item] = await onSite();
  assert.deepEqual([item.id, item.author.name, item.items.map((entry) => entry.type)], [id, 'Bia', ['Skin', 'Acessório', 'Picareta', 'Asa-delta', 'Envelopamento']]);

  await call(200, 'PUT', `/contents/combos/${id}`, { isHidden: true }, admin);
  assert.equal((await onSite()).length, 0);
  assert.match((await press(bia, `cb_pub_${id}_${bia.telegramUserId}`)).callbackAnswer.text, /retirado do site pela equipe/);
  await call(200, 'PUT', `/contents/combos/${id}`, { isHidden: false }, admin);
  assert.equal((await onSite()).length, 1);

  await pool.query('UPDATE economy.tb_subscription SET start_date = start_date - 60, end_date = end_date - 60 WHERE fk_id_user = $1', [userId]);
  assert.equal((await onSite()).length, 0, 'assinatura vencida');
  assert.equal((await call(200, 'GET', `/contents/combos?search=${bia.username}`, undefined, admin)).items[0].isMember, false);
});

test('a página de apoiadores lista os membros e só conta quem prefere não aparecer', options, async () => {
  const [duda, eva] = [person(`Duda ${tag}`), person(`Eva ${tag}`)];
  for (const user of [duda, eva]) { await combo(user, ''); await vips.registerPayment({ ...plan, userId: await idOf(user) }); }
  const names = async () => { const page = await call(200, 'GET', '/elementario/supporters'); return { total: page.total, names: page.members.map((item) => item.name) }; };
  const first = await names();
  assert.ok(first.names.includes(duda.displayName) && first.names.includes(eva.displayName));
  await pool.query(
    `INSERT INTO gamification.tb_elemental_user_config (fk_id_user, ranking_enabled) VALUES ($1, FALSE) ON CONFLICT (fk_id_user) DO UPDATE SET ranking_enabled = FALSE`, [await idOf(eva)]);
  const second = await names();
  assert.equal(second.total, first.total);
  assert.ok(second.names.includes(duda.displayName) && !second.names.includes(eva.displayName));
});

test('os códigos de apoiador aparecem só onde foram marcados', options, async () => {
  const code = `COD${unique()}`;
  await call(401, 'POST', '/contents/supporter-codes', { code, ownerName: 'X', placements: ['footer'] });
  const created = await call(201, 'POST', '/contents/supporter-codes', { code: ` ${code} `, ownerName: 'Pessoa', placements: ['footer', 'supporters'], sortOrder: 5 }, admin);
  assert.deepEqual([created.code, created.placements], [code, ['footer', 'supporters']]);
  await call(409, 'POST', '/contents/supporter-codes', { code: code.toLowerCase(), ownerName: 'Outra', placements: [] }, admin);
  await call(400, 'POST', '/contents/supporter-codes', { code: 'OUTRO', ownerName: 'Outra', placements: ['lugar'] }, admin);
  const find = async () => (await call(200, 'GET', '/elementario/supporter-codes')).find((item) => item.code === code);
  assert.deepEqual((await find()).placements, ['footer', 'supporters']);
  await call(200, 'PUT', `/contents/supporter-codes/${created.id}`, { code, ownerName: 'Pessoa', placements: ['footer'], isActive: false }, admin);
  assert.equal(await find(), undefined);
  await call(204, 'DELETE', `/contents/supporter-codes/${created.id}`, undefined, admin);
  await call(404, 'DELETE', `/contents/supporter-codes/${created.id}`, undefined, admin);
});

test('com o modelo publicado, a imagem é pedida ao worker com a raridade da skin', options, async () => {
  await pool.query(`DELETE FROM bot_engine.tb_render_template WHERE fk_id_bot = 'fortme' AND code = 'skin_combo'`);
  await require('../dist/modules/render/render.service.js').renderService.ensureFortmeDefaults();
  const reply = await combo(person('Gil'), `${tag} outfit um`);
  assert.match(reply.text, /Gerando imagem/);
  const { rows: [job] } = await pool.query('SELECT * FROM gamification.tb_fortme_async_job ORDER BY created_at DESC LIMIT 1');
  const stored = JSON.stringify(job);
  assert.match(stored, /"variant":"Common"/);
  assert.match(stored, new RegExp(`"combo.name":"${tag} outfit Um"`));
  assert.match(stored, /cb_pub_/);
});
