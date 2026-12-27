// Álbuns ilustrados: painel, desenho das páginas e site. Requer um banco local descartável criado por `npm run db:reset`:
// CORE_TEST_DATABASE=<nome igual a DB_NAME> node --test test/fortcards-story.postgres.test.cjs
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const jwt = require('jsonwebtoken');
const { after, before, test } = require('node:test');

const enabled = Boolean(process.env.CORE_TEST_DATABASE) && process.env.CORE_TEST_DATABASE === process.env.DB_NAME
  && ['127.0.0.1', 'localhost'].includes(process.env.DB_HOST);
const options = { skip: !enabled && 'CORE_TEST_DATABASE não configurado' };

const tag = `st${crypto.randomInt(1e9)}`;
const uploads = path.join(os.tmpdir(), tag);
let pool; let server; let base; let admin; let stories; let worker; let cards; let outcome = 'done'; let drawn = []; let story;

async function call(status, method, url, body, token = admin) {
  const response = await fetch(base + url, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body && !(body instanceof FormData) ? { 'content-type': 'application/json' } : {}) },
    body: body instanceof FormData ? body : body && JSON.stringify(body) });
  const text = await response.text();
  assert.equal(response.status, status, `${method} ${url}: ${text.slice(0, 500)}`);
  return text ? JSON.parse(text) : undefined;
}
const settings = { title: 'Teste', description: 'Um álbum', chapter: 99, chapterLabel: 'Capítulo 99', isPublished: true, effectsEnabled: true, soundEnabled: false, musicUrl: null, turnSoundUrl: null };
const slot = (code, left = 300) => ({ type: 'Rect', originX: 'center', originY: 'center', left, top: 600, width: 200, height: 273, customType: 'card_slot', cardCode: code });
const save = (page, codes, extra = {}) => call(201, 'POST', `/fortcards/story-pages/${page.id}/versions`, {
  content: { ...page.content, ...extra }, canvas: { objects: [...page.canvas.objects.filter((node) => node.customType !== 'card_slot'), ...codes.map((code, index) => slot(code, 300 + index * 250))] }, publish: true });
const site = (status = 200) => call(status, 'GET', `/fortcards-site/stories/${tag}`, undefined, null);

before(async () => {
  if (!enabled) return;
  Object.assign(process.env, { NODE_ENV: 'development', JWT_SECRET: 'story-test', FNBR_API_TOKEN: 'service-test', OPENAPI_VALIDATE_RESPONSES: '1', UPLOADS_DIR: uploads });
  ({ pool } = require('../dist/infra/database/postgres.config.js'));
  ({ fortcardsStory: stories } = require('../dist/modules/fortcards/fortcards.story.js'));
  server = require('../dist/apifnbr.js').default.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  admin = (await (await fetch(`${base}/auth/mock`, { method: 'POST' })).json()).token;
  // No lugar do image-worker: anota o que chegou e responde.
  worker = setInterval(async () => {
    const { rows } = await pool.query(
      `UPDATE bot_engine.tb_render_preview SET status = $1, image = $2, error_message = 'camada inválida' WHERE status = 'queued' RETURNING payload`, [outcome, Buffer.from(`${tag}${drawn.length}`)]).catch(() => ({ rows: [] }));
    drawn.push(...rows.map((row) => row.payload.fields));
  }, 50);
  await pool.query(`INSERT INTO cosmetics.tb_cosmetic_family (code, name) VALUES ('br', 'br') ON CONFLICT DO NOTHING`);
  await pool.query(`INSERT INTO cosmetics.tb_cosmetic_type (fk_id_family, code) SELECT id_family, 'outfit' FROM cosmetics.tb_cosmetic_family WHERE code = 'br' ON CONFLICT DO NOTHING`);
  await pool.query('UPDATE cosmetics.tb_cosmetic SET intro_chapter = NULL WHERE intro_chapter = 99');
  const { rows } = await pool.query(
    `INSERT INTO cosmetics.tb_cosmetic (fk_id_family, fk_id_type, game_id, name, featured_url, intro_chapter, intro_season)
     SELECT f.id_family, t.id_type, 'CID_' || $1 || n, 'Skin ' || n, 'https://fortnite-api.com/' || n || '.png', 99, '1'
     FROM GENERATE_SERIES(1, 3) n, cosmetics.tb_cosmetic_family f JOIN cosmetics.tb_cosmetic_type t ON t.fk_id_family = f.id_family AND t.code = 'outfit' WHERE f.code = 'br'
     RETURNING id_cosmetic AS id, game_id AS code`, [tag]);
  cards = [];
  for (const { id, code } of rows) cards.push({ code, id: (await call(201, 'POST', '/fortcards/cards', { cosmeticId: id, source: 'itemshop', status: 'available', price: 800 })).id });
});
after(async () => {
  if (!enabled) return;
  clearInterval(worker);
  await pool.query('DELETE FROM gamification.tb_fortcards_story WHERE code = $1', [tag]);
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
  fs.rmSync(uploads, { recursive: true, force: true });
});

