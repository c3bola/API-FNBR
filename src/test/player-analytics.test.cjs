const assert = require('node:assert/strict');
const { once } = require('node:events');
const { test } = require('node:test');
const app = require('../dist/apifnbr.js').default;
const { AnalyticsRepository } = require('../dist/modules/analytics/analytics.repository.js');

test('public player analytics routes validate filters and return bounded profile data', async (t) => {
  const proto = AnalyticsRepository.prototype;
  const originals = {
    getPlayerSummary: proto.getPlayerSummary,
    getPlayerHistory: proto.getPlayerHistory,
    getPlayerTeammates: proto.getPlayerTeammates,
    getPlayerTreasureEvents: proto.getPlayerTreasureEvents,
  };
  const calls = [];
  proto.getPlayerSummary = async (...args) => {
    calls.push(['summary', ...args]);
    return {
      player_id: 17,
      epic_id: 'epic-17',
      display_name: 'Player 17',
      matches_played: 2,
      wins: null,
      kills: null,
      team_kills: null,
      average_placement: null,
      container_interactions_observed: 5,
      classified_container_interactions: 4,
      unclassified_container_interactions: 1,
      ammo_boxes_observed: 0,
      food_boxes_observed: 0,
      other_containers_observed: 0,
      destroyed_containers_observed: 1,
      treasure_events_observed: 1,
      average_interactions_per_covered_match: 2.5,
      average_chests_per_covered_match: 2,
      record_interactions_in_match: 3,
      record_chests_in_match: 2,
      matches_with_container_coverage: 2,
      first_match_at: '2026-11-02T18:43:36.488Z',
      last_match_at: '2026-11-03T18:43:36.488Z',
      container_categories: [],
      playlists: [],
      daily_history: [],
    };
  };
  proto.getPlayerHistory = async (...args) => {
    calls.push(['history', ...args]);
    return {
      found: true,
      total: 1,
      items: [{
        match_id: 101,
        match_player_id: 201,
        match_start_at: null,
        playlist: null,
        map_info: null,
        placement: null,
        kills: null,
        team_kills: null,
        total_players: null,
        container_interactions_observed: 0,
        classified_container_interactions: 0,
        destroyed_containers_observed: 0,
        treasure_events_observed: 0,
        container_data_covered: false,
        container_categories: [],
      }],
    };
  };
  proto.getPlayerTeammates = async (...args) => {
    calls.push(['teammates', ...args]);
    return { found: true, total: 0, items: [] };
  };
  proto.getPlayerTreasureEvents = async (...args) => {
    calls.push(['treasures', ...args]);
    return { found: true, total: 0, items: [] };
  };

  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1/analytics/players`;
  async function get(path) {
    const response = await fetch(`${base}${path}`);
    return { status: response.status, body: await response.json() };
  }

  try {
    await t.test('summary returns observed counts and profile history without auth', async () => {
      const response = await get('/17/summary?from=2026-11-01T00%3A00%3A00Z&playlist=Playlist_NoBuildBR_Trio&parse_mode=Normal');
      assert.equal(response.status, 200);
      assert.equal(response.body.data.container_interactions_observed, 5);
      assert.equal(response.body.data.unclassified_container_interactions, 1);
      assert.equal(response.body.data.average_chests_per_covered_match, 2);
      assert.deepEqual(calls.at(-1), ['summary', 17, {
        from: '2026-11-01T00:00:00.000Z',
        to: null,
        playlist: 'Playlist_NoBuildBR_Trio',
        mapInfo: null,
        parseMode: 'Normal',
      }]);
    });

    await t.test('history, teammates, and treasure lists include bounded pagination', async () => {
      const history = await get('/17/history?page=2&page_size=10&sort_order=asc');
      assert.equal(history.status, 200);
      assert.deepEqual(history.body.pagination, { page: 2, page_size: 10, total: 1, total_pages: 1 });
      assert.equal(history.body.data[0].container_data_covered, false);

      for (const section of ['teammates', 'treasures']) {
        const response = await get(`/17/${section}?page_size=5`);
        assert.equal(response.status, 200);
        assert.deepEqual(response.body.pagination, { page: 1, page_size: 5, total: 0, total_pages: 0 });
      }
    });

    await t.test('rejects invalid filters and maps missing identities to 404', async () => {
      assert.equal((await get('/x/summary')).status, 400);
      assert.equal((await get('/17/summary?from=2026-11-03&to=2026-11-02')).status, 400);
      assert.equal((await get('/17/history?page_size=101')).status, 400);
      proto.getPlayerSummary = async () => null;
      assert.equal((await get('/18/summary')).status, 404);
      proto.getPlayerHistory = async () => ({ found: false, total: 0, items: [] });
      assert.equal((await get('/18/history')).status, 404);
    });
  } finally {
    Object.assign(proto, originals);
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
