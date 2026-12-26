import type { DefaultRenderTemplate } from './default-templates';
import { FORTCARDS_CARD } from './fortcards-card.template';
import { boundImage, FABRIC_VERSION, textbox } from './template-parts';

/** Medidas das molduras de raridade. */
const [WIDTH, HEIGHT] = [822, 1122];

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

export const FORTCARDS_DEFAULT_TEMPLATES: DefaultRenderTemplate[] = [FORTCARDS_CARD, TRADE];
