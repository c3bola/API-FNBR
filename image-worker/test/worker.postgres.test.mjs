// Requer um banco local descartável criado por `npm run db:reset` na API:
// WORKER_TEST_DATABASE=<nome igual a DB_NAME> node --test test/worker.postgres.test.mjs
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, beforeEach, test } from 'node:test';
import pg from 'pg';

const enabled = Boolean(process.env.WORKER_TEST_DATABASE) && process.env.WORKER_TEST_DATABASE === process.env.DB_NAME
  && ['127.0.0.1', 'localhost'].includes(process.env.DB_HOST);
const options = { skip: !enabled && 'WORKER_TEST_DATABASE não configurado' };

let pool; let gateway; let first; let second; let template;
const received = [];
let reply = () => 200;

async function parse(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const type = request.headers['content-type'];
  const body = new Response(Buffer.concat(chunks), { headers: { 'content-type': type } });
  if (!type.startsWith('multipart/form-data')) return { metadata: await body.json() };
  const form = await body.formData();
  return { metadata: JSON.parse(form.get('metadata')), file: form.get('file') };
}
const create = async (extra = {}) => {
  const job = {
    bot_id: 'fortme', command: 'sprite', kind: 'card', telegram_chat_id: -100, telegram_user_id: 7, telegram_command_message_id: 5, telegram_temporary_message_id: 6,
    fk_id_template_version: template, payload: { fields: { 'elemental.name': 'Pato' }, images: {} }, caption: '<b>Pato</b>', buttons: JSON.stringify([[{ text: 'A', callback_data: 'noop' }]]), ...extra };
  const keys = Object.keys(job);
  const { rows } = await pool.query(
    `INSERT INTO gamification.tb_fortme_async_job (${keys}) VALUES (${keys.map((_, index) => `$${index + 1}`)}) RETURNING id_job`, Object.values(job));
  return rows[0].id_job;
};
const read = async (id) => (await pool.query('SELECT status, attempt_count, error_message, lease_expires_at, next_attempt_at > NOW() AS waiting FROM gamification.tb_fortme_async_job WHERE id_job = $1', [id])).rows[0];
const skipWait = (id) => pool.query(`UPDATE gamification.tb_fortme_async_job SET next_attempt_at = NOW(), lease_expires_at = NULL WHERE id_job = $1`, [id]);

before(async () => {
  if (!enabled) return;
  gateway = http.createServer(async (request, response) => {
    const call = { ...await parse(request), authorization: request.headers.authorization, url: request.url };
    received.push(call);
    response.writeHead(reply(call)).end('{}');
  }).listen(0, '127.0.0.1');
  await new Promise((resolve) => gateway.once('listening', resolve));
  Object.assign(process.env, { GATEWAY_URL: `http://127.0.0.1:${gateway.address().port}`, GATEWAY_SECRET: 'segredo', WORKER_CONCURRENCY: '2' });
  (await import('../dist/fonts.js')).registerFonts();
  const { Worker } = await import('../dist/worker.js');
  [first, second] = [new Worker(), new Worker()];
  pool = new pg.Pool({ host: process.env.DB_HOST, port: process.env.DB_PORT, user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME });
  const { rows } = await pool.query(
    `INSERT INTO bot_engine.tb_render_template_version (fk_id_template, version, width, height, fabric_version, canvas_json)
     SELECT id_template, (SELECT COALESCE(MAX(version), 0) + 1 FROM bot_engine.tb_render_template_version), 60, 90, '7.4.0',
            '{"objects":[{"type":"Textbox","text":"x","width":50,"fontSize":10,"bindField":"elemental.name"}]}'
     FROM bot_engine.tb_render_template WHERE code = 'elemental_card' AND fk_id_bot = 'fortme' RETURNING id_version`);
  template = rows[0].id_version;
});
beforeEach(async () => {
  if (!enabled) return;
  received.length = 0;
  reply = () => 200;
  await pool.query('DELETE FROM gamification.tb_fortme_async_job');
});
after(async () => {
  if (!enabled) return;
  await Promise.all([first.stop(), second.stop(), pool.end(), new Promise((resolve) => gateway.close(resolve))]);
});

test('a job is claimed once, rendered and delivered as a file', options, async () => {
  const id = await create();
  assert.deepEqual((await Promise.all([first.next(), second.next()])).sort(), [false, true]);
  assert.equal(received.length, 1);
  const [{ metadata, file, authorization, url }] = received;
  assert.deepEqual([url, authorization, file.type], ['/internal/fortme/delivery', 'Bearer segredo', 'image/png']);
  assert.deepEqual(metadata, { jobId: id, botId: 'fortme', status: 'ready', chatId: -100, userId: 7, commandMessageId: 5, temporaryMessageId: 6,
    caption: '<b>Pato</b>', buttons: [[{ text: 'A', callback_data: 'noop' }]], ephemeral: false, discardMessage: false });
  // Quem confirma a entrega é o gateway, pela API.
  assert.equal((await read(id)).status, 'ready');
  assert.equal(await first.next(), false);
});

test('bulk jobs wait for people, and failures are retried before giving up', options, async () => {
  await create({ command: 'buildcards', discard_message: true, priority: -1 });
  const urgent = await create();
  await first.next();
  assert.equal(received[0].metadata.jobId, urgent);

  await pool.query('DELETE FROM gamification.tb_fortme_async_job');
  received.length = 0;
  reply = ({ metadata }) => metadata.status === 'failed' ? 200 : 502;
  const id = await create();
  for (const attempt of [1, 2]) {
    await first.next();
    const job = await read(id);
    assert.deepEqual([job.status, job.attempt_count, job.waiting, job.lease_expires_at], ['ready', attempt, true, null]);
    assert.equal(await first.next(), false);
    await skipWait(id);
  }
  await first.next();
  assert.match((await read(id)).error_message, /502/);
  assert.equal((await read(id)).status, 'failed');
  assert.deepEqual(received.map(({ metadata }) => metadata.status), ['ready', 'ready', 'ready', 'failed']);
});

test('permanent problems and abandoned jobs end with a notice', options, async () => {
  const broken = await create({ payload: { fields: {}, images: {} }, kind: 'mosaic' });
  await pool.query(`UPDATE gamification.tb_fortme_async_job SET payload = '{"layout":"categories","bands":[]}' WHERE id_job = $1`, [broken]);
  await first.next();
  assert.deepEqual([(await read(broken)).status, received[0].metadata.status], ['failed', 'failed']);

  const refused = await create();
  reply = ({ metadata }) => metadata.status === 'failed' ? 200 : 422;
  await first.next();
  assert.deepEqual([(await read(refused)).status, (await read(refused)).attempt_count], ['failed', 1]);

  const abandoned = await create({ status: 'processing', attempt_count: 3, lease_expires_at: new Date(Date.now() + 60_000) });
  assert.equal(await first.next(), false);
  await pool.query(`UPDATE gamification.tb_fortme_async_job SET lease_expires_at = NOW() - INTERVAL '1 second' WHERE id_job = $1`, [abandoned]);
  await first.next();
  assert.deepEqual([(await read(abandoned)).status, received.at(-1).metadata.status], ['failed', 'failed']);
});
