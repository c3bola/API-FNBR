const assert = require('node:assert/strict');
const { test } = require('node:test');
const { chanceSummary, DEFAULT_CHANCES, drawByTier, luckOf, pickWinners, winChances } = require('../dist/modules/giveaways/giveaways.chances.js');

const person = (id, fields = {}) => ({ id, joined: 0, wins: 0, roundWins: 0, waiting: 0, drawsSinceWin: null, lastWinAt: null, ...fields });
const luck = (fields, rules = {}) => luckOf([person('a', fields)], { ...DEFAULT_CHANCES, ...rules }).get('a');
const sum = (chances) => [...chances.values()].reduce((total, value) => total + value, 0);

test('winners are unique and the weight changes the chance', () => {
  assert.deepEqual(pickWinners([{ id: 'a', weight: 1 }, { id: 'b', weight: 1 }], 5).sort(), ['a', 'b']);
  let heavy = 0;
  for (let i = 0; i < 4000; i++) if (pickWinners([{ id: 'a', weight: 1 }, { id: 'b', weight: 0.25 }], 1)[0] === 'a') heavy++;
  assert.ok(heavy > 3000 && heavy < 3400, `peso ignorado: ${heavy}`);
});

test('random gives everyone the same chance, whatever happened before', () => {
  const people = [person('a', { wins: 5, drawsSinceWin: 0 }), person('b', { joined: 9, waiting: 9 })];
  assert.deepEqual([...luckOf(people, { ...DEFAULT_CHANCES, mode: 'random' }).values()].map(({ weight, tier }) => [weight, tier]), [[1, 0], [1, 0]]);
});

test('balanced rewards waiting and newcomers, and rests who has just won', () => {
  assert.deepEqual(luck({}), { weight: 1.5, tier: 0, reason: 'newcomer' });
  assert.deepEqual(luck({ joined: 2, waiting: 2 }).weight, 1.5);
  assert.deepEqual(luck({ joined: 3, waiting: 3 }), { weight: 1.75, tier: 0, reason: 'waiting' });
  assert.equal(luck({ joined: 40, waiting: 40 }).weight, 3, 'há um teto');
  assert.deepEqual(luck({ joined: 5, wins: 1, waiting: 1, drawsSinceWin: 1 }), { weight: 0.25, tier: 0, reason: 'resting' });
  assert.deepEqual(luck({ joined: 6, wins: 1, waiting: 0, drawsSinceWin: 2 }).reason, 'base');
  assert.equal(luck({ joined: 5, wins: 1, drawsSinceWin: 0 }, { restPercent: 0 }).tier, 1);
  let last = 0;
  for (let joined = 0; joined < 20; joined++) { const { weight } = luck({ joined, waiting: joined }); assert.ok(weight >= last, `a chance caiu na participação ${joined}`); last = weight; }
});

test('rotation draws first who won fewer times', () => {
  const people = [...luckOf([person('a', { roundWins: 1 }), person('b'), person('c')], { ...DEFAULT_CHANCES, mode: 'rotation' })].map(([id, item]) => ({ id, ...item }));
  for (let i = 0; i < 50; i++) assert.ok(!drawByTier(people, 2).includes('a'));
  assert.equal(drawByTier(people, 3)[2], 'a');
  assert.deepEqual([...winChances(people, 1).entries()], [['b', 0.5], ['c', 0.5], ['a', 0]]);
});

test('the chances add up to the number of winners and match the draw', () => {
  const people = Array.from({ length: 12 }, (_, index) => ({ id: String(index), weight: [0.25, 1, 1.5, 3][index % 4], tier: 0 }));
  for (const winners of [1, 2, 5, 12]) assert.ok(Math.abs(sum(winChances(people, winners)) - winners) < 1e-6);
  const chances = winChances(people, 3);
  const hits = new Map(people.map(({ id }) => [id, 0]));
  for (let i = 0; i < 20000; i++) for (const id of drawByTier(people, 3)) hits.set(id, hits.get(id) + 1);
  for (const { id } of people) assert.ok(Math.abs(hits.get(id) / 20000 - chances.get(id)) < 0.03, `${id}: ${hits.get(id) / 20000} e ${chances.get(id)}`);
});

test('the sentence of the group follows what is on', () => {
  assert.match(chanceSummary(DEFAULT_CHANCES), /não ganha tem mais chance.*bônus/);
  assert.doesNotMatch(chanceSummary({ ...DEFAULT_CHANCES, newcomerDraws: 0 }), /bônus/);
  assert.match(chanceSummary({ ...DEFAULT_CHANCES, mode: 'random' }), /mesma chance/);
});
