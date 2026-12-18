const assert = require('node:assert/strict');
const { test } = require('node:test');
const { ReplayIngestionWorker } = require('../dist/modules/replays/replays.worker.js');
const { replayDiagnosticsRepository } = require('../dist/modules/replays/replay-diagnostics.repository.js');

test('limits worker concurrency and schedules transient failures for retry', async () => {
  const environment = [
    'REPLAY_WORKER_CONCURRENCY',
    'REPLAY_WORKER_POLL_INTERVAL_MS',
    'REPLAY_WORKER_LEASE_SECONDS',
    'REPLAY_DIAGNOSTICS_RETENTION_DAYS',
  ].map((key) => [key, process.env[key]]);
  const originalDiagnostics = {
    recordStage: replayDiagnosticsRepository.recordStage,
    startStage: replayDiagnosticsRepository.startStage,
    completeStage: replayDiagnosticsRepository.completeStage,
    pruneDiagnostics: replayDiagnosticsRepository.pruneDiagnostics,
  };
  replayDiagnosticsRepository.recordStage = async () => {};
  replayDiagnosticsRepository.startStage = async () => null;
  replayDiagnosticsRepository.completeStage = async () => {};
  replayDiagnosticsRepository.pruneDiagnostics = async () => ({
    processingStages: 0,
    malformedPayloads: 0,
  });
  for (const [key] of environment) delete process.env[key];

  const claims = [1, 2, 3].map((id) => ({
    id,
    fileSha256: `${id}`.repeat(64),
    requestSha256: `${id}`.repeat(64),
    payloadSha256: `${id}`.repeat(64),
    rawPayload: Buffer.from('{}'),
    workerAttempts: 1,
  }));
  const retryCalls = [];
  let active = 0;
  let maximumActive = 0;
  let completed = 0;
  const repository = {
    claimNext: async () => claims.shift() ?? null,
    heartbeat: async () => {},
    failAttempt: async () => {},
    retryAttempt: async (...args) => retryCalls.push(args),
  };
  const service = {
    prepareAccepted: async () => ({
      input: {},
      inconsistencies: '',
      containerMetrics: {
        provided: true, detected: 0, valid: 0, rejected: 0,
        exactDuplicates: 0, fieldIssues: 0, rejectionSamples: [],
      },
    }),
    ingest: async (_sha, input) => {
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
      completed += 1;
      if (completed === 2) throw new Error('temporary database failure');
      return { outcome: 'created', attempt: { status: 'succeeded' } };
    },
  };
  const worker = new ReplayIngestionWorker(repository, service);
  try {
    worker.start();
    await waitFor(() => retryCalls.length === 1 && completed === 3);
    await worker.stop();
    assert.equal(maximumActive, 2);
    assert.deepEqual(retryCalls[0], [2, 1, 'Replay processing encountered a transient failure.']);
  } finally {
    await worker.stop();
    Object.assign(replayDiagnosticsRepository, originalDiagnostics);
    for (const [key, value] of environment) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

async function waitFor(predicate) {
  const deadline = Date.now() + 3000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('Worker test timed out.');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
