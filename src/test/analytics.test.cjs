const assert = require('node:assert/strict');
const { once } = require('node:events');
const { test } = require('node:test');
const app = require('../dist/apifnbr.js').default;
const { pool } = require('../dist/infra/database/postgres.config.js');
const { AnalyticsRepository } = require('../dist/modules/analytics/analytics.repository.js');

test('home analytics reports observed data and explicit unavailable classifications', async (t) => {
  const originalQuery = pool.query;
  const originalError = console.error;
  const queries = [];
  let counts = { players: '0', treasure_events: '0' };
  let rankingRows = [];
  let activityRows = [];
  let fail = false;
  pool.query = async (sql, params) => {
    queries.push({ sql, params });
    if (fail) throw new Error('private database detail');
    if (sql.includes('AS treasure_events')) return { rows: [counts] };
    if (sql.includes('COUNT(*)::text AS value')) return { rows: rankingRows };
    return { rows: activityRows };
  };
  console.error = () => {};
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1/analytics`;

  async function get(path) {
    const response = await fetch(`${base}${path}`);
    return { status: response.status, body: await response.json() };
  }

  try {
    await t.test('empty data has zero supported counts and no fabricated chest/token values', async () => {
      const response = await get('/home');
      assert.equal(response.status, 200);
      assert.deepEqual(response.body.data.indicators, {
        chests: {
          value: null,
          availability: 'unavailable',
          metric: 'confirmed_chest_opens',
          description: 'Confirmed number of opened chests.',
          reason: 'Recorded container interactions do not prove that a chest was opened.',
        },
        players: {
          value: 0,
          availability: 'available',
          metric: 'identified_players',
          description: 'Distinct non-bot player identities with an Epic ID or platform network ID.',
        },
        treasures: {
          value: 0,
          availability: 'available',
          metric: 'treasure_events_observed',
          description: 'Recorded treasure event rows; not a count of tokens.',
        },
        tokens: {
          value: null,
          availability: 'unavailable',
          metric: 'tokens_found',
          description: 'Number of classified tokens found.',
          reason: 'The parser records prize IDs and prize-handler grants without a documented token classification.',
        },
      });

      assert.equal(response.body.data.ranking.metric, 'container_interactions');
      assert.equal(response.body.data.hall_of_fame.availability, 'unavailable');
      assert.deepEqual(response.body.data.hall_of_fame.items, []);
      assert.deepEqual(response.body.data.recent_activity, []);
      assert.equal(queries.length, 3);
    });

    await t.test('ranks observed interactions and returns recent raw events without reclassification', async () => {
      counts = { players: '2', treasure_events: '1' };
      rankingRows = [
        { player_id: '10', display_name: 'Alice', value: '3' },
        { player_id: '20', display_name: null, value: '1' },
      ];
      activityRows = [
        {
          id: 'treasure_event:11',
          event_type: 'treasure_event',
          player_id: null,
          player_name: null,
          match_id: '42',
          observed_value: 'prize:unknown',
          received_at: new Date('2026-01-02T03:04:05Z'),
          event_time_seconds: 18.5,
          description: 'Treasure event observed; reward classification is unavailable.',
        },
      ];
      const response = await get('/home?limit=2');
      assert.equal(response.status, 200);
      assert.deepEqual(response.body.data.ranking.items, [
        { position: 1, player_id: 10, display_name: 'Alice', value: 3 },
        { position: 2, player_id: 20, display_name: null, value: 1 },
      ]);
      assert.deepEqual(response.body.data.recent_activity, [{
        id: 'treasure_event:11',
        event_type: 'treasure_event',
        player_id: null,
        player_name: null,
        match_id: 42,
        observed_value: 'prize:unknown',
        received_at: '2026-01-02T03:04:05.000Z',
        event_time_seconds: 18.5,
        description: 'Treasure event observed; reward classification is unavailable.',
      }]);
      assert.deepEqual(queries.slice(-3).map((query) => query.params), [undefined, [2], [2]]);
    });

    await t.test('rejects invalid limits before database access and sanitizes database errors', async () => {
      const before = queries.length;
      assert.equal((await get('/home?limit=0')).status, 400);
      assert.equal((await get('/home?limit=1.5')).status, 400);
      assert.equal(queries.length, before);
      fail = true;
      const response = await get('/home');
      assert.equal(response.status, 500);
      assert.equal(JSON.stringify(response.body).includes('private database detail'), false);
    });

    await t.test('uses only normalized tables and parameterizes query limits', async () => {
      const homeQueries = queries.filter((query) => query.sql.includes('fortnite_replay.'));
      assert.ok(homeQueries.length >= 3);
      assert.equal(homeQueries.some((query) => query.sql.includes('tb_')), false);
      assert.ok(homeQueries.some((query) => query.sql.includes('LIMIT $1') && query.params?.[0] === 2));
    });
  } finally {
    pool.query = originalQuery;
    console.error = originalError;
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await pool.end();
  }
});

test('screen routes expose available observations and validate player search', async () => {
  const proto = AnalyticsRepository.prototype;
  const originals = {
    getHome: proto.getHome,
    getScreenTotals: proto.getScreenTotals,
    getScreenPlayers: proto.getScreenPlayers,
    getPlaylistCounts: proto.getPlaylistCounts,
  };
  const calls = [];
  proto.getHome = async () => ({ recent_activity: [] });
  proto.getScreenTotals = async () => ({
    identified_players: 1, matches_recorded: 2,
    container_interactions_observed: 3, treasure_events_observed: 0,
  });
  proto.getScreenPlayers = async (...args) => {
    calls.push(args);
    return { items: [], total: 0, page: args[2], page_size: args[3] };
  };
  proto.getPlaylistCounts = async () => [{ playlist: 'playlist-a', matches_recorded: 2 }];
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1/analytics/screens`;
  try {
    for (const path of ['/home', '/statistics', '/ranking', '/players', '/search?search=Alice']) {
      const response = await fetch(`${base}${path}`);
      assert.equal(response.status, 200, path);
      const body = await response.json();
      assert.equal(body.success, true);
      assert.equal(body.data.totals.identified_players, 1);
      assert.equal(JSON.stringify(body).includes('"tokens"'), false);
      assert.equal(JSON.stringify(body).includes('"chests"'), false);
    }
    assert.deepEqual(calls.at(-1), ['Alice', 'matches_played', 1, 25]);
    assert.equal((await fetch(`${base}/search`)).status, 400);
    assert.equal((await fetch(`${base}/ranking?sort=not-supported`)).status, 400);
    assert.equal((await fetch(`${base}/players?page_size=101`)).status, 400);
  } finally {
    Object.assign(proto, originals);
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
