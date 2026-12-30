// Requer um banco local descartável criado por `npm run db:reset`:
// CORE_TEST_DATABASE=<nome igual a DB_NAME> node --test test/patch-notes.postgres.test.cjs
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { after, before, test } = require('node:test');

const enabled = Boolean(process.env.CORE_TEST_DATABASE)
  && process.env.CORE_TEST_DATABASE === process.env.DB_NAME
  && ['127.0.0.1', 'localhost'].includes(process.env.DB_HOST);
const options = { skip: !enabled && 'CORE_TEST_DATABASE não configurado' };
const ID = '2099-01-02-teste';
let server; let base; let pool; let adminToken; let settled;

async function call(method, url, body, token) {
  const response = await fetch(base + url, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
}
const panel = (method, url, body) => call(method, url, body, adminToken);
const deploy = (project, note, id = ID) => call('PUT', `/deploy-notes/${id}/${project}`, { date: '2099-01-02', title: 'Título', summary: 'Resumo', version: '1.0.0', ...note }, 'service-test');
const find = async (search = ID) => (await panel('GET', `/patch-notes?search=${encodeURIComponent(search)}`)).body.notes;

before(async () => {
  if (!enabled) return;
  Object.assign(process.env, { NODE_ENV: 'development', JWT_SECRET: 'notes-test', FNBR_API_TOKEN: 'service-test', OPENAPI_VALIDATE_RESPONSES: '1' });
  ({ pool } = require('../dist/infra/database/postgres.config.js'));
  ({ auditSettled: settled } = require('../dist/modules/audit/audit.middleware.js'));
  await pool.query('DELETE FROM audit.tb_patch_note WHERE id_note LIKE $1', ['2099%']);
  server = require('../dist/apifnbr.js').default.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  adminToken = (await call('POST', '/auth/mock')).body.token;
});
after(async () => {
  if (!enabled) return;
  await settled();
  await pool.query('DELETE FROM audit.tb_patch_note WHERE id_note LIKE $1', ['2099%']);
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

test('the notes that lived in the code of the panel are in the database, in the same order', options, async () => {
  const { body } = await panel('GET', '/patch-notes');
  assert.deepEqual(body.notes.slice(0, 3).map((note) => note.id), ['2026-12-30-deploys', '2026-12-29-lojas', '2026-12-29-beneficios']);
  assert.deepEqual(body.notes[0].versions.map(({ project, version }) => `${project} ${version}`), ['api 1.75.0', 'gateway 1.12.0', 'panel 1.60.2']);
  assert.equal(body.notes[0].todo.length, 3);
});

test('the projects of a delivery form one note, and sending again changes nothing', options, async () => {
  assert.equal((await deploy('panel', { news: [{ title: 'Tela', now: 'Nova' }] })).body.result, 'created');
  assert.equal((await deploy('api', { version: '2.0.0', news: [{ title: 'Regra', before: 'a', now: 'b' }], todo: ['Conferir 100%'] })).body.result, 'updated');
  assert.equal((await deploy('api', { version: '2.0.0', news: [{ title: 'Regra', before: 'a', now: 'b' }], todo: ['Conferir 100%'] })).body.result, 'unchanged');
  const [note, ...others] = await find();
  assert.equal(others.length, 0);
  assert.deepEqual([note.versions.map((item) => item.project), note.news.map((item) => item.title), note.revision], [['api', 'panel'], ['Regra', 'Tela'], 2]);
  assert.deepEqual((await find('conferir 100%')).map((item) => item.id), [ID]);
});

test('a correction is never replaced, and a project published later still adds its part', options, async () => {
  const [note] = await find();
  const edit = { revision: note.revision, title: 'Corrigido', summary: 'Outro', todo: [], news: [note.news[0]], rules: [], fixes: [] };
  const saved = await panel('PUT', `/patch-notes/${ID}`, edit);
  assert.deepEqual([saved.status, saved.body.title, saved.body.news.length, Boolean(saved.body.editedAt)], [200, 'Corrigido', 1, true]);
  assert.equal((await panel('PUT', `/patch-notes/${ID}`, edit)).status, 409, 'a revisão antiga não salva por cima');
  assert.equal((await deploy('panel', { title: 'Do arquivo', news: [{ title: 'Tela', now: 'Mudou' }] })).body.result, 'kept');
  assert.equal((await deploy('gateway', { version: '3.0.0', fixes: [{ title: 'Bot', now: 'ok' }] })).body.result, 'updated');
  const [current] = await find();
  assert.deepEqual([current.title, current.news.length, current.fixes.map((item) => item.title), current.versions.length], ['Corrigido', 1, ['Bot'], 3]);
  await settled();
  const { body } = await panel('GET', '/audit/events?area=system');
  assert.deepEqual([body.events[0].summary, body.events[0].target], ['Corrigiu um patch note', 'Corrigido']);
});

test('bad files, unknown notes and other tokens are refused', options, async () => {
  assert.equal((await deploy('panel', { version: 'x' })).status, 400);
  assert.equal((await deploy('site', {})).status, 400);
  assert.equal((await deploy('panel', {}, 'sem-data')).status, 400);
  assert.equal((await deploy('panel', { news: [{ title: 'a', now: 'b', link: { label: 'x', route: 'https://fora' } }] })).status, 400);
  assert.equal((await call('PUT', `/deploy-notes/${ID}/panel`, {}, adminToken)).status, 401);
  assert.equal((await call('GET', '/patch-notes', undefined, 'service-test')).status, 401);
  assert.equal((await panel('PUT', '/patch-notes/2099-nada', { revision: 1, title: 'a', summary: 'b', todo: [], news: [], rules: [], fixes: [] })).status, 404);
});
