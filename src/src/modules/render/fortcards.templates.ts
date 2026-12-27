import type { DefaultRenderTemplate } from './default-templates';
import { MEDAL_CARD } from './fortcards-medal.template';
import { ORBIT_CARD } from './fortcards-orbit.template';
import { POSTER_CARD } from './fortcards-poster.template';
import { boundImage, FABRIC_VERSION, SIGNATURE_SAMPLE, textbox } from './template-parts';

/** Medidas das molduras de raridade. */
const [WIDTH, HEIGHT] = [822, 1122];

/** O padrão: a montagem dos cards antigos, com fundo, skin, degradê e moldura da raridade e o ícone da origem no canto. */
const CLASSIC_CARD: DefaultRenderTemplate = {
  code: 'fortcards_card',
  name: 'Card · Clássico (padrão)',
  // A revisão 2 foi o modelo da medalha, que agora é uma opção à parte.
  revision: 4,
  width: WIDTH,
  height: HEIGHT,
  canvas: {
    version: FABRIC_VERSION,
    objects: [
      boundImage('Fundo da raridade', 'card.background', 411, 561, WIDTH, HEIGHT, 'background_layer', 'cover'),
      boundImage('Arte da skin', 'card.image', 411, 600, 780, 980, 'dynamic_image'),
      boundImage('Degradê da raridade', 'card.gradient', 411, 561, WIDTH, HEIGHT, 'dynamic_image', 'stretch'),
      boundImage('Moldura da raridade', 'card.frame', 411, 561, WIDTH, HEIGHT, 'dynamic_image', 'stretch'),
      boundImage('Ícone da origem', 'card.type', 733, 91, 120, 110, 'dynamic_image', 'contain'),
      boundImage('Logo do FortCards', 'card.logo', 411, 62, 74, 70, 'dynamic_image', 'contain'),
      textbox('Capítulo e temporada', 'card.season', 'C1\nT6', 95, 92, 130, 54, '#ffffff', { strokeWidth: 0, lineHeight: 0.9 }),
      textbox('Nome da skin', 'card.name', 'Cavaleiro Negro', 411, 925, 720, 76, '#ffffff', { strokeWidth: 0 }),
      textbox('Descrição', 'card.description', 'Traje Lendário Cavaleiro Negro.', 411, 996, 680, 26, '#ffffff', { strokeWidth: 0, opacity: 0.9 }),
      textbox('Assinatura', 'card.signature', SIGNATURE_SAMPLE, 340, 1062, 560, 22, '#ffffff', { strokeWidth: 0, opacity: 0.8, textAlign: 'left' }),
      textbox('Número do card', 'card.number', '#123', 694, 1062, 136, 24, '#ffffff', { strokeWidth: 0, opacity: 0.8, textAlign: 'right' }),
    ],
  },
};

/** Um card pequeno e inclinado: cada camada gira junto com ele em volta do centro. O nome sai à parte, para ficar na frente do Jonesy. */
function tiltedCard(side: 'give' | 'take', label: string, sample: string, centerX: number, centerY: number, height: number, angle: number) {
  const scale = height / HEIGHT;
  const radians = (angle * Math.PI) / 180;
  const at = (x: number, y: number): [number, number] => [
    centerX + (Math.cos(radians) * x - Math.sin(radians) * y) * scale, centerY + (Math.sin(radians) * x + Math.cos(radians) * y) * scale];
  const layer = (name: string, field: string, x: number, y: number, width: number, layerHeight: number, fit: 'livre' | 'stretch' | 'contain') => ({
    ...boundImage(`${name} (${label})`, field.includes('.') ? field : `trade.${side}.${field}`, ...at(x, y), width * scale, layerHeight * scale, 'dynamic_image', fit), angle });
  const cardLayers = [
    layer('Fundo', 'background', 0, 0, WIDTH, HEIGHT, 'stretch'), layer('Arte da skin', 'image', 0, 39, 780, 980, 'livre'),
    layer('Degradê', 'gradient', 0, 0, WIDTH, HEIGHT, 'stretch'), layer('Moldura', 'frame', 0, 0, WIDTH, HEIGHT, 'stretch'),
    layer('Ícone da origem', 'type', 322, -470, 120, 110, 'contain'), layer('Logo', 'trade.logo', 0, -499, 90, 84, 'contain'),
    textbox(`Capítulo e temporada (${label})`, `trade.${side}.season`, 'C1\nT6', ...at(-316, -469), 130 * scale, 54 * scale, '#ffffff', { strokeWidth: 0, lineHeight: 0.9, angle }),
  ];
  const shadow = { color: 'rgba(0, 0, 0, 0.8)', blur: 8, offsetX: 0, offsetY: 3 };
  return { card: cardLayers, name: textbox(`Nome da skin (${label})`, `trade.${side}.name`, sample, ...at(0, 400), 760 * scale, 27, '#ffffff', { strokeWidth: 0, angle, shadow }) };
}

