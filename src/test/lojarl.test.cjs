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
  assert.ok(shop.canvas.objects.some((obj) => obj.bindField === 'shop.attribution'));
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

  const pages = paginateShopSections(shop.sections, 16);
  assert.equal(pages.length, 3);
  assert.equal(pages[0].itemCount, 10);
  assert.equal(pages[1].itemCount, 16);
  assert.equal(pages[2].itemCount, 4);

  const built = buildShopMosaicPayload(shop, { attribution: { text: 'Data from itemshop.gg', url: 'https://itemshop.gg/rocket-league' } }, 0);
  assert.equal(built.payload.layout, 'shop');
  assert.equal(built.payload.fields['shop.attribution'], 'Data from itemshop.gg');
  assert.equal(built.payload.shopSections[0].items[0].paintName, 'Titanium White');

  const card = buildItemCardPayload(shop.sections[0].items[0], 'Featured Shop');
  assert.equal(card.fields['item.name'], 'feat Item 1');
  assert.equal(card.fields['item.paint'], 'Pintura: Titanium White');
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
  assert.equal(buildItemCardPayload({ ...item, type: 'Goal Explosion' }, 'Loja').fields['item.type'], 'Goal Explosion');
});
