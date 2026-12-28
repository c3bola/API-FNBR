'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');

process.env.JWT_SECRET ??= 'lojarl-unit-test';

const {
  formatItemPrice,
  formatShopDateLabel,
  ItemShopClient,
  normalizeSearchTerm,
  resetTimeInBrasilia,
} = require('../dist/modules/lojarl/itemshop.client.js');
const {
  buildItemCardPayload,
  buildShopMosaicPayload,
  paginateShopSections,
} = require('../dist/modules/lojarl/lojarl.render.js');
const { defaultTemplateByCode } = require('../dist/modules/render/default-templates.js');

test('default Fabric templates for Rocket League shop and item card exist', () => {
  const shop = defaultTemplateByCode('lojarl_shop');
  const item = defaultTemplateByCode('lojarl_item');
  assert.ok(shop);
  assert.ok(item);
  assert.deepEqual([shop.width, shop.height], [1400, 1800]);
  assert.deepEqual([item.width, item.height], [822, 1122]);
  assert.ok(shop.canvas.objects.some((obj) => obj.bindField === 'mosaic.grid'));
  assert.ok(shop.canvas.objects.some((obj) => obj.bindField === 'shop.source'));
  assert.ok(item.canvas.objects.some((obj) => obj.bindField === 'item.image'));
});

test('formatItemPrice handles numeric credits, ISO currency and null amount labels', () => {
  assert.equal(formatItemPrice({ amount: 2500, label: null, currency: 'Credits' }), '2.500 Credits');
  assert.equal(formatItemPrice({ amount: null, label: 'Included', currency: null }), 'Included');
  assert.equal(formatItemPrice(null), 'Sem preço');
  assert.match(formatItemPrice({ amount: 9.99, label: null, currency: 'USD' }), /9,99/);
  assert.equal(formatShopDateLabel('2026-12-28'), '28/12/2026');
  assert.equal(normalizeSearchTerm('Fênnec Titânio'), 'fennec titanio');
});

test('the reset follows the clocks of Los Angeles', () => {
  const reset = { hourUtc: 12, minuteUtc: 0, weekday: null, timeZone: 'America/Los_Angeles' };
  assert.equal(resetTimeInBrasilia(reset, new Date('2026-12-28T10:00:00Z')), '17:00');
  assert.equal(resetTimeInBrasilia(reset, new Date('2026-07-01T10:00:00Z')), '16:00');
  assert.equal(resetTimeInBrasilia(null), null);
});

test('paginateShopSections splits large Rocket League shops into readable Fabric pages', () => {
  const mkItems = (prefix, count) => Array.from({ length: count }, (_, i) => ({
    id: `${prefix}-${i}`,
    itemKey: `rl:${prefix}:${i}`,
    name: `${prefix} Item ${i + 1}`,
    type: 'Decal',
    rarity: { name: 'Limited', color: '#f08d3a' },
    price: { amount: 500, label: null, currency: 'Credits' },
    images: { card: null, render: null },
    badge: null,
    availability: null,
    bundle: null,
    contents: [],
    soldOut: false,
    sourceUrl: null,
    paint: i === 0 ? { name: 'Titanium White', color: '#e7e7e7' } : null,
  }));

  const shop = {
    game: 'rocket-league',
    shopDate: '2026-12-28',
    updatedAt: '2026-12-28T00:00:00Z',
    expiresAt: '2026-12-28T20:00:00Z',
    stale: false,
    itemCount: 30,
    images: [],
    sections: [
      { title: 'Featured Shop', upcoming: false, endsAt: null, items: mkItems('feat', 10) },
      { title: 'RLCS', upcoming: false, endsAt: null, items: mkItems('rlcs', 20) },
    ],
  };

  const pages = paginateShopSections(shop.sections);
  assert.deepEqual(pages.map((page) => page.sections.map((section) => [section.title, section.lines])), [
    [['Destaques', [3, 3, 4]]], [['RLCS', [4, 4, 4]]], [['RLCS', [4, 4]]],
  ]);
  assert.deepEqual(pages.map((page) => page.itemCount), [10, 12, 8]);

  // Seções pequenas dividem uma fileira, e nenhuma loja passa do limite de um álbum do Telegram.
  const small = [['A', 3], ['B', 1], ['C', 2]].map(([title, count]) => ({ title, upcoming: false, endsAt: null, items: mkItems(title, count) }));
  assert.deepEqual(paginateShopSections(small)[0].sections.map((section) => section.row), [0, 0, 1]);
  const huge = paginateShopSections([{ title: 'X', upcoming: false, endsAt: null, items: mkItems('x', 201) }]);
  assert.equal(huge.length, 10);
  assert.equal(huge.reduce((sum, page) => sum + page.itemCount, 0), 201);
  assert.deepEqual(paginateShopSections([]), []);

  const built = buildShopMosaicPayload(shop, { attribution: { text: 'Data from itemshop.gg', url: 'https://itemshop.gg/rocket-league' } }, 0);
  assert.equal(built.payload.layout, 'shop');
  assert.equal(built.payload.fields['shop.attribution'], 'Data from itemshop.gg');
  assert.equal(built.payload.shopSections[0].items[0].paintName, 'Branco-titânio');

  const card = buildItemCardPayload(shop.sections[0].items[0], 'Featured Shop');
  assert.equal(card.fields['item.name'], 'feat Item 1');
  assert.equal(card.fields['item.paint'], 'Pintura: Branco-titânio');
});

