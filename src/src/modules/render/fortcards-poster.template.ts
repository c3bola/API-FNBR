import { RARITY_KEYS, RARITY_LABELS, RarityKey } from '../cosmetics/rarity-art';
import type { DefaultRenderTemplate } from './default-templates';
import { CARD_COLORS } from './fortcards-medal.template';
import { boundImage, FABRIC_VERSION, path, rect, SIGNATURE_SAMPLE, textbox, vertical } from './template-parts';

const [WIDTH, HEIGHT] = [822, 1122];
/** A faixa sobe 96 pixels da esquerda para a direita, e os textos dela acompanham. */
const RISE = 96;
const ANGLE = (-Math.atan(RISE / WIDTH) * 180) / Math.PI;
/** Altura da faixa num ponto da largura, a partir da altura na borda esquerda. */
const along = (left: number, top: number) => Math.round(top - (RISE * left) / WIDTH);
const strip = (top: number, height: number) => `M 0 ${top} L ${WIDTH} ${top - RISE} L ${WIDTH} ${top - RISE + height} L 0 ${top + height} Z`;

const circle = (x: number, y: number, r: number) => `M ${x - r} ${y} A ${r} ${r} 0 1 1 ${x + r} ${y} A ${r} ${r} 0 1 1 ${x - r} ${y} Z`;
/** Retícula de impressão: os pontos diminuem conforme se afastam do canto. */
const halftone = (x: number, y: number, sideX: number, sideY: number) => Array.from({ length: 12 }, (_, row) => Array.from({ length: 12 - row }, (_, column) => {
  const radius = Math.round((11 - (column + row) * 0.85) * 10) / 10;
  return radius > 1 ? circle(x + sideX * (column * 30 + (row % 2) * 15), y + sideY * row * 26, radius) : '';
}).join(' ')).join(' ');
const DOTS = `${halftone(806, 20, -1, 1)} ${halftone(16, 800, 1, -1)}`;

function rarityLayers(key: RarityKey) {
  const { glow, base, deep, line } = CARD_COLORS[key];
  const only = { showFor: [key], stroke: null, strokeWidth: 0 };
  const name = (part: string) => `${part} · ${RARITY_LABELS[key]}`;
  return {
    behind: [
      rect(name('Fundo'), WIDTH / 2, HEIGHT / 2, WIDTH, HEIGHT, vertical(HEIGHT, [[0, base], [1, deep]]), only),
      path(name('Faixa de luz'), 'M 330 0 L 700 0 L 410 1122 L 40 1122 Z', { ...only, fill: glow, opacity: 0.85 }),
      path(name('Filete de luz'), 'M 738 0 L 774 0 L 484 1122 L 448 1122 Z', { ...only, fill: line, opacity: 0.6 }),
      path(name('Etiqueta da raridade'), 'M 0 44 L 270 44 L 250 118 L 0 118 Z', { ...only, fill: deep }),
      path(name('Filete da etiqueta'), 'M 282 44 L 298 44 L 278 118 L 262 118 Z', { ...only, fill: line }),
    ],
    front: [
      path(name('Base'), strip(878, 400), { ...only, fill: deep }),
      path(name('Filete da base'), strip(858, 20), { ...only, fill: line }),
      rect(name('Borda'), WIDTH / 2, HEIGHT / 2, WIDTH - 12, HEIGHT - 12, 'rgba(0, 0, 0, 0)', { showFor: [key], stroke: line, strokeWidth: 12 }),
    ],
  };
}

const LAYERS = RARITY_KEYS.map(rarityLayers);
const plain = { strokeWidth: 0 };
/** Texto deitado sobre a faixa. */
const tilted = (name: string, field: string | null, text: string, left: number, top: number, width: number, size: number, extra = {}) =>
  textbox(name, field, text, left, along(left, top), width, size, '#ffffff', { ...plain, angle: ANGLE, ...extra });

/** Pôster de impressão: faixas diagonais, retícula e o nome inclinado por cima da arte. */
export const POSTER_CARD: DefaultRenderTemplate = {
  code: 'fortcards_card_poster',
  baseCode: 'fortcards_card',
  name: 'Card · Pôster',
  revision: 2,
  width: WIDTH,
  height: HEIGHT,
  canvas: {
    version: FABRIC_VERSION,
    objects: [
      ...LAYERS.flatMap((layer) => layer.behind),
      // Uma só para todas as raridades: o traçado é longo e, repetido em cada uma, deixava o modelo grande demais para salvar.
      path('Retícula', DOTS, { stroke: null, strokeWidth: 0, fill: '#ffffff', opacity: 0.28 }),
      textbox('Capítulo e temporada', 'card.season', 'C1\nT6', 700, 170, 200, 120, '#ffffff', { ...plain, lineHeight: 0.85, opacity: 0.9 }),
      textbox('Raridade', 'card.seal', 'LENDÁRIO', 132, 82, 214, 40, '#ffffff', plain),
      boundImage('Arte da skin', 'card.image', 411, 500, 800, 880, 'dynamic_image'),
      ...LAYERS.flatMap((layer) => layer.front),
      tilted('Nome da skin', 'card.name', 'Cavaleiro Negro', 411, 948, 730, 100),
      tilted('Origem', 'card.source', 'Loja de Itens', 225, 1034, 350, 46, { textAlign: 'left' }),
      tilted('Preço', 'card.price', '1.500', 520, 1034, 190, 46, { textAlign: 'right' }),
      tilted('V-Bucks', null, 'V-Bucks', 692, 1034, 140, 34, { textAlign: 'left', opacity: 0.8, showIf: 'card.price' }),
      tilted('Assinatura', 'card.signature', SIGNATURE_SAMPLE, 320, 1092, 540, 21, { textAlign: 'left', opacity: 0.75 }),
      textbox('Número do card', 'card.number', '#123', 700, 1066, 170, 34, '#ffffff', { ...plain, textAlign: 'right', opacity: 0.8 }),
    ],
  },
};