test('an album is born with a cover and only goes to the site when it is drawn', options, async () => {
  story = await call(201, 'POST', '/fortcards/stories', { code: tag, ...settings });
  await call(409, 'POST', '/fortcards/stories', { code: tag, ...settings });
  await call(400, 'POST', '/fortcards/stories', { code: 'Com Espaço', ...settings });
  assert.deepEqual([story.isBuiltin, story.pages.length, story.pages[0].isCover, story.coverage.missing.length], [false, 1, true, 3]);
  await site(404);
  for (const layout of ['faixa', 'diagonal']) await call(201, 'POST', `/fortcards/stories/${story.id}/pages`, { layout });
  story = await call(200, 'GET', `/fortcards/stories/${story.id}`);
  const [cover, first, second] = await Promise.all(story.pages.map(({ id }) => call(200, 'GET', `/fortcards/story-pages/${id}`)));
  assert.equal(first.publishedVersion, null, 'página nova é rascunho');
  await save(cover, []);
  await save(first, [cards[0].code, cards[1].code.toUpperCase()], { title: 'Primeira' });
  const saved = await save(second, [cards[0].code, 'CID_Inexistente'], { title: 'Segunda' });
  assert.deepEqual([saved.publishedVersion, saved.latestVersion, saved.isPending, saved.cards.length], [2, 2, true, 1]);
  await site(404);
  await stories.drawPending();
  const live = await site();
  assert.deepEqual(live.pages.map((page) => page.title), ['Teste', 'Primeira', 'Segunda']);
  assert.deepEqual(live.pages[1].slots.map((item) => item.cardId), [cards[0].id, cards[1].id]);
  assert.deepEqual(live.pages[2].slots.map((item) => item.cardId), [cards[0].id, null]);
  assert.deepEqual([live.pages[1].slots[0].x, live.pages[1].slots[0].y], [200, 463.5]);
  assert.equal((await fetch(base.replace('/api/v1', live.pages[1].imageUrl))).status, 200);
  assert.ok((await call(200, 'GET', '/fortcards-site/stories', undefined, null)).some((item) => item.code === tag && item.pages === 2));
  const { coverage } = await call(200, 'GET', `/fortcards/stories/${story.id}`);
  assert.deepEqual([coverage.total, coverage.missing.length, coverage.repeated.length, coverage.unknown.length], [3, 1, 1, 1]);
});

test('a draft never reaches the site, and a published one replaces the image only when it is ready', options, async () => {
  const page = await call(200, 'GET', `/fortcards/story-pages/${story.pages[1].id}`);
  const { content, canvas } = page;
  const draft = await call(201, 'POST', `/fortcards/story-pages/${page.id}/versions`, { content: { ...content, title: 'Rascunho' }, canvas });
  assert.deepEqual([draft.publishedVersion, draft.latestVersion, draft.isPending], [2, 3, false]);
  assert.equal(await stories.drawPending(), 0);
  await call(200, 'POST', `/fortcards/story-pages/${page.id}/publish`, { version: 3 });
  assert.equal((await site()).pages[1].title, 'Primeira', 'a imagem antiga segue no ar');
  assert.equal(await stories.drawPending(), 1);
  assert.equal((await site()).pages[1].title, 'Rascunho');
  await call(404, 'POST', `/fortcards/story-pages/${page.id}/publish`, { version: 99 });
  await call(400, 'POST', `/fortcards/story-pages/${page.id}/versions`, { content, canvas: { objects: [{ type: 'Image', src: 'https://x/y.png' }] } });
});

