const assert = require('node:assert/strict');
const fs = require('node:fs');
const { once } = require('node:events');
const { test } = require('node:test');
const express = require('express');
const jwt = require('jsonwebtoken');

test('real ChestCounter snapshot persists through HTTP and feeds analytics', {
  skip: process.env.REPLAY_SNAPSHOT_TEST_DATABASE !== 'chestcounter_snapshot_validation_20261114'
    && 'Set REPLAY_SNAPSHOT_TEST_DATABASE to the dedicated local snapshot test database',
}, async () => {
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(process.env.DB_HOST));
  assert.equal(process.env.DB_NAME, process.env.REPLAY_SNAPSHOT_TEST_DATABASE);
  process.env.JWT_SECRET = 'local-snapshot-test-secret';
  process.env.REPLAY_APPLICATION_ID = 'chestcounter';
  const { pool } = require('../dist/infra/database/postgres.config.js');
  const { registerReplayIngestion, stopReplayIngestion } = require('../dist/modules/replays/replays.bootstrap.js');
  const { analyticsRoutes } = require('../dist/modules/analytics/analytics.routes.js');
  const source = fs.readFileSync('src/reference/bruto.json', 'utf8');
  const hash = /^POST replay-files\/([a-f0-9]{64})\//.exec(source)?.[1];
  assert.ok(hash);
  const end = source.indexOf('\nRequired OpenAPI fields:');
  assert.ok(end > 0);
  const originalJson = source.slice(source.indexOf('{'), end).trim();
  const input = JSON.parse(originalJson);
  const app = express();
  app.use(express.json({ limit: '50mb' }));
  app.use('/api/v1/analytics', analyticsRoutes);
  let server;
  try {
    await registerReplayIngestion(app, true);
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}/api/v1`;
    const response = await fetch(`${base}/replay-files/${hash}/processing-attempts`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${jwt.sign({ sub: 'snapshot-test' }, process.env.JWT_SECRET)}`,
      },
      body: JSON.stringify(input),
    });
    const body = await response.json();
    assert.equal(response.status, 202, `ingestion HTTP ${response.status}: ${body.message ?? body.data?.error_code}`);
    assert.equal(body.data.status, 'accepted');
    const attemptId = body.data.id;
    const completedAttempt = await waitForAttempt(pool, attemptId);
    assert.equal(completedAttempt.status, 'succeeded', completedAttempt.error_message ?? completedAttempt.error_code);
    const stored = await pool.query(
      `SELECT snapshot_data = $2::jsonb AS identical
       FROM fortnite_replay.processing_attempt WHERE id = $1`,
      [attemptId, originalJson],
    );
    assert.equal(stored.rows[0].identical, true);
    const match = await pool.query(
      'SELECT match_id FROM fortnite_replay.match_processing_attempt WHERE processing_attempt_id = $1',
      [attemptId],
    );
    const matchId = match.rows[0].match_id;
    const counts = await pool.query(
      `SELECT
        (SELECT COUNT(*)::int FROM fortnite_replay.game_state_observation WHERE match_id = $1) AS game_states,
        (SELECT COUNT(*)::int FROM fortnite_replay.match_player WHERE match_id = $1) AS players,
        (SELECT COUNT(*)::int FROM fortnite_replay.match_team WHERE match_id = $1) AS teams,
        (SELECT COUNT(*)::int FROM fortnite_replay.event_elimination WHERE match_id = $1) AS eliminations,
        (SELECT COUNT(*)::int FROM fortnite_replay.kill_feed WHERE match_id = $1) AS kill_feed,
        (SELECT COUNT(*)::int FROM fortnite_replay.map_safe_zone WHERE match_id = $1) AS safe_zones,
        (SELECT COUNT(*)::int FROM fortnite_replay.weapon_observation WHERE match_id = $1) AS weapons,
        (SELECT COUNT(*)::int FROM fortnite_replay.container_interaction WHERE match_id = $1) AS containers,
        (SELECT COUNT(*)::int FROM fortnite_replay.dropped_item_observation WHERE match_id = $1) AS dropped,
        (SELECT COUNT(*)::int FROM fortnite_replay.equipped_item_observation WHERE match_id = $1) AS equipped`,
      [matchId],
    );
    assert.deepEqual(counts.rows[0], {
      game_states: input.data.match.gameData.gameStateObservations.length,
      players: input.data.players.length, teams: input.data.teams.length,
      eliminations: input.data.eventEliminations.length, kill_feed: input.data.killFeed.length,
      safe_zones: input.data.map.safeZones.length, weapons: input.data.weapons.length,
      containers: input.data.observations.containerInteractions.length,
      dropped: input.data.observations.droppedItems.length,
      equipped: input.data.observations.equippedItems.length,
    });
    const mismatches = await pool.query(
      `SELECT
        (SELECT COUNT(*)::int FROM jsonb_array_elements($2::jsonb->'players') AS src
         JOIN fortnite_replay.match_player AS dst ON dst.match_id = $1 AND dst.replay_player_id = (src->>'id')::int
         WHERE dst.inventory_id IS DISTINCT FROM (src->>'inventoryId')::bigint
            OR dst.cosmetics IS DISTINCT FROM src->'cosmetics'
            OR dst.death_location_scale_factor IS DISTINCT FROM (src#>>'{deathLocation,scaleFactor}')::int
            OR dst.death_location_bits IS DISTINCT FROM (src#>>'{deathLocation,bits}')::int) AS players,
        (SELECT COUNT(*)::int FROM jsonb_array_elements($2::jsonb->'eventEliminations') WITH ORDINALITY AS s(src, ord)
         JOIN fortnite_replay.event_elimination AS dst ON dst.match_id = $1 AND dst.event_index = s.ord - 1
         WHERE dst.eliminated_player_type_code IS DISTINCT FROM (src#>>'{eliminated,playerType}')::int
            OR dst.eliminator_player_type_code IS DISTINCT FROM (src#>>'{eliminator,playerType}')::int
            OR dst.eliminated_location_bits IS DISTINCT FROM (src#>>'{eliminated,location,bits}')::int
            OR dst.eliminator_scale_scale_factor IS DISTINCT FROM (src#>>'{eliminator,scale,scaleFactor}')::int
            OR dst.eliminator_rotation_x IS DISTINCT FROM (src#>>'{eliminator,rotation,x}')::float8) AS eliminations,
        (SELECT COUNT(*)::int FROM jsonb_array_elements($2::jsonb->'map'->'safeZones') WITH ORDINALITY AS s(src, ord)
         JOIN fortnite_replay.map_safe_zone AS dst ON dst.match_id = $1 AND dst.source_index = s.ord - 1
         WHERE dst.start_shrink_time IS DISTINCT FROM (src->>'startShrinkTime')::real
            OR dst.finish_shrink_time IS DISTINCT FROM (src->>'finishShrinkTime')::real
            OR dst.next_radius IS DISTINCT FROM (src->>'nextRadius')::real
            OR dst.next_center_x IS DISTINCT FROM (src#>>'{nextCenter,x}')::float8
            OR dst.next_center_bits IS DISTINCT FROM (src#>>'{nextCenter,bits}')::int) AS safe_zones,
        (SELECT COUNT(*)::int FROM jsonb_array_elements($2::jsonb->'weapons') AS src
         JOIN fortnite_replay.weapon_observation AS dst ON dst.match_id = $1 AND dst.actor_id = (src->>'actorId')::bigint
         WHERE dst.value_a IS DISTINCT FROM (src->>'a')::bigint
            OR dst.value_b IS DISTINCT FROM (src->>'b')::bigint
            OR dst.value_c IS DISTINCT FROM (src->>'c')::bigint
            OR dst.value_d IS DISTINCT FROM (src->>'d')::bigint) AS weapons,
        (SELECT COUNT(*)::int FROM jsonb_array_elements($2::jsonb->'observations'->'equippedItems') WITH ORDINALITY AS s(src, ord)
         JOIN fortnite_replay.equipped_item_observation AS dst ON dst.match_id = $1 AND dst.observation_index = s.ord - 1
         WHERE dst.item_name IS DISTINCT FROM src->>'item') AS equipped,
        (SELECT COUNT(*)::int FROM jsonb_array_elements($2::jsonb->'observations'->'droppedItems') WITH ORDINALITY AS s(src, ord)
         JOIN fortnite_replay.dropped_item_observation AS dst ON dst.match_id = $1 AND dst.observation_index = s.ord - 1
         WHERE dst.replicated_location_bits IS DISTINCT FROM (src#>>'{replicatedLocation,bits}')::int
            OR dst.loot_initial_position_scale_factor IS DISTINCT FROM (src#>>'{lootInitialPosition,scaleFactor}')::int
            OR dst.loot_final_position_bits IS DISTINCT FROM (src#>>'{lootFinalPosition,bits}')::int
            OR dst.final_toss_rest_location_bits IS DISTINCT FROM (src#>>'{finalTossRestLocation,bits}')::int) AS dropped`,
      [matchId, JSON.stringify(input.data)],
    );
    assert.deepEqual(mismatches.rows[0], {
      players: 0, eliminations: 0, safe_zones: 0, weapons: 0, equipped: 0, dropped: 0,
    });
    const namedPlayer = input.data.players.find((player) =>
      player.isBot === false && player.playerName && (player.epicId || player.botId || player.platformUniqueNetId));
    assert.ok(namedPlayer);
    for (const path of [
      '/home', '/statistics', '/ranking', '/players',
      `/search?search=${encodeURIComponent(namedPlayer.playerName)}`,
    ]) {
      const screen = await fetch(`${base}/analytics/screens${path}`);
      assert.equal(screen.status, 200);
      const screenBody = await screen.json();
      assert.equal(screenBody.data.totals.matches_recorded, 1);
      assert.equal(screenBody.data.totals.container_interactions_observed, input.data.observations.containerInteractions.length);
      if (path.startsWith('/search')) assert.ok(screenBody.data.items.length > 0);
    }
  } finally {
    if (server) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await stopReplayIngestion();
    await pool.end();
  }
});

async function waitForAttempt(pool, attemptId) {
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    const result = await pool.query(
      'SELECT status, error_code, error_message FROM fortnite_replay.processing_attempt WHERE id = $1',
      [attemptId],
    );
    const attempt = result.rows[0];
    if (attempt && ['succeeded', 'failed', 'skipped'].includes(attempt.status)) return attempt;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Replay attempt ${attemptId} did not finish within 60 seconds.`);
}
