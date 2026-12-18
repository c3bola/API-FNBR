const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { Pool } = require('pg');
const { test } = require('node:test');
const { pool } = require('../dist/infra/database/postgres.config.js');
const { ReplaysRepository } = require('../dist/modules/replays/replays.repository.js');
const { ReplaysService } = require('../dist/modules/replays/replays.service.js');
const { ReplayConflictError } = require('../dist/modules/replays/replays.errors.js');

const connectionString = process.env.REPLAY_TEST_DATABASE_URL;

test('accepts raw payload transactionally, then claims and processes it', {
  skip: !connectionString && 'Set REPLAY_TEST_DATABASE_URL to an isolated local replay_ingestion_test database',
}, async () => {
  const url = new URL(connectionString);
  assert.ok(['127.0.0.1', 'localhost', '::1'].includes(url.hostname));
  assert.equal(url.pathname, '/replay_ingestion_test');

  const testPool = new Pool({ connectionString });
  const originalConnect = pool.connect;
  const originalApplicationId = process.env.REPLAY_APPLICATION_ID;
  process.env.REPLAY_APPLICATION_ID = 'chestcounter';
  pool.connect = testPool.connect.bind(testPool);
  const repository = new ReplaysRepository();
  const service = new ReplaysService(repository);
  const fileSha256 = randomBytes(32).toString('hex');
  const sessionId = `inbox-${randomBytes(12).toString('hex')}`;
  const input = {
    application_id: 'chestcounter',
    idempotency_key: `inbox-${randomBytes(12).toString('hex')}`,
    analyzer_version: {
      application_version: '1.0',
      analyzer_version: '1.0',
      parser_name: 'ChestCounter',
      parser_version: '1.0',
    },
    data: {
      parseMode: 'EventsOnly',
      match: { gameData: { gameSessionId: sessionId } },
      observations: {
        prizeHandlerGrants: [{ handler: 'grant', timeSeconds: 2.5 }],
        futureField: { keptInOriginalPayload: true },
      },
    },
  };
  const rawPayload = Buffer.from(JSON.stringify(input, null, 2));
  const payloadSha256 = createHash('sha256').update(rawPayload).digest('hex');

  try {
    const accepted = await service.accept(fileSha256, input, rawPayload);
    assert.equal(accepted.outcome, 'created');
    assert.equal(accepted.attempt.status, 'accepted');
    assert.equal(accepted.attempt.payload_sha256, payloadSha256);

    const stored = await testPool.query(
      `SELECT request_sha256, payload_sha256, original_payload, snapshot_data, status
       FROM fortnite_replay.processing_attempt WHERE id = $1`,
      [accepted.attempt.id],
    );
    assert.match(stored.rows[0].request_sha256, /^[a-f0-9]{64}$/);
    assert.equal(stored.rows[0].payload_sha256, payloadSha256);
    assert.deepEqual(stored.rows[0].original_payload, rawPayload);
    assert.equal(stored.rows[0].snapshot_data, null);
    assert.equal(stored.rows[0].status, 'accepted');

    const duplicate = await service.accept(fileSha256, input, rawPayload);
    assert.equal(duplicate.outcome, 'processing');
    assert.equal(duplicate.attempt.id, accepted.attempt.id);
    const reformatted = await service.accept(
      fileSha256,
      input,
      Buffer.concat([rawPayload, Buffer.from(' ')]),
    );
    assert.equal(reformatted.attempt.id, accepted.attempt.id);
    const changed = structuredClone(input);
    changed.data.observations.futureField.keptInOriginalPayload = false;
    await assert.rejects(
      service.accept(fileSha256, changed, Buffer.from(JSON.stringify(changed))),
      ReplayConflictError,
    );

    const claim = await repository.claimNext(60);
    assert.ok(claim);
    assert.equal(claim.id, accepted.attempt.id);
    assert.deepEqual(claim.rawPayload, rawPayload);
    assert.equal(claim.workerAttempts, 1);
    const prepared = await service.prepareAccepted(claim.rawPayload);
    const processed = await service.ingest(
      claim.fileSha256,
      prepared.input,
      claim.requestSha256,
      prepared.inconsistencies,
      claim.payloadSha256,
    );
    assert.equal(processed.attempt.status, 'succeeded');
    assert.equal(processed.attempt.error_code, 'data_inconsistencies');

    const normalized = await testPool.query(
      `SELECT attempt.original_payload, attempt.snapshot_data, attempt.error_detail,
              prize.time_seconds
       FROM fortnite_replay.processing_attempt AS attempt
       JOIN fortnite_replay.prize_handler_grant AS prize
         ON prize.processing_attempt_id = attempt.id
       WHERE attempt.id = $1`,
      [accepted.attempt.id],
    );
    assert.deepEqual(normalized.rows[0].original_payload, rawPayload);
    assert.equal(normalized.rows[0].snapshot_data.observations.prizeHandlerGrants[0].time, 2.5);
    assert.equal('futureField' in normalized.rows[0].snapshot_data.observations, false);
    assert.equal(normalized.rows[0].time_seconds, 2.5);
    assert.match(normalized.rows[0].error_detail, /unknown_property/);
  } finally {
    await testPool.query(
      'DELETE FROM fortnite_replay.game_match WHERE identity_key = $1',
      [`session:${sessionId}`],
    );
    await testPool.query(
      'DELETE FROM fortnite_replay.processing_attempt WHERE file_sha256 = $1',
      [fileSha256],
    );
    await testPool.query(
      'DELETE FROM fortnite_replay.replay_upload WHERE file_sha256 = $1',
      [fileSha256],
    );
    await testPool.query(
      'DELETE FROM fortnite_replay.replay_file WHERE file_sha256 = $1',
      [fileSha256],
    );
    pool.connect = originalConnect;
    if (originalApplicationId === undefined) delete process.env.REPLAY_APPLICATION_ID;
    else process.env.REPLAY_APPLICATION_ID = originalApplicationId;
    await testPool.end();
  }
});