/** Os outros cards da mesma pessoa, atrás do principal. Só a faixa de fora aparece: é nela que a skin fica, e o nome não cabe. */
function cardBehind(side: 'give' | 'take', label: string, position: 2 | 3, centerX: number, centerY: number, height: number, angle: number) {
  const scale = height / HEIGHT;
  const radians = (angle * Math.PI) / 180;
  const outside = side === 'give' ? -185 : 185;
  const layer = (name: string, field: string, width: number, layerHeight: number, x: number, y: number, fit: 'livre' | 'stretch') => ({
    ...boundImage(`${name} (${label}, card ${position})`, `trade.${side}.${position}.${field}`,
      centerX + (Math.cos(radians) * x - Math.sin(radians) * y) * scale, centerY + (Math.sin(radians) * x + Math.cos(radians) * y) * scale, width * scale, layerHeight * scale, 'dynamic_image', fit), angle });
  return [
    layer('Fundo', 'background', WIDTH, HEIGHT, 0, 0, 'stretch'), layer('Arte da skin', 'image', 440, 900, outside, 50, 'livre'),
    layer('Degradê', 'gradient', WIDTH, HEIGHT, 0, 0, 'stretch'), layer('Moldura', 'frame', WIDTH, HEIGHT, 0, 0, 'stretch'),
  ];
}

/** O "?" do card que ainda vai ser escolhido e quantos cards ficaram de fora do leque. */
const extras = (side: 'give' | 'take', label: string, x: number, y: number, angle: number, moreX: number) => [
  textbox(`Card à escolha (${label})`, `trade.${side}.unknown`, '?', x, y - 10, 200, 190, '#ffffff', { strokeWidth: 0, angle, opacity: 0.92 }),
  textbox(`Mais cards (${label})`, `trade.${side}.more`, '+2', moreX, 580, 110, 44, '#ffffff', { strokeWidth: 6, paintFirst: 'stroke' }),
];

/** Lugar de cada card na arte original da oferta (`troca-padrao.psd`). */
const GIVE = tiltedCard('give', 'oferece', 'Ninja', 299, 391, 320, -10);
const TAKE = tiltedCard('take', 'quer', 'Cavaleiro Negro', 723, 398, 320, 10);

const TRADE: DefaultRenderTemplate = {
  code: 'fortcards_trade',
  name: 'Oferta de troca (/trocar)',
  // A revisão 3 trouxe os outros cards de cada lado e o card à escolha.
  revision: 3,
  width: 1016,
  height: 644,
  canvas: {
    version: FABRIC_VERSION,
    objects: [
      boundImage('Fundo', 'trade.background', 508, 322, 1016, 644, 'background_layer', 'cover'),
      ...cardBehind('give', 'oferece', 3, 136, 432, 272, -28), ...cardBehind('give', 'oferece', 2, 212, 404, 298, -19), ...GIVE.card,
      ...cardBehind('take', 'quer', 3, 886, 438, 272, 28), ...cardBehind('take', 'quer', 2, 810, 410, 298, 19), ...TAKE.card,
      boundImage('Jonesy', 'trade.jonesy', 505, 390, 708, 508, 'dynamic_image', 'contain'),
      boundImage('Faixa do título', 'trade.title', 508, 94, 588, 90, 'dynamic_image', 'contain'),
      GIVE.name, TAKE.name,
      ...extras('give', 'oferece', 299, 391, -10, 80), ...extras('take', 'quer', 723, 398, 10, 936),
    ],
  },
};

export const FORTCARDS_DEFAULT_TEMPLATES: DefaultRenderTemplate[] = [CLASSIC_CARD, MEDAL_CARD, ORBIT_CARD, POSTER_CARD, TRADE];
