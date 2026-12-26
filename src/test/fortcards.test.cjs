// Regras do FortCards que não dependem do banco.
const assert = require('node:assert/strict');
const { test } = require('node:test');

const { brasiliaDay, DEFAULT_SETTINGS, freeCouponSlots, normalizeSettings } = require('../dist/modules/fortcards/fortcards.config');
const { cardCaption, cardPayload, tradePayload } = require('../dist/modules/fortcards/fortcards.cards');
const { parseTrade } = require('../dist/modules/fortcards/fortcards.trades');
const { defaultTemplateByCode } = require('../dist/modules/render/default-templates');
const { readCards } = require('../database/import-fortcards.cjs');

const card = { id: 12, name: 'A <b> & C', description: 'Traje', rarity: 'epic', series: null, chapter: 1, season: '6', source: 'itemshop', status: 'available', price: 1500, imageUrl: 'https://x/y.png' };
const at = (value) => new Date(`${value}-03:00`);

test('free coupons count the Brasília times since the last visit, up to two days back', () => {
  const { freeCouponTimes: times } = DEFAULT_SETTINGS;
  assert.equal(freeCouponSlots(times, at('2026-01-10T03:15:00'), at('2026-01-10T09:14:59')), 0);
  assert.equal(freeCouponSlots(times, at('2026-01-10T03:15:00'), at('2026-01-10T09:15:00')), 1);
  assert.equal(freeCouponSlots(times, at('2026-01-10T21:00:00'), at('2026-01-11T03:20:00')), 2, 'atravessa a meia-noite');
  assert.equal(freeCouponSlots(times, at('2025-01-01T00:00:00'), at('2026-01-10T12:00:00')), 8, 'dois dias, quatro por dia');
  assert.equal(freeCouponSlots([], at('2026-01-01T00:00:00'), at('2026-01-10T12:00:00')), 0);
  assert.equal(brasiliaDay(new Date('2026-01-11T02:59:00Z')), '2026-01-10');
});

test('settings out of range fall back to the default', () => {
  assert.deepEqual(normalizeSettings(null), DEFAULT_SETTINGS);
  const settings = normalizeSettings({ couponLimit: 20, starLimit: -1, freeCouponTimes: ['21:00', '25:00', '08:30', '21:00'] });
  assert.deepEqual([settings.couponLimit, settings.starLimit, settings.freeCouponTimes], [20, 1, ['08:30', '21:00']]);
});

test('the trade command reads both sides and refuses repeated or excessive cards', () => {
  assert.deepEqual(parseTrade('123,321 > 32, 15', 3), { give: [123, 321], take: [32, 15] });
  for (const input of ['', '1', '1 >', '> 2', 'a > 2', '1 > 2 > 3', '-1 > 2']) assert.equal(parseTrade(input, 3), null, input);
  assert.throws(() => parseTrade('1 > 1', 3), /duas vezes/);
  assert.throws(() => parseTrade('1,2 > 3', 1), /até 1 card\./);
});

test('images carry no personal data and every field of the default templates exists in the payload', () => {
  const payloads = { fortcards_card: cardPayload(card), fortcards_trade: tradePayload(card, { ...card, id: 13, rarity: 'legendary' }) };
  for (const [code, payload] of Object.entries(payloads)) {
    const known = new Set([...Object.keys(payload.fields), ...Object.keys(payload.images)]);
    const fields = defaultTemplateByCode(code).canvas.objects.map((node) => node.bindField).filter(Boolean);
    assert.deepEqual(fields.filter((field) => !known.has(field)), [], code);
  }
  assert.equal(payloads.fortcards_card.variant, 'Epic');
  assert.match(cardCaption(card, 'Título', 2), /🟣 <code>12<\/code> \| <b>A &lt;b&gt; &amp; C<\/b>[\s\S]*1\.500 V-Bucks[\s\S]*<b>Total:<\/b> 2$/);
});

test('the legacy catalogue keeps its numbers and drops what cannot be a card', () => {
  const { cards, rejected } = readCards({ itens: { CID_1: { idCard: 7, type: 'crew' }, CID_2: { idCard: 7, type: 'crew' }, CID_3: { idCard: 8, type: 'outro' }, CID_4: { type: 'crew' } } }, () => 800);
  assert.deepEqual(cards, [{ id: 7, game_id: 'CID_1', source: 'crew', price: 800 }]);
  assert.equal(rejected.length, 3);
});