test('a new order draws the page numbers again, and a page that cannot be drawn does not stop the others', options, async () => {
  const [, first, second] = story.pages;
  drawn = [];
  await call(409, 'PUT', `/fortcards/stories/${story.id}/order`, { pageIds: [second.id] });
  await call(200, 'PUT', `/fortcards/stories/${story.id}/order`, { pageIds: [second.id, first.id] });
  assert.equal(await stories.drawPending(), 2);
  assert.deepEqual(drawn.map((fields) => [fields['page.title'], fields['page.left']]), [['SEGUNDA', '001'], ['RASCUNHO', '003']]);
  await call(200, 'PATCH', `/fortcards/story-pages/${second.id}`, { isHidden: true });
  assert.equal(await stories.drawPending(), 1, 'só a que mudou de número');
  assert.equal((await site()).pages.length, 2);
  await call(404, 'PATCH', `/fortcards/story-pages/${story.pages[0].id}`, { isHidden: true });

  outcome = 'failed';
  await call(200, 'PATCH', `/fortcards/story-pages/${second.id}`, { isHidden: false });
  await stories.drawPending();
  // A que reaparece volta ao mesmo número e já tem a imagem; a outra muda.
  const failed = await call(200, 'GET', `/fortcards/story-pages/${first.id}`);
  assert.match(failed.renderError, /camada inválida/);
  assert.equal(await stories.drawPending(), 0, 'não insiste');
  outcome = 'done';
  await call(200, 'POST', `/fortcards/story-pages/${first.id}/publish`, { version: 3 });
  assert.ok(await stories.drawPending() >= 1, 'publicar de novo tenta de novo');
  assert.equal((await call(200, 'GET', `/fortcards/story-pages/${first.id}`)).renderError, null);
});

test('each person sees the own cards, and a private profile looks missing', options, async () => {
  const { rows: [{ id }] } = await pool.query(`SELECT id_user AS id FROM iam.tb_user LIMIT 1`);
  const token = jwt.sign({ sub: id, role: 'Membro' }, 'story-test');
  await call(200, 'GET', '/fortcards-site/me', undefined, token);
  await pool.query('INSERT INTO gamification.tb_fortcards_album (fk_id_user, fk_id_card, amount) VALUES ($1, $2, 3)', [id, cards[1].id]);
  assert.deepEqual(await call(200, 'GET', `/fortcards-site/me/stories/${tag}`, undefined, token), { cards: [{ id: cards[1].id, amount: 3 }] });
  await call(401, 'GET', `/fortcards-site/me/stories/${tag}`, undefined, null);
  const { handle } = await call(200, 'PATCH', '/fortcards-site/me', { isPublic: false }, token);
  await call(404, 'GET', `/fortcards-site/collectors/${handle}/stories/${tag}`, undefined, null);
  await call(200, 'PATCH', '/fortcards-site/me', { isPublic: true }, token);
  assert.equal((await call(200, 'GET', `/fortcards-site/collectors/${handle}/stories/${tag}`, undefined, null)).cards.length, 1);
});

