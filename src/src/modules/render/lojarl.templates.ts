import type { DefaultRenderTemplate } from './default-templates';
import { boundImage, FABRIC_VERSION, path, rect, textbox, vertical } from './template-parts';

/** Fontes livres que o worker e o painel têm. Só existem nestes cortes. */
const TITLE = { fontFamily: 'Barlow Condensed', fontWeight: 'bold', fontStyle: 'italic', strokeWidth: 0 };
const STRONG = { fontFamily: 'Kanit', fontWeight: 'bold', fontStyle: 'italic', strokeWidth: 0 };
const SMALL = { fontFamily: 'Fira Sans Condensed', fontWeight: 'normal', fontStyle: 'italic', strokeWidth: 0 };
const [BACKGROUND, CYAN, WHITE, MUTED] = ['#020A1C', '#00E1F5', '#FFFFFF', '#A9B4C8'];

type Extra = Record<string, unknown>;
/** Texto pela borda esquerda ou direita, em vez do centro. */
const left = (name: string, field: string | null, text: string, x: number, y: number, width: number, size: number, fill: string, extra: Extra) =>
  textbox(name, field, text, x + width / 2, y, width, size, fill, { textAlign: 'left', ...extra });
const right = (name: string, field: string | null, text: string, x: number, y: number, width: number, size: number, fill: string, extra: Extra) =>
  textbox(name, field, text, x - width / 2, y, width, size, fill, { textAlign: 'right', ...extra });

const shape = (name: string, d: string, fill: string) => path(name, d, { fill, stroke: null, strokeWidth: 0 });
/** As três faixas inclinadas. `height` manda no tamanho. */
const slashes = (x: number, y: number, height: number, fill = CYAN) => {
  const [wide, lean, step] = [height * 0.42, height * 0.62, height * 0.66];
  const stripe = (start: number) => `M ${start + lean} ${y} L ${start + lean + wide} ${y} L ${start + wide} ${y + height} L ${start} ${y + height} Z`;
  return shape('Faixas', [0, 1, 2].map((index) => stripe(Math.round((x + index * step) * 10) / 10)).join(' '), fill);
};
const plane = (x: number, y: number, size: number) => {
  const at = (px: number, py: number) => `${Math.round((x + px * size) * 10) / 10} ${Math.round((y + py * size) * 10) / 10}`;
  return shape('Avião do Telegram', `M ${at(0, 0.45)} L ${at(1, 0)} L ${at(0.82, 0.86)} L ${at(0.53, 0.66)} L ${at(0.38, 0.84)} L ${at(0.33, 0.58)} L ${at(0.8, 0.18)} L ${at(0.24, 0.53)} Z`, CYAN);
};
const line = (name: string, x: number, y: number, width: number) => rect(name, x + width / 2, y, width, 3, CYAN);
const clock = (x: number, y: number, radius: number, color: string) => path('Relógio',
  `M ${x - radius} ${y} A ${radius} ${radius} 0 1 1 ${x + radius} ${y} A ${radius} ${radius} 0 1 1 ${x - radius} ${y} M ${x} ${y - radius * 0.55} L ${x} ${y} L ${x + radius * 0.45} ${y}`, { stroke: color, strokeWidth: 3 });
/** O octógono com um C, da moeda do jogo. */
const coin = (x: number, y: number, radius: number) => {
  const ring = (size: number, points: number) => Array.from({ length: points }, (_, index) => {
    const angle = (index * Math.PI) / 4 + Math.PI / 8;
    return `${index ? 'L' : 'M'} ${(x + Math.cos(angle) * size).toFixed(1)} ${(y + Math.sin(angle) * size).toFixed(1)}`;
  }).join(' ');
  return { ...path('Moeda', `${ring(radius, 8)} ${ring(radius * 0.5, 8)}`, { stroke: CYAN, strokeWidth: Math.round(radius * 0.27), strokeLineCap: 'butt', strokeLineJoin: 'miter' }), showIf: 'item.coin' };
};

