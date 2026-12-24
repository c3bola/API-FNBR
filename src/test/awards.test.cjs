'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');

process.env.JWT_SECRET ??= 'awards-unit-test';
const {
  extractYoutubeVideoId,
  formatMedia,
  normalizeImageUrl,
  normalizeMedia,
  slugify,
} = require('../dist/modules/awards/awards.media.js');
const { computeVotingState } = require('../dist/modules/awards/awards.service.js');

test('extractYoutubeVideoId parses standard, short, shorts, live, embed and raw IDs', () => {
  const id = 'dQw4w9WgXcQ';
  assert.equal(extractYoutubeVideoId(`https://www.youtube.com/watch?v=${id}`), id);
  assert.equal(extractYoutubeVideoId(`https://youtu.be/${id}?t=42`), id);
  assert.equal(extractYoutubeVideoId(`https://www.youtube.com/shorts/${id}`), id);
  assert.equal(extractYoutubeVideoId(`https://www.youtube.com/live/${id}`), id);
  assert.equal(extractYoutubeVideoId(`https://www.youtube-nocookie.com/embed/${id}`), id);
  assert.equal(extractYoutubeVideoId(`m.youtube.com/watch?v=${id}&feature=share`), id);
  assert.equal(extractYoutubeVideoId(id), id);
  assert.equal(extractYoutubeVideoId('https://vimeo.com/123456'), null);
  assert.equal(extractYoutubeVideoId('javascript:alert(1)'), null);
  assert.equal(extractYoutubeVideoId(''), null);
});

test('normalizeMedia enforces valid image and youtube URLs and clears none', () => {
  assert.deepEqual(normalizeMedia({ mediaType: 'none', mediaUrl: 'https://ignored.test', mediaCaption: 'x' }), {
    mediaType: 'none',
    mediaUrl: null,
    mediaCaption: null,
  });

  const img = normalizeMedia({ mediaType: 'image', mediaUrl: '/uploads/assets/abc-123', mediaCaption: 'Banner' });
  assert.deepEqual(img, { mediaType: 'image', mediaUrl: '/uploads/assets/abc-123', mediaCaption: 'Banner' });

  const yt = normalizeMedia({ mediaType: 'youtube', mediaUrl: 'https://youtu.be/dQw4w9WgXcQ', mediaCaption: 'Trailer' });
  assert.deepEqual(yt, {
    mediaType: 'youtube',
    mediaUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    mediaCaption: 'Trailer',
  });

  assert.throws(() => normalizeImageUrl('javascript:alert(1)'), /URL de imagem inválida/);
  assert.throws(() => normalizeImageUrl('/uploads/../secret'), /URL de imagem inválida/);
  assert.throws(() => normalizeMedia({ mediaType: 'youtube', mediaUrl: 'https://example.com/video' }), /Link do YouTube inválido/);
});

test('formatMedia builds youtube-nocookie embedUrl and thumbnailUrl', () => {
  const media = formatMedia({
    media_type: 'youtube',
    media_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    media_caption: 'Evento ao vivo',
  });
  assert.deepEqual(media, {
    type: 'youtube',
    url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    caption: 'Evento ao vivo',
    youtubeVideoId: 'dQw4w9WgXcQ',
    embedUrl: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
    thumbnailUrl: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
  });
});

test('slugify removes accents and normalizes punctuation', () => {
  assert.equal(slugify('Melhor Skin de 2026! (Edição Especial)'), 'melhor-skin-de-2026-edicao-especial');
  assert.equal(slugify('Capítulo 7: Temporada 1 — Terra dos Sonhos'), 'capitulo-7-temporada-1-terra-dos-sonhos');
});

test('computeVotingState respects manual status and scheduled voting window', () => {
  const now = Date.parse('2026-12-22T12:00:00Z');
  assert.deepEqual(computeVotingState({ status: 'draft', voting_starts_at: null, voting_ends_at: null }, now), {
    votingState: 'draft', votingOpen: false,
  });
  assert.deepEqual(computeVotingState({ status: 'open', voting_starts_at: null, voting_ends_at: null }, now), {
    votingState: 'open', votingOpen: true,
  });
  assert.deepEqual(computeVotingState({
    status: 'open',
    voting_starts_at: new Date('2026-12-23T00:00:00Z'),
    voting_ends_at: new Date('2026-12-30T00:00:00Z'),
  }, now), { votingState: 'upcoming', votingOpen: false });
  assert.deepEqual(computeVotingState({
    status: 'open',
    voting_starts_at: new Date('2026-12-01T00:00:00Z'),
    voting_ends_at: new Date('2026-12-20T00:00:00Z'),
  }, now), { votingState: 'ended', votingOpen: false });
  assert.deepEqual(computeVotingState({ status: 'archived', voting_starts_at: null, voting_ends_at: null }, now), {
    votingState: 'archived', votingOpen: false,
  });
});

test('the FNBR Awards card is a default of the original bot only, with the skin, the name and the trophy as fields', () => {
  const { defaultTemplateByCode } = require('../dist/modules/render/default-templates');
  const { AWARDS_LOGO } = require('../dist/modules/render/awards-card.template');
  const preset = defaultTemplateByCode('awards_skin');
  assert.ok(preset);
  assert.equal(preset.originalOnly, true);
  assert.deepEqual([preset.width, preset.height], [1080, 1440]);
  const bound = preset.canvas.objects.filter((node) => node.bindField).map((node) => node.bindField).sort();
  assert.deepEqual(bound, ['awards.logo', 'awards.name', 'awards.skin']);
  // Imagens só por campo: um modelo padrão não pode depender de um arquivo enviado.
  assert.ok(preset.canvas.objects.every((node) => !node.src));
  assert.match(AWARDS_LOGO, /^\/uploads\/awards\//);
});

test('formatMedia marks images drawn by a Fabric template and leaves the others as plain images', () => {
  const url = '/uploads/assets/403fc915-0000-4000-8000-000000000001';
  const fabric = { templateName: 'Card do FNBR Awards (indicados)', version: 1, publishedVersion: 2, cosmeticId: 10, cosmeticName: 'Bloqui' };
  const origins = new Map([[url, fabric]]);
  assert.deepEqual(formatMedia({ media_type: 'image', media_url: url, media_caption: null }, origins).fabric, fabric);
  assert.equal(formatMedia({ media_type: 'image', media_url: '/uploads/assets/outra', media_caption: null }, origins).fabric, null);
  assert.equal(formatMedia({ media_type: 'youtube', media_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', media_caption: null }, origins).fabric, undefined);
});

test('the season of a year skin reads like the catalogue introduction', () => {
  const { seasonLabel } = require('../dist/modules/awards/awards.skins');
  assert.equal(seasonLabel(6, '1'), 'Capítulo 6 · Temporada 1');
  assert.equal(seasonLabel(6, 'OG'), 'Capítulo 6 · OG');
  assert.equal(seasonLabel(6, null), 'Capítulo 6');
  assert.equal(seasonLabel(null, '3'), 'Temporada 3');
  assert.equal(seasonLabel(null, null), null);
});
