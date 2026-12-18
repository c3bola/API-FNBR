const assert = require('node:assert/strict');
const { test } = require('node:test');
const { ReplaysService } = require('../dist/modules/replays/replays.service.js');
const {
  ReplayConflictError,
  ReplayPersistenceError,
  ReplayValidationError,
} = require('../dist/modules/replays/replays.errors.js');
const { ReplaysApiAdapter } = require('../dist/modules/replays/replays-api.adapter.js');
const { replayDiagnosticsRepository } = require('../dist/modules/replays/replay-diagnostics.repository.js');

const hash = 'a'.repeat(64);

function request() {
  return {
    application_id: 'chestcounter',
    idempotency_key: 'attempt-1',
    analyzer_version: {
      application_version: '3.3.0',
      analyzer_version: '1.0.0',
      parser_name: 'ChestCounter',
      parser_version: '1.0.0',
    },
    data: {
      parseMode: 'EventsOnly',
      match: null,
      players: null,
      teams: [],
      eventEliminations: [],
      killFeed: [],
      map: null,
      weapons: null,
      observations: null,
    },
  };
}

function serviceWith(repositoryOverrides = {}) {
  const calls = [];
  const repository = {
    ingest: async (...args) => {
      calls.push(args);
      return { outcome: 'created', attempt: { id: 1 } };
    },
    ...repositoryOverrides,
  };
  return { service: new ReplaysService(repository), calls };
}

test('accepts a complete request with optional null sections and hashes canonical content', async () => {
  const { service, calls } = serviceWith();
  await service.ingest(hash, request());
  const firstHash = calls[0][2];
  const reordered = request();
  reordered.data = {
    observations: null,
    weapons: null,
    map: null,
    killFeed: [],
    eventEliminations: [],
    teams: [],
    players: null,
    match: null,
    parseMode: 'EventsOnly',
  };
  await service.ingest(hash, reordered);
  assert.equal(firstHash, calls[1][2]);
});

test('passes replay timestamps to persistence unchanged and validates their type', async () => {
  const { service, calls } = serviceWith();
  for (const timestamp of ['2026-11-12T01:32:24.815', '2026-11-12T01:32:24.815Z']) {
    const body = request();
    body.data.match = { replayTimestamp: timestamp, gameData: { utcTimeStartedMatch: timestamp } };
    await service.ingest(hash, body);
    assert.equal(calls.at(-1)[1].data.match.replayTimestamp, timestamp);
    assert.equal(calls.at(-1)[1].data.match.gameData.utcTimeStartedMatch, timestamp);
  }
  for (const match of [{ replayTimestamp: 123 }, { gameData: { utcTimeStartedMatch: 123 } }]) {
    const invalid = request();
    invalid.data.match = match;
    await assert.rejects(service.ingest(hash, invalid), ReplayValidationError);
  }
  assert.equal(calls.length, 2);
});

test('validates match fields and event metadata produced by the parser', async () => {
  const { service, calls } = serviceWith();
  const body = request();
  body.data.match = {
    gameData: {
      maxPlayers: 100, totalTeams: null, totalBots: 0, tournamentRound: 2,
      isLargeTeamGame: false,
      gameStateObservations: [{
        replicatedWorldTimeSeconds: 1.5, replicatedWorldTimeSecondsDouble: 1.25,
        hasBegunPlay: false,
      }],
    },
    stats: { info: { id: 'stats-id', group: 'stats', startTime: 0, endTime: 42, sizeInBytes: 9 } },
    teamStats: { info: { id: 'team-id' }, unknown: 0 },
  };
  await service.ingest(hash, body);
  assert.deepEqual(calls[0][1].data.match, body.data.match);
  body.data.match.gameData.gameStateObservations[0].hasBegunPlay = 'false';
  await assert.rejects(service.ingest(hash, body), ReplayValidationError);
});

