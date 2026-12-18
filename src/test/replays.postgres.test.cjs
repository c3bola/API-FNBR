const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { Pool } = require('pg');
const { test } = require('node:test');
const { ReplaysRepository } = require('../dist/modules/replays/replays.repository.js');
const { ReplaysService } = require('../dist/modules/replays/replays.service.js');
const { ReplayConflictError } = require('../dist/modules/replays/replays.errors.js');
const { pool } = require('../dist/infra/database/postgres.config.js');

const connectionString = process.env.REPLAY_TEST_DATABASE_URL;

test('persists normalized snapshots transactionally and handles idempotent retries', {
  skip: !connectionString && 'Set REPLAY_TEST_DATABASE_URL to an isolated local replay_ingestion_test database',
}, async (t) => {
  const url = new URL(connectionString);
  assert.ok(['127.0.0.1', 'localhost', '::1'].includes(url.hostname));
  assert.equal(url.pathname, '/replay_ingestion_test');

  const testPool = new Pool({ connectionString });
  const originalConnect = pool.connect;
  const originalAppId = process.env.REPLAY_APPLICATION_ID;
  process.env.REPLAY_APPLICATION_ID = 'chestcounter';
  pool.connect = testPool.connect.bind(testPool);
  const repository = new ReplaysRepository();
  const service = new ReplaysService(repository);
  const suffix = randomBytes(16).toString('hex');
  const sha256 = randomBytes(32).toString('hex');
  const matchKey = `test-session-${suffix}`;
  const epicId = randomBytes(16).toString('hex');
  const botId = `bot-${suffix}`;
  const concurrentSha = randomBytes(32).toString('hex');
  const rollbackSha = randomBytes(32).toString('hex');
  const testHashes = [sha256, concurrentSha, rollbackSha];

  const input = {
    application_id: 'chestcounter',
    idempotency_key: `initial-${suffix}`,
    analyzer_version: {
      application_version: '3.3.0',
      analyzer_version: '1.0.0',
      parser_name: 'ChestCounter',
      parser_version: '1.0.0',
      description: 'PostgreSQL test',
    },
    data: {
      parseMode: 'Full',
      match: {
        replayTimestamp: '2026-01-01T10:00:00.123',
        replayLengthInMilliseconds: 1200000,
        replayBranch: 'test',
        gameData: {
          gameSessionId: matchKey,
          utcTimeStartedMatch: '2026-11-12T01:32:24.815',
          currentPlaylist: 'test_playlist',
          playersLeft: 2,
          maxPlayers: 100, totalTeams: null, totalBots: 0, tournamentRound: 2,
          isLargeTeamGame: false,
          gameStateObservations: [{
            worldTimeSeconds: 30, replicatedWorldTimeSeconds: 12.5,
            replicatedWorldTimeSecondsDouble: 12.125, hasBegunPlay: false, playersLeft: 2,
          }],
        },
        stats: { eliminations: 4, totalTraveled: 15.5, info: {
          id: 'stats-id', group: 'stats', metadata: 'stats-meta',
          startTime: 10, endTime: 11, sizeInBytes: 12,
        } },
        teamStats: { position: 1, totalPlayers: 2, unknown: 0, info: {
          id: 'team-id', group: 'team', metadata: 'team-meta',
          startTime: 13, endTime: 14, sizeInBytes: 15,
        } },
      },
      players: [
        {
          id: 1,
          epicId,
          isBot: false,
          playerName: 'TestPlayer',
          teamIndex: 1,
          inventoryId: 4294967295,
          placement: 1,
          kills: 4,
          deathLocation: { x: 1, y: 2, z: 3, scaleFactor: 10, bits: 24 },
          deathTags: ['fall'],
          cosmetics: { character: 'documented-but-unclassified' },
          locations: [{
            pawnActorId: 55,
            replicatedWorldTimeSecondsDouble: 12.5,
            replicatedMovement: {
              location: { x: 1, y: 2, z: 3 },
              rotation: { pitch: 0, yaw: 90, roll: 0 },
              linearVelocity: { x: 4, y: 5, z: 6 },
            },
          }],
        },
        {
          id: 2,
          botId,
          isBot: true,
          playerName: 'Bot',
          teamIndex: 1,
        },
      ],
      teams: [{
        teamIndex: 1,
        playerIds: [1, 2],
        playerNames: ['TestPlayer', 'Bot'],
        placement: 1,
        teamKills: 4,
      }],
      eventEliminations: [{
        eventInfo: { id: 'event-id', group: 'test-event', startTime: 17, sizeInBytes: 8 },
        eliminated: { id: 'target', playerType: 'player', location: { x: 1, y: 2, z: 3 } },
        eliminator: { id: 'source', playerType: 'player' },
        gunType: 1,
        knocked: false,
      }],
      killFeed: [{
        playerId: 2,
        playerName: 'Bot',
        finisherOrDowner: 1,
        replicatedWorldTimeSecondsDouble: 20,
        deathTags: ['fall'],
      }],
      map: {
        worldGridStart: { x: 0, y: 0 },
        battleBusFlightPaths: [{ index: 0, start: { x: 1, y: 2, z: 3 } }],
        safeZones: [{ center: { x: 3, y: 4, z: 5 }, radius: 100 }],
        llamas: [{ position: { x: 1, y: 2, z: 3 }, looted: true }],
        supplyDrops: [{ landingPosition: { x: 4, y: 5, z: 6 } }],
        rebootVans: [{ guid: 'van-guid', handle: 77, location: { x: 7, y: 8, z: 9 } }],
      },
      weapons: [{ actorId: 88, weaponName: 'observed-weapon', ammoCount: 6, a: 12 }],
      observations: {
        equippedItems: [{ timeSeconds: 10, name: 'item', pawnActorId: 55, playerId: 1 }],
        containerInteractions: [{
          timeSeconds: 15,
          sourceActorKey: 'actor-1',
          containerLabel: 'Chest',
          searchingPlayerId: 1,
          alreadySearched: true,
        }],
        droppedItems: [{ timeSeconds: 16, item: 'drop', count: 2, pickedUp: true }],
        treasureEvents: [{
          timeSeconds: 18,
          prizeId: 'unclassified-prize',
          playerId: 1,
          sourceContainer: 'Chest',
        }],
        prizeHandlerGrants: [{
          time: 19,
          handler: 'unknown-handler',
          playerId: 1,
        }],
      },
    },
  };

  try {
    await t.test('new ingestion stores all source groups and their relationships', async () => {
      const result = await service.ingest(sha256, input);
      assert.equal(result.outcome, 'created');
      assert.equal(result.attempt.status, 'succeeded');
      const counts = await testPool.query(
        `SELECT
          (SELECT COUNT(*)::int FROM fortnite_replay.match_processing_attempt WHERE processing_attempt_id = $1) AS match_link,
          (SELECT COUNT(*)::int FROM fortnite_replay.match_player WHERE match_id = (
            SELECT match_id FROM fortnite_replay.match_processing_attempt WHERE processing_attempt_id = $1
          )) AS players,
          (SELECT COUNT(*)::int FROM fortnite_replay.match_team_member WHERE replay_player_id IS NOT NULL AND match_id = (
            SELECT match_id FROM fortnite_replay.match_processing_attempt WHERE processing_attempt_id = $1
          )) AS team_members,
          (SELECT COUNT(*)::int FROM fortnite_replay.event_elimination WHERE processing_attempt_id = $1) AS eliminations,
          (SELECT COUNT(*)::int FROM fortnite_replay.kill_feed WHERE processing_attempt_id = $1) AS kill_feed,
          (SELECT COUNT(*)::int FROM fortnite_replay.container_interaction WHERE processing_attempt_id = $1) AS containers,
          (SELECT COUNT(*)::int FROM fortnite_replay.treasure_event WHERE processing_attempt_id = $1) AS treasures,
          (SELECT COUNT(*)::int FROM fortnite_replay.prize_handler_grant WHERE processing_attempt_id = $1) AS grants,
          (SELECT COUNT(*)::int FROM fortnite_replay.movement_sample WHERE processing_attempt_id = $1) AS movement,
          (SELECT COUNT(*)::int FROM fortnite_replay.processing_section WHERE processing_attempt_id = $1) AS sections`,
        [result.attempt.id],
      );
      assert.deepEqual(counts.rows[0], {
        match_link: 1,
        players: 2,
        team_members: 2,
        eliminations: 1,
        kill_feed: 1,
        containers: 1,
        treasures: 1,
        grants: 1,
        movement: 1,
        sections: 8,
      });
      const linked = await testPool.query(
        `SELECT identity.epic_id, interaction.searching_player_replay_id,
                interaction.container_label, attempt.application_id
         FROM fortnite_replay.container_interaction AS interaction
         JOIN fortnite_replay.match_player AS participant
           ON participant.match_id = interaction.match_id
          AND participant.replay_player_id = interaction.searching_player_replay_id
         JOIN fortnite_replay.player_identity AS identity
           ON identity.id = participant.player_identity_id
         JOIN fortnite_replay.processing_attempt AS attempt
           ON attempt.id = interaction.processing_attempt_id
         WHERE interaction.processing_attempt_id = $1`,
        [result.attempt.id],
      );
      assert.deepEqual(linked.rows[0], {
        epic_id: epicId,
        searching_player_replay_id: 1,
        container_label: 'Chest',
        application_id: 'chestcounter',
      });
      const timestamp = await testPool.query(
        `SELECT utc_time_started_match = $2::timestamptz AS matches_source,
                replay_timestamp = $3::timestamptz AS replay_matches_source
         FROM fortnite_replay.game_match
         WHERE identity_key = $1`,
        [`session:${matchKey}`, input.data.match.gameData.utcTimeStartedMatch,
          input.data.match.replayTimestamp],
      );
      assert.equal(timestamp.rows[0].matches_source, true);
      assert.equal(timestamp.rows[0].replay_matches_source, true);
      const parserFields = await testPool.query(
        `SELECT player.inventory_id::text, player.death_location_scale_factor,
                player.death_location_bits, weapon.value_a::int, interaction.interaction_kind
         FROM fortnite_replay.match_player AS player
         JOIN fortnite_replay.weapon_observation AS weapon ON weapon.match_id = player.match_id
         JOIN fortnite_replay.container_interaction AS interaction ON interaction.match_id = player.match_id
         WHERE player.match_id = (SELECT match_id FROM fortnite_replay.match_processing_attempt WHERE processing_attempt_id = $1)
           AND player.replay_player_id = 1`,
        [result.attempt.id],
      );
      assert.deepEqual(parserFields.rows[0], {
        inventory_id: '4294967295', death_location_scale_factor: 10,
        death_location_bits: 24, value_a: 12, interaction_kind: null,
      });
      const sourceFields = await testPool.query(
        `SELECT game.max_players, game.total_teams, game.total_bots, game.tournament_round,
                game.is_large_team_game, game.team_stats_unknown,
                game.team_stats_event_id, game.team_stats_event_group, game.team_stats_event_metadata,
                game.team_stats_event_start_time::int, game.team_stats_event_end_time::int,
                game.team_stats_event_size_in_bytes, stats.event_id, stats.event_group,
                stats.event_metadata, stats.event_start_time::int, stats.event_end_time::int,
                stats.event_size_in_bytes, obs.world_time_seconds, obs.replicated_world_time_seconds,
                obs.replicated_world_time_seconds_double, obs.has_begun_play,
                event.event_id AS elimination_event_id
         FROM fortnite_replay.game_match AS game
         JOIN fortnite_replay.match_stats AS stats ON stats.match_id = game.id
         JOIN fortnite_replay.game_state_observation AS obs ON obs.match_id = game.id
         JOIN fortnite_replay.event_elimination AS event ON event.match_id = game.id
         WHERE game.identity_key = $1`,
        [`session:${matchKey}`],
      );
      assert.deepEqual(sourceFields.rows[0], {
        max_players: 100, total_teams: null, total_bots: 0, tournament_round: 2,
        is_large_team_game: false, team_stats_unknown: '0',
        team_stats_event_id: 'team-id', team_stats_event_group: 'team',
        team_stats_event_metadata: 'team-meta', team_stats_event_start_time: 13,
        team_stats_event_end_time: 14, team_stats_event_size_in_bytes: 15,
        event_id: 'stats-id', event_group: 'stats', event_metadata: 'stats-meta',
        event_start_time: 10, event_end_time: 11, event_size_in_bytes: 12,
        world_time_seconds: 30, replicated_world_time_seconds: 12.5,
        replicated_world_time_seconds_double: 12.125, has_begun_play: false,
        elimination_event_id: 'event-id',
      });
    });

    await t.test('same content replays; changed content with the same key conflicts', async () => {
      const repeated = await service.ingest(sha256, input);
      assert.equal(repeated.outcome, 'replayed');
      assert.equal(repeated.attempt.id, (await service.ingest(sha256, input)).attempt.id);
      const changed = structuredClone(input);
      changed.data.match.gameData.currentPlaylist = 'different';
      await assert.rejects(service.ingest(sha256, changed), ReplayConflictError);
    });

    await t.test('concurrent retries create one processing attempt', async () => {
      const concurrent = structuredClone(input);
      concurrent.idempotency_key = `concurrent-${suffix}`;
      concurrent.data.match.gameData.gameSessionId = `concurrent-session-${suffix}`;
      testHashes.push(concurrentSha);
      const results = await Promise.all([
        service.ingest(concurrentSha, concurrent),
        service.ingest(concurrentSha, concurrent),
      ]);
      assert.equal(results.filter((item) => item.outcome === 'created').length, 1);
      assert.ok(results.some((item) => ['processing', 'replayed'].includes(item.outcome)));
    });

    await t.test('a database constraint failure rolls back the complete data transaction', async () => {
      const invalid = structuredClone(input);
      invalid.idempotency_key = `rollback-${suffix}`;
      invalid.data.match.gameData.gameSessionId = `rollback-session-${suffix}`;
      invalid.data.teams = [
        { teamIndex: 2 },
        { teamIndex: 2 },
      ];
      const failure = await service.ingest(rollbackSha, invalid);
      assert.equal(failure.outcome, 'failed');
      assert.equal(failure.attempt.status, 'failed');
      const remaining = await testPool.query(
        `SELECT COUNT(*)::int AS count
         FROM fortnite_replay.game_match
         WHERE identity_key = $1`,
        [`session:${invalid.data.match.gameData.gameSessionId}`],
      );
      assert.equal(remaining.rows[0].count, 0);
    });

    await t.test('PostgreSQL rejects an invalid match start timestamp without persisting the match', async () => {
      const invalid = structuredClone(input);
      const invalidSha = randomBytes(32).toString('hex');
      testHashes.push(invalidSha);
      invalid.idempotency_key = `invalid-timestamp-${suffix}`;
      invalid.data.match.gameData.gameSessionId = `invalid-timestamp-${suffix}`;
      invalid.data.match.gameData.utcTimeStartedMatch = 'not-a-timestamp';
      const failure = await service.ingest(invalidSha, invalid);
      assert.equal(failure.outcome, 'failed');
      assert.equal(failure.attempt.status, 'failed');
      const remaining = await testPool.query(
        'SELECT COUNT(*)::int AS count FROM fortnite_replay.game_match WHERE identity_key = $1',
        [`session:${invalid.data.match.gameData.gameSessionId}`],
      );
      assert.equal(remaining.rows[0].count, 0);
    });

    await t.test('omitted and null groups are recorded without deleting earlier observations', async () => {
      const partial = structuredClone(input);
      partial.idempotency_key = `partial-${suffix}`;
      partial.data = {
        parseMode: 'EventsOnly',
        match: { gameData: { gameSessionId: matchKey } },
        observations: null,
      };
      const result = await service.ingest(sha256, partial);
      assert.equal(result.outcome, 'created');
      const preserved = await testPool.query(
        `SELECT
          (SELECT COUNT(*)::int FROM fortnite_replay.container_interaction WHERE match_id = (
            SELECT match_id FROM fortnite_replay.match_processing_attempt WHERE processing_attempt_id = $1
          )) AS interactions,
          (SELECT value_state FROM fortnite_replay.processing_section
           WHERE processing_attempt_id = $1 AND section_name = 'players') AS players_state,
          (SELECT value_state FROM fortnite_replay.processing_section
           WHERE processing_attempt_id = $1 AND section_name = 'observations') AS observations_state`,
        [result.attempt.id],
      );
      assert.deepEqual(preserved.rows[0], {
        interactions: 1,
        players_state: 'missing',
        observations_state: 'null',
      });
    });
  } finally {
    await testPool.query(
      `DELETE FROM fortnite_replay.game_match
       WHERE identity_key = ANY($1::text[])`,
      [
        [
          `session:${matchKey}`,
          `session:concurrent-session-${suffix}`,
          `session:rollback-session-${suffix}`,
        ],
      ],
    );
    await testPool.query(
      'DELETE FROM fortnite_replay.processing_attempt WHERE file_sha256 = ANY($1::char(64)[])',
      [testHashes],
    );
    await testPool.query(
      'DELETE FROM fortnite_replay.replay_upload WHERE file_sha256 = ANY($1::char(64)[])',
      [testHashes],
    );
    await testPool.query('DELETE FROM fortnite_replay.replay_file WHERE file_sha256 = ANY($1::char(64)[])', [testHashes]);
    await testPool.query(
      'DELETE FROM fortnite_replay.player_identity WHERE epic_id = $1 OR bot_id = $2',
      [epicId, botId],
    );
    pool.connect = originalConnect;
    if (originalAppId === undefined) delete process.env.REPLAY_APPLICATION_ID;
    else process.env.REPLAY_APPLICATION_ID = originalAppId;
    await testPool.end();
  }
});
