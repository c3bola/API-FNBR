import { RARITY_LABELS, RarityKey } from '../cosmetics/rarity-art';
import type { DefaultRenderTemplate } from './default-templates';
import { RARITY_DETAILS } from './skin-combo.template';
import { boundImage, FABRIC_VERSION, movePath, path, radial, rect, SIGNATURE_SAMPLE, textbox, vertical } from './template-parts';

const [WIDTH, HEIGHT] = [822, 1122];
const CENTER = WIDTH / 2;
/** Os traços foram feitos para os 1080 pixels de largura do combo. */
const SCALE = WIDTH / 1080;
const fit = (d: string) => movePath(d, SCALE, 0, 42);

const plain = { stroke: null, strokeWidth: 0 };
const shadow = { color: 'rgba(0, 0, 0, 0.55)', blur: 14, offsetX: 0, offsetY: 4 };
const rule = (name: string, left: number, top: number, width: number, height = 2) => rect(name, left, top, width, height, 'rgba(255, 255, 255, 0.5)');

const details = (Object.entries(RARITY_DETAILS) as [RarityKey, typeof RARITY_DETAILS[RarityKey]][]).flatMap(([key, { color, lines, dots, width }]) => {
  const own = { showFor: [key] };
  return [
    path(`Detalhe · ${RARITY_LABELS[key]}`, fit(lines), { ...own, opacity: 0.6, stroke: color, strokeWidth: width ?? 2 }),
    ...(dots ? [path(`Pontos · ${RARITY_LABELS[key]}`, fit(dots), { ...own, opacity: 0.8, fill: color, ...plain })] : []),
  ];
});

/** Rótulo pequeno em cima e o valor embaixo, como nos itens do combo. */
const fact = (label: string, field: string, sample: string, left: number, width: number) => [
  textbox(`Rótulo · ${label}`, null, label, left, 1008, width, 20, '#ffffff', { ...plain, opacity: 0.7, charSpacing: 120, showIf: field }),
  textbox(`Valor · ${label}`, field, sample, left, 1046, width, 32, '#ffffff', { ...plain, shadow }),
];

/** A mesma linguagem das imagens do /combo: fundo da raridade, traços finos em órbita, nome no alto e os dados embaixo. */
export const ORBIT_CARD: DefaultRenderTemplate = {
  code: 'fortcards_card_orbita',
  baseCode: 'fortcards_card',
  name: 'Card · Órbita (estilo combo)',
  revision: 2,
  width: WIDTH,
  height: HEIGHT,
  canvas: {
    version: FABRIC_VERSION,
    objects: [
      boundImage('Fundo da raridade', 'card.background', CENTER, HEIGHT / 2, WIDTH, HEIGHT, 'background_layer', 'cover'),
      rect('Escurecer as bordas', CENTER, HEIGHT / 2, WIDTH, HEIGHT, radial(CENTER, 540, 720, [
        [0, 'rgba(8, 4, 20, 0)'], [0.4, 'rgba(8, 4, 20, 0.25)'], [0.75, 'rgba(8, 4, 20, 0.72)'], [1, 'rgba(8, 4, 20, 0.92)']])),
      ...details,
      rect('Sombra da skin', CENTER, 930, 520, 520, radial(260, 260, 260, [[0, 'rgba(0, 0, 0, 0.6)'], [1, 'rgba(0, 0, 0, 0)']]), { scaleY: 0.18 }),
      boundImage('Arte da skin', 'card.image', CENTER, 590, 780, 740, 'dynamic_image'),
      rect('Escurecer a base', CENTER, 962, WIDTH, 320, vertical(320, [[0, 'rgba(8, 4, 20, 0)'], [0.45, 'rgba(8, 4, 20, 0.7)'], [1, 'rgba(8, 4, 20, 0.96)']])),
      rule('Linha à esquerda do topo', 196, 50, 200), rule('Linha à direita do topo', 626, 50, 200),
      textbox('Número do card', 'card.number', '#123', CENTER, 50, 190, 30, '#ffffff', { ...plain, charSpacing: 80 }),
      textbox('Nome da skin', 'card.name', 'Cavaleiro Negro', CENTER, 120, 750, 92, '#ffffff', { ...plain, shadow }),
      textbox('Raridade', 'card.seal', 'LENDÁRIO', CENTER, 186, 500, 24, '#ffffff', { ...plain, opacity: 0.9, charSpacing: 200, shadow }),
      rule('Linha da ficha', CENTER, 974, 720),
      ...fact('ORIGEM', 'card.source', 'Loja de Itens', 158, 230),
      ...fact('LANÇAMENTO', 'card.release', 'Capítulo 2, Temp. 3', CENTER, 250),
      ...fact('V-BUCKS', 'card.price', '1.500', 664, 230),
      textbox('Assinatura', 'card.signature', SIGNATURE_SAMPLE, CENTER, 1092, 720, 18, '#ffffff', { ...plain, opacity: 0.65 }),
    ],
  },
};
