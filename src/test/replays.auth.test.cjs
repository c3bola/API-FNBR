const assert = require('node:assert/strict');
const { once } = require('node:events');
const { test } = require('node:test');
const express = require('express');
const jwt = require('jsonwebtoken');

test('replay ingestion and file routes use the JWT issued by the general API', async () => {
  const originalEnv = process.env;
  process.env = {
    JWT_SECRET: 'replay-auth-test-secret',
    NODE_ENV: 'development',
    REPLAY_APPLICATION_ID: 'chestcounter',
  };

  const { authRoutes } = require('../dist/modules/auth/auth.routes.js');
  const { AuthRepository } = require('../dist/modules/auth/auth.repository.js');
  const userId = '123e4567-e89b-12d3-a456-426614174000';
  const originalFindUser = AuthRepository.prototype.findUserByProvider;
  AuthRepository.prototype.findUserByProvider = async (provider, id) => {
    assert.deepEqual([provider, id], ['telegram', '121823278']);
    return { id_user: userId, role_name: 'SuperAdmin', status: 'active', name: 'Dev', username: 'dev', avatar_url: '' };
  };
  const { registerReplayIngestion } = require('../dist/modules/replays/replays.bootstrap.js');
  const { ReplaysRepository } = require('../dist/modules/replays/replays.repository.js');
  const { replayDiagnosticsRepository } = require('../dist/modules/replays/replay-diagnostics.repository.js');
  const originalDiagnosticsRecordStage = replayDiagnosticsRepository.recordStage;
  const originalAccept = ReplaysRepository.prototype.accept;
  const originalList = ReplaysRepository.prototype.listReplayFiles;
  const calls = [];
  ReplaysRepository.prototype.accept = async (...args) => {
    calls.push(args);
    return {
      outcome: 'created',
      attempt: { id: 1, application_id: args[1].application_id, status: 'accepted' },
    };
    replayDiagnosticsRepository.recordStage = async () => {};
  };
  ReplaysRepository.prototype.listReplayFiles = async () => ({
    success: true, data: [], pagination: {},
  });

  const app = express();
  app.use(express.json({
    verify: (request, _response, body) => Reflect.set(request, 'rawBody', Buffer.from(body)),
  }));
  app.use('/api/v1/auth', authRoutes);
  let server;
  try {
    await registerReplayIngestion(app);
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}/api/v1`;
    const hash = 'a'.repeat(64);
    const ingestionPath = `/replay-files/${hash}/processing-attempts`;
    const payload = {
      application_id: 'chestcounter',
      idempotency_key: 'attempt-1',
      analyzer_version: {
        application_version: '1.0',
        analyzer_version: '1.0',
        parser_name: 'ChestCounter',
        parser_version: '1.0',
      },
      data: { parseMode: 'EventsOnly' },
    };
    const post = (body, authorization) => fetch(`${base}${ingestionPath}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(authorization ? { authorization } : {}),
      },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });

    const login = await fetch(`${base}/auth/mock`, { method: 'POST' });
    assert.equal(login.status, 200);
    const { token } = await login.json();
    assert.equal(jwt.verify(token, process.env.JWT_SECRET).sub, userId);

    assert.equal((await post(payload)).status, 401);
    assert.equal((await post(payload, 'Basic abc')).status, 401);
    assert.equal((await post(payload, 'Bearer invalid')).status, 401);
    assert.equal((await post(payload, `Bearer ${jwt.sign({ sub: '1' }, 'wrong-secret')}`)).status, 401);
    assert.equal((await post(payload, `Bearer ${jwt.sign({ sub: '1' }, process.env.JWT_SECRET, { expiresIn: -1 })}`)).status, 401);
    assert.equal(calls.length, 0);

    const authorization = `Bearer ${token}`;
    for (const applicationId of ['', 'a'.repeat(151), 'other', 42]) {
      assert.equal((await post({ ...payload, application_id: applicationId }, authorization)).status, 400);
    }
    assert.equal((await post({ ...payload, data: { parseMode: 'invalid' } }, authorization)).status, 202);
    assert.equal(calls.length, 1);

    const rawPayload = JSON.stringify(payload, null, 2);
    const response = await post(rawPayload, authorization);
    assert.equal(response.status, 202);
    assert.deepEqual(await response.json(), {
      success: true, data: { id: 1, application_id: 'chestcounter', status: 'accepted' },
    });
    assert.equal(calls.length, 2);
    assert.equal(calls[1][0], hash);
    assert.deepEqual(calls[1][1], payload);
    assert.match(calls[1][2], /^[a-f0-9]{64}$/);
    assert.equal(
      calls[1][3],
      require('node:crypto').createHash('sha256').update(rawPayload).digest('hex'),
    );
    assert.deepEqual(calls[1][4], Buffer.from(rawPayload));
    assert.equal(
      calls[1][3],
      require('node:crypto').createHash('sha256').update(calls[1][4]).digest('hex'),
    );

    for (const path of [
      '/replay-files', `/replay-files/${hash}`, ingestionPath,
      '/matches/1/processing-attempts',
    ]) {
      assert.equal((await fetch(`${base}${path}`)).status, 401);
      assert.equal((await fetch(`${base}${path}`, {
        headers: { authorization: 'Bearer invalid' },
      })).status, 401);
    }
    assert.equal((await fetch(`${base}/replay-files`, {
      headers: { authorization },
    })).status, 200);
  } finally {
    if (server) {
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
    AuthRepository.prototype.findUserByProvider = originalFindUser;
    ReplaysRepository.prototype.accept = originalAccept;
    ReplaysRepository.prototype.listReplayFiles = originalList;
    replayDiagnosticsRepository.recordStage = originalDiagnosticsRecordStage;
    process.env = originalEnv;
  }
});
