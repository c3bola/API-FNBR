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
  // Um banco novo não tem os tipos, que chegam com o catálogo importado.
  await pool.query(`INSERT INTO cosmetics.tb_cosmetic_family (code, name) VALUES ('br', 'br') ON CONFLICT DO NOTHING`);
  await pool.query(`INSERT INTO cosmetics.tb_cosmetic_type (fk_id_family, code) SELECT id_family, UNNEST($1::text[]) FROM cosmetics.tb_cosmetic_family WHERE code = 'br' ON CONFLICT DO NOTHING`,
    [['outfit', 'backpack', 'pickaxe', 'glider', 'wrap', 'sidekick', 'petcarrier']]);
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

test('a página de apoiadores lista os membros ordenados por valor pago e tempo assinando, e só conta quem prefere não aparecer', options, async () => {
  const [duda, eva, caio] = [person(`Duda ${tag}`), person(`Eva ${tag}`), person(`Caio ${tag}`)];
  for (const user of [duda, eva, caio]) await combo(user, '');
  // Caio pagou menos (R$ 10 em 1 mês), Duda pagou R$ 20 em 2 meses e Eva pagou R$ 20 em 1 mês: Duda deve vir antes de Eva, e ambas antes de Caio.
  await vips.registerPayment({ ...plan, userId: await idOf(caio), amount: 10, months: 1 });
  await vips.registerPayment({ ...plan, userId: await idOf(eva), amount: 20, months: 1 });
  await vips.registerPayment({ ...plan, userId: await idOf(duda), amount: 20, months: 2 });
  const names = async () => { const page = await call(200, 'GET', '/elementario/supporters'); return { total: page.total, names: page.members.map((item) => item.name) }; };
  const first = await names();
  const mine = first.names.filter((name) => [duda.displayName, eva.displayName, caio.displayName].includes(name));
  assert.deepEqual(mine, [duda.displayName, eva.displayName, caio.displayName]);
  await pool.query(
    `INSERT INTO gamification.tb_elemental_user_config (fk_id_user, ranking_enabled) VALUES ($1, FALSE) ON CONFLICT (fk_id_user) DO UPDATE SET ranking_enabled = FALSE`, [await idOf(eva)]);
  const second = await names();
  assert.equal(second.total, first.total);
  assert.ok(second.names.includes(duda.displayName) && !second.names.includes(eva.displayName));
});

test('cada lugar do site mostra os códigos da sua regra: todos, um fixo, um sorteado ou um grupo', options, async (t) => {
  const { rows: rules } = await pool.query('SELECT placement, mode, code_ids FROM economy.tb_supporter_placement');
  t.after(() => Promise.all(rules.map((rule) => pool.query(
    'UPDATE economy.tb_supporter_placement SET mode = $2, code_ids = $3 WHERE placement = $1', [rule.placement, rule.mode, rule.code_ids]))));
  const [code, other] = [`COD${unique()}`, `COD${unique()}`];
  await call(401, 'POST', '/contents/supporter-codes', { code, ownerName: 'X' });
  const created = await call(201, 'POST', '/contents/supporter-codes', { code: ` ${code} `, ownerName: 'Pessoa', sortOrder: 5 }, admin);
  const second = await call(201, 'POST', '/contents/supporter-codes', { code: other, ownerName: 'Outra', sortOrder: 6 }, admin);
  assert.equal(created.code, code);
  await call(409, 'POST', '/contents/supporter-codes', { code: code.toLowerCase(), ownerName: 'Outra' }, admin);
  await call(400, 'POST', '/contents/supporter-codes', { code: 'OUTRO', ownerName: 'Outra', placements: ['lugar'] }, admin);

  const rule = (placement, body, status = 200) => call(status, 'PUT', `/contents/supporter-placements/${placement}`, body, admin);
  const shown = async (placement) => (await call(200, 'GET', `/elementario/supporter-codes?placement=${placement}`)).map((item) => item.code);
  await call(401, 'PUT', '/contents/supporter-placements/footer', { mode: 'all' });
  await rule('footer', { mode: 'fixed', codeIds: [second.id, created.id] });
  assert.deepEqual(await shown('footer'), [other]);
  await rule('supporters', { mode: 'group', codeIds: [second.id, created.id] });
  assert.deepEqual(await shown('supporters'), [code, other], 'na ordem dos códigos');
  await rule('combos', { mode: 'random', codeIds: [created.id, second.id] });
  const drawn = new Set();
  for (let index = 0; index < 30; index += 1) for (const item of await shown('combos')) drawn.add(item);
  assert.deepEqual([...drawn].sort(), [code, other].sort());
  await rule('footer', { mode: 'group', codeIds: [] }, 400);
  await rule('footer', { mode: 'fixed', codeIds: [999999999] }, 400);

  const all = await call(200, 'GET', '/contents/supporter-placements', undefined, admin);
  assert.deepEqual(all.find((item) => item.placement === 'footer'), { placement: 'footer', mode: 'fixed', codeIds: [second.id] });
  const find = async () => (await call(200, 'GET', '/elementario/supporter-codes')).find((item) => item.code === code);
  assert.deepEqual((await find()).placements.filter((item) => item !== 'card'), ['supporters', 'combos']);

  await call(200, 'PUT', `/contents/supporter-codes/${created.id}`, { code, ownerName: 'Pessoa', isActive: false }, admin);
  assert.equal(await find(), undefined);
  assert.deepEqual(await shown('supporters'), [other], 'desativado sai de todos os lugares');
  await call(204, 'DELETE', `/contents/supporter-codes/${created.id}`, undefined, admin);
  await call(404, 'DELETE', `/contents/supporter-codes/${created.id}`, undefined, admin);
  assert.deepEqual((await call(200, 'GET', '/contents/supporter-placements', undefined, admin)).find((item) => item.placement === 'supporters').codeIds, [second.id]);
  await call(204, 'DELETE', `/contents/supporter-codes/${second.id}`, undefined, admin);
});

