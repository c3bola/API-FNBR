import { boundImage, FABRIC_VERSION, path, radial, rect, textbox, vertical } from './template-parts';

const WIDTH = 1080;
const HEIGHT = 1440;
const CX = WIDTH / 2;
/** Centro do círculo dourado, atrás da skin. */
const CY = 640;
const GOLD = '#e2b65c';
const GOLD_LIGHT = '#fff1c1';

// Traçados ------------------------------------------------------------------------------------------------------
const f = (value: number) => Math.round(value * 10) / 10;
const point = (x: number, y: number, radius: number, degrees: number) => {
  const angle = (degrees * Math.PI) / 180;
  return [f(x + radius * Math.cos(angle)), f(y + radius * Math.sin(angle))] as const;
};
const at = (x: number, y: number, radius: number, degrees: number) => point(x, y, radius, degrees).join(' ');
const circle = (x: number, y: number, radius: number) =>
  `M ${at(x, y, radius, 0)} A ${radius} ${radius} 0 1 1 ${at(x, y, radius, 180)} A ${radius} ${radius} 0 1 1 ${at(x, y, radius, 360)} Z`;
const polygon = (points: (readonly [number, number])[]) => `${points.map(([x, y], index) => `${index ? 'L' : 'M'} ${f(x)} ${f(y)}`).join(' ')} Z`;
const diamond = (x: number, y: number, size: number) => polygon([[x, y - size], [x + size, y], [x, y + size], [x - size, y]]);
/** Brilho de quatro pontas, com os lados curvos. */
const sparkle = (x: number, y: number, size: number) =>
  `M ${x} ${y - size} Q ${x} ${y} ${x + size} ${y} Q ${x} ${y} ${x} ${y + size} Q ${x} ${y} ${x - size} ${y} Q ${x} ${y} ${x} ${y - size} Z`;
