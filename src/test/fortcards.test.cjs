// Regras do FortCards que não dependem do banco.
const assert = require('node:assert/strict');
const { test } = require('node:test');

const { brasiliaDay, DEFAULT_SETTINGS, freeCouponSlots, normalizeSettings } = require('../dist/modules/fortcards/fortcards.config');
const { cardPayload, cardValues, tradePayload } = require('../dist/modules/fortcards/fortcards.cards');
const { DEFAULT_DRAW, normalizeDraw, pickCard, realChances } = require('../dist/modules/fortcards/fortcards.draw');
const { normalizeCoins } = require('../dist/modules/fortcards/fortcards.coins');
const { DEFAULT_MENU, normalizeMenu, normalizeQuestOrder, questOrderSql } = require('../dist/modules/fortcards/fortcards.site-options');
const { normalizePack, packBonus, packPlay, packTier } = require('../dist/modules/fortcards/fortcards.packs');
const { DESIGNS, evolveMoments, MOMENTS, receiveMoments } = require('../dist/modules/fortcards/fortcards.effects');
const { nextStage } = require('../dist/modules/fortcards/fortcards.evolution');
const { evolutionStyles } = require('../dist/modules/fortcards/fortcards.styles');
const { eventsOf } = require('../dist/modules/fortcards/fortcards.events');
const { isShopDue, shopSkins } = require('../dist/modules/fortcards/fortcards.shop');
const { templateParts } = require('../dist/modules/fortcards/fortcards.site-guide');
const { parseTrade } = require('../dist/modules/fortcards/fortcards.trades');
const { limitFor, normalizeRules } = require('../dist/modules/fortcards/fortcards.quota');
const { defaultTemplateByCode, DEFAULT_TEMPLATES } = require('../dist/modules/render/default-templates');
const { normalizePackCards, packRange } = require('../dist/modules/fortcards/fortcards.pack-cards');
const { questPeriod, repeatText } = require('../dist/modules/fortcards/fortcards.quests');
const { movePath } = require('../dist/modules/render/template-parts');

const card = { id: 12, name: 'A <b> & C', description: 'Traje', rarity: 'epic', series: null, chapter: 1, season: '6', source: 'itemshop', status: 'available', price: 1500, imageUrl: 'https://x/y.png' };
const at = (value) => new Date(`${value}-03:00`);

test('the guide finds each part in the design, and skips what is not drawn', () => {
  const template = (code) => { const { canvas, width, height } = defaultTemplateByCode(code); return { canvas, width, height }; };
  for (const code of ['fortcards_card', 'fortcards_card_medalha', 'fortcards_card_orbita', 'fortcards_card_poster']) {
    const parts = templateParts(template(code), cardPayload(card, 'fortcards.me'));
    const names = parts.map((item) => item.part);
    assert.ok(names.includes('name') && names.includes('number') && names.includes('season'), code);
    assert.equal(new Set(names).size, names.length);
    assert.ok(parts.every(({ x, y }) => x >= 1 && x <= 99 && y >= 4 && y <= 96), code);
  }
  assert.ok(!templateParts(template('fortcards_card'), cardPayload({ ...card, description: null }, 'x')).some((item) => item.part === 'description'));
});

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
  assert.deepEqual(parseTrade('123,321 > 32, 15', 3), { give: [123, 321], take: [32, 15], giveLimit: 1 });
  for (const input of ['', '1', '1 >', '>', 'a > 2', '? 1 > 2', '1 > 2 > 3', '-1 > 2']) assert.equal(parseTrade(input, 3), null, input);
  // Só o que a pessoa quer: quem aceita escolhe o resto.
  for (const input of ['> 2', '? > 2']) assert.deepEqual(parseTrade(input, 3), { give: [], take: [2], giveLimit: 1 }, input);
  // Quantos cards quem aceita pode escolher. Sem o x, `3` continua sendo o número de um card.
  for (const input of ['x3 > 2', '3x > 2', 'até 3 > 2', 'X 3>2']) assert.deepEqual(parseTrade(input, 1, 3), { give: [], take: [2], giveLimit: 3 }, input);
  assert.deepEqual(parseTrade('3 > 2', 3), { give: [3], take: [2], giveLimit: 1 });
  for (const input of ['x0 > 2', 'x4 > 2']) assert.throws(() => parseTrade(input, 3), /de 1 a 3 cards/, input);
  assert.throws(() => parseTrade('> 1,2', 3), /um card só/);
  assert.throws(() => parseTrade('1 > 1', 3), /duas vezes/);
  assert.throws(() => parseTrade('1,2 > 3', 1), /até 1 card\./);
});