test('com o modelo publicado, a imagem é pedida ao worker com a raridade da skin', options, async (t) => {
  // Publicar os padrões mexe nos outros modelos do FortMe: o estado deles volta ao fim, para não afetar as outras suítes.
  const { rows: before } = await pool.query(`SELECT id_template, fk_id_published_version FROM bot_engine.tb_render_template WHERE fk_id_bot = 'fortme' AND code <> 'skin_combo'`);
  t.after(() => Promise.all(before.map((row) => pool.query(
    'UPDATE bot_engine.tb_render_template SET fk_id_published_version = $2 WHERE id_template = $1', [row.id_template, row.fk_id_published_version]))));
  await pool.query(`DELETE FROM bot_engine.tb_render_template WHERE fk_id_bot = 'fortme' AND code = 'skin_combo'`);
  await require('../dist/modules/render/render.service.js').renderService.ensureAllDefaults();
  const reply = await combo(person('Gil'), `${tag} outfit um`);
  assert.match(reply.text, /Gerando imagem/);
  const { rows: [job] } = await pool.query('SELECT * FROM gamification.tb_fortme_async_job ORDER BY created_at DESC LIMIT 1');
  const stored = JSON.stringify(job);
  assert.match(stored, /"variant":"Common"/);
  assert.match(stored, new RegExp(`"combo.name":"${tag} outfit Um"`));
  assert.match(stored, /cb_pub_/);
});

