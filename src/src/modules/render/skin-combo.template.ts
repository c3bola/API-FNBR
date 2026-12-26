import { RARITY_LABELS, RarityKey } from '../cosmetics/rarity-art';
import { boundImage, FABRIC_VERSION, path, radial, rect, textbox, vertical } from './template-parts';

const WIDTH = 1080;
const HEIGHT = 1350;

/**
 * Centro de cada item, em zigue-zague: três à esquerda e dois à direita. Item que não veio no combo sai da imagem
 * com o rótulo, o nome e os arcos (`showIf`), sem deixar espaço reservado.
 */
const SLOTS = [
  { slot: 'backpack', label: 'ACESSÓRIO', name: 'Asas de Carvalho', x: 176, y: 350 },
  { slot: 'pickaxe', label: 'PICARETA', name: 'Katanas Duplas', x: 904, y: 520 },
  { slot: 'glider', label: 'ASA-DELTA', name: 'Voadora Celestial', x: 176, y: 690 },
  { slot: 'wrap', label: 'ENVELOPAMENTO', name: 'Constelação', x: 904, y: 860 },
  { slot: 'pet', label: 'MASCOTE', name: 'Ossinho', x: 176, y: 1030 },
];
const ART = 200;

// Traçados ------------------------------------------------------------------------------------------------------
const f = (value: number) => Math.round(value * 10) / 10;
const point = (x: number, y: number, radius: number, degrees: number) => {
  const angle = (degrees * Math.PI) / 180;
  return `${f(x + radius * Math.cos(angle))} ${f(y + radius * Math.sin(angle))}`;
};
const line = (...points: [number, number][]) => points.map(([x, y], index) => `${index ? 'L' : 'M'} ${f(x)} ${f(y)}`).join(' ');
/** Pedaço de circunferência, em graus e no sentido horário. */
const arc = (x: number, y: number, radius: number, from: number, to: number) =>
  `M ${point(x, y, radius, from)} A ${radius} ${radius} 0 ${to - from > 180 ? 1 : 0} 1 ${point(x, y, radius, to)}`;
const circle = (x: number, y: number, radius: number) => `${arc(x, y, radius, 0, 180)} ${arc(x, y, radius, 180, 360)}`;
const ellipse = (x: number, y: number, rx: number, ry: number, tilt = 0) => {
  const angle = (tilt * Math.PI) / 180;
  const [dx, dy] = [rx * Math.cos(angle), rx * Math.sin(angle)];
  return `M ${f(x - dx)} ${f(y - dy)} A ${rx} ${ry} ${tilt} 1 1 ${f(x + dx)} ${f(y + dy)} A ${rx} ${ry} ${tilt} 1 1 ${f(x - dx)} ${f(y - dy)}`;
};
const polygon = (x: number, y: number, radius: number, sides: number, turn = -90) =>
  `${Array.from({ length: sides }, (_, index) => `${index ? 'L' : 'M'} ${point(x, y, radius, turn + (360 / sides) * index)}`).join(' ')} Z`;
const plus = (x: number, y: number, size: number) => `${line([x - size, y], [x + size, y])} ${line([x, y - size], [x, y + size])}`;
const each = <T extends unknown[]>(items: T[], draw: (...item: T) => string) => items.map((item) => draw(...item)).join(' ');
const range = (total: number) => Array.from({ length: total }, (_, index) => index);

const SPARKS: [number, number, number][] = [[92, 296, 7], [394, 268, 5], [700, 290, 5], [812, 292, 6], [1000, 332, 5], [100, 612, 5], [112, 1008, 6], [284, 1058, 4], [826, 1100, 5], [992, 1062, 5]];

/**
 * Traços de cada raridade: `lines` são os contornos, `dots` os detalhes preenchidos e `ring` o enfeite em volta de cada item.
 * Ficam atrás da skin e só entram no card da própria raridade; o `ring` só aparece com o item.
 */
