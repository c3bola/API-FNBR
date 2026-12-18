const assert = require('node:assert/strict');
const { test } = require('node:test');
const { AnalyticsRepository } = require('../dist/modules/analytics/analytics.repository.js');
const { pool } = require('../dist/infra/database/postgres.config.js');

test('aggregates Home analytics from temporary normalized Replay tables', {
  skip: process.env.ANALYTICS_TEST_POSTGRES !== '1' && 'Set ANALYTICS_TEST_POSTGRES=1 to run PostgreSQL temporary-table tests',
}, async () => {
  const client = await pool.connect();
  const originalQuery = pool.query;
  try {
    await client.query('BEGIN');
    await client.query(`
      CREATE TEMP TABLE player_identity (
        id bigint, epic_id text, bot_id text, platform_unique_net_id text, latest_player_name text
      ) ON COMMIT DROP;
      CREATE TEMP TABLE match_player (
        id bigint, match_id bigint, player_identity_id bigint, replay_player_id integer, player_name text,
        is_bot boolean
      ) ON COMMIT DROP;
      CREATE TEMP TABLE game_match (
        id bigint, current_playlist text
      ) ON COMMIT DROP;
      CREATE TEMP TABLE processing_attempt (
        id bigint, received_at timestamptz
      ) ON COMMIT DROP;
      CREATE TEMP TABLE container_interaction (
        id bigint, match_id bigint, processing_attempt_id bigint,
        searching_player_replay_id integer, interaction_kind text,
        container_label text, time_seconds double precision
      ) ON COMMIT DROP;
      CREATE TEMP TABLE treasure_event (
        id bigint, match_id bigint, processing_attempt_id bigint,
        player_replay_id integer, prize_id text, time_seconds double precision
      ) ON COMMIT DROP;
      CREATE TEMP TABLE prize_handler_grant (
        id bigint, match_id bigint, processing_attempt_id bigint,
        player_replay_id integer, handler text, time_seconds double precision
      ) ON COMMIT DROP;
      INSERT INTO player_identity VALUES
        (1, 'epic-1', NULL, NULL, 'Alice'),
        (2, NULL, NULL, 'platform-2', 'Bob'),
        (3, NULL, 'bot-3', NULL, 'Bot');
      INSERT INTO match_player VALUES
        (11, 100, 1, 1, 'Alice', false),
        (12, 100, 2, 2, 'Bob', false),
        (13, 100, 3, 3, 'Bot', true),
        (14, 100, NULL, 4, NULL, NULL);
      INSERT INTO game_match VALUES (100, 'playlist-a'), (101, NULL);
      INSERT INTO processing_attempt VALUES (1, '2026-01-01T10:00:00Z'), (2, '2026-01-01T11:00:00Z');
      INSERT INTO container_interaction VALUES
        (1, 100, 1, 1, 'container', 'chest', 10),
        (2, 100, 1, 1, 'container', 'chest', 20),
        (3, 100, 1, 2, 'container', 'barrel', 25),
        (4, 100, 1, 3, 'container', 'chest', 30),
        (5, 100, 1, NULL, 'loot_cannon', NULL, 35);
      INSERT INTO treasure_event VALUES
        (1, 100, 1, NULL, 'prize:unclassified', 36);
      INSERT INTO prize_handler_grant VALUES
        (1, 100, 2, 2, 'unknown-handler', 37)
    `);
    pool.query = (sql, params) => client.query(
      sql.replaceAll('fortnite_replay.', 'pg_temp.'),
      params,
    );

    const repository = new AnalyticsRepository();
    assert.deepEqual(await repository.getScreenTotals(), {
      identified_players: 2,
      matches_recorded: 2,
      container_interactions_observed: 5,
      treasure_events_observed: 1,
    });
    assert.deepEqual(await repository.getPlaylistCounts(), [
      { playlist: 'playlist-a', matches_recorded: 1 },
      { playlist: null, matches_recorded: 1 },
    ]);
    const screenPlayers = await repository.getScreenPlayers(undefined, 'container_interactions_observed', 1, 1);
    assert.equal(screenPlayers.total, 2);
    assert.deepEqual(screenPlayers.items, [{
      position: 1, player_id: 1, display_name: 'Alice', matches_played: 1,
      container_interactions_observed: 2, treasure_events_observed: 0,
    }]);
    assert.equal((await repository.getScreenPlayers('ali', 'matches_played', 1, 10)).total, 1);
    assert.equal((await repository.getScreenPlayers('%', 'matches_played', 1, 10)).total, 0);
    assert.equal((await repository.getScreenPlayers(undefined, 'matches_played', 10, 1)).total, 2);
    const home = await repository.getHome(2);
    assert.equal(home.indicators.players.value, 2);
    assert.equal(home.indicators.treasures.value, 1);
    assert.equal(home.indicators.chests.value, null);
    assert.equal(home.indicators.tokens.value, null);
    assert.deepEqual(home.ranking.items, [
      { position: 1, player_id: 1, display_name: 'Alice', value: 2 },
      { position: 2, player_id: 2, display_name: 'Bob', value: 1 },
    ]);
    assert.equal(home.recent_activity.length, 2);
    assert.equal(home.recent_activity[0].event_type, 'prize_handler_grant');
    assert.equal(home.recent_activity[0].description.includes('token'), true);
    assert.equal(home.recent_activity[1].event_type, 'treasure_event');
    assert.equal(home.recent_activity[1].player_id, null);
    assert.equal(home.recent_activity[1].received_at, '2026-01-01T10:00:00.000Z');

    await client.query(
      `INSERT INTO treasure_event VALUES (2, 100, 2, 1, 'prize:later', 40)`,
    );
    const updated = await repository.getHome(2);
    assert.equal(updated.indicators.treasures.value, 2);
    assert.equal(updated.recent_activity[0].observed_value, 'prize:later');
  } finally {
    pool.query = originalQuery;
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});
