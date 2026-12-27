import { FABRIC_VERSION, rect, Stop, textbox } from '../render/template-parts';

/**
 * Páginas do álbum ilustrado. Cada uma é uma dupla aberta com o próprio modelo do Fabric; as posições nascem nos desenhos daqui
 * e depois são mudadas no painel.
 */
export const PAGE = { width: 1800, height: 1200 };
/** Proporção do card no site (`game-card.ts`). */
export const CARD_RATIO = 822 / 1122;

/** `capa` abre o álbum e não conta como página. */
export const LAYOUTS = ['capa', 'diagonal', 'faixa', 'janela', 'horizonte', 'destaque', 'panorama'] as const;
export type Layout = typeof LAYOUTS[number];
/** Partículas que o site mostra sobre a página. */
export const EFFECTS = ['none', 'snow', 'embers', 'stars', 'leaves', 'dust'] as const;
export type Effect = typeof EFFECTS[number];

/** Textos da página. O modelo os recebe por campos, para mudarem sem mexer no desenho. */
export interface PageContent { season: string; section: string; title: string; scene: string; story: string; effect: Effect }
export interface Slot { code: string; x: number; y: number; w: number; h: number; angle: number }

export interface StoryPageSeed {
  code: string; layout: Layout; season: string; section: string; title: string; scene: string; story: string; art: number; mirror?: boolean; effect?: Effect;
  titleSize: number; storySize: number; slots?: string; cards?: string;
}
export interface StorySeed {
  code: string; title: string; chapter: number | null; chapterLabel: string; description: string; artFolder: string;
  /** `false`: nasce fora do ar, à espera de alguém ligar no painel. */
  isPublished: boolean;
  slots: Record<string, [x: number, y: number, width: number, height: number][]>; pages: StoryPageSeed[];
}

const upper = (value: string) => value.trim().toLocaleUpperCase('pt-BR');
const [GOLD, TITLE_FONT, TEXT_FONT] = ['#ffe264', 'Barlow Condensed', 'Lato'];
const ink = (alpha: number) => `rgba(4,14,32,${alpha})`;
const CLEAR = ink(0);
const { width: W, height: H } = PAGE;
const full = (name: string, fill: unknown) => rect(name, W / 2, H / 2, W, H, fill, { selectable: true });

/** Degradê reto do tamanho da página, com o ângulo do CSS. */
function linear(degrees: number, list: Stop[]) {
  const angle = (degrees * Math.PI) / 180;
  const half = (Math.abs(W * Math.sin(angle)) + Math.abs(H * Math.cos(angle))) / 2;
  const [dx, dy] = [Math.sin(angle) * half, -Math.cos(angle) * half].map(Math.round);
  return {
    type: 'linear', coords: { x1: W / 2 - dx, y1: H / 2 - dy, x2: W / 2 + dx, y2: H / 2 + dy }, offsetX: 0, offsetY: 0, gradientUnits: 'pixels',
    colorStops: list.map(([offset, color]) => ({ offset, color })),
  };
}
const corner = (x: number, y: number, radius: number, list: Stop[]) => ({
  type: 'radial', coords: { x1: x, y1: y, r1: 0, x2: x, y2: y, r2: radius }, offsetX: 0, offsetY: 0, gradientUnits: 'pixels',
  colorStops: list.map(([offset, color]) => ({ offset, color })),
});
const base = (alpha: number, until: number) => full('Sombra da base', linear(0, [[0, ink(alpha)], [until, CLEAR], [1, CLEAR]]));

/** Sombras que deixam o texto legível sobre qualquer arte. */
const SHADES: Record<Layout, () => object[]> = {
  capa: () => [full('Sombra do título', linear(90, [[0, ink(.88)], [.8, CLEAR], [1, CLEAR]])), base(.72, .7)],
  diagonal: () => [full('Sombra do título', corner(0, 0, 1240, [[0, ink(.93)], [.5, ink(.6)], [1, CLEAR]])),
    full('Sombra do texto', corner(1584, 1140, 980, [[0, ink(.95)], [.45, ink(.72)], [1, CLEAR]])), base(.6, .15)],
  faixa: () => [full('Sombra do título', linear(115, [[0, ink(.94)], [.66, CLEAR], [1, CLEAR]])),
    full('Sombra do texto', corner(400, 260, 760, [[0, ink(.62)], [.5, ink(.42)], [1, CLEAR]])), base(.7, .56)],
  janela: () => [full('Sombra do título', linear(119, [[0, ink(.86)], [.55, CLEAR], [1, CLEAR]])),
    full('Sombra do texto', corner(1430, 40, 900, [[0, ink(.95)], [.5, ink(.7)], [1, CLEAR]])), base(.7, .45)],
  horizonte: () => [full('Sombra do título', linear(90, [[0, ink(.93)], [.36, ink(.62)], [.7, CLEAR], [1, CLEAR]])), base(.68, .4)],
  destaque: () => [full('Sombra do título', linear(90, [[0, ink(.93)], [.36, ink(.62)], [.7, CLEAR], [1, CLEAR]])), base(.68, .25)],
  panorama: () => [full('Sombra do título', linear(90, [[0, ink(.8)], [.36, ink(.5)], [.7, CLEAR], [1, CLEAR]])), base(.82, .5)],
};

