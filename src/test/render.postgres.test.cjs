// Cópias de modelos, prévia e biblioteca de imagens. Requer o mesmo banco local descartável de panel.postgres.test.cjs.
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { after, before, test } = require('node:test');

const enabled = Boolean(process.env.CORE_TEST_DATABASE) && process.env.CORE_TEST_DATABASE === process.env.DB_NAME
  && ['127.0.0.1', 'localhost'].includes(process.env.DB_HOST);
const options = { skip: !enabled && 'CORE_TEST_DATABASE não configurado' };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

let server; let base; let pool; let token; let adaptFields; let fieldsOf; let defaultTemplateByCode;
async function call(status, method, url, body) {
  const isForm = body instanceof FormData;
  const response = await fetch(base + url, {
    method, headers: { authorization: `Bearer ${token}`, ...(body && !isForm ? { 'content-type': 'application/json' } : {}) }, body: isForm ? body : body && JSON.stringify(body) });
  const text = await response.text();
  assert.equal(response.status, status, text.slice(0, 400));
  return text ? JSON.parse(text) : undefined;
}
const template = async (code) => (await call(200, 'GET', '/render-templates?botId=fortme')).find((item) => item.code === code);
const grid = (mosaicTheme) => ({ objects: [{ type: 'Image', src: '', customType: 'mosaic_grid', bindField: 'mosaic.grid', width: 400, height: 300, mosaicTheme }] });

