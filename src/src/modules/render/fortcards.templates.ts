import type { DefaultRenderTemplate } from './default-templates';
import { MEDAL_CARD } from './fortcards-medal.template';
import { ORBIT_CARD } from './fortcards-orbit.template';
import { POSTER_CARD } from './fortcards-poster.template';
import { boundImage, FABRIC_VERSION, textbox } from './template-parts';

/** Medidas das molduras de raridade. */
const [WIDTH, HEIGHT] = [822, 1122];

/** O padrão: a montagem dos cards antigos, com fundo, skin, degradê e moldura da raridade e o ícone da origem no canto. */
const CLASSIC_CARD: DefaultRenderTemplate = {
  code: 'fortcards_card',
  name: 'Card · Clássico (padrão)',
  // A revisão 2 foi o modelo da medalha, que agora é uma opção à parte.
  revision: 3,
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
      textbox('Capítulo e temporada', 'card.season', 'C1\nT6', 95, 92, 130, 54, '#ffffff', { strokeWidth: 0, lineHeight: 0.9 }),
      textbox('Nome da skin', 'card.name', 'Cavaleiro Negro', 411, 925, 720, 76, '#ffffff', { strokeWidth: 0 }),
      textbox('Descrição', 'card.description', 'Traje Lendário Cavaleiro Negro.', 411, 996, 680, 26, '#ffffff', { strokeWidth: 0, opacity: 0.9 }),
      textbox('Número do card', 'card.number', '#123', 411, 1046, 300, 24, '#ffffff', { strokeWidth: 0, opacity: 0.75 }),
    ],
  },
};

/** Um card pequeno e inclinado: cada camada gira junto com ele em volta do centro. */
function tiltedCard(side: 'give' | 'take', label: string, sample: string, centerX: number, centerY: number, height: number, angle: number) {
  const scale = height / HEIGHT;
  const radians = (angle * Math.PI) / 180;
  const at = (offsetY: number): [number, number] => [centerX - Math.sin(radians) * offsetY * scale, centerY + Math.cos(radians) * offsetY * scale];
  const layer = (name: string, field: string, offsetY: number, width: number, layerHeight: number, fit: 'livre' | 'stretch') => ({
    ...boundImage(`${name} (${label})`, `trade.${side}.${field}`, ...at(offsetY), width * scale, layerHeight * scale, 'dynamic_image', fit), angle });
  return [
    layer('Fundo', 'background', 0, WIDTH, HEIGHT, 'stretch'), layer('Arte da skin', 'image', 39, 780, 980, 'livre'),
    layer('Degradê', 'gradient', 0, WIDTH, HEIGHT, 'stretch'), layer('Moldura', 'frame', 0, WIDTH, HEIGHT, 'stretch'),
    textbox(`Nome da skin (${label})`, `trade.${side}.name`, sample, ...at(380), 720 * scale, 30, '#ffffff', { strokeWidth: 0, angle }),
  ];
}

const TRADE: DefaultRenderTemplate = {
  code: 'fortcards_trade',
  name: 'Oferta de troca (/trocar)',
  width: 1016,
  height: 644,
  canvas: {
    version: FABRIC_VERSION,
    objects: [
      boundImage('Fundo', 'trade.background', 508, 322, 1016, 644, 'background_layer', 'cover'),
      ...tiltedCard('give', 'oferece', 'Ninja', 215, 385, 440, -10),
      ...tiltedCard('take', 'quer', 'Cavaleiro Negro', 801, 385, 440, 10),
      boundImage('Jonesy', 'trade.jonesy', 508, 424, 624, 440, 'dynamic_image', 'livre'),
    ],
  },
};

export const FORTCARDS_DEFAULT_TEMPLATES: DefaultRenderTemplate[] = [CLASSIC_CARD, MEDAL_CARD, ORBIT_CARD, POSTER_CARD, TRADE];