const shadow = (blur: number, alpha: number) => ({ color: `rgba(2,10,32,${alpha})`, blur, offsetX: 0, offsetY: 3, affectStroke: false, nonScaling: false });
const text = (name: string, field: string | null, sample: string, left: number, top: number, width: number, size: number, extra: object = {}) =>
  textbox(name, field, sample, left, top, width, size, '#ffffff', {
    originX: 'left', originY: 'top', textAlign: 'left', stroke: null, strokeWidth: 0, fontFamily: TEXT_FONT, shadow: shadow(14, .75), ...(field ? { maxLines: 1 } : {}), ...extra });
/** Sem espaçamento entre letras: com ele o Fabric desenha uma a uma, e a sombra de cada letra suja a anterior. */
const title = { fontFamily: TITLE_FONT, fontWeight: 'bold', fontStyle: 'italic' };
const strong = { fontFamily: TEXT_FONT, fontWeight: 'bold' };

const LEAD_TOP: Record<Layout, number> = { capa: 200, diagonal: 73, faixa: 73, janela: 73, horizonte: 132, destaque: 132, panorama: 610 };
/** Canto e altura do texto da história em cada desenho. */
const STORY: Record<Exclude<Layout, 'capa'>, { left: number; top: number; fromBottom?: boolean; height: number }> = {
  diagonal: { left: 981, top: 1098, fromBottom: true, height: 215 }, faixa: { left: 80, top: 254, height: 190 }, janela: { left: 981, top: 78, height: 236 },
  horizonte: { left: 80, top: 358, height: 256 }, destaque: { left: 80, top: 358, height: 256 }, panorama: { left: 80, top: 822, height: 248 },
};
const mark = (left: number, top: number) => rect('Traço', left + 26, top + 17, 52, 6, GOLD, { skewX: -22 });

function lead(layout: Exclude<Layout, 'capa'>, titleSize: number, storySize: number): object[] {
  const top = LEAD_TOP[layout];
  const { left, top: storyTop, fromBottom, height } = STORY[layout];
  return [
    mark(76, top),
    text('Temporada', 'page.eyebrow', 'TEMPORADA 1   /   A ILHA', 150, top, 680, 25, { ...strong, fill: GOLD, charSpacing: 150 }),
    text('Título', 'page.title', 'TÍTULO DA PÁGINA', 76, top + 40, 760, titleSize, { ...title, shadow: shadow(18, .65) }),
    text('História', 'page.story', 'Texto da história.', left, storyTop, 744, storySize, {
      ...(fromBottom ? { originY: 'bottom' } : {}), maxLines: Math.max(1, Math.floor(height / (storySize * 1.31))) }),
  ];
}

const folio = (): object[] => [
  text('Número da esquerda', 'page.left', '001', 68, 1125, 70, 34, { ...title, fill: GOLD }),
  text('Cenário', 'page.scene', 'CENÁRIO', 136, 1132, 700, 23, { ...strong, charSpacing: 80 }),
  text('Capítulo', 'page.chapter', 'CAPÍTULO 1', 1260, 1132, 400, 23, { ...strong, charSpacing: 80, textAlign: 'right' }),
  text('Número da direita', 'page.right', '002', 1662, 1125, 70, 34, { ...title, fill: GOLD, textAlign: 'right' }),
];
const crease = () => rect('Dobra', W / 2, H / 2, 144, H, {
  type: 'linear', coords: { x1: 0, y1: 0, x2: 144, y2: 0 }, offsetX: 0, offsetY: 0, gradientUnits: 'pixels',
  colorStops: [[0, 'rgba(2,11,25,0)'], [.4, 'rgba(2,11,25,.14)'], [.495, 'rgba(4,8,20,.52)'], [.51, 'rgba(255,255,255,.2)'], [.545, 'rgba(23,23,42,.27)'], [1, 'rgba(23,23,42,0)']]
    .map(([offset, color]) => ({ offset, color })) });

const cover = (lines: string[]): object[] => [
  mark(116, 200),
  text('Chamada', 'page.eyebrow', 'FORTNITE   /   CAPÍTULO 1', 190, 200, 800, 25, { ...strong, fill: GOLD, charSpacing: 150 }),
  ...lines.map((line, index) => text(index ? 'Título, segunda linha' : 'Título', null, line, 112, 250 + index * 182, 1500, 214, {
    ...title, ...(index ? { fill: '#ffe060' } : {}), shadow: shadow(24, .6) })),
  text('Resumo', 'page.story', '10 temporadas', 118, 700, 1000, 35),
];

