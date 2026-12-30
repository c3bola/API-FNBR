// O Telegram recusa um widget com mais de 32768 bytes ou de 4096 depois de comprimir.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const zlib = require('node:zlib');
const { widgetHtml, widgetInput, MAX_WIDGET_CARDS } = require('../dist/modules/fortcards/fortcards.widget.js');
const { normalizePack, PACK_DESIGNS } = require('../dist/modules/fortcards/fortcards.packs.js');

const NAMES = ['Ninja <Supremo> das Estrelas Cadentes', 'Jonesy "O Primeiro" & Companhia', 'Homem-Aranha: Sem Volta Para Casa', 'Cavaleira Rubra do Zodíaco Ártico', 'Explorador Quântico Xilofonista', 'Bjørk Vøidwalker 9000 Žižkov'];
const SERIES = ['MarvelSeries', 'DCUSeries', 'LavaSeries', 'FrozenSeries', 'CUBESeries', 'SlurpSeries'];
const cards = NAMES.map((name, index) => ({ id: 91_357 - index * 7_919, name, rarity: 'Epic', series: SERIES[index] }));

test('every pack fits in what Telegram accepts, with the worst names and settings', () => {
  assert.equal(cards.length, MAX_WIDGET_CARDS);
  for (const design of PACK_DESIGNS) {
    for (const layout of ['side', 'fan']) {
      const saved = normalizePack({ couponDesign: design, layout, sparks: 100, shake: 97, enterMs: 1234, waitMs: 5678, riseMs: 2345, fallMs: 1357, packSize: 137, packY: -13, sinkY: 23, cardRise: 87, cardSpread: 133, leaveMs: -789,
        maxBonusText: 'ÇÃO ÚNICA! Você tirou o MÁXIMO de cards' });
      const code = widgetHtml(widgetInput(saved, cards));
      assert.ok(Buffer.byteLength(code) <= 32_768 && zlib.deflateSync(code, { level: 9 }).length <= 4_000, `${design}/${layout}: ${zlib.deflateSync(code, { level: 9 }).length}`);
      assert.ok(!/clip-path|url\((?!#l)|https?:|undefined|NaN/.test(code));
      assert.ok(!code.includes('<Supremo>') && code.includes('&lt;Supremo&gt;'));
      new Function(/<script>([\s\S]*)<\/script>/.exec(code)[1]);
    }
  }
});

test('the animation works with the pack turned off on the site', () => {
  assert.ok(widgetInput(normalizePack({ isEnabled: false }), cards.slice(0, 1)).design);
});
