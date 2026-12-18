const test = require('node:test');
const assert = require('node:assert/strict');
const { DEFAULT_SEASON_MOSAIC, normalizeSeasonMosaic } = require('../dist/modules/contents/season-mosaic');

test('normalizeSeasonMosaic returns defaults for empty or invalid input', () => {
  assert.deepEqual(normalizeSeasonMosaic(null), DEFAULT_SEASON_MOSAIC);
  assert.deepEqual(normalizeSeasonMosaic({}), DEFAULT_SEASON_MOSAIC);
  assert.deepEqual(normalizeSeasonMosaic('invalid'), DEFAULT_SEASON_MOSAIC);
});

test('normalizeSeasonMosaic clamps numbers, validates hex colors, and supports categories layout', () => {
  const result = normalizeSeasonMosaic({
    layout: 'categories',
    columns: 99,
    tileSize: 10,
    gap: 50,
    backgroundColor: '#123456',
    backgroundEndColor: 'not-a-color',
    backgroundImageUrl: '  /uploads/bg.png  ',
    showNames: false,
    showCategorySubtitle: false,
    showProgressBar: false,
    missingOpacity: 5,
    missingGrayscale: false,
    spriteScale: 9,
  });

  assert.equal(result.layout, 'categories');
  assert.equal(result.columns, 16);
  assert.equal(result.tileSize, 80);
  assert.equal(result.gap, 32);
  assert.equal(result.backgroundColor, '#123456');
  assert.equal(result.backgroundEndColor, DEFAULT_SEASON_MOSAIC.backgroundEndColor);
  assert.equal(result.backgroundImageUrl, '/uploads/bg.png');
  assert.equal(result.showNames, false);
  assert.equal(result.showCategorySubtitle, false);
  assert.equal(result.showProgressBar, false);
  assert.equal(result.missingOpacity, 10);
  assert.equal(result.missingGrayscale, false);
  assert.equal(result.spriteScale, 1.5);
});