test('rejects malformed, unauthorized, or unsupported payloads before persistence', async () => {
  const invalid = [
    (() => {
      const body = request();
      body.application_id = 'site-admin';
      return body;
    })(),
    ...['', 'a'.repeat(151), 42].map((applicationId) => {
      const body = request();
      body.application_id = applicationId;
      return body;
    }),
    (() => {
      const body = request();
      body.analyzer_version.parser_version = '';
      return body;
    })(),
    (() => {
      const body = request();
      body.data.parseMode = 'Debug';
      return body;
    })(),
    (() => {
      const body = request();
      body.data.players = [{ id: 'not-an-integer' }];
      return body;
    })(),
    (() => {
      const body = request();
      body.data.match = { unexpected: true };
      return body;
    })(),
    (() => {
      const body = request();
      body.data.observations = { containerInteractions: [null] };
      return body;
    })(),
    (() => {
      const body = request();
      body.unexpected = true;
      return body;
    })(),
  ];
  const { service, calls } = serviceWith();
  for (const body of invalid) {
    await assert.rejects(service.ingest(hash, body), ReplayValidationError);
  }
  await assert.rejects(service.ingest('invalid', request()), ReplayValidationError);
  assert.equal(calls.length, 0);
});

test('validates the configured application identifier and its maximum length', async () => {
  const previousId = process.env.REPLAY_APPLICATION_ID;
  const applicationId = 'a'.repeat(150);
  process.env.REPLAY_APPLICATION_ID = applicationId;
  try {
    const { service, calls } = serviceWith();
    await service.ingest(hash, { ...request(), application_id: applicationId });
    await assert.rejects(service.ingest(hash, request()), ReplayValidationError);
    await assert.rejects(
      service.ingest(hash, { ...request(), application_id: `${applicationId}a` }),
      /at most 150 characters/,
    );
    assert.equal(calls[0][1].application_id, applicationId);
    assert.equal(calls.length, 1);
  } finally {
    if (previousId === undefined) delete process.env.REPLAY_APPLICATION_ID;
    else process.env.REPLAY_APPLICATION_ID = previousId;
  }
});

test('rejects same-key content changes at the persistence boundary', async () => {
  const { service } = serviceWith({
    ingest: async () => {
      throw new ReplayConflictError('Idempotency key conflict.');
    },
  });
  await assert.rejects(service.ingest(hash, request()), ReplayConflictError);
});

test('durably accepts an envelope without validating replay data fields', async () => {
  const received = [];
  const service = new ReplaysService({
    accept: async (...args) => {
      received.push(args);
      return { outcome: 'created', attempt: { id: 7, status: 'accepted' } };
    },
  });
  const body = { ...request(), data: { parseMode: 'not-yet-validated', futureField: true } };
  const raw = Buffer.from(JSON.stringify(body));

  const result = await service.accept(hash, body, raw);

  assert.equal(result.outcome, 'created');
  assert.equal(received[0][0], hash);
  assert.match(received[0][2], /^[a-f0-9]{64}$/);
  assert.equal(received[0][3], require('node:crypto').createHash('sha256').update(raw).digest('hex'));
  assert.deepEqual(received[0][4], raw);
});

test('normalizes known aliases and invalid numeric values after acceptance', async () => {
  const { service, calls } = serviceWith();
  const body = request();
  body.data.eventEliminations = [{
    eliminated: { scale: { x: 1, y: 'NaN', z: 3 } },
  }];
  body.data.observations = {
    prizeHandlerGrants: [{ handler: 'grant', timeSeconds: 12 }],
    futureObservation: { retainedInRawPayload: true },
  };
  const prepared = await service.prepareAccepted(Buffer.from(JSON.stringify(body)));

  assert.equal(prepared.input.data.eventEliminations[0].eliminated.scale.y, null);
  assert.equal(prepared.input.data.observations.prizeHandlerGrants[0].time, 12);
  assert.equal('timeSeconds' in prepared.input.data.observations.prizeHandlerGrants[0], false);
  assert.equal('futureObservation' in prepared.input.data.observations, false);
  assert.match(prepared.inconsistencies, /invalid_value/);
  assert.match(prepared.inconsistencies, /unknown_property/);

  await service.ingest(hash, prepared.input, 'b'.repeat(64), prepared.inconsistencies);
  assert.equal(calls[0][1].data.eventEliminations[0].eliminated.scale.y, null);
  assert.equal(calls[0][3], prepared.inconsistencies);
});