test('no site, só membros publicam o combo montado, e qualquer conta avalia os dos outros', options, async () => {
  const jwt = require('jsonwebtoken');
  const [carla, davi, eli] = [person('Carla'), person('Davi'), person('Eli')];
  for (const user of [carla, davi, eli]) await combo(user, '');
  const [carlaId, daviId, eliId] = await Promise.all([carla, davi, eli].map(idOf));
  const token = (sub) => jwt.sign({ sub, provider: 'telegram', role: 'Membro' }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const [asCarla, asDavi, asEli] = [carlaId, daviId, eliId].map(token);
  await vips.registerPayment({ ...plan, userId: daviId });

  const outfits = await call(200, 'GET', `/elementario/combo-items?slot=outfit&search=${tag} outfit`);
  assert.deepEqual(outfits.map((item) => [item.slot, item.rarityKey]).slice(0, 2), [['outfit', 'Common'], ['outfit', 'Common']]);
  await call(400, 'GET', '/elementario/combo-items?slot=emote');
  const [pickaxe] = await call(200, 'GET', `/elementario/combo-items?slot=pickaxe&search=${tag} pickaxe dois`);
  const skin = outfits.find((item) => item.name === `${tag} outfit Um`);

  assert.equal((await call(200, 'GET', '/elementario/me', undefined, asCarla)).isClubMember, false);
  assert.equal((await call(200, 'GET', '/elementario/me', undefined, asDavi)).isClubMember, true);
  await call(401, 'POST', '/elementario/me/combos', { itemIds: [skin.id], publish: true });
  await call(403, 'POST', '/elementario/me/combos', { itemIds: [skin.id], publish: true }, asCarla);
  // Sem publicar, qualquer conta gera a imagem com o modelo publicado; sem o modelo, a resposta diz o que falta.
  const template = await pool.query(`SELECT 1 FROM bot_engine.tb_render_template WHERE fk_id_bot = 'fortme' AND code = 'skin_combo' AND fk_id_published_version IS NOT NULL`);
  if (!template.rowCount) await call(409, 'POST', '/elementario/me/combos', { itemIds: [skin.id] }, asCarla);
  await call(400, 'POST', '/elementario/me/combos', { itemIds: [pickaxe.id] }, asDavi);
  await call(400, 'POST', '/elementario/me/combos', { itemIds: outfits.slice(0, 2).map((item) => item.id) }, asDavi);

  const created = await call(201, 'POST', '/elementario/me/combos', { itemIds: [skin.id, pickaxe.id], publish: true }, asDavi);
  assert.ok(created.publishedAt);
  assert.deepEqual(created.items.map((item) => [item.slot, item.isAuto]), [['outfit', false], ['pickaxe', false]], 'no site, só entra o que foi escolhido');
  await call(400, 'GET', '/elementario/combo-preview?itemIds=abc');
  await call(400, 'GET', `/elementario/combo-preview?itemIds=${pickaxe.id}`);
  await pool.query(`UPDATE cosmetics.tb_combo SET image_url = '/uploads/assets/teste' WHERE id_combo = $1`, [created.id]);
  const shown = async (order = 'recent') => (await call(200, 'GET', `/elementario/combos?search=${tag}&order=${order}`)).items.find((item) => item.id === created.id);
  assert.deepEqual((await shown()).rating, { average: null, count: 0 });

  const rate = (as, stars, status = 200) => call(status, 'PUT', `/elementario/me/combos/${created.id}/rating`, { stars }, as);
  await rate(asDavi, 5, 403);
  await rate(asEli, 6, 400);
  await call(401, 'PUT', `/elementario/me/combos/${created.id}/rating`, { stars: 3 });
  assert.deepEqual(await rate(asEli, 4), { stars: 4, rating: { average: 4, count: 1 } });
  assert.deepEqual((await rate(asCarla, 5)).rating, { average: 4.5, count: 2 });
  assert.deepEqual((await rate(asEli, 2)).rating, { average: 3.5, count: 2 });
  assert.deepEqual(await call(200, 'DELETE', `/elementario/me/combos/${created.id}/rating`, undefined, asEli), { stars: null, rating: { average: 5, count: 1 } });
  assert.deepEqual((await shown('top')).rating, { average: 5, count: 1 });

  assert.deepEqual((await call(200, 'GET', '/elementario/me/combos/interactions', undefined, asCarla)).ratings, [{ comboId: created.id, stars: 5 }]);
  assert.ok((await call(200, 'GET', '/elementario/me/combos/interactions', undefined, asDavi)).ownComboIds.includes(created.id));
  const [history] = (await call(200, 'GET', `/contents/combos?search=${davi.username}&status=published`, undefined, admin)).items;
  assert.deepEqual([history.source, history.rating], ['site', { average: 5, count: 1 }]);

  // Outro modelo para o site: a imagem atual fica no ar até a nova ser desenhada, e o /combo do bot não muda.
  const { combosService } = require('../dist/modules/combos/combos.service.js');
  await require('../dist/modules/render/render.service.js').renderService.ensureAllDefaults();
  const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  // Só começa a desenhar depois de conferir que a imagem anterior continua no ar.
  let worker;
  const startWorker = () => setInterval(() => pool.query(`UPDATE bot_engine.tb_render_preview SET status = 'done', image = $1 WHERE status = 'queued'`, [pixel]).catch(() => undefined), 20);
  try {
    const choose = async (templateCode) => (await call(200, 'PUT', '/site-templates/elementario_combo', { templateCode }, admin)).find((item) => item.place === 'elementario_combo');
    const place = await choose('skin_combo_divulgacao');
    assert.ok(place.templateCode === 'skin_combo_divulgacao' && place.pending >= 1);
    assert.equal((await shown()).imageUrl, '/uploads/assets/teste');
    worker = startWorker();
    await combosService.drawPending(created.id);
    const { rows: [saved] } = await pool.query('SELECT image_url AS url, needs_redraw AS stale FROM cosmetics.tb_combo WHERE id_combo = $1', [created.id]);
    assert.deepEqual([saved.url === '/uploads/assets/teste', saved.stale], [false, false]);
    await choose(null);
  } finally {
    clearInterval(worker);
  }

  // Um combo que saiu do site não recebe notas novas.
  await call(200, 'PUT', `/contents/combos/${created.id}`, { isHidden: true }, admin);
  await rate(asEli, 3, 404);
});
