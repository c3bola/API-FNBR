const assert = require('node:assert/strict');
const { once } = require('node:events');
const { test } = require('node:test');
const { pool } = require('../dist/infra/database/postgres.config.js');
const { FortmeJobs } = require('../dist/modules/fortme/fortme.jobs.js');
const { registerReplayIngestion } = require('../dist/modules/replays/replays.bootstrap.js');

const jobId = 'c0d5cc9d-cd5d-4bc8-92a1-900000000001';
const correlationId = 'c0d5cc9d-cd5d-4bc8-92a1-900000000002';
const context = { botId: 'fortme', telegramUserId: 123, telegramChatId: 123, chatType: 'private', correlationId };

test('FortMe HTTP routes require service authentication and validate input before touching the database', async (t) => {
  const previous = process.env.FNBR_API_TOKEN;
  process.env.FNBR_API_TOKEN = 'service-test-token';
  const query = t.mock.method(pool, 'query', async () => { throw new Error('unexpected query'); });
  const recorded = t.mock.method(FortmeJobs.prototype, 'recordDeliveryResult', async () => undefined);
  t.mock.method(FortmeJobs.prototype, 'recordTemporaryMessage', async () => ({ discard: false }));
  const app = require('../dist/apifnbr.js').default;
  await registerReplayIngestion(app);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const post = (path, body, token = 'service-test-token') => fetch(`http://127.0.0.1:${server.address().port}/api/v1/fortme${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const status = async (expected, ...args) => assert.equal((await post(...args)).status, expected, args[0]);
  try {
    await status(401, '/commands/help', context, '');
    await status(401, '/commands/help', context, 'wrong');
    await status(401, '/callbacks', context, '');
    await status(401, '/internal/duels/expired', { botId: 'fortme' }, '');
    await status(401, `/internal/jobs/${jobId}/temporary-message`, {}, '');
    await status(401, `/internal/jobs/${jobId}/delivery-result`, {}, '');
    await status(401, '/commands/help', '{', '');

    for (const change of [{ telegramUserId: Number.MAX_SAFE_INTEGER + 1 }, { chatType: 'unknown' }, { correlationId: 'x' }, { arguments: 1 },
      { repliedAssetUrl: 'http://169.254.169.254/latest' }]) {
      await status(400, '/commands/help', { ...context, ...change });
    }
    for (const callbackData of ['', 'x1_attack_1', 'el_cat_abc', 'el_cat_1; DROP', `fortme_heart_${jobId}x`, 'x'.repeat(65)]) {
      await status(400, '/callbacks', { ...context, callbackData });
    }
    assert.equal(query.mock.callCount(), 0);

    const temporary = { jobId, botId: 'fortme', chatId: 123, userId: 123, temporaryMessageId: 5 };
    const accepted = await post(`/internal/jobs/${jobId}/temporary-message`, temporary);
    assert.equal(accepted.status, 200);
    assert.deepEqual(await accepted.json(), { discard: false });
    await status(400, `/internal/jobs/${jobId}/temporary-message`, { ...temporary, jobId: correlationId });
    await status(204, `/internal/jobs/${jobId}/delivery-result`, { jobId, botId: 'fortme', status: 'delivered' });
    await status(400, `/internal/jobs/${jobId}/delivery-result`, { jobId, botId: 'fortme', status: 'ready' });
    assert.equal(recorded.mock.callCount(), 1);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    if (previous === undefined) delete process.env.FNBR_API_TOKEN;
    else process.env.FNBR_API_TOKEN = previous;
  }
});
