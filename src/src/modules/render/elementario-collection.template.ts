import type { DefaultRenderTemplate } from './default-templates';
import { boundImage, FABRIC_VERSION, rect, textbox } from './template-parts';

const WIDTH = 1600;
const HEIGHT = 1500;
const ART_HEIGHT = 533;
const GRID_TOP = 330;
const GRID_BOTTOM = 1170;

/**
 * Imagem da coleção que as pessoas baixam no Elementário. O fundo e as artes de cima e de baixo são os da temporada, trocados pela API;
 * o texto fica sobre um painel escuro para ler bem em qualquer tema. A altura acompanha a quantidade de elementais.
 */
export const ELEMENTARIO_COLLECTION: DefaultRenderTemplate = {
  code: 'elementario_collection',
  name: 'Imagem da coleção (site Elementário)',
  originalOnly: true,
  width: WIDTH,
  height: HEIGHT,
  canvas: {
    version: FABRIC_VERSION,
    objects: [
      boundImage('Fundo da temporada', 'collection.background', WIDTH / 2, HEIGHT / 2, WIDTH, HEIGHT, 'background_layer', 'stretch'),
      boundImage('Arte de cima', 'collection.top', WIDTH / 2, ART_HEIGHT / 2, WIDTH, ART_HEIGHT, 'dynamic_image', 'cover'),
      boundImage('Arte de baixo', 'collection.bottom', WIDTH / 2, HEIGHT - ART_HEIGHT / 2 + 110, WIDTH, ART_HEIGHT - 220, 'dynamic_image', 'cover'),
      rect('Painel do cabeçalho', 440, 165, 800, 230, 'rgba(9, 10, 34, 0.80)', { stroke: 'rgba(255, 255, 255, 0.28)', strokeWidth: 2, rx: 26, ry: 26 }),
      textbox('Título', null, 'ELEMENTÁRIO DE', 440, 92, 730, 26, '#ffd34d', { textAlign: 'left', strokeWidth: 0 }),
      textbox('Colecionador', 'collection.owner', 'Colecionador', 440, 140, 730, 56, '#ffffff', { textAlign: 'left', strokeWidth: 0 }),
      textbox('Temporada', 'collection.season', 'Temporada atual', 440, 192, 730, 26, '#dcd5f5', { textAlign: 'left', strokeWidth: 0 }),
      textbox('Progresso', 'collection.progress', '18 de 30 coletados', 330, 240, 510, 28, '#ffffff', { textAlign: 'left', strokeWidth: 0 }),
      textbox('Porcentagem', 'collection.percent', '60%', 720, 226, 170, 58, '#ffd34d', { textAlign: 'right', strokeWidth: 0 }),
      rect('Área dos Elementais', WIDTH / 2, (GRID_TOP + GRID_BOTTOM) / 2, 1520, GRID_BOTTOM - GRID_TOP, 'transparent', {
        customType: 'mosaic_grid', bindField: 'mosaic.grid', mosaicTheme: { autoColumns: true, fitBackground: true, border: 40, gradientIntensity: 96 },
      }),
      textbox('Endereço', null, 'elementario.fortcards.me', WIDTH / 2, 1452, 900, 30, '#ffffff', { strokeWidth: 5, paintFirst: 'stroke' }),
    ],
  },
};