test('images carry no personal data and every field of the default templates exists in the payload', () => {
  const payloads = { fortcards_card: cardPayload(card, 'Assinatura'), fortcards_trade: tradePayload([card], [{ ...card, id: 13, rarity: 'legendary' }]) };
  for (const [code, payload] of Object.entries(payloads)) {
    const known = new Set([...Object.keys(payload.fields), ...Object.keys(payload.images)]);
    const fields = defaultTemplateByCode(code).canvas.objects.map((node) => node.bindField).filter(Boolean);
    assert.deepEqual(fields.filter((field) => !known.has(field)), [], code);
  }
  assert.equal(payloads.fortcards_card.variant, 'Epic');
  assert.equal(payloads.fortcards_card.fields['card.signature'], 'Assinatura');
  const values = cardValues(card, 2);
  assert.deepEqual([values.card, values.origin, values.total], ['🟣 <code>12</code> | <b>A &lt;b&gt; &amp; C</b>', '💰 Custo: 1.500 V-Bucks no jogo', 2]);
});

test('the trade art shows up to three cards of each side, and a question mark for the card still to be picked', () => {
  const other = (id) => ({ ...card, id, name: `Skin ${id}`, imageUrl: `https://exemplo/${id}.png` });
  const { fields, images } = tradePayload([1, 2, 3, 4, 5].map(other), [other(9)]);
  assert.deepEqual([images['trade.give.image'], images['trade.give.2.image'], images['trade.give.3.image'], fields['trade.give.more']], ['https://exemplo/1.png', 'https://exemplo/2.png', 'https://exemplo/3.png', '+2']);
  assert.deepEqual([fields['trade.take.name'], images['trade.take.2.image'], fields['trade.take.more'], fields['trade.take.unknown']], ['Skin 9', null, '', '']);
  const open = tradePayload([], [other(9)]);
  assert.deepEqual([open.fields['trade.give.unknown'], open.fields['trade.give.name'], open.images['trade.give.image'], Boolean(open.images['trade.give.frame'])], ['?', 'À escolha', null, true]);
});

test('trade limits: nothing saved is no limit, and the best plan of the person counts', () => {
  assert.deepEqual(normalizeRules(undefined), { period: 'month', members: { exact: null, wanted: null }, plans: {} });
  const rules = normalizeRules({ period: 'week', members: { exact: 2, wanted: -1 }, plans: { 1: { exact: 5, wanted: 0 }, 2: { exact: 3, wanted: 4 }, 3: { exact: null, wanted: 1 } } });
  assert.deepEqual([rules.period, rules.members], ['week', { exact: 2, wanted: null }]);
  assert.deepEqual(limitFor(rules, []), { exact: 2, wanted: null });
  assert.deepEqual(limitFor(rules, [1, 2]), { exact: 5, wanted: 4 });
  assert.deepEqual(limitFor(rules, [1, 3]), { exact: null, wanted: 1 });
  assert.deepEqual(limitFor(rules, [99]), { exact: 2, wanted: null }, 'um plano novo segue o de quem não assina');
});

test('the seal names the rarity, crew outfits have their own and only the item shop shows a price', () => {
  const { fields } = cardPayload(card, 'Assinatura');
  assert.deepEqual([fields['card.seal'], fields['card.price'], fields['card.release']], ['ÉPICO', '1.500', 'Capítulo 1, Temp. 6']);
  const crew = cardPayload({ ...card, source: 'crew', season: null }, '').fields;
  assert.deepEqual([crew['card.seal'], crew['card.price'], crew['card.release']], ['CLUBE', '', '']);
});

test('there are four card designs, and the classic one is the default', () => {
  const designs = DEFAULT_TEMPLATES.fortcards.filter((template) => (template.baseCode ?? template.code) === 'fortcards_card');
  assert.deepEqual(designs.map((template) => template.code), ['fortcards_card', 'fortcards_card_medalha', 'fortcards_card_orbita', 'fortcards_card_poster']);
  assert.match(designs[0].name, /Clássico/);
  const fields = (template) => [...JSON.stringify(template.canvas).matchAll(/"bindField":"([^"]+)"/g)].map(([, field]) => field);
  for (const design of designs) assert.ok(['card.image', 'card.name'].every((field) => fields(design).includes(field)), design.code);
});

