'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mapPlaylists, mapBanners, mapNews, nextDailyRun, todaysSlot } = require('../dist/modules/knowledge/knowledge.mappers.js');
const { isDue } = require('../dist/modules/knowledge/knowledge.scheduler.js');

test('mapPlaylists keeps https images only and drops repeated ids', () => {
  const rows = mapPlaylists([
    { id: 'Playlist_DefaultDuo', name: 'Duplas', isLimitedTimeMode: false, images: { showcase: 'https://fortnite-api.com/a.png', missionIcon: 'http://x/b.png' } },
    { id: 'Playlist_DefaultDuo', name: 'Repetido' },
    { name: 'Sem id' },
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, 'Duplas');
  assert.equal(rows[0].showcase_url, 'https://fortnite-api.com/a.png');
  assert.equal(rows[0].mission_icon_url, null);
});

test('mapBanners reads the introduction chapter and season', () => {
  const [row] = mapBanners([{ id: 'Banner_X', name: 'Ícone', introduction: { chapter: '7', season: '2' }, images: { icon: 'https://f/i.png' } }]);
  assert.equal(row.intro_chapter, 7);
  assert.equal(row.intro_season, '2');
  assert.equal(row.icon_url, 'https://f/i.png');
});

test('mapNews keeps Battle Royale ids and derives a stable key for Save the World', () => {
  const data = {
    br: { motds: [{ id: 'abc', title: 'Nova temporada', image: 'https://cdn/img.jpeg?width=1920', tileImage: 'https://cdn/tile.jpeg' }] },
    stw: { messages: [{ title: 'Aviso', image: 'https://cdn/stw.jpg' }, { title: 'Aviso', image: 'https://cdn/stw.jpg' }] },
  };
  const rows = mapNews(data);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].source_key, 'abc');
  assert.equal(rows[1].mode, 'stw');
  assert.equal(rows[1].source_key, mapNews(data)[1].source_key);
});

test('the daily run is at 00:01 UTC', () => {
  assert.equal(nextDailyRun(new Date('2026-12-22T00:00:30Z')).toISOString(), '2026-12-22T00:01:00.000Z');
  assert.equal(nextDailyRun(new Date('2026-12-22T00:01:00Z')).toISOString(), '2026-12-23T00:01:00.000Z');
  assert.equal(nextDailyRun(new Date('2026-12-22T23:59:00Z')).toISOString(), '2026-12-23T00:01:00.000Z');
  assert.equal(todaysSlot(new Date('2026-12-22T15:00:00Z')).toISOString(), '2026-12-22T00:01:00.000Z');
});

test('the scheduler runs once a day and retries a failed day a few times', () => {
  const now = new Date('2026-12-22T03:00:00Z');
  assert.equal(isDue(new Date('2026-12-22T00:00:59Z'), []), false, 'before 00:01');
  assert.equal(isDue(now, []), true, 'nothing ran today');
  assert.equal(isDue(now, [{ status: 'success', started_at: new Date('2026-12-22T00:01:00Z') }]), false);
  assert.equal(isDue(now, [{ status: 'running', started_at: new Date('2026-12-22T02:59:00Z') }]), false);
  assert.equal(isDue(now, [{ status: 'failed', started_at: new Date('2026-12-22T02:50:00Z') }]), false, 'retry waits 30 min');
  assert.equal(isDue(now, [{ status: 'failed', started_at: new Date('2026-12-22T02:00:00Z') }]), true);
  const three = Array.from({ length: 3 }, () => ({ status: 'failed', started_at: new Date('2026-12-22T01:00:00Z') }));
  assert.equal(isDue(now, three), false, 'at most 3 attempts');
});