/** Retângulo girado, para os confetes. */
const piece = (x: number, y: number, width: number, height: number, degrees: number) => {
  const angle = (degrees * Math.PI) / 180;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  return polygon(([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).map(([sx, sy]) => {
    const [dx, dy] = [(sx * width) / 2, (sy * height) / 2];
    return [x + dx * cos - dy * sin, y + dx * sin + dy * cos] as const;
  }));
};

/** Sorteio fixo: o card sai igual em toda renderização e no editor. */
function seeded(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** Confetes espalhados pelo card, fora da área da skin e do nome. */
function confetti(seed: number, total: number) {
  const random = seeded(seed);
  const pieces: string[] = [];
  while (pieces.length < total) {
    const [x, y] = [90 + random() * (WIDTH - 180), 90 + random() * 1060];
    if (Math.abs(x - CX) < 250 && y > 230) continue;
    if (Math.abs(x - CX) < 150 && y < 260) continue;
    pieces.push(piece(x, y, 14 + random() * 14, 6 + random() * 4, random() * 180));
  }
  return pieces.join(' ');
}

/** Raios de luz que saem do centro. */
const rays = Array.from({ length: 14 }, (_, index) => {
  const angle = index * (360 / 14) + 6;
  return polygon([[CX, CY], point(CX, CY, 1300, angle - 3), point(CX, CY, 1300, angle + 3)]);
}).join(' ');

const ticks = Array.from({ length: 36 }, (_, index) => {
  const angle = index * 10 + 5;
  const outer = index % 3 === 0 ? 408 : 392;
  return `M ${at(CX, CY, 374, angle)} L ${at(CX, CY, outer, angle)}`;
}).join(' ');

/** Moldura com os cantos cortados e uma abertura no alto, onde fica o troféu. */
const frame = (inset: number, cut: number, gap: number) => {
  const [left, top, right, bottom] = [inset, inset, WIDTH - inset, HEIGHT - inset];
  return `M ${CX - gap} ${top} L ${left + cut} ${top} L ${left} ${top + cut} L ${left} ${bottom - cut} L ${left + cut} ${bottom} L ${right - cut} ${bottom} `
    + `L ${right} ${bottom - cut} L ${right} ${top + cut} L ${right - cut} ${top} L ${CX + gap} ${top}`;
};

/** Ramo de louros com pares de folhas ao longo de um arco. O da direita (`mirrored`) é o espelho do da esquerda. */
function laurel(left: number, y: number, mirrored: boolean) {
  const X = (x: number) => f(mirrored ? WIDTH - x : x);
  const radius = 112;
  const [cx, cy] = [left + radius, y];
  const leaves: string[] = [];
  const pairs = 8;
  for (let index = 0; index < pairs; index++) {
    const degrees = 132 + index * 13;
    const angle = (degrees * Math.PI) / 180;
    const [px, py] = [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)];
    const tangent = [-Math.sin(angle), Math.cos(angle)];
    const radial = [Math.cos(angle), Math.sin(angle)];
    const length = 40 - index * 2.2;
    for (const side of [1, -1]) {
      const tilt = (side * 38 * Math.PI) / 180;
      const dir = [tangent[0] * Math.cos(tilt) + radial[0] * Math.sin(tilt), tangent[1] * Math.cos(tilt) + radial[1] * Math.sin(tilt)];
      const tip = [px + dir[0] * length, py + dir[1] * length];
      const [mx, my] = [(px + tip[0]) / 2, (py + tip[1]) / 2];
      const [nx, ny] = [-dir[1] * length * 0.24, dir[0] * length * 0.24];
      leaves.push(`M ${X(px)} ${f(py)} Q ${X(mx + nx)} ${f(my + ny)} ${X(tip[0])} ${f(tip[1])} Q ${X(mx - nx)} ${f(my - ny)} ${X(px)} ${f(py)} Z`);
    }
  }
  const [from, to] = [point(cx, cy, radius, 126), point(cx, cy, radius, 132 + (pairs - 1) * 13)];
  return { leaves: leaves.join(' '), stem: `M ${X(from[0])} ${from[1]} A ${radius} ${radius} 0 0 ${mirrored ? 0 : 1} ${X(to[0])} ${to[1]}` };
}
const percentVertical = (list: [number, string][]) => ({
  type: 'linear', coords: { x1: 0, y1: 0, x2: 0, y2: 1 }, colorStops: list.map(([offset, color]) => ({ offset, color })),
  offsetX: 0, offsetY: 0, gradientUnits: 'percentage',
});

const LAURELS = [laurel(196, 1286, false), laurel(196, 1286, true)];
const SPARKLES: [number, number, number][] = [[396, 128, 16], [684, 128, 16], [292, 446, 30], [788, 446, 30], [170, 260, 10], [930, 330, 9], [150, 980, 9],
  [938, 900, 11], [250, 1140, 8], [842, 1150, 8], [120, 620, 7], [972, 640, 7]];
const BOKEH: [number, number, number][] = [[200, 330, 42], [880, 250, 36], [150, 860, 30], [930, 1040, 40], [820, 560, 24], [260, 720, 22], [470, 230, 18]];

/** Card dos indicados do FNBR Awards: a skin no centro de um palco dourado, o troféu no alto e o nome embaixo. */
export const AWARDS_SKIN = {
  code: 'awards_skin',
  name: 'Card do FNBR Awards (indicados)',
  width: WIDTH,
  height: HEIGHT,
  canvas: {
    version: FABRIC_VERSION,
    objects: [
      rect('Fundo', CX, HEIGHT / 2, WIDTH, HEIGHT, radial(CX, CY, 1000, [
        [0, '#d8932f'], [0.2, '#a2561d'], [0.45, '#601f17'], [0.75, '#38111a'], [1, '#1c0911']])),
      path('Raios de luz', rays, { fill: 'rgba(255, 214, 150, 0.06)', stroke: null, strokeWidth: 0 }),
      rect('Escurecer as bordas', CX, HEIGHT / 2, WIDTH, HEIGHT, radial(CX, CY, 960, [
        [0, 'rgba(24, 6, 10, 0)'], [0.5, 'rgba(24, 6, 10, 0.05)'], [1, 'rgba(24, 6, 10, 0.8)']])),
      rect('Brilho central', CX, CY, 900, 900, radial(450, 450, 450, [
        [0, 'rgba(255, 220, 150, 0.6)'], [0.45, 'rgba(255, 196, 110, 0.2)'], [1, 'rgba(255, 196, 110, 0)']])),
      path('Luzes desfocadas', BOKEH.map(([x, y, r]) => circle(x, y, r)).join(' '), { fill: 'rgba(255, 222, 160, 0.1)', stroke: null, strokeWidth: 0 }),
      path('Círculo dourado', circle(CX, CY, 352), { stroke: GOLD, strokeWidth: 3, opacity: 0.9 }),
      path('Círculo interno', circle(CX, CY, 338), { stroke: GOLD, strokeWidth: 1.2, opacity: 0.55 }),
      path('Marcações do círculo', ticks, { stroke: GOLD, strokeWidth: 2, opacity: 0.6 }),
      path('Confetes claros', confetti(7, 34), { fill: '#f3cb6c', stroke: null, strokeWidth: 0, opacity: 0.85 }),
      path('Confetes escuros', confetti(19, 22), { fill: '#b8812c', stroke: null, strokeWidth: 0, opacity: 0.85 }),
      path('Fita', 'M 860 168 C 900 120 960 150 934 196 S 966 262 1004 226', { stroke: '#f0c35f', strokeWidth: 9, opacity: 0.9 }),
      rect('Sombra da skin', CX, 1196, 560, 560, radial(280, 280, 280, [[0, 'rgba(20, 4, 6, 0.65)'], [1, 'rgba(20, 4, 6, 0)']]), { scaleY: 0.16 }),
      boundImage('Skin', 'awards.skin', CX, 748, 760, 900, 'dynamic_image'),
      rect('Escurecer a base', CX, 1300, WIDTH, 280, vertical(280, [[0, 'rgba(28, 8, 12, 0)'], [0.45, 'rgba(28, 8, 12, 0.6)'], [1, 'rgba(28, 8, 12, 0.9)']])),
      path('Moldura externa', frame(46, 26, 132), { stroke: GOLD, strokeWidth: 3 }),
      path('Moldura interna', frame(64, 22, 118), { stroke: GOLD, strokeWidth: 1.5, opacity: 0.7 }),
      path('Losangos laterais', `${diamond(46, 720, 22)} ${diamond(WIDTH - 46, 720, 22)}`, { fill: '#2a0c10', stroke: GOLD, strokeWidth: 3 }),
      path('Losangos laterais (centro)', `${diamond(46, 720, 9)} ${diamond(WIDTH - 46, 720, 9)}`, { fill: GOLD, stroke: null, strokeWidth: 0 }),
      path('Louros (folhas)', LAURELS.map(({ leaves }) => leaves).join(' '), { fill: GOLD, stroke: null, strokeWidth: 0 }),
      path('Louros (galhos)', LAURELS.map(({ stem }) => stem).join(' '), { stroke: GOLD, strokeWidth: 3 }),
      textbox('Nome da skin', 'awards.name', 'VALENTIA CAÇA-TESOUROS', CX, 1280, 600, 92, '', {
        fill: percentVertical([[0, '#fff6cf'], [0.4, '#f6d36b'], [0.52, '#d3952a'], [0.64, '#f2c451'], [1, '#a8691a']]),
        stroke: '#4a1f08', strokeWidth: 4, paintFirst: 'stroke', lineHeight: 1,
        shadow: { color: 'rgba(0, 0, 0, 0.65)', blur: 18, offsetX: 0, offsetY: 6 },
      }),
      rect('Brilho do troféu', CX, 150, 360, 360, radial(180, 180, 180, [[0, 'rgba(255, 220, 140, 0.45)'], [1, 'rgba(255, 220, 140, 0)']])),
      boundImage('Troféu do FNBR Awards', 'awards.logo', CX, 150, 240, 240, 'dynamic_image'),
      path('Brilhos', SPARKLES.map(([x, y, size]) => sparkle(x, y, size)).join(' '), { fill: GOLD_LIGHT, stroke: null, strokeWidth: 0 }),
    ],
  },
};

/** O troféu vem com a API, em `public/awards`, servido em `/uploads/awards`. */
export const AWARDS_LOGO = '/uploads/awards/logo.webp';