test('sound only reaches the site when it is on, and only files sent in the panel are accepted', options, async () => {
  const form = new FormData();
  form.set('file', new Blob([Buffer.from('ID3 som')]), 'virar.mp3');
  const { url } = await call(201, 'POST', '/fortcards/story-audio', form);
  const wrong = new FormData();
  wrong.set('file', new Blob(['<html>']), 'virar.mp3');
  await call(415, 'POST', '/fortcards/story-audio', wrong);
  await call(400, 'PUT', `/fortcards/stories/${story.id}`, { ...settings, turnSoundUrl: 'https://x/y.mp3' });
  await call(200, 'PUT', `/fortcards/stories/${story.id}`, { ...settings, turnSoundUrl: url });
  assert.equal((await site()).turnSoundUrl, null);
  await call(200, 'PUT', `/fortcards/stories/${story.id}`, { ...settings, soundEnabled: true, turnSoundUrl: url });
  assert.equal((await site()).turnSoundUrl, url);
  await call(200, 'PUT', `/fortcards/stories/${story.id}`, { ...settings, isPublished: false });
  await site(404);
});

test('the album of chapter 1 comes with the system: created once, restorable and never deleted', options, async () => {
  await stories.ensureDefaults();
  const builtin = (await call(200, 'GET', '/fortcards/stories')).find((item) => item.code === 'capitulo-1');
  assert.deepEqual([builtin.isBuiltin, builtin.pageCount, builtin.cardCount], [true, 78, 533]);
  await call(409, 'DELETE', `/fortcards/stories/${builtin.id}`);
  const { pages } = await call(200, 'GET', `/fortcards/stories/${builtin.id}`);
  await call(409, 'DELETE', `/fortcards/story-pages/${pages[1].id}`);
  const before = await call(200, 'GET', `/fortcards/story-pages/${pages[1].id}`);
  const after = await call(201, 'POST', `/fortcards/story-pages/${pages[1].id}/restore`);
  assert.deepEqual([after.latestVersion, after.publishedVersion], [before.latestVersion + 1, before.publishedVersion]);
  await call(409, 'POST', `/fortcards/story-pages/${story.pages[1].id}/restore`);
  await stories.ensureDefaults();
  assert.equal((await call(200, 'GET', '/fortcards/stories')).filter((item) => item.code === 'capitulo-1').length, 1);
  const copy = await call(201, 'POST', `/fortcards/stories/${story.id}/pages`, { copyFrom: pages[1].id, afterPageId: story.pages[0].id });
  assert.deepEqual([copy.position, copy.cardCodes.length], [1, 0]);
  await call(204, 'DELETE', `/fortcards/story-pages/${copy.id}`);
  await call(204, 'DELETE', `/fortcards/stories/${story.id}`);
});

test('a corrected text reaches the pages nobody edited, and never the ones saved in the panel', options, async () => {
  await stories.ensureDefaults();
  const { id } = (await call(200, 'GET', '/fortcards/stories')).find((item) => item.code === 'capitulo-4');
  const { pages } = await call(200, 'GET', `/fortcards/stories/${id}`);
  const [, untouched, edited] = await Promise.all(pages.slice(0, 3).map((page) => call(200, 'GET', `/fortcards/story-pages/${page.id}`)));
  await call(201, 'POST', `/fortcards/story-pages/${edited.id}/versions`, { content: { ...edited.content, story: 'Do painel' }, canvas: edited.canvas, publish: true });
  await pool.query(`UPDATE gamification.tb_fortcards_story_version SET content = content || '{"story": "Texto antigo"}' WHERE fk_id_page = $1`, [untouched.id]);
  await stories.ensureDefaults();
  await stories.ensureDefaults();
  const [fixed, kept] = await Promise.all([untouched, edited].map((page) => call(200, 'GET', `/fortcards/story-pages/${page.id}`)));
  assert.deepEqual([fixed.content.story, fixed.publishedVersion, fixed.latestVersion], [untouched.content.story, untouched.latestVersion + 1, untouched.latestVersion + 1], 'uma vez só');
  assert.equal(kept.content.story, 'Do painel');
  await pool.query('DELETE FROM gamification.tb_fortcards_story_version WHERE fk_id_page = $1 AND version > $2', [edited.id, edited.latestVersion]);
  await pool.query('UPDATE gamification.tb_fortcards_story_page SET published_version = $2 WHERE id_page = $1', [edited.id, edited.latestVersion]);
});
