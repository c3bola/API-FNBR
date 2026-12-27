import { RARITY_KEYS, RARITY_LABELS, RarityKey } from '../cosmetics/rarity-art';
import type { DefaultRenderTemplate } from './default-templates';
import { boundImage, FABRIC_VERSION, path, radial, rect, SIGNATURE_SAMPLE, Stop, textbox, vertical } from './template-parts';

const [WIDTH, HEIGHT] = [822, 1122];
const EDGE = 16;
/** Selo e moeda, pelos centros. */
const SEAL = { x: 138, y: 146, radius: 88 };
const COIN = { x: 668, y: 868, radius: 62 };
const [LEFT, TEXT_WIDTH] = [72, 480];

/** `glow` ilumina atrás da skin, `base` é a cor do card, `deep` a do painel e `line` a dos traços e do selo. */
export const CARD_COLORS: Record<RarityKey, { glow: string; base: string; deep: string; line: string }> = {
  Common: { glow: '#b9c0c9', base: '#69727d', deep: '#2b3037', line: '#e8ecf1' },
  Uncommon: { glow: '#7fe05a', base: '#2f8f1f', deep: '#123d0d', line: '#c9ffb0' },
  Rare: { glow: '#4fc0ff', base: '#1767b5', deep: '#0b2f5c', line: '#a8e2ff' },
  Epic: { glow: '#c86bff', base: '#6f25b8', deep: '#331059', line: '#e6bcff' },
  Legendary: { glow: '#ffb84a', base: '#b5681a', deep: '#54300c', line: '#ffe0a0' },
  CreatorCollabSeries: { glow: '#5ff0f0', base: '#118a96', deep: '#083f47', line: '#c4ffff' },
  MarvelSeries: { glow: '#ff6a5e', base: '#b01722', deep: '#4f0a10', line: '#ffc2bc' },
  DCUSeries: { glow: '#6f9dff', base: '#28469f', deep: '#111f4d', line: '#c5d6ff' },
  PlatformSeries: { glow: '#9a8bff', base: '#4334b4', deep: '#1d1558', line: '#d5ceff' },
  ColumbusSeries: { glow: '#ffe169', base: '#8d7415', deep: '#2b2408', line: '#fff3b5' },
  FrozenSeries: { glow: '#c8f1ff', base: '#4a9cc9', deep: '#1a4866', line: '#f0fcff' },
  LavaSeries: { glow: '#ffa13d', base: '#b8330c', deep: '#4d1206', line: '#ffd9a0' },
  ShadowSeries: { glow: '#8e8e99', base: '#3a3a45', deep: '#15151b', line: '#d6d6e0' },
  SlurpSeries: { glow: '#5dffe0', base: '#0f8f9c', deep: '#07424d', line: '#c5fff4' },
  CUBESeries: { glow: '#ff6be8', base: '#8a1b92', deep: '#3a0a47', line: '#ffc6f7' },
};

const f = (value: number) => Math.round(value * 10) / 10;
const circle = (x: number, y: number, r: number) => `M ${x - r} ${y} A ${r} ${r} 0 1 1 ${x + r} ${y} A ${r} ${r} 0 1 1 ${x - r} ${y} Z`;
/** Borda recortada, como a de uma medalha. */
const rosette = (x: number, y: number, radius: number, teeth: number) => {
  const at = (index: number, r: number) => { const angle = (Math.PI * index) / teeth; return `${f(x + r * Math.cos(angle))} ${f(y + r * Math.sin(angle))}`; };
  return `M ${at(0, radius)} ${Array.from({ length: teeth }, (_, i) => `Q ${at(2 * i + 1, radius * 0.86)} ${at(2 * i + 2, radius)}`).join(' ')} Z`;
};
/** As duas pontas da fita, cada uma com o corte em V. */
const ribbon = ({ x, y }: { x: number; y: number }) => [-1, 1].map((side) =>
  `M ${x + 6 * side} ${y + 40} L ${x + 64 * side} ${y + 40} L ${x + 80 * side} ${y + 136} L ${x + 50 * side} ${y + 118} L ${x + 26 * side} ${y + 144} Z`).join(' ');

const PANEL = `M 40 734 L 60 714 L 232 714 L 272 760 L 762 760 L 782 780 L 782 1042 L 742 1082 L 80 1082 L 40 1042 Z`;
/** Traços de circuito em volta da arte e do painel. */
const CIRCUIT = [
  'M 270 44 L 330 44 L 350 60 L 472 60 L 492 44 L 742 44 L 778 80 L 778 330 L 764 346 L 764 470 L 778 486 L 778 700',
  'M 44 300 L 44 470 L 58 486 L 58 600 L 44 616 L 44 690', 'M 560 60 L 720 60 L 762 102 L 762 250', 'M 64 350 L 64 440',
  'M 300 1100 L 330 1082 M 522 1100 L 492 1082 M 350 1096 L 472 1096',
].join(' ');
const PANEL_CIRCUIT = 'M 640 776 L 750 776 L 766 792 L 766 850 M 56 960 L 56 1034 L 88 1066 L 250 1066 M 766 960 L 766 1034 L 734 1066 L 572 1066';