/** Espaço de um card. A moldura faz parte da imagem; o site põe por cima o card, ou o número do que falta. */
export const slotNode = (code: string, x: number, y: number, width: number, height: number) => rect('Card', x, y, width, height, {
  type: 'linear', coords: { x1: 0, y1: 0, x2: width, y2: height }, offsetX: 0, offsetY: 0, gradientUnits: 'pixels',
  colorStops: [{ offset: 0, color: 'rgba(120,140,176,.46)' }, { offset: .56, color: 'rgba(12,26,50,.44)' }, { offset: 1, color: 'rgba(8,18,38,.58)' }],
}, { customType: 'card_slot', cardCode: code, stroke: 'rgba(247,246,230,.85)', strokeWidth: 3, rx: 11, ry: 11, shadow: { ...shadow(15, .4), offsetY: 4 } });

/** Arte enviada, do tamanho da página. */
const art = (reference: string, width: number, height: number, mirror = false) => {
  const scale = Math.max(W / width, H / height);
  return {
    type: 'Image', version: FABRIC_VERSION, originX: 'center', originY: 'center', left: W / 2, top: H / 2, width, height, scaleX: scale, scaleY: scale, flipX: mirror, src: reference,
    opacity: 1, visible: true, customName: 'Fundo', customType: 'background_layer', bindField: null, imageFit: 'cover' };
};
const plain = () => rect('Fundo', W / 2, H / 2, W, H, '#16233f', { customType: 'background_layer' });

/** O título em duas linhas, a primeira com a palavra que abre: "MEMÓRIAS / DA ILHA". */
function coverLines(name: string): string[] {
  const [first, ...rest] = upper(name).split(/\s+/);
  return rest.length ? [first, rest.join(' ')] : [first];
}

function compose(layout: Layout, background: object, titleSize: number, storySize: number, slots: object[], name = ''): { objects: object[] } {
  const words = layout === 'capa' ? cover(coverLines(name)) : [...lead(layout, titleSize, storySize), ...folio()];
  return { objects: [background, ...SHADES[layout](), ...(layout === 'capa' ? [] : [crease()]), ...slots, ...words] };
}

/** Página do álbum que vem pronto. */
export function seedCanvas(story: StorySeed, page: StoryPageSeed, asset: { reference: string; width: number; height: number }) {
  const places = page.slots ? story.slots[page.slots] : [];
  const cards = page.cards?.split(' ') ?? [];
  if (cards.length !== places.length) throw new Error(`${page.code}: ${cards.length} cards para ${places.length} espaços.`);
  return compose(page.layout, art(asset.reference, asset.width, asset.height, page.mirror), page.titleSize, page.storySize, cards.map((code, index) => slotNode(code, ...places[index])), page.title);
}

/** Página nova, criada no painel: os textos no lugar, sem arte e sem cards. */
export const blankCanvas = (layout: Layout, name = '') => compose(layout, plain(), 102, 34, [], name);

const number = (value: unknown, fallback = 0) => typeof value === 'number' && Number.isFinite(value) ? value : fallback;
const shift = (origin: unknown, size: number) => origin === 'left' || origin === 'top' ? size / 2 : origin === 'right' || origin === 'bottom' ? -size / 2 : 0;

/** Onde o site põe os cards: sai do próprio desenho, com a posição do canto de cada espaço antes do giro. */
export function slotsOf(canvas: object): Slot[] {
  const { objects } = canvas as { objects?: Record<string, unknown>[] };
  return (Array.isArray(objects) ? objects : []).filter((node) => node?.customType === 'card_slot' && node.visible !== false && typeof node.cardCode === 'string' && node.cardCode)
    .map((node) => {
      const [w, h] = [number(node.width) * number(node.scaleX, 1), number(node.height) * number(node.scaleY, 1)].map((side) => Math.round(side * 10) / 10);
      const angle = number(node.angle);
      const radians = (angle * Math.PI) / 180;
      // Com o objeto girado, o ponto de origem gira em volta do centro.
      const [dx, dy] = [shift(node.originX, w), shift(node.originY, h)];
      const x = number(node.left) + dx * Math.cos(radians) - dy * Math.sin(radians) - w / 2;
      const y = number(node.top) + dx * Math.sin(radians) + dy * Math.cos(radians) - h / 2;
      return { code: node.cardCode as string, x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, w, h, angle };
    });
}

export const folioNumber = (value: number) => String(value).padStart(3, '0');

/** O que o image-worker escreve nos campos. `order` é a posição entre as duplas visíveis, a partir de zero; a capa e as ocultas não têm número. */
export function pageFields({ season, section, title: name, scene, story }: PageContent, chapterLabel: string, order: number | null): Record<string, string> {
  return {
    'page.eyebrow': upper([season.trim() && `Temporada ${season.trim()}`, section.trim()].filter(Boolean).join('   /   ')),
    'page.title': upper(name), 'page.story': story.trim(), 'page.scene': upper(scene), 'page.chapter': upper(chapterLabel),
    'page.left': order === null ? '' : folioNumber(order * 2 + 1), 'page.right': order === null ? '' : folioNumber(order * 2 + 2),
  };
}