/**
 * Loja do Rocket League. O cabeçalho vem em camadas (arena, impulso, carro e logo, de `public/lojarl/`) e o rodapé em textos e traçados.
 * Os cards e os nomes das seções são desenhados na área `mosaic.grid` por `shop-grid.ts`, no image-worker.
 */
const LOJARL_SHOP: DefaultRenderTemplate = {
  code: 'lojarl_shop',
  name: 'Loja Rocket League (/loja e postagem)',
  revision: 2,
  width: 1400,
  height: 1800,
  canvas: {
    version: FABRIC_VERSION,
    objects: [
      rect('Fundo da loja', 700, 900, 1400, 1800, BACKGROUND, { customType: 'background_layer' }),
      boundImage('Arena', 'art.arena', 700, 191, 1400, 382, 'dynamic_image', 'stretch'),
      rect('Fim da arena', 700, 306, 1400, 154, vertical(154, [[0, 'rgba(2, 10, 28, 0)'], [0.75, 'rgba(2, 10, 28, 0.88)'], [1, BACKGROUND]])),
      boundImage('Impulso', 'art.boost', 1295, 149, 210, 92, 'dynamic_image', 'contain'),
      boundImage('Carro', 'art.car', 1062, 154, 532, 290, 'dynamic_image', 'contain'),
      boundImage('Logo', 'art.logo', 106, 154, 150, 154, 'dynamic_image', 'contain'),
      path('Divisor inclinado', 'M 203 82 L 170 226', { stroke: '#0A8FC4', strokeWidth: 2 }),
      left('Loja', null, 'LOJA', 224, 92, 240, 58, CYAN, TITLE),
      left('Nome do jogo', null, 'ROCKET LEAGUE', 199, 154, 590, 102, WHITE, TITLE),
      left('Data e contagem', 'shop.summary', '28/12/2026   •   61 itens   •   11 seções', 202, 222, 560, 30, '#E3E9F4', SMALL),
      rect('Área dos itens da loja', 700, 1000, 1360, 1370, 'rgba(56, 189, 248, 0.08)', {
        customType: 'mosaic_grid', bindField: 'mosaic.grid', mosaicTheme: { maxColumns: 4, itemGap: 16, rowGap: 24, categoryGap: 24 },
      }),
      plane(43, 1719, 46),
      left('Bot', null, '@LojaRLBot   •   Comunidade FNBR', 110, 1741, 446, 31, WHITE, SMALL),
      line('Linha do rodapé (esquerda)', 566, 1743, 72),
      textbox('Fonte dos dados', 'shop.source', 'Fonte: itemshop.gg', 782, 1741, 250, 29, '#E3E9F4', SMALL),
      line('Linha do rodapé (direita)', 924, 1743, 190),
      right('Página', 'shop.pageNumber', '01', 1186, 1741, 70, 36, CYAN, STRONG),
      left('Total de páginas', 'shop.pageTotal', '/ 06', 1196, 1741, 80, 31, WHITE, SMALL),
      slashes(1282, 1729, 27),
    ],
  },
};