function rarityLayers(key: RarityKey) {
  const { glow, base, deep, line } = CARD_COLORS[key];
  const only = { showFor: [key] };
  const name = (part: string) => `${part} · ${RARITY_LABELS[key]}`;
  const metal: Stop[] = [[0, line], [0.35, base], [0.6, glow], [1, base]];
  const stroke = { stroke: line, strokeWidth: 3, ...only };
  const [width, height] = [WIDTH - 2 * EDGE, HEIGHT - 2 * EDGE];
  return {
    behind: [
      rect(name('Borda'), WIDTH / 2, HEIGHT / 2, WIDTH, HEIGHT, vertical(HEIGHT, metal), only),
      rect(name('Fundo'), WIDTH / 2, HEIGHT / 2, width, height, radial(width / 2, 420, 760, [[0, glow], [0.55, base], [1, deep]]), { rx: 44, ry: 44, ...only }),
      path(name('Circuito'), CIRCUIT, { ...stroke, opacity: 0.55 }),
    ],
    front: [
      path(name('Painel'), PANEL, { ...stroke, fill: deep, opacity: 0.96 }),
      path(name('Circuito do painel'), PANEL_CIRCUIT, { ...stroke, strokeWidth: 2, opacity: 0.45 }),
      path(name('Fita do selo'), ribbon(SEAL), { ...stroke, fill: base }),
      path(name('Selo'), rosette(SEAL.x, SEAL.y, SEAL.radius, 18), { ...stroke, fill: base }),
      path(name('Centro do selo'), circle(SEAL.x, SEAL.y, SEAL.radius - 20), { ...stroke, fill: deep }),
    ],
  };
}

const LAYERS = RARITY_KEYS.map(rarityLayers);
const plain = { strokeWidth: 0 };
const left = (name: string, field: string | null, text: string, top: number, size: number, width: number, extra = {}) =>
  textbox(name, field, text, LEFT + width / 2, top, width, size, '#ffffff', { ...plain, textAlign: 'left', ...extra });
const priced = { showIf: 'card.price' };

/** Medalha da raridade, arte grande e a ficha embaixo. As cores mudam pelas camadas com `showFor`; o preço só entra nas skins da loja. */
export const MEDAL_CARD: DefaultRenderTemplate = {
  code: 'fortcards_card_medalha',
  baseCode: 'fortcards_card',
  name: 'Card · Medalha',
  revision: 2,
  width: WIDTH,
  height: HEIGHT,
  canvas: {
    version: FABRIC_VERSION,
    objects: [
      ...LAYERS.flatMap((layer) => layer.behind),
      boundImage('Arte da skin', 'card.image', 411, 530, 760, 980, 'dynamic_image'),
      ...LAYERS.flatMap((layer) => layer.front),
      textbox('Raridade no selo', 'card.seal', 'LENDÁRIO', SEAL.x, SEAL.y, 116, 36, '#ffffff', { ...plain, angle: -8 }),
      left('Número do card', 'card.number', '#084', 742, 38, 160),
      left('Nome da skin', 'card.name', 'Gatuna', 822, 78, TEXT_WIDTH),
      left('Tipo', null, 'Skin', 882, 34, TEXT_WIDTH, { opacity: 0.75 }),
      rect('Divisória', 316, 924, 488, 3, '#ffffff', { opacity: 0.3 }),
      left('Origem', 'card.source', 'Passe de Batalha', 966, 36, TEXT_WIDTH),
      left('Capítulo e temporada', 'card.release', 'Capítulo 2, Temp. 3', 1018, 36, TEXT_WIDTH, { opacity: 0.85 }),
      left('Assinatura', 'card.signature', SIGNATURE_SAMPLE, 1056, 20, 560, { opacity: 0.6 }),
      path('Moeda', circle(COIN.x, COIN.y, COIN.radius), { fill: '#7fd4f5', stroke: '#e9fbff', strokeWidth: 6, ...priced }),
      path('Centro da moeda', circle(COIN.x, COIN.y, COIN.radius - 16), { fill: '#2f9ccb', stroke: '#c9f2ff', strokeWidth: 3, ...priced }),
      textbox('V da moeda', null, 'V', COIN.x, COIN.y + 3, 80, 66, '#ffffff', { ...plain, ...priced }),
      textbox('Preço', 'card.price', '1.500', COIN.x, 968, 190, 56, '#ffffff', plain),
      textbox('V-Bucks', null, 'V-Bucks', COIN.x, 1018, 190, 32, '#ffffff', { ...plain, opacity: 0.8, ...priced }),
    ],
  },
};
