const assert = require('node:assert/strict');
const { once } = require('node:events');
const { test } = require('node:test');
const jwt = require('jsonwebtoken');

test('stores authenticated malformed Replay JSON as a bounded diagnostic', async () => {
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'malformed-replay-test-secret';
  const app = require('../dist/apifnbr.js').default;
  const { pool } = require('../dist/infra/database/postgres.config.js');
  const originalQuery = pool.query;
  const writes = [];
  pool.query = async (...args) => {
    writes.push(args);
    return { rowCount: 1, rows: [] };
  };
  const server = app.listen(0, '127.0.0.1');

  try {
    await once(server, 'listening');
    const fileSha256 = 'f'.repeat(64);
    const rawPayload = Buffer.from('{"application_id":"chestcounter",');
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/v1/replay-files/${fileSha256}/processing-attempts`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${jwt.sign({ sub: 'diagnostic-test' }, process.env.JWT_SECRET)}`,
          connection: 'close',
          'x-application-id': 'chestcounter',
          'idempotency-key': 'malformed-1',
        },
        body: rawPayload,
      },
    );

    assert.equal(response.status, 400);
    assert.equal(writes.length, 1);
    assert.match(writes[0][0], /fortnite_replay\.ingestion_diagnostic/);
    assert.equal(writes[0][1][0], fileSha256);
    assert.equal(writes[0][1][1], 'chestcounter');
    assert.equal(writes[0][1][2], 'malformed-1');
    assert.deepEqual(writes[0][1][4], rawPayload);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    pool.query = originalQuery;
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  }
});