before(async () => {
  if (!enabled) return;
  Object.assign(process.env, { NODE_ENV: 'development', JWT_SECRET: 'render-test', FNBR_API_TOKEN: 'service-test', OPENAPI_VALIDATE_RESPONSES: '1' });
  ({ pool } = require('../dist/infra/database/postgres.config.js'));
  server = require('../dist/apifnbr.js').default.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  ({ adaptFields, fieldsOf } = require('../dist/modules/render/template-fields.js'));
  ({ defaultTemplateByCode } = require('../dist/modules/render/default-templates.js'));
  token = (await (await fetch(`${base}/auth/mock`, { method: 'POST' })).json()).token;
});
after(async () => {
  if (!enabled) return;
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

test('a copy keeps the data of its source, stays unpublished and can only be deleted when unused', options, async () => {
  const origin = await template('garden_cover');
  assert.equal(origin.baseCode, 'garden_cover');
  const copy = await call(201, 'POST', `/render-templates/${origin.id}/copy`, { name: 'Capa de Natal', source: 'latest' });
  assert.deepEqual([copy.baseCode, copy.publishedVersion, copy.latest.version, copy.name], ['garden_cover', null, 1, 'Capa de Natal']);
  assert.notEqual(copy.code, 'garden_cover');
  // A cópia de uma cópia continua ligada ao modelo original.
  const second = await call(201, 'POST', `/render-templates/${copy.id}/copy`, { name: 'Outra', source: 'default' });
  assert.equal(second.baseCode, 'garden_cover');
  await call(201, 'POST', `/render-templates/${copy.id}/reset-default`);
  await call(200, 'POST', `/render-templates/${copy.id}/publish`, { version: 1 });

  const { rows: [command] } = await pool.query(
    `SELECT c.id_command AS id, c.response_config AS config FROM bot_engine.tb_command c JOIN bot_engine.tb_module m ON m.id_module = c.fk_id_module
     WHERE m.fk_id_bot = 'fortme' AND c.command_trigger = '/jardim'`);
  await pool.query('UPDATE bot_engine.tb_command SET response_config = $2 WHERE id_command = $1', [command.id, JSON.stringify({ imageMode: 'fabric', fabricTemplateCode: copy.code })]);
  assert.match((await call(409, 'DELETE', `/render-templates/${copy.id}`)).message, /\/jardim/);
  await pool.query('UPDATE bot_engine.tb_command SET response_config = $2 WHERE id_command = $1', [command.id, JSON.stringify(command.config)]);
  await call(204, 'DELETE', `/render-templates/${copy.id}`);
  await call(204, 'DELETE', `/render-templates/${second.id}`);
  await call(409, 'DELETE', `/render-templates/${origin.id}`);
});

test('the four FortCards designs come with the system, and an untouched earlier default gives way to the classic one', options, async () => {
  const list = async () => (await call(200, 'GET', '/render-templates?botId=fortcards')).filter((item) => item.baseCode === 'fortcards_card');
  const designs = await list();
  assert.deepEqual(designs.map((item) => item.code).sort(), ['fortcards_card', 'fortcards_card_medalha', 'fortcards_card_orbita', 'fortcards_card_poster']);
  assert.ok(designs.every((item) => item.isBuiltIn && item.publishedVersion));
  for (const { id } of designs) await call(409, 'DELETE', `/render-templates/${id}`);
  const { id } = designs.find((item) => item.code === 'fortcards_card_poster');
  const copy = await call(201, 'POST', `/render-templates/${id}/copy`, { name: 'Pôster de Natal', source: 'latest' });
  assert.deepEqual([copy.baseCode, copy.isBuiltIn], ['fortcards_card', false]);
  await call(201, 'POST', `/render-templates/${copy.id}/reset-default`);
  await call(204, 'DELETE', `/render-templates/${copy.id}`);
});

test('the grid settings saved in a template stay inside their limits', options, async () => {
  const { id } = await template('elemental_mosaic');
  const save = (status, theme) => call(status, 'POST', `/render-templates/${id}/versions`, { width: 800, height: 600, fabricVersion: '7.4.0', canvas: grid(theme) });
  const saved = await save(201, { autoColumns: true, itemGap: 10, spriteScale: 1.1 });
  assert.deepEqual(saved.canvas.objects[0].mosaicTheme, { autoColumns: true, itemGap: 10, spriteScale: 1.1 });
  await save(201, { fitBackground: true, border: 0 });
  await save(400, { fitBackground: 1 });
  await save(400, { fitBackground: true, border: 900 });
  await save(400, { maxColumns: 500 });
  await save(400, { itemGap: 'muito' });
  await save(400, { constructor: 1 });
});

test('the preview waits for the worker, saves nothing and reports problems', options, async () => {
  const { id, latestVersion } = await template('garden_cover');
  const draft = { width: 400, height: 10, canvas: { objects: [{ type: 'Rect', width: 10, height: 10 }] } };
  const answer = async (sql) => {
    for (let attempt = 0; attempt < 40; attempt++) {
      const { rowCount } = await pool.query(`UPDATE bot_engine.tb_render_preview SET ${sql} WHERE status = 'queued' AND payload->'fields'->>'garden.user' = 'Colecionador'`);
      if (rowCount) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  const [preview] = await Promise.all([call(200, 'POST', `/render-templates/${id}/preview`, draft), answer(`status = 'done', cell_size = 20, image = '\\x${PNG.toString('hex')}'`)]);
  assert.equal(preview.image, `data:image/png;base64,${PNG.toString('base64')}`);
  assert.equal(preview.warnings.length, 2);
  const [failed] = await Promise.all([call(409, 'POST', `/render-templates/${id}/preview`, draft), answer(`status = 'failed', error_message = 'arte perdida'`)]);
  assert.match(failed.message, /arte perdida/);
  await call(400, 'POST', `/render-templates/${id}/preview`, { ...draft, canvas: { objects: [{ type: 'Image', src: 'https://example.com/a.png' }] } });
  assert.equal((await pool.query('SELECT 1 FROM bot_engine.tb_render_preview')).rowCount, 0);
  assert.equal((await template('garden_cover')).latestVersion, latestVersion);
});

test('the library lists uploads and only imports images of the catalogue', options, async () => {
  const form = new FormData();
  // Bytes próprios: a biblioteca não duplica arquivos iguais, e outro teste pode já ter enviado o mesmo PNG com outro nome.
  form.append('file', new Blob([PNG, String(Date.now())], { type: 'image/png' }), 'Arte de teste.png');
  const asset = await call(201, 'POST', '/render-assets', form);
  const page = await call(200, 'GET', '/render-assets?search=arte%20de%20TESTE&limit=5');
  assert.ok(page.data.some((item) => item.id === asset.id && item.reference === `asset://${asset.id}`));
  assert.equal((await call(200, 'GET', '/render-assets?search=inexistente-zzz')).pagination.total, 0);
  await call(404, 'POST', '/render-assets/from-cosmetic', { cosmeticId: 2000000000 });
});

test('a template copied to another bot shows the data of the chosen template there', options, async () => {
  const skin = await template('fortme_skin');
  assert.match((await call(409, 'POST', `/render-templates/${skin.id}/copy`, { name: 'Sem par', source: 'default', targetBotId: 'fortcards' })).message, /Escolha qual modelo/);
  const copy = await call(201, 'POST', `/render-templates/${skin.id}/copy`, { name: 'Skin no FortCards', source: 'default', targetBotId: 'fortcards', targetBaseCode: 'fortcards_card' });
  assert.deepEqual([copy.botId, copy.baseCode, copy.publishedVersion], ['fortcards', 'fortcards_card', null]);
  const known = fieldsOf([defaultTemplateByCode('fortcards_card').canvas]).fields;
  const { fields } = fieldsOf([copy.latest.canvas]);
  assert.ok(fields.has('card.name') && ![...fields].some((field) => field.startsWith('skin.')));
  assert.deepEqual([...fields].filter((field) => !known.has(field)), []);
  // O modelo de origem não muda.
  assert.deepEqual((await template('fortme_skin')).latest, skin.latest);
  await call(204, 'DELETE', `/render-templates/${copy.id}`);
});

test('a layer without a pair in the other bot becomes fixed text, and an image leaves', options, () => {
  const canvas = { objects: [
    { type: 'Textbox', bindField: 'skin.name', customName: 'Nome' }, { type: 'Textbox', bindField: 'skin.votes', customName: 'Votos' }, { type: 'Image', bindField: 'skin.banner' },
    { type: 'Rect', showFor: ['Epic'] }, { type: 'Group', objects: [{ type: 'Image', bindField: 'skin.image' }] }, { type: 'Rect', showIf: 'skin.set' }] };
  const { objects } = adaptFields(canvas, { fields: new Set(['card.name', 'card.image']), hasRarity: false });
  assert.deepEqual(objects, [
    { type: 'Textbox', customName: 'Nome', bindField: 'card.name' }, { type: 'Textbox', customName: 'Votos (sem campo)', bindField: null },
    { type: 'Group', objects: [{ type: 'Image', bindField: 'card.image' }] }, { type: 'Rect' }]);
});

test('an image says where it is used, is renamed, replaced everywhere and only deleted in use when forced', options, async () => {
  // Um PNG de verdade para o começo do arquivo; os bytes do fim só o tornam outro.
  const upload = async (extra, name, method = 'POST', url = '/render-assets', status = 201) => {
    const form = new FormData();
    form.append('file', new Blob([Buffer.concat([PNG, Buffer.from(extra)])], { type: 'image/png' }), name);
    return call(status, method, url, form);
  };
  const first = await upload(`a${process.pid}`, 'capa.png');
  const missing = '00000000-0000-4000-8000-000000000000';
  await call(404, 'GET', `/render-assets/${missing}/usage`);
  assert.deepEqual(await call(200, 'GET', `/render-assets/${first.id}/usage`), { total: 0, places: [] });

  const { rows: [season] } = await pool.query(`INSERT INTO gamification.tb_elemental_season (code, name, image_url) VALUES ('midia-' || $1, 'Temporada da mídia', $2) RETURNING id_season AS id`, [String(process.pid), first.url]);
  const { rows: [content] } = await pool.query(
    `INSERT INTO gamification.tb_fortme_content (fk_id_feature, name, source_url, telegram_file_id) SELECT id_feature, 'Skin da mídia', $1, 'arquivo-velho' FROM gamification.tb_fortme_feature LIMIT 1 RETURNING id_content AS id`, [first.url]);
  const origin = await template('garden_cover');
  const copy = await call(201, 'POST', `/render-templates/${origin.id}/copy`, { name: 'Com imagem', source: 'latest' });
  const canvas = { objects: [{ type: 'Image', src: first.reference, left: 0, top: 0, width: 1, height: 1 }] };
  await call(201, 'POST', `/render-templates/${copy.id}/versions`, { width: 100, height: 100, fabricVersion: '7.4.0', canvas });
  await call(200, 'POST', `/render-templates/${copy.id}/publish`, { version: 2 });

  const usage = await call(200, 'GET', `/render-assets/${first.id}/usage`);
  assert.equal(usage.total, 3);
  assert.deepEqual(usage.places.map(({ kind }) => kind).sort(), ['Conteúdo do FortMe', 'Modelo do Fabric', 'Temporada de elementais']);
  assert.match((await call(409, 'DELETE', `/render-assets/${first.id}`)).message, /3 lugares/);

  await call(400, 'PATCH', `/render-assets/${first.id}`, { fileName: '   ' });
  assert.deepEqual([(await call(200, 'PATCH', `/render-assets/${first.id}`, { fileName: 'Capa nova.png' })).fileName], ['Capa nova.png']);

  await upload(`a${process.pid}`, 'igual.png', 'PUT', `/render-assets/${first.id}/file`, 409);
  const second = await upload(`b${process.pid}`, 'outra.png', 'PUT', `/render-assets/${first.id}/file`, 200);
  assert.notEqual(second.id, first.id);
  assert.equal(second.fileName, 'Capa nova.png');
  await call(404, 'GET', `/render-assets/${first.id}/usage`);
  const state = async () => ({
    season: (await pool.query('SELECT image_url AS url FROM gamification.tb_elemental_season WHERE id_season = $1', [season.id])).rows[0].url,
    content: (await pool.query('SELECT source_url AS url, telegram_file_id AS file FROM gamification.tb_fortme_content WHERE id_content = $1', [content.id])).rows[0] });
  assert.deepEqual(await state(), { season: second.url, content: { url: second.url, file: null } });
  // Uma versão nova no ar é o que faz as imagens prontas serem desenhadas de novo.
  const renewed = await call(200, 'GET', `/render-templates/${copy.id}`);
  assert.deepEqual([renewed.publishedVersion, renewed.latest.canvas.objects[0].src], [3, second.reference]);
  const after = await call(200, 'GET', `/render-assets/${second.id}/usage`);
  assert.deepEqual([after.total, after.places.filter(({ isOld }) => isOld).length], [4, 1]);

  await call(204, 'DELETE', `/render-assets/${second.id}?force=true`);
  assert.deepEqual(await state(), { season: null, content: { url: null, file: null } });
  await call(404, 'DELETE', `/render-assets/${second.id}?force=true`);

  await call(204, 'DELETE', `/render-templates/${copy.id}`);
  await pool.query('DELETE FROM gamification.tb_elemental_season WHERE id_season = $1', [season.id]);
  await pool.query('DELETE FROM gamification.tb_fortme_content WHERE id_content = $1', [content.id]);
});