test('reports container observations dropped, duplicated, or missing player fields', async () => {
  const { service } = serviceWith();
  const body = request();
  const interaction = {
    timeSeconds: 12,
    sourceActorKey: 'actor-1',
    containerLabel: 'Chest',
    searchingPlayerId: 7,
  };
  body.data.observations = {
    containerInteractions: [
      interaction,
      structuredClone(interaction),
      null,
      { ...interaction, timeSeconds: 'invalid' },
    ],
  };

  const prepared = await service.prepareAccepted(Buffer.from(JSON.stringify(body)));

  assert.deepEqual(prepared.containerMetrics, {
    provided: true,
    detected: 4,
    valid: 3,
    rejected: 1,
    exactDuplicates: 1,
    fieldIssues: 2,
    rejectionSamples: [
      'data.observations.containerInteractions[2]:null_array_item',
      'data.observations.containerInteractions[3].timeSeconds:invalid_value',
    ],
  });
  assert.equal(prepared.input.data.observations.containerInteractions.length, 3);
});

test('validates pagination and file hashes before querying', async () => {
  const calls = [];
  const service = new ReplaysService({
    listReplayFiles: async (...args) => {
      calls.push(args);
      return { success: true, data: [], pagination: {} };
    },
    getReplayFile: async () => ({ success: true, data: {} }),
  });
  await service.listReplayFiles(undefined, undefined, '2', '50');
  assert.deepEqual(calls, [[undefined, undefined, 2, 50]]);
  await assert.rejects(
    service.listReplayFiles(undefined, undefined, '0', '50'),
    ReplayValidationError,
  );
  await assert.rejects(service.getReplayFile('invalid'), ReplayValidationError);
});

test('returns 202 for newly accepted and in-progress attempts and 200 for replays', async () => {
  const originalRecordStage = replayDiagnosticsRepository.recordStage;
  replayDiagnosticsRepository.recordStage = async () => {};
  const attempt = { id: 9 };
  const adapter = (outcome) => new ReplaysApiAdapter({
    accept: async () => ({ outcome, attempt }),
  });
  const context = () => ({ res: { locals: {} } });

  try {
    const replayed = context();
    await adapter('replayed').ingestReplaySnapshot(hash, request(), replayed);
    assert.equal(replayed.res.locals.replayStatusCode, 200);

    const processing = context();
    await adapter('processing').ingestReplaySnapshot(hash, request(), processing);
    assert.equal(processing.res.locals.replayStatusCode, 202);

    const created = context();
    await adapter('created').ingestReplaySnapshot(hash, request(), created);
    assert.equal(created.res.locals.replayStatusCode, 202);
  } finally {
    replayDiagnosticsRepository.recordStage = originalRecordStage;
  }
});

test('maps durable acceptance failures to 503', async () => {
  const adapter = new ReplaysApiAdapter({
    accept: async () => {
      throw new ReplayPersistenceError('not persisted');
    },
  });
  await assert.rejects(
    adapter.ingestReplaySnapshot(hash, request(), { res: { locals: {} } }),
    (error) => error.getStatus() === 503,
  );
});

test('accepts parser fields and rejects invalid values or conflicting aliases', async () => {
  const { service, calls } = serviceWith();
  const body = request();
  body.data.players = [{
    id: 1, inventoryId: 4294967295,
    deathLocation: { x: 1, y: 2, z: 3, scaleFactor: 10, bits: 20 },
    cosmetics: { characterGender: 1, itemWraps: [null, 'wrap'] },
  }];
  body.data.eventEliminations = [{
    eliminated: { playerType: 1 },
    eliminator: { playerType: 'legacy', rotation: { x: 'NaN' } },
  }];
  body.data.weapons = [{ a: 4, A: 4 }];
  body.data.observations = { equippedItems: [{ item: 'item', name: 'item' }] };
  await service.ingest(hash, body);
  assert.deepEqual(calls[0][1], body);

  for (const update of [
    (value) => { value.data.players[0].inventoryId = 4294967296; },
    (value) => { value.data.players[0].deathLocation.bits = 2147483648; },
    (value) => { value.data.eventEliminations[0].eliminator.rotation.x = 'invalid'; },
    (value) => { value.data.weapons[0].A = 5; },
    (value) => { value.data.observations.equippedItems[0].name = 'different'; },
  ]) {
    const invalid = structuredClone(body);
    update(invalid);
    await assert.rejects(service.ingest(hash, invalid), ReplayValidationError);
  }
  assert.equal(calls.length, 1);
});