test('events are read from the name, the set and the internal code', () => {
  const skin = (name, rest = {}) => eventsOf({ gameId: 'CID_1', name, setCode: null, setName: null, ...rest });
  assert.deepEqual(skin('Coelhinha da Páscoa'), ['pascoa']);
  assert.ok(skin('Papai Noel').includes('natal'));
  assert.ok(skin('Qualquer', { setCode: 'Pumpkin' }).includes('halloween'));
  assert.ok(skin('Qualquer', { gameId: 'CID_9_Summer' }).includes('verao'));
  assert.deepEqual(skin('Cavaleiro Negro'), []);
});

test('a path is scaled and moved without touching the flags of the arcs', () => {
  assert.equal(movePath('M 0 0 L 10 20 Z', 0.5, 3, 4).replace(/\s+/g, ' ').trim(), 'M 3 4 L 8 14 Z');
  assert.equal(movePath('m 2 4', 2, 9, 9).replace(/\s+/g, ' ').trim(), 'm 4 8');
  assert.match(movePath('A 10 10 45 1 0 20 20', 2, 1, 1), /20 20 45 1 0 41 41/);
});

test('the shop keeps one line per outfit, with the lowest price in which it is sold alone', () => {
  const outfit = (id) => ({ id, type: { value: 'outfit' } });
  const entry = (finalPrice, brItems, rest = {}) => ({ finalPrice, inDate: '2026-12-25T00:00:00Z', outDate: '2026-12-27T00:00:00Z', layout: { name: 'Destaques', rank: 5 }, brItems, ...rest });
  const skins = shopSkins([
    entry(2800, [outfit('CID_A'), outfit('CID_B')], { bundle: { name: 'Pacote' } }),
    entry(1500, [outfit('cid_a'), { id: 'BID_A', type: { value: 'backpack' } }]),
    entry(1200, [outfit('CID_A')], { layout: { name: 'Natal', rank: 9 } }),
    entry(500, [{ id: 'EID_1', type: { value: 'emote' } }]),
    { finalPrice: 500, inDate: '2026-12-25T00:00:00Z', tracks: [{}] },
  ]);
  assert.deepEqual(skins.map(({ gameId, price, bundleName, section }) => [gameId, price, bundleName, section]), [
    ['cid_a', 1200, null, 'Natal'], ['cid_b', null, 'Pacote', 'Destaques']]);
});

test('the shop is asked again on a new shop day or after an hour', () => {
  const now = new Date('2026-12-26T00:01:00Z');
  const last = (shopDate, syncedAt) => ({ shopDate: new Date(shopDate), syncedAt: new Date(syncedAt) });
  assert.equal(isShopDue(now, null), true);
  assert.equal(isShopDue(now, last('2026-12-25T00:00:00Z', '2026-12-25T23:59:00Z')), true);
  assert.equal(isShopDue(now, last('2026-12-26T00:00:00Z', '2026-12-26T00:00:30Z')), false);
  assert.equal(isShopDue(new Date('2026-12-26T01:01:00Z'), last('2026-12-26T00:00:00Z', '2026-12-26T00:00:30Z')), true);
});

test('the evolution follows one group of styles, never the switches of a part', () => {
  const option = (tag, name = tag, image = `https://x/${tag}.png`) => ({ tag, name, image });
  const styles = (variants) => evolutionStyles(variants).map(({ stage, code }) => `${stage} ${code}`);
  assert.deepEqual(styles(null), []);
  assert.deepEqual(styles([{ channel: 'Parts', type: 'capacete', options: [option('a', 'COM'), option('b', 'SEM')] }]), []);
  assert.deepEqual(styles([{ channel: 'Progressive', type: 'capacete', options: [option('a', 'Ligado'), option('b', 'Desligado')] }]), []);
  assert.deepEqual(styles([{ channel: 'Parts', type: 'óculos', options: [option('a'), option('b')] }]), []);
  assert.deepEqual(styles([
    { channel: 'Parts', type: 'Estilo', options: [option('p1'), option('p2')] },
    { channel: 'Material', type: 'ESTILO', options: [option('m1'), option('m2'), option('m3', null), option('m4', 'Sem arte', null)] }]), ['2 Material:m2', '3 Material:m3']);
  assert.equal(evolutionStyles([{ channel: 'Material', type: 'cor', options: Array.from({ length: 30 }, (_, index) => option(`m${index}`)) }]).at(-1).stage, 10);
});

