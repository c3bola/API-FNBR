// Páginas dos álbuns ilustrados, sem banco.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const { audioExtension } = require('../dist/modules/fortcards/fortcards.story');
const { CHAPTER_ONE } = require('../dist/modules/fortcards/fortcards.story-chapter1');
const { CHAPTER_TWO } = require('../dist/modules/fortcards/fortcards.story-chapter2');
const { CHAPTER_THREE } = require('../dist/modules/fortcards/fortcards.story-chapter3');
const { CHAPTER_FOUR } = require('../dist/modules/fortcards/fortcards.story-chapter4');
const { CHAPTER_FIVE } = require('../dist/modules/fortcards/fortcards.story-chapter5');
const { CHAPTER_SIX } = require('../dist/modules/fortcards/fortcards.story-chapter6');
const { THE_LOOP } = require('../dist/modules/fortcards/fortcards.story-loop');
const { blankCanvas, LAYOUTS, PAGE, pageFields, seedCanvas, slotNode, slotsOf } = require('../dist/modules/fortcards/fortcards.story-pages');

const art = { reference: 'asset://00000000-0000-4000-8000-000000000001', width: 1200, height: 800 };
const content = { season: 'X', section: 'A Ilha', title: 'Título à parte', scene: 'Cratera', story: ' Texto ', effect: 'none' };

const ORDER = { X: 10, Remix: 9, OG: 5 };
for (const [album, total, isPublished] of [[CHAPTER_ONE, 533, true], [CHAPTER_TWO, 719, false], [CHAPTER_THREE, 257, false], [CHAPTER_FOUR, 229, false],
  [CHAPTER_FIVE, 261, false], [CHAPTER_SIX, 485, false], [THE_LOOP, 32, false]]) {
  test(`the album ${album.code} has every outfit once, in the order of the seasons, and each slot inside its page`, () => {
    const [cover, ...pages] = album.pages;
    assert.equal(cover.layout, 'capa');
    assert.ok(cover.story.includes(`${total} cards`));
    assert.equal(album.isPublished, isPublished);
    assert.equal(new Set(album.pages.map((page) => page.code)).size, album.pages.length);
    const cards = pages.flatMap((page) => page.cards?.split(' ') ?? []);
    assert.deepEqual([cards.length, new Set(cards).size], [total, total]);
    const seasons = pages.map((page) => ORDER[page.season] ?? Number(page.season));
    assert.deepEqual(seasons, [...seasons].sort((a, b) => a - b));
    for (const page of album.pages) {
      assert.ok(fs.existsSync(path.join(__dirname, `../public/fortcards/album/${album.artFolder}/cena-${String(page.art).padStart(2, '0')}.webp`)), page.code);
      const slots = slotsOf(seedCanvas(album, page, art));
      for (const [index, { x, y, w, h }] of slots.entries()) {
        assert.ok(x >= 0 && y >= 0 && x + w <= PAGE.width && y + h <= PAGE.height, `${page.code}: ${x},${y}`);
        assert.ok(x + w <= PAGE.width / 2 || x >= PAGE.width / 2, `${page.code}: card na dobra`);
        assert.ok(slots.slice(index + 1).every((other) => x + w <= other.x || other.x + other.w <= x || y + h <= other.y || other.y + other.h <= y), `${page.code}: cards sobrepostos`);
      }
    }
  });
}

test('slots come from the drawing, whatever the origin, the scale and the rotation', () => {
  const node = slotNode('CID_1', 500, 400, 200, 300);
  const [slot] = slotsOf({ objects: [node] });
  assert.deepEqual(slot, { code: 'CID_1', x: 400, y: 250, w: 200, h: 300, angle: 0 });
  const same = slotsOf({ objects: [{ ...node, originX: 'left', originY: 'top', left: 400, top: 250, width: 100, height: 150, scaleX: 2, scaleY: 2 }] });
  assert.deepEqual(same, [slot]);
  // Girado 90° pelo canto: o centro anda junto.
  const [turned] = slotsOf({ objects: [{ ...node, originX: 'left', originY: 'top', left: 400, top: 250, angle: 90 }] });
  assert.deepEqual([turned.x, turned.y, turned.angle], [150, 200, 90]);
  assert.deepEqual(slotsOf({ objects: [{ ...node, visible: false }, { ...node, cardCode: '' }, { type: 'Rect' }] }), []);
});

test('page numbers follow the position, and the cover and hidden pages have none', () => {
  const fields = pageFields(content, 'Capítulo 1', 4);
  assert.deepEqual([fields['page.left'], fields['page.right']], ['009', '010']);
  assert.deepEqual([fields['page.eyebrow'], fields['page.title'], fields['page.story']], ['TEMPORADA X   /   A ILHA', 'TÍTULO À PARTE', 'Texto']);
  assert.equal(pageFields(content, 'Capítulo 1', null)['page.left'], '');
  assert.equal(pageFields({ ...content, season: '' }, '', 0)['page.eyebrow'], 'A ILHA');
});

test('every layout starts with a background and no card', () => {
  for (const layout of LAYOUTS) {
    const canvas = blankCanvas(layout, 'Um novo mundo');
    assert.equal(canvas.objects[0].customType, 'background_layer');
    assert.deepEqual(slotsOf(canvas), []);
  }
});

test('the audio format comes from the content', () => {
  assert.equal(audioExtension(Buffer.from('ID3\x04rest')), 'mp3');
  assert.equal(audioExtension(Buffer.from([0xff, 0xfb, 0x90, 0])), 'mp3');
  assert.equal(audioExtension(Buffer.from('OggS....')), 'ogg');
  assert.equal(audioExtension(Buffer.from('\0\0\0\x20ftypM4A ')), 'm4a');
  assert.equal(audioExtension(Buffer.from('<html>')), null);
  assert.equal(audioExtension(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), null, 'JPEG');
});