test('ItemShopClient fails cleanly when ITEMSHOP_API_KEY is missing for history/items', async () => {
  const prev = process.env.ITEMSHOP_API_KEY;
  delete process.env.ITEMSHOP_API_KEY;
  try {
    const client = new ItemShopClient();
    await assert.rejects(() => client.historyDays(), /ITEMSHOP_API_KEY/);
    await assert.rejects(() => client.itemHistory('rl:7570:12'), /ITEMSHOP_API_KEY/);
  } finally {
    if (prev !== undefined) process.env.ITEMSHOP_API_KEY = prev;
  }
});

test('the item card fills the type, and an unknown bundle is not "0 items"', () => {
  const { buildItemCardPayload } = require('../dist/modules/lojarl/lojarl.render');
  const item = { itemKey: 'rl:bundle:1', name: 'AUDI R8', images: { card: null, render: null }, contents: [], price: { amount: 2400, currency: 'Credits' } };
  assert.equal(buildItemCardPayload({ ...item, type: '0 items' }, 'Loja').fields['item.type'], 'Pacote');
  assert.equal(buildItemCardPayload({ ...item, type: 'Goal Explosion' }, 'Loja').fields['item.type'], 'Explosão de gol');
});

test('the price of the card separates credits, other prices and sold out items', () => {
  const item = { itemKey: 'rl:1', name: 'Fennec', type: 'Body', images: null, contents: [], soldOut: false, price: { amount: 2500, currency: 'Credits' } };
  const fields = (changes) => { const { fields: f } = buildItemCardPayload({ ...item, ...changes }, 'Loja'); return [f['item.price'], f['item.coin'], f['item.priceNote']]; };
  assert.deepEqual(fields({}), ['2.500', 'sim', '']);
  assert.deepEqual(fields({ soldOut: true }), ['2.500', 'sim', 'ESGOTADO']);
  assert.deepEqual(fields({ price: { amount: null, label: 'Included', currency: null } }), ['', '', 'Included']);
  assert.deepEqual(fields({ price: { amount: null, label: '200–700 Credits each', currency: 'Credits' } }), ['200–700 cada', 'sim', '']);
});

test('search finds an item by its English and Portuguese names', () => {
  const { searchText } = require('../dist/modules/lojarl/lojarl.texts.js');
  const text = normalizeSearchTerm(searchText({ name: 'Zomba', type: 'Wheels', rarity: null, paint: { name: 'Titanium White', color: null } }));
  for (const term of ['wheels', 'rodas', 'titanium white', 'branco-titanio']) assert.ok(text.includes(term), term);
});