test('the highest stage with enough copies evolves first, and the last one never does', () => {
  const stages = (...amounts) => amounts.map((amount, index) => ({ stage: index + 1, name: '', imageUrl: null, amount, isUnlocked: amount > 0 }));
  assert.equal(nextStage(stages(3, 0, 0), 4), null);
  assert.equal(nextStage(stages(4, 0, 0), 4), 2);
  assert.equal(nextStage(stages(9, 4, 0), 4), 3);
  assert.equal(nextStage(stages(0, 0, 8), 4), null);
});

test('an effect is looked for from the most specific moment to the most general', () => {
  const codes = MOMENTS.map((moment) => moment.code);
  assert.deepEqual(receiveMoments(card, 1), ['rarity:Epic', 'new']);
  assert.deepEqual(receiveMoments({ ...card, templateCode: 'x', series: 'MarvelSeries' }, 2), ['repeated', 'special', 'rarity:MarvelSeries', 'new']);
  assert.deepEqual([evolveMoments(2), evolveMoments(3), evolveMoments(9)], [['evolve:2'], ['evolve:3', 'evolve:2'], ['evolve:4', 'evolve:3', 'evolve:2']]);
  for (const code of [...receiveMoments({ ...card, templateCode: 'x' }, 2), ...evolveMoments(4), 'ready']) assert.ok(codes.includes(code), code);
  const contract = require('node:fs').readFileSync(require('node:path').join(__dirname, '../../../openapi-fnbr/dist/openapi.yaml'), 'utf8');
  for (const design of DESIGNS) assert.match(contract, new RegExp(`- ${design}\\b`), design);
});

test('the pack opens with the default animation until the panel changes it', () => {
  const usual = normalizePack(undefined);
  assert.deepEqual(usual, { isEnabled: true, couponDesign: 'random', starDesign: 'random', enterMs: 900, waitMs: 3000, shake: 60, sparks: 60, riseMs: 1200, fallMs: 900, packSize: 100, packY: 0, sinkY: 18, cardRise: 100, cardSpread: 100, leaveMs: 0, layout: 'side', bonusText: 'Bônus de cards!', maxBonusText: 'MÁXIMO bônus!', tiers: [] });
  assert.deepEqual(normalizePack({ ...usual, starDesign: 'orbit', couponDesign: 'x', waitMs: 99_999, shake: 0 }), { ...usual, starDesign: 'orbit', shake: 0 });
  assert.deepEqual(packPlay({ ...usual, starDesign: 'orbit' }, 'star'), { design: 'orbit', enterMs: 900, waitMs: 3000, shake: 60, sparks: 60, riseMs: 1200, fallMs: 900, packSize: 100, packY: 0, sinkY: 18, cardRise: 100, cardSpread: 100, leaveMs: 0 });
  assert.deepEqual([0, 0.999].map((value) => packPlay(usual, 'coupon', undefined, () => value).design), ['classic', 'orbit']);
  assert.equal(packPlay({ ...usual, isEnabled: false }, 'coupon'), undefined);
});

test('packs are equal for every card until the chances of the rarities are turned on', () => {
  const cards = [...Array.from({ length: 8 }, (_, index) => ({ id: index + 1, rarity: 'rare', series: null })), { id: 9, rarity: 'legendary', series: null }, { id: 10, rarity: 'legendary', series: 'MarvelSeries' }];
  const equal = normalizeDraw(undefined);
  assert.deepEqual([equal.mode, Object.values(equal.chances).reduce((sum, chance) => Math.round((sum + chance) * 10) / 10, 0)], ['equal', 100]);
  assert.deepEqual(realChances(cards, equal).map(({ rarity, cards: total, chance }) => [rarity, total, chance]), [['Rare', 8, 80], ['Legendary', 1, 10], ['MarvelSeries', 1, 10]]);
  // Sem a lendária do catálogo, a parte dela é dividida entre as outras duas.
  const rules = { mode: 'rarity', chances: { ...DEFAULT_DRAW.chances, Rare: 60, Legendary: 0, MarvelSeries: 20 } };
  assert.deepEqual(realChances(cards, rules).map(({ chance }) => chance), [75, 0, 25]);
  const total = 40_000; const drawn = {};
  for (let index = 0; index < total; index += 1) { const { id } = pickCard(cards, rules, () => (index * 0.6180339887498949 + Math.random() * 1e-9) % 1); drawn[id] = (drawn[id] ?? 0) + 1; }
  assert.equal(drawn[9], undefined, 'chance zero nunca sai');
  assert.ok(Math.abs(drawn[10] / total - 0.25) < 0.02, String(drawn[10]));
  assert.equal(pickCard([], rules), undefined);
  assert.equal(pickCard([cards[8]], rules), undefined);
  assert.equal(pickCard([], equal), undefined);
  assert.equal(normalizeDraw({ mode: 'x', chances: { Rare: -1, Epic: 40 } }).chances.Rare, DEFAULT_DRAW.chances.Rare);
});

