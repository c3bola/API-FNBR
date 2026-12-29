'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
process.env.JWT_SECRET ??= 'lojafortnite-unit-test';

const { dateOf, dayOf, fingerprintOf, momentLabel, normalizeOffers, sectionsOf, turnOf } = require('../dist/modules/lojafortnite/shop.offers.js');
const { historyWindows } = require('../dist/modules/lojafortnite/shop.mirror.js');
const { choose, learn, newWeights, probabilityOf, ShopHistory } = require('../dist/modules/lojafortnite/prediction.model.js');
const { buildCaption, captionIssues } = require('../dist/modules/lojafortnite/lojafortnite.caption.js');
const { shopPayload } = require('../dist/modules/lojafortnite/lojafortnite.render.js');
const { readSettings } = require('../dist/modules/lojafortnite/lojafortnite.settings.js');

const entry = (id, fields = {}) => ({ finalPrice: 800, regularPrice: 800, inDate: '2026-12-29T00:00:00Z', outDate: '2026-12-30T23:59:59.999Z', layout: { name: 'Marvel', rank: 5 },
  brItems: [{ id, name: id, type: { value: 'outfit', displayValue: 'Traje' } }], ...fields });

test('offers keep the order of the game, and the same content has the same key', () => {
  const offers = normalizeOffers([
    entry('Fim', { layout: { name: 'Fim', rank: 1 } }),
    entry('Hulk', { bundle: { name: 'Pacotão Hulk' }, finalPrice: 1800, regularPrice: 2600, colors: { color1: '0F7A4DFF' },
      brItems: [{ id: 'Bag', name: 'Bolsa', type: { value: 'backpack' } }, { id: 'Hulk', name: 'Hulk', type: { value: 'outfit' } }] }),
    entry('Sam'), entry('Sam'),
    { inDate: '2026-12-29T00:00:00Z', finalPrice: 500, tracks: [{ id: 'sid_1', title: 'Música X', artist: 'Banda' }] }]);
  assert.deepEqual(sectionsOf(offers).map(({ title, offers: list }) => [title, list.length]), [['Marvel', 2], ['Fim', 1], ['Mais itens', 1]]);
  const [bundle] = offers;
  assert.deepEqual([bundle.name, bundle.type, bundle.price, bundle.regularPrice, bundle.gameIds, bundle.colors], ['Pacotão Hulk', 'bundle', 1800, 2600, ['hulk', 'bag'], ['#0f7a4d']]);
  assert.deepEqual([offers.at(-1).name, offers.at(-1).typeName, offers.at(-1).type], ['Música X', 'Banda', 'track']);
  assert.equal(fingerprintOf(offers), fingerprintOf([...offers].reverse()));
});

test('days in a row of the history become one stay, and the shop day ends at 21h in Brasilia', () => {
  const windows = historyWindows({ br: [{ id: 'A', shopHistory: ['2026-01-02T00:00:00Z', '2026-01-01T00:00:00Z', '2026-01-05T00:00:00Z'] }, { id: 'B', shopHistory: null }], outro: null });
  assert.deepEqual(windows.map(({ inAt, outAt }) => [dateOf(dayOf(inAt)), dateOf(dayOf(outAt))]), [['2026-01-01', '2026-01-03'], ['2026-01-05', '2026-01-06']]);
  assert.equal(momentLabel(turnOf('2026-12-29')), '29/12 às 21h');
  assert.equal(momentLabel('2026-12-30T23:59:59.999Z'), '30/12 às 21h');
});

test('the model learns the rhythm of each skin, never sees the future and does not fill the list with one set', () => {
  // Doze skins voltam a cada 30 dias; outras doze, a cada 200.
  const skins = Array.from({ length: 24 }, (_, id) => {
    const every = id < 12 ? 30 : 200;
    const stays = [];
    for (let day = 20000 + id * 2; day < 20900; day += every) stays.push([day, day + 1]);
    return { id, set: id < 12 ? 'juntas' : null, series: null, stays };
  });
  const history = new ShopHistory(skins);
  const weights = newWeights();
  let [hits, total, chance] = [0, 0, 0];
  for (let day = 20300; day < 20800; day++) {
    const candidates = history.candidates(day);
    if (day >= 20700) chance += candidates.filter(({ index }) => history.returnOf(index, day) === day).length / candidates.length / 100;
    if (day >= 20700) for (const { index } of choose(history, weights, candidates, 2, 2)) { total++; hits += Number(history.returnOf(index, day) === day); }
    learn(weights, candidates.map(({ index, features }) => ({ features, returned: history.returnOf(index, day) === day })));
  }
  assert.ok(hits / total > chance * 4, `${hits}/${total}, sorteio ${chance}`);
  const day = 20800;
  const past = new ShopHistory(skins.map((skin) => ({ ...skin, stays: skin.stays.filter(([first]) => first < day) })));
  assert.deepEqual(past.candidates(day), history.candidates(day));
  const picks = choose(history, weights, history.candidates(day), 10, 2);
  assert.equal(picks.filter(({ index }) => index < 12).length, 2);
  assert.ok(picks.every(({ probability }) => probability > 0 && probability < 1));
  assert.ok(probabilityOf(newWeights(), ['base']) < 0.02);
});

test('a caption Telegram would refuse gives way to the default one', () => {
  assert.deepEqual(captionIssues('<b>{{date}}</b> {{total}}'), []);
  assert.match(captionIssues('{{nada}}')[0], /Variável desconhecida/);
  assert.equal(captionIssues('{{button:a|https://t.me}}').length > 0, true);
  assert.ok(captionIssues('<b>aberta').length > 0);
  const values = { date: '29/12/2026', total: '3 ofertas', section_count: '1 seção', until: '29/12 às 21h', support: '', returning: '', new_items: '', highlights: '', sections: '', pages: '', source: '' };
  assert.equal(buildCaption('Loja {{date}}', values), 'Loja 29/12/2026');
  assert.match(buildCaption('<b>aberta', values), /Loja do Fortnite — 29\/12\/2026/);
  assert.match(buildCaption('Loja', values, true), /Entrou agora/);
});

test('a shop of any size fits in one Telegram album without losing offers', () => {
  const offers = normalizeOffers(Array.from({ length: 420 }, (_, index) => entry(`s${index}`, { layout: { name: `Seção ${index % 45}`, rank: index % 45 } })));
  const { pages } = shopPayload({ shopDate: '2026-12-29', offers });
  assert.ok(pages <= 10);
  const names = new Set();
  for (let page = 0; page < pages; page++) for (const { items } of shopPayload({ shopDate: '2026-12-29', offers }, page).payload.shopSections) for (const { name } of items) names.add(name);
  assert.equal(names.size, 420);
});

test('settings have safe defaults: nothing about files or prediction is posted until someone turns it on', () => {
  const { fileMode, postPrediction, postPredictionResult, predictionHour, hiddenTypes } = readSettings({ fileMode: 'x', predictionHour: 99, hiddenTypes: ['track', 'nada'] });
  assert.deepEqual([fileMode, postPrediction, postPredictionResult, predictionHour, hiddenTypes], ['off', false, false, 20, ['track']]);
});
