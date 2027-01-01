// De quanto em quanto tempo o placar de um grupo recomeça, em Brasília.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { lastResetOf, nextResetOf, scheduleProblem } = require('../dist/modules/games/games.group-schedule.js');

// Sexta-feira, 01/01/2027, 22:30 em Brasília: em UTC já é dia 2.
const now = new Date('2027-01-02T01:30:00Z');
const around = (frequency, day, hour) => [lastResetOf, nextResetOf].map((find) => find({ frequency, day, hour }, now)?.toISOString().slice(0, 16) ?? null);

test('finds the last and the next reset of each frequency', () => {
  assert.deepEqual(around('none', 1, 0), [null, null]);
  assert.deepEqual(around('daily', 1, 0), ['2027-01-01T03:00', '2027-01-02T03:00']);
  assert.deepEqual(around('daily', 1, 23), ['2027-01-01T02:00', '2027-01-02T02:00']);
  assert.deepEqual(around('weekly', 1, 0), ['2026-12-28T03:00', '2027-01-04T03:00']);
  assert.deepEqual(around('weekly', 7, 9), ['2026-12-27T12:00', '2027-01-03T12:00']);
  assert.deepEqual(around('biweekly', 1, 0), ['2027-01-01T03:00', '2027-01-16T03:00']);
  assert.deepEqual(around('biweekly', 13, 0), ['2026-12-28T03:00', '2027-01-13T03:00']);
  assert.deepEqual(around('monthly', 2, 0), ['2026-12-02T03:00', '2027-01-02T03:00']);
});

test('the exact time already counts, and only days that every month has are accepted', () => {
  const at = new Date('2027-01-01T03:00:00Z');
  assert.deepEqual([lastResetOf({ frequency: 'daily', day: 1, hour: 0 }, at), nextResetOf({ frequency: 'daily', day: 1, hour: 0 }, at).toISOString()], [at, '2027-01-02T03:00:00.000Z']);
  assert.deepEqual([['weekly', 7], ['biweekly', 13], ['monthly', 28]].map(([frequency, day]) => scheduleProblem({ frequency, day, hour: 0 })), [null, null, null]);
  assert.match(scheduleProblem({ frequency: 'biweekly', day: 14, hour: 0 }), /1 a 13/);
});