test('a quest that repeats is counted in Brasília, from the day it started', () => {
  const period = (unit, every, anchor, now) => Object.values(questPeriod(unit, every, at(anchor), at(now))).map((date) => brasilia(date));
  const brasilia = (date) => new Date(date.getTime() - 3 * 3600_000).toISOString().slice(0, 16);
  assert.deepEqual(period('hour', 1, '2026-01-10T08:20:00', '2026-01-10T23:59:59'), ['2026-01-10T23:00', '2026-01-11T00:00']);
  assert.deepEqual(period('day', 1, '2026-01-10T08:20:00', '2026-01-12T00:00:00'), ['2026-01-12T00:00', '2026-01-13T00:00']);
  assert.deepEqual(period('day', 3, '2026-01-10T08:20:00', '2026-01-15T22:00:00'), ['2026-01-13T00:00', '2026-01-16T00:00']);
  // 2026-01-12 é uma segunda-feira.
  assert.deepEqual(period('week', 1, '2026-01-01T10:00:00', '2026-01-18T23:00:00'), ['2026-01-12T00:00', '2026-01-19T00:00']);
  assert.deepEqual(period('month', 1, '2025-11-20T10:00:00', '2026-01-31T23:30:00'), ['2026-01-01T00:00', '2026-02-01T00:00']);
  assert.deepEqual(period('month', 2, '2025-11-20T10:00:00', '2026-02-10T00:00:00'), ['2026-01-01T00:00', '2026-03-01T00:00']);
  assert.deepEqual([repeatText({ repeatUnit: null, repeatEvery: 1 }), repeatText({ repeatUnit: 'day', repeatEvery: 1 }), repeatText({ repeatUnit: 'week', repeatEvery: 2 })], ['', 'todo dia', 'a cada 2 semanas']);
});

test('a pack has one card until the panel says otherwise, and the best plan of the person counts', () => {
  const none = normalizePackCards(null);
  assert.deepEqual(packRange(none, [1], 'coupon'), { min: 1, max: 1 });
  const range = (min, max = min) => ({ min, max });
  const rules = normalizePackCards({ members: { coupon: range(1), star: range(1) }, plans: { 1: { coupon: range(1, 3), star: range(1) }, 2: { coupon: range(3), star: range(2) }, 3: { coupon: range(5, 2), star: range(99) } } });
  assert.deepEqual([packRange(rules, [], 'coupon'), packRange(rules, [1], 'coupon'), packRange(rules, [1, 2], 'coupon'), packRange(rules, [9], 'star')], [range(1), range(1, 3), range(3), range(1)]);
  assert.deepEqual(packRange(rules, [3], 'coupon'), range(1), 'um valor ruim volta a um card');
});

test('the bonus text follows the amount: none with one card, the maximum only when it could have been less', () => {
  const pack = normalizePack(undefined);
  const range = { min: 1, max: 6 };
  assert.equal(packBonus(pack, 1, range), undefined);
  assert.deepEqual([2, 5].map((amount) => packBonus(pack, amount, range)), [{ text: 'Bônus de cards!', isMax: false }, { text: 'Bônus de cards!', isMax: false }]);
  assert.deepEqual(packBonus(pack, 6, range), { text: 'MÁXIMO bônus!', isMax: true });
  assert.equal(packBonus(pack, 3, { min: 3, max: 3 }).isMax, false, 'quantidade fixa não é sorte');
  assert.equal(packBonus(normalizePack({ bonusText: '' }), 2, range), undefined, 'texto vazio não mostra nada');

  const tiers = normalizePack({ couponDesign: 'classic', tiers: [
    { from: 1, to: 1, isMax: false, design: 'waves', text: 'Só um' }, { from: 2, to: 3, isMax: false, design: 'prism', text: '' }, { from: 6, to: 6, isMax: true, design: 'orbit', text: 'Tudo!' },
    { from: 5, to: 2, isMax: false, design: 'prism', text: 'ruim' }] });
  const drawn = [1, 3, 4, 6].map((amount) => { const tier = packTier(tiers, amount, range); return [packPlay(tiers, 'coupon', tier).design, packBonus(tiers, amount, range)?.text, packBonus(tiers, amount, range)?.isMax]; });
  assert.deepEqual(drawn, [['waves', 'Só um', false], ['prism', undefined, undefined], ['classic', 'Bônus de cards!', false], ['orbit', 'Tudo!', true]]);
  assert.equal(packTier(tiers, 6, { min: 6, max: 6 }), undefined, 'quantidade fixa não é o máximo');
  assert.deepEqual([normalizePack({ layout: 'fan' }).layout, normalizePack({ layout: 'x' }).layout], ['fan', 'side']);
});

