const assert = require('node:assert/strict');
const { once } = require('node:events');
const { test } = require('node:test');
const express = require('express');
const jwt = require('jsonwebtoken');

const { pool } = require('../dist/infra/database/postgres.config.js');
const { replayDiagnosticsRepository } = require('../dist/modules/replays/replay-diagnostics.repository.js');
const {
  replayContainerRoutes,
  replayDiagnosticsRoutes,
} = require('../dist/modules/replays/replay-diagnostics.routes.js');

test('diagnostic retention deletes old rows in parameterized bounded batches', async () => {
  const originalQuery = pool.query;
  const queries = [];
  pool.query = async (sql, values) => {
    queries.push({ sql, values });
    return { rowCount: 2 };
  };
  try {
    const deleted = await replayDiagnosticsRepository.pruneDiagnostics(90, 5000);
    assert.deepEqual(deleted, { processingStages: 2, malformedPayloads: 2 });
    assert.equal(queries.length, 2);
    assert.ok(queries.every(({ sql }) => sql.includes('LIMIT $2')));
    assert.ok(queries.every(({ values }) => values[0] === 90 && values[1] === 5000));
  } finally {
    pool.query = originalQuery;
  }
});

test('diagnostic APIs require an administrator and return a durable attempt timeline', async () => {
  const originalSecret = process.env.JWT_SECRET;
  const originalQuery = pool.query;
  process.env.JWT_SECRET = 'replay-diagnostics-test-secret';
  const memberId = '11111111-1111-4111-8111-111111111111';
  const adminId = '22222222-2222-4222-8222-222222222222';
  pool.query = async (sql, values) => {
    if (sql.includes('FROM iam.tb_user')) {
      const sub = values?.[0];
      if (sub === adminId) return { rows: [{ is_admin: true }] };
      return { rows: [{ is_admin: false }] };
    }
    if (sql.includes('FROM fortnite_replay.processing_stage')) {
      return {
        rows: [{
          id: '18',
          worker_attempt: 1,
          stage_name: 'DATABASE_PERSISTED',
          result: 'partial_success',
          started_at: new Date('2026-11-15T10:00:00Z'),
          completed_at: new Date('2026-11-15T10:00:01Z'),
          duration_ms: '1000',
          metrics: { detected: 3, valid: 3, persisted: 3, player_unidentified: 1 },
          error_code: 'container_data_incomplete',
          error_message: 'One event has no player link.',
          error_detail: null,
        }],
      };
    }
    return {
      rows: [{
        id: '7',
        file_sha256: 'a'.repeat(64),
        payload_sha256: 'b'.repeat(64),
        application_id: 'chestcounter',
        idempotency_key: 'diagnostics-test',
        request_sha256: 'c'.repeat(64),
        analyzer_version: '1.0',
        application_version: '1.0',
        parser_name: 'ChestCounter',
        parser_version: '1.0',
        parse_mode: 'Normal',
        status: 'succeeded',
        error_code: null,
        error_message: null,
        error_detail: null,
        received_at: new Date('2026-11-15T10:00:00Z'),
        started_at: new Date('2026-11-15T10:00:00Z'),
        completed_at: new Date('2026-11-15T10:00:02Z'),
        worker_attempts: 1,
        lease_expires_at: null,
      }],
    };
  };

  const app = express();
  app.use('/admin/replays', replayDiagnosticsRoutes);
  app.use((error, _request, response, _next) => {
    response.status(error?.statusCode ?? error?.status ?? 500).json({ message: error?.message ?? 'Erro interno.' });
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/admin/replays`;
  const token = (claims) => jwt.sign(claims, process.env.JWT_SECRET);

  try {
    assert.equal((await fetch(`${base}/attempts/7`)).status, 401);
    assert.equal((await fetch(`${base}/attempts/7`, {
      headers: { authorization: `Bearer ${token({ sub: memberId, role: 'Membro' })}` },
    })).status, 403);
    assert.equal((await fetch(`${base}/attempts/not-an-id`, {
      headers: { authorization: `Bearer ${token({ sub: adminId, role: 'Admin' })}` },
    })).status, 400);

    const response = await fetch(`${base}/attempts/7`, {
      headers: { authorization: `Bearer ${token({ sub: adminId, role: 'Admin' })}` },
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.data.attempt.id, 7);
    assert.equal(body.data.timeline[0].stage, 'DATABASE_PERSISTED');
    assert.equal(body.data.timeline[0].metrics.player_unidentified, 1);
    assert.equal(JSON.stringify(body).includes('original_payload'), false);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    pool.query = originalQuery;
    if (originalSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalSecret;
  }
});

test('match container interaction route returns stored observations with nullable classifications', async () => {
  const originalSecret = process.env.JWT_SECRET;
  const originalQuery = pool.query;
  process.env.JWT_SECRET = 'replay-container-route-test-secret';
  pool.query = async (sql) => {
    if (sql.includes('FROM fortnite_replay.game_match')) return { rows: [{ '?column?': 1 }], rowCount: 1 };
    if (sql.includes('COUNT(*)::text AS count')) return { rows: [{ count: '1' }], rowCount: 1 };
    return {
      rows: [{
        id: '12',
        match_id: '42',
        processing_attempt_id: '7',
        source_actor_key: 'actor-1',
        container_label: 'Chest',
        interaction_kind: null,
        time_seconds: 10,
        searching_pawn_actor_id: '101',
        searching_player_state_actor_id: '202',
        searching_player_replay_id: null,
        already_searched: true,
        search_animation_count: '1',
        destroyed: false,
      }],
    };
  };

  const app = express();
  app.use('/matches', replayContainerRoutes);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/matches/42/container-interactions`;
  const authorization = `Bearer ${jwt.sign({ sub: 'user' }, process.env.JWT_SECRET)}`;
  try {
    const response = await fetch(`${base}?processing_attempt_id=7&page=1&page_size=10`, {
      headers: { authorization },
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.data.length, 1);
    assert.equal(body.data[0].interaction_kind, null);
    assert.equal(body.data[0].processing_attempt_id, 7);
    assert.equal(body.data[0].searching_player_replay_id, null);
    assert.equal(body.pagination.total, 1);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    pool.query = originalQuery;
    if (originalSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalSecret;
  }
});