export const RARITY_DETAILS: Record<RarityKey, { color: string; lines: string; ring: (x: number, y: number) => string; dots?: string; width?: number }> = {
  // Uma órbita simples.
  Common: {
    color: '#e5e7eb', ring: (x, y) => arc(x, y, 118, 200, 320), lines: `${ellipse(540, 700, 330, 480, 0)}`,
    dots: each([[234, 880], [870, 700], [540, 1180]], (x, y) => circle(x, y, 5)),
  },
  // Folhas que sobem pelas laterais.
  Uncommon: {
    color: '#bbf7a0', ring: (x, y) => arc(x, y, 120, 20, 160),
    lines: `M 300 1180 C 120 960 300 620 230 270 M 780 1180 C 960 960 780 620 850 270 ${each(
      [[262, 1080, -1], [226, 940, 1], [240, 690, -1], [252, 560, 1], [818, 1080, 1], [854, 940, -1], [840, 690, 1], [828, 560, -1]],
      (x, y, side) => `M ${x} ${y} Q ${x + 14 * side} ${y - 52} ${x + 62 * side} ${y - 62} Q ${x + 58 * side} ${y - 14} ${x} ${y}`)}`,
  },
  // Órbita dupla com estrelas, como na arte "Sonho".
  Rare: {
    color: '#cfe8ff', ring: (x, y) => `${arc(x, y, 118, 195, 345)} ${arc(x, y, 118, 20, 130)}`,
    lines: `${ellipse(530, 700, 345, 480, -8)} ${ellipse(545, 705, 352, 474, -14)} ${each(SPARKS, plus)}`,
  },
  // Órbitas cruzadas e losangos.
  Epic: {
    color: '#f0d5ff', ring: (x, y) => `${arc(x, y, 118, 210, 330)} ${arc(x, y, 118, 30, 150)}`,
    lines: `${ellipse(540, 700, 320, 490, 18)} ${ellipse(540, 700, 320, 490, -18)} ${each(
      [[44, 548, 14], [1036, 718, 14], [540, 262, 10], [330, 1120, 10], [760, 1130, 10]], (x, y, size) => polygon(x, y, size, 4))}`,
    dots: each([[44, 548], [1036, 718]], (x, y) => polygon(x, y, 5, 4)),
  },
  // Sol atrás da skin.
  Legendary: {
    color: '#fff0c2', ring: (x, y) => `${arc(x, y, 118, 190, 350)} ${range(5).map((index) => `M ${point(x, y, 128, 230 + index * 20)} L ${point(x, y, 142, 230 + index * 20)}`).join(' ')}`,
    lines: `${circle(540, 640, 352)} ${range(48).map((index) => {
      const long = index % 4 === 0;
      return `M ${point(540, 640, 372, index * 7.5)} L ${point(540, 640, long ? 428 : 394, index * 7.5)}`;
    }).join(' ')}`,
  },
  // Arcos cruzados e palcos, da arte "Ícones".
  CreatorCollabSeries: {
    color: '#a5fff6', ring: (x, y) => `${arc(x, y + 26, 150, 50, 130)} ${ellipse(x, y + 124, 104, 20)}`, width: 3,
    lines: `M 0 600 C 260 330 640 330 860 720 S 1060 1000 1080 1060 M 0 1030 C 330 960 560 520 1080 392 M 0 1012 C 330 930 560 500 1080 408 ${ellipse(540, 1160, 288, 66)} ${ellipse(
      540, 1160, 256, 52)}`,
  },
  // Quadros inclinados de HQ.
  MarvelSeries: {
    color: '#ffd0cb', ring: (x, y) =>
      `${line([x - 82, y - 112], [x + 118, y - 112], [x + 104, y - 20])} ${line([x + 82, y + 112], [x - 118, y + 112], [x - 104, y + 20])}`, width: 3,
    lines: `${each([[250, 250, 120], [286, 250, 70], [830, 1190, -120], [794, 1190, -70]], (x, y, size) => line([x, y], [x - size * 0.6, y + size * 2.6]))} ${line(
      [330, 270], [880, 270], [750, 1170], [200, 1170], [330, 270])} ${line([356, 292], [852, 292], [728, 1148], [228, 1148], [356, 292])}`,
  },
  // Sinal no céu: feixes e hexágonos.
  DCUSeries: {
    color: '#bcd4ff', ring: (x, y) => polygon(x, y, 122, 6),
    lines: `${polygon(540, 700, 430, 6)} ${polygon(540, 700, 404, 6)} ${line([540, 270], [540, 236])} ${line([540, 1130], [540, 1168])} ${each(
      [[176, 548], [176, 888], [904, 718]], (x, y) => circle(x, y, 7))}`,
  },
  // Mira de videogame e botões.
  PlatformSeries: {
    color: '#c9c3ff', ring: (x, y) => each(
      [[-1, -1], [1, -1], [-1, 1], [1, 1]] as [number, number][], (sx, sy) => line([x + 78 * sx, y + 112 * sy], [x + 112 * sx, y + 112 * sy], [x + 112 * sx, y + 78 * sy])), width: 3,
    lines: `${each([[220, 280, 1, 1], [860, 280, -1, 1], [220, 1150, 1, -1], [860, 1150, -1, -1]], (x, y, sx, sy) => line([x + 90 * sx, y], [x, y], [x, y + 90 * sy]))} ${polygon(
      48, 548, 14, 3)} ${circle(1036, 718, 12)} ${polygon(48, 888, 15, 4, 45)} ${line([1024, 1062], [1048, 1086])} ${line([1048, 1062], [1024, 1086])}`,
  },
  // Salto no hiperespaço.
  ColumbusSeries: {
    color: '#ffe9a8', ring: (x, y) => `${arc(x, y, 118, 15, 165)} ${arc(x, y, 118, 195, 345)}`,
    lines: `${range(40).map((index) => {
      const angle = index * 9 + (index % 3) * 2;
      return `M ${point(540, 690, 390 + (index % 4) * 26, angle)} L ${point(540, 690, 470 + (index % 5) * 44, angle)}`;
    }).join(' ')} ${circle(540, 690, 340)} ${arc(540, 690, 362, 200, 250)} ${arc(540, 690, 362, 290, 340)}`,
  },
  // Cristais de gelo.
  FrozenSeries: {
    color: '#ffffff', ring: (x, y) => polygon(x, y, 120, 12, 0),
    lines: `${each([[540, 690, 400], [54, 548, 30], [1030, 718, 30], [300, 1180, 26], [946, 1090, 26]], (x, y, size) => range(6).map((index) => {
      const angle = index * 60 - 90;
      return `M ${point(x, y, size * (size > 100 ? 0.8 : 0), angle)} L ${point(x, y, size, angle)} ${[0.88, 0.96].slice(size > 100 ? 0 : 1).map((step) =>
        `M ${point(x, y, size * step * (size > 100 ? 1 : 0.62), angle)} L ${point(x, y, size * (size > 100 ? step + 0.07 : 0.92), angle - (size > 100 ? 5 : 24))} M ${point(
          x, y, size * step * (size > 100 ? 1 : 0.62), angle)} L ${point(x, y, size * (size > 100 ? step + 0.07 : 0.92), angle + (size > 100 ? 5 : 24))}`).join(' ')}`;
    }).join(' '))} ${polygon(540, 690, 318, 6)}`,
  },
  // Rachaduras e brasas.
  LavaSeries: {
    color: '#ffd9a0', ring: (x, y) => line(
      [x - 116, y + 96], [x - 70, y + 118], [x - 30, y + 104], [x + 12, y + 122], [x + 60, y + 106], [x + 116, y + 116]), width: 3,
    lines: `${line([330, 1180], [286, 1090], [318, 1010], [246, 930], [282, 700], [222, 640], [262, 480], [214, 300])} ${line([750, 1180], [796, 1100], [760, 1000], [836, 900], [800, 720], [862, 640], [818, 500],
      [866, 300])} ${line([286, 1090], [236, 1112])} ${line([246, 930], [196, 990])} ${line([836, 900], [884, 1000])} ${line([862, 640], [906, 616])}`,
    dots: each([[60, 548, 6], [36, 576, 4], [1040, 700, 5], [1020, 736, 7], [340, 300, 4], [742, 316, 5], [50, 890, 6], [320, 1140, 4], [972, 1092, 5], [770, 1150, 6], [1014, 300, 4]], circle),
  },
  // Fumaça.
  ShadowSeries: {
    color: '#d4d4d8', ring: 
      (x, y) => `M ${x - 112} ${y + 20} C ${x - 120} ${y - 120} ${x + 70} ${y - 150} ${x + 108} ${y - 40} M ${x + 112} ${y - 10} C ${x + 120} ${y + 120} ${x - 60} ${y + 150} ${x - 104} ${y + 50}`,
    lines: `M 240 1180 C 60 1010 340 860 220 690 S 150 420 330 270 M 268 1180 C 110 1010 372 880 250 700 S 190 440 356 290 M 840 1180 C 1020 1010 740 860 860 690 S 930 420 750 270 M 812 1180 C 970 1010 708 880 830 700 S 890 440 724 290`,
  },
  // Ondas e bolhas.
  SlurpSeries: {
    color: '#c8fbff', ring: 
      (x, y) => `${arc(x, y, 118, 200, 340)} M ${x - 104} ${y + 112} q 26 -22 52 0 t 52 0 t 52 0 t 52 0`, width: 3,
    lines: `${each([[1120], [1150], [1180]], (y) => `M 170 ${y} ${range(6).map((index) => `q 31 ${index % 2 ? 26 : -26} 62 0 t 62 0`).join(' ')}`)} ${each(
      [[318, 330, 16], [352, 290, 9], [828, 300, 20], [778, 270, 8], [46, 548, 12], [72, 528, 6], [1040, 718, 14], [1010, 700, 7], [50, 888, 9], [300, 1040, 14], [786, 1050, 12]], circle)}`,
    dots: each([[324, 324, 4], [836, 292, 5], [1044, 712, 4]], circle),
  },
  // Cubo e runas.
  CUBESeries: {
    color: '#ffc4f3', ring: (x, y) => `${polygon(x, y, 146, 4)}`, width: 3,
    lines: `${polygon(540, 690, 440, 4)} ${polygon(540, 690, 412, 4)} ${each(
      [[52, 548, 1], [1036, 718, -1], [330, 300, 1], [750, 300, -1], [300, 1100, -1], [780, 1100, 1]],
      (x, y, side) => `${line([x - 16 * side, y - 16], [x + 16 * side, y - 16], [x + 16 * side, y + 16], [x - 4 * side, y + 16])} ${line([x - 16 * side, y + 16], [x - 16 * side, y - 2], [x + 2 * side, y - 2])}`)}`,
  },
};

