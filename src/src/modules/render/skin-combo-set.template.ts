import { RARITY_KEYS, RARITY_LABELS } from '../cosmetics/rarity-art';
import type { DefaultRenderTemplate } from './default-templates';
import { CARD_COLORS } from './fortcards-medal.template';
import { boundImage, FABRIC_VERSION, path, rect, textbox, vertical } from './template-parts';

const [WIDTH, HEIGHT] = [1080, 1350];
/** Quadrados dos itens, de cima para baixo. O mascote fica por último porque só entra quando é pedido. */
const SLOTS = [
  { slot: 'backpack', label: 'Acessório' }, { slot: 'pickaxe', label: 'Picareta' }, { slot: 'glider', label: 'Asa-delta' },
  { slot: 'wrap', label: 'Envelopamento' }, { slot: 'pet', label: 'Mascote' },
];
const [SQUARE, STEP, ITEM_X, FIRST_Y] = [154, 178, 272, 372];
/** A faixa diagonal: a borda de cima desce mais rápido que a de baixo. */
const BAND = { top: 'M 0 487 L 1080 1332', bottom: 'M 0 935 L 780 1350', area: 'M 0 487 L 1080 1332 L 1080 1350 L 780 1350 L 0 935 Z' };

const plain = { stroke: null, strokeWidth: 0 };
const shadow = { color: 'rgba(0, 0, 0, 0.45)', blur: 12, offsetX: 0, offsetY: 4 };
/** Laranja à esquerda, sumindo para a direita. */
const fade = { type: 'linear', coords: { x1: 0, y1: 0, x2: SQUARE, y2: 0 }, offsetX: 0, offsetY: 0, gradientUnits: 'pixels',
  colorStops: [{ offset: 0, color: 'rgba(255, 84, 10, 0.95)' }, { offset: 1, color: 'rgba(255, 84, 10, 0)' }] };

const backgrounds = RARITY_KEYS.flatMap((key) => {
  const { glow, base, deep } = CARD_COLORS[key];
  const own = { showFor: [key], ...plain };
  return [
    rect(`Fundo · ${RARITY_LABELS[key]}`, WIDTH / 2, HEIGHT / 2, WIDTH, HEIGHT, vertical(HEIGHT, [[0, deep], [0.38, base], [0.75, glow], [1, '#b4b4bc']]), own),
    path(`Faixa · ${RARITY_LABELS[key]}`, BAND.area, { ...own, fill: deep, opacity: 0.88 }),
  ];
});

/** A arte de divulgação de set da comunidade: skin grande à direita, itens em coluna e o nome de pé na lateral. */
export const SKIN_COMBO_SET: DefaultRenderTemplate = {
  code: 'skin_combo_divulgacao',
  baseCode: 'skin_combo',
  name: 'Combo · Divulgação de set',
  revision: 1,
  width: WIDTH,
  height: HEIGHT,
  canvas: {
    version: FABRIC_VERSION,
    objects: [
      ...backgrounds,
      path('Borda de cima da faixa', BAND.top, { stroke: '#b9bac6', strokeWidth: 9, strokeLineCap: 'butt' }),
      path('Borda de baixo da faixa', BAND.bottom, { stroke: '#b9bac6', strokeWidth: 9, strokeLineCap: 'butt' }),
      ...SLOTS.map(({ slot, label }, index) => rect(`Quadro · ${label}`, ITEM_X, FIRST_Y + index * STEP, SQUARE, SQUARE, fade, { showIf: `combo.${slot}` })),
      // A caixa passa da base de propósito: a skin aparece grande, cortada pela borda da imagem.
      boundImage('Skin', 'combo.skin', 770, 820, 820, 1560, 'dynamic_image'),
      ...SLOTS.map(({ slot, label }, index) => boundImage(`Arte · ${label}`, `combo.${slot}`, ITEM_X + 4, FIRST_Y + index * STEP, 172, 172, 'dynamic_image')),
      textbox('Comunidade', null, '@FORTNITEBRASIL', 280, 62, 500, 58, '#e8ae2c', { ...plain, textAlign: 'left' }),
      textbox('Nome da skin', 'combo.title', 'EMBANANEIRO', 104, 728, 860, 132, '#ffffff', { ...plain, angle: -88, shadow }),
      textbox('Chamada do código', 'combo.supportLabel', 'APOIE UM CRIADOR', 250, 1254, 440, 20, '#ffffff', { ...plain, textAlign: 'left', charSpacing: 120, opacity: 0.85, shadow }),
      textbox('Código de apoiador', 'combo.support', 'C3BOLA', 250, 1296, 440, 44, '#ffffff', { ...plain, textAlign: 'left', shadow }),
    ],
  },
};