test('a coin keeps the original values where the saved ones do not fit, and never gives crew outfits', () => {
  const usual = normalizeCoins(undefined);
  assert.deepEqual([usual.coupon.label, usual.coupon.sources, usual.star.sources, usual.vbuck.sources], ['Cupom de skin', ['itemshop'], ['battlepass'], []]);
  const coins = normalizeCoins({ coupon: { name: 'Ficha', plural: '<b>', sources: ['crew', 'xbox', 'constructor'], imageUrl: 'javascript:x' }, star: { sources: [] }, vbuck: { sources: ['xbox'] } });
  assert.deepEqual([coins.coupon.label, coins.coupon.plural, coins.coupon.sources, coins.coupon.imageUrl], ['Ficha', 'Cupons de skin', ['xbox'], null]);
  assert.deepEqual([coins.star.sources, coins.vbuck.sources], [['battlepass'], []]);
});

test('the phone never loses its menu, and turning the drawer on takes nothing out of the bar', () => {
  assert.deepEqual(normalizeMenu(null), DEFAULT_MENU);
  const item = (path) => ({ label: 'Link', path, icon: 'link' });
  assert.deepEqual(normalizeMenu({ bottom: [item('/loja'), item('//outro.com'), item('javascript:x')] }).bottom, DEFAULT_MENU.bottom, 'sobrou um link só');
  const menu = normalizeMenu({ bottom: Array(5).fill(item('/loja')), isDrawerEnabled: true, drawer: [item('https://t.me/x')] });
  assert.deepEqual([menu.bottom.length, menu.isDrawerEnabled, menu.drawer.length], [5, true, 1]);
  assert.equal(normalizeMenu({ isDrawerEnabled: true, drawer: [] }).isDrawerEnabled, false);
  // Quem salvou os menus antes de os do computador existirem recebe o padrão deles; vazio de propósito continua vazio.
  assert.deepEqual([menu.top, menu.side], [DEFAULT_MENU.top, DEFAULT_MENU.side]);
  assert.deepEqual(normalizeMenu({ top: [], side: [item('/loja')] }).side, [item('/loja')]);
  assert.deepEqual(normalizeMenu({ top: [] }).top, []);
});

test('the quests are ordered by position or creation, both ways, and nothing else reaches the SQL', () => {
  assert.equal(questOrderSql(normalizeQuestOrder(null), 'q.'), 'q.display_order ASC, q.id_quest ASC');
  assert.equal(questOrderSql(normalizeQuestOrder({ by: 'created', direction: 'desc' })), 'id_quest DESC');
  assert.equal(questOrderSql(normalizeQuestOrder({ by: '1; DROP', direction: 'x' })), 'display_order ASC, id_quest ASC');
});

test('the album level goes up at each amount and ends in the last one', () => {
  const { albumLevel } = require('../dist/modules/fortcards/fortcards.album-level.js');
  assert.deepEqual([0, 9, 10, 99, 100].map((cards) => albumLevel(cards).level), [1, 1, 2, 4, 5]);
  const last = albumLevel(5000);
  assert.deepEqual([last.level, last.next], [last.levels, null]);
});

test('the levels of a small season that ask for the same cards become one', () => {
  const { DEFAULT_LEVELS, seasonSteps } = require('../dist/modules/fortcards/fortcards.album-level.js');
  assert.deepEqual(seasonSteps(DEFAULT_LEVELS.seasons.levels, 10).map(({ at }) => at), [0, 3, 5, 8, 10]);
  assert.deepEqual(seasonSteps(DEFAULT_LEVELS.seasons.levels, 1), [{ name: 'Começando', at: 0 }, { name: 'Completa', at: 1 }]);
});