/** Card de um item (/buscar, /secoes, /aparicoes), com a mesma arena, os mesmos traços e o mesmo card da loja, em tamanho grande. */
const LOJARL_ITEM: DefaultRenderTemplate = {
  code: 'lojarl_item',
  name: 'Card do Item Rocket League (/buscar, /secoes)',
  revision: 2,
  width: 822,
  height: 1122,
  canvas: {
    version: FABRIC_VERSION,
    objects: [
      rect('Fundo do card', 411, 561, 822, 1122, BACKGROUND, { customType: 'background_layer' }),
      boundImage('Arena', 'art.arena', 411, 112, 822, 224, 'dynamic_image', 'stretch'),
      rect('Fim da arena', 411, 178, 822, 92, vertical(92, [[0, 'rgba(2, 10, 28, 0)'], [0.8, 'rgba(2, 10, 28, 0.9)'], [1, BACKGROUND]])),
      boundImage('Impulso', 'art.boost', 760, 88, 124, 54, 'dynamic_image', 'contain'),
      boundImage('Carro', 'art.car', 623, 91, 312, 170, 'dynamic_image', 'contain'),
      boundImage('Logo', 'art.logo', 72, 92, 88, 97, 'dynamic_image', 'contain'),
      path('Divisor inclinado', 'M 135 44 L 114 138', { stroke: '#0A8FC4', strokeWidth: 2 }),
      left('Loja', null, 'LOJA', 146, 58, 160, 36, CYAN, TITLE),
      left('Nome do jogo', null, 'ROCKET LEAGUE', 132, 98, 360, 58, WHITE, TITLE),
      slashes(38, 202, 32),
      left('Seção', 'item.section', 'DESTAQUES', 128, 218, 334, 38, WHITE, { ...STRONG, maxLines: 1 }),
      clock(500, 218, 14, WHITE),
      left('Prazo', 'item.until', 'Até 29/12/2026 às 17h', 526, 217, 262, 27, WHITE, { ...SMALL, maxLines: 1 }),
      rect('Card', 411, 650, 750, 788, vertical(788, [[0, '#070D1C'], [0.55, '#0A1326'], [1, '#101D38']]), { rx: 26, ry: 26 }),
      boundImage('Brilho da cor', 'item.glow', 411, 650, 742, 780, 'dynamic_image', 'stretch'),
      // `screen` soma a arte como luz: o quadrado preto em que quase toda arte da itemshop.gg vem some no card.
      { ...boundImage('Arte do item', 'item.image', 411, 556, 560, 560, 'dynamic_image', 'contain'), globalCompositeOperation: 'screen' },
      rect('Sombra do nome', 411, 860, 746, 130, vertical(130, [[0, 'rgba(8, 14, 30, 0)'], [1, 'rgba(8, 14, 30, 0.5)']])),
      rect('Sombra do preço', 411, 980, 746, 110, vertical(110, [[0, 'rgba(8, 14, 30, 0.5)'], [1, 'rgba(8, 14, 30, 0)']])),
      rect('Borda do card', 411, 650, 750, 788, 'transparent', { stroke: 'rgba(120, 160, 220, 0.5)', strokeWidth: 3, rx: 26, ry: 26 }),
      boundImage('Bolinha da pintura', 'item.paintDot', 80, 296, 24, 24, 'dynamic_image', 'contain'),
      left('Pintura', 'item.paintName', 'Branco-titânio', 104, 295, 330, 30, WHITE, { ...SMALL, maxLines: 1 }),
      right('Raridade', 'item.rarity', 'LIMITADO', 754, 296, 270, 28, CYAN, { ...STRONG, maxLines: 1 }),
      left('Nome do item', 'item.name', 'Marred Shard', 66, 874, 690, 66, WHITE, { ...STRONG, maxLines: 1 }),
      left('Tipo do item', 'item.type', 'Adesivo animado', 70, 926, 690, 34, MUTED, { ...SMALL, maxLines: 1 }),
      coin(96, 988, 26),
      left('Preço', 'item.price', '2.500', 136, 987, 420, 66, WHITE, { ...STRONG, maxLines: 1 }),
      right('Aviso do preço', 'item.priceNote', 'ESGOTADO', 756, 987, 190, 34, '#FFB020', { ...STRONG, maxLines: 1 }),
      plane(38, 1067, 32),
      left('Bot', null, '@LojaRLBot', 82, 1083, 170, 25, WHITE, SMALL),
      line('Linha do rodapé (esquerda)', 250, 1085, 130),
      textbox('Fonte dos dados', 'item.source', 'Fonte: itemshop.gg', 498, 1083, 220, 25, '#E3E9F4', SMALL),
      line('Linha do rodapé (direita)', 616, 1085, 90),
      slashes(726, 1073, 22),
    ],
  },
};

export const LOJARL_DEFAULT_TEMPLATES: DefaultRenderTemplate[] = [LOJARL_SHOP, LOJARL_ITEM];