const details = (Object.entries(RARITY_DETAILS) as [RarityKey, typeof RARITY_DETAILS[RarityKey]][]).flatMap(([key, { color, lines, ring, dots, width }]) => {
  const own = { showFor: [key], opacity: 0.5 };
  const stroke = { ...own, stroke: color, strokeWidth: width ?? 2 };
  return [
    path(`Detalhe · ${RARITY_LABELS[key]}`, lines, stroke),
    ...(dots ? [path(`Pontos · ${RARITY_LABELS[key]}`, dots, { ...own, fill: color, stroke: null, strokeWidth: 0, opacity: 0.7 })] : []),
    ...SLOTS.map(({ slot, label, x, y }) => path(`Arco · ${label} · ${RARITY_LABELS[key]}`, ring(x, y), { ...stroke, showIf: `combo.${slot}` })),
  ];
});

const plain = { stroke: null, strokeWidth: 0 };
const shadow = { color: 'rgba(0, 0, 0, 0.55)', blur: 14, offsetX: 0, offsetY: 4 };
const rule = (name: string, left: number, top: number, width: number) => rect(name, left, top, width, 2, 'rgba(255, 255, 255, 0.6)');

/** Skin no centro e até cinco itens em volta, com o fundo e os traços da raridade da skin. */
export const SKIN_COMBO = {
  code: 'skin_combo',
  name: 'Combo de Skin (/combo e site)',
  /** Suba a cada mudança: a versão publicada que ainda é um padrão intocado passa para esta sozinha (`ensureDefaults`). */
  revision: 2,
  width: WIDTH,
  height: HEIGHT,
  canvas: {
    version: FABRIC_VERSION,
    objects: [
      boundImage('Fundo da raridade', 'combo.background', WIDTH / 2, HEIGHT / 2, WIDTH, HEIGHT, 'background_layer', 'cover'),
      rect('Escurecer as bordas', WIDTH / 2, HEIGHT / 2, WIDTH, HEIGHT, radial(540, 690, 860, [
        [0, 'rgba(8, 4, 20, 0)'], [0.4, 'rgba(8, 4, 20, 0.3)'], [0.75, 'rgba(8, 4, 20, 0.78)'], [1, 'rgba(8, 4, 20, 0.92)']])),
      ...details,
      rect('Sombra da skin', 540, 1120, 620, 620, radial(310, 310, 310, [[0, 'rgba(0, 0, 0, 0.6)'], [1, 'rgba(0, 0, 0, 0)']]), { scaleY: 0.18 }),
      boundImage('Skin', 'combo.skin', 540, 716, 900, 900, 'dynamic_image'),
      rect('Escurecer a base', 540, 1190, WIDTH, 320, vertical(320, [[0, 'rgba(8, 4, 20, 0)'], [0.45, 'rgba(8, 4, 20, 0.62)'], [1, 'rgba(8, 4, 20, 0.94)']])),
      ...SLOTS.flatMap(({ slot, label, name, x, y }) => [
        boundImage(`Arte · ${label}`, `combo.${slot}`, x, y, ART, ART, 'dynamic_image'),
        textbox(`Rótulo · ${label}`, `combo.${slot}Label`, label, x, y + 128, 300, 20, '#ffffff', { ...plain, opacity: 0.75, charSpacing: 80, shadow }),
        textbox(`Nome · ${label}`, `combo.${slot}Name`, name, x, y + 158, 310, 30, '#ffffff', { ...plain, shadow }),
      ]),
      rule('Linha à esquerda do topo', 310, 58, 170), rule('Linha à direita do topo', 770, 58, 170),
      textbox('Título', null, 'SKIN COMBO', 540, 58, 280, 28, '#ffffff', { ...plain, charSpacing: 180 }),
      textbox('Nome da skin', 'combo.name', 'NINJA', 540, 142, 960, 118, '#ffffff', { ...plain, shadow }),
      textbox('Raridade', 'combo.rarity', 'SÉRIE ÍCONES', 540, 226, 600, 26, '#ffffff', { ...plain, opacity: 0.85, charSpacing: 160, shadow }),
      textbox('Chamada do código', 'combo.supportLabel', 'APOIE UM CRIADOR', 540, 1238, 400, 22, '#ffffff', { ...plain, opacity: 0.75, charSpacing: 160 }),
      textbox('Código de apoiador', 'combo.support', 'C3BOLA', 540, 1286, 340, 44, '#ffffff', plain),
      rule('Linha à esquerda da base', 300, 1286, 170), rule('Linha à direita da base', 780, 1286, 170),
    ],
  },
};
