import type { DefaultRenderTemplate } from './default-templates';
import { boundImage, FABRIC_VERSION, path, radial, rect, textbox, vertical } from './template-parts';

const [DEEP, BLUE, SKY, YELLOW, WHITE, SOFT] = ['#0A1240', '#1C43C9', '#3FA2FF', '#FFE84A', '#FFFFFF', '#C9D9FF'];
type Extra = Record<string, unknown>;

/** Texto pela borda esquerda ou direita, em vez do centro. */
const left = (name: string, field: string | null, text: string, x: number, y: number, width: number, size: number, fill: string, extra: Extra = {}) =>
  textbox(name, field, text, x + width / 2, y, width, size, fill, { textAlign: 'left', strokeWidth: 0, ...extra });
const right = (name: string, field: string | null, text: string, x: number, y: number, width: number, size: number, fill: string, extra: Extra = {}) =>
  textbox(name, field, text, x - width / 2, y, width, size, fill, { textAlign: 'right', strokeWidth: 0, ...extra });
const shape = (name: string, d: string, fill: string, extra: Extra = {}) => path(name, d, { fill, stroke: null, strokeWidth: 0, ...extra });
/** Placa inclinada, como as do jogo. */
const plate = (name: string, x: number, y: number, width: number, height: number, fill: string, lean = 14, extra: Extra = {}) =>
  shape(name, `M ${x + lean} ${y} L ${x + width} ${y} L ${x + width - lean} ${y + height} L ${x} ${y + height} Z`, fill, extra);

/** Fundo azul com luz no alto e raios largos, comum às três imagens. */
const backdrop = (width: number, height: number) => [
  rect('Fundo', width / 2, height / 2, width, height, vertical(height, [[0, BLUE], [0.42, '#142A8C'], [1, DEEP]]), { customType: 'background_layer' }),
  rect('Luz do alto', width / 2, height / 2, width, height, radial(width * 0.72, 0, width * 0.75, [[0, 'rgba(63, 162, 255, 0.75)'], [1, 'rgba(63, 162, 255, 0)']])),
  shape('Raios', [0.08, 0.36, 0.64, 0.92].map((at) => `M ${width * at} 0 L ${width * (at + 0.13)} 0 L ${width * (at - 0.17)} ${height} L ${width * (at - 0.3)} ${height} Z`).join(' '), 'rgba(255, 255, 255, 0.035)'),
];

const footer = (width: number, y: number, size: number) => [
  rect('Faixa do rodapé', width / 2, y, width, size * 2.3, 'rgba(6, 10, 38, 0.72)'),
  left('Bot', 'shop.brand', '@LojaFortniteBot   •   Comunidade FNBR', 36, y, width * 0.5, size, WHITE),
];

/** Loja do dia. Os cards e os nomes das seções são desenhados na área `mosaic.grid` por `fortnite-cards.ts`, no image-worker. */
const SHOP: DefaultRenderTemplate = {
  code: 'lojafn_loja', name: 'Loja Fortnite (/loja e postagem)', width: 1400, height: 2200,
  canvas: {
    version: FABRIC_VERSION,
    objects: [
      ...backdrop(1400, 2200),
      left('Título', 'shop.title', 'LOJA DO DIA', 36, 88, 800, 116, WHITE, { shadow: { color: 'rgba(4, 8, 40, 0.55)', blur: 0, offsetX: 0, offsetY: 8 }, maxLines: 1 }),
      left('Contagem', 'shop.summary', '344 ofertas   •   32 seções', 42, 176, 760, 34, SOFT, { maxLines: 1 }),
      plate('Placa da data', 1030, 40, 334, 78, YELLOW),
      textbox('Data', 'shop.date', '29/12/2026', 1197, 80, 300, 52, DEEP, { strokeWidth: 0, maxLines: 1 }),
      right('Prazo', 'shop.until', 'Vale até 29/12 às 21h', 1360, 162, 520, 34, WHITE, { maxLines: 1 }),
      rect('Área dos itens da loja', 700, 1170, 1352, 1892, 'rgba(56, 189, 248, 0.08)', {
        customType: 'mosaic_grid', bindField: 'mosaic.grid', mosaicTheme: { maxColumns: 6, itemGap: 12, rowGap: 12, categoryGap: 20 } }),
      ...footer(1400, 2164, 30),
      textbox('Fonte dos dados', 'shop.source', 'Fonte: Fortnite-API.com', 920, 2164, 360, 26, SOFT, { strokeWidth: 0 }),
      right('Página', 'shop.pageNumber', '01', 1290, 2164, 70, 38, YELLOW),
      left('Total de páginas', 'shop.pageTotal', '/ 09', 1298, 2164, 84, 30, WHITE),
    ],
  },
};

/** Card de um item (/item, /secoes). O fundo vem da raridade, como nos cards do FortMe. */
const ITEM: DefaultRenderTemplate = {
  code: 'lojafn_item', name: 'Card do Item Fortnite (/item, /secoes)', width: 900, height: 1200,
  canvas: {
    version: FABRIC_VERSION,
    objects: [
      rect('Fundo do card', 450, 600, 900, 1200, DEEP, { customType: 'background_layer' }),
      boundImage('Fundo da raridade', 'item.background', 450, 410, 900, 820, 'dynamic_image', 'cover'),
      boundImage('Arte do item', 'item.image', 450, 415, 760, 760, 'dynamic_image', 'contain'),
      rect('Sombra da arte', 450, 730, 900, 200, vertical(200, [[0, 'rgba(10, 18, 64, 0)'], [1, DEEP]])),
      { ...plate('Placa: na loja', 32, 32, 330, 64, '#22C35E'), showIf: 'item.inShop' },
      { ...plate('Placa: fora da loja', 32, 32, 400, 64, 'rgba(6, 10, 38, 0.82)'), showIf: 'item.outOfShop' },
      left('Situação', 'item.status', 'NA LOJA AGORA', 62, 65, 340, 34, WHITE, { maxLines: 1 }),
      right('Raridade', 'item.rarity', 'Série Marvel', 868, 65, 400, 32, WHITE, { stroke: DEEP, strokeWidth: 1, maxLines: 1 }),
      left('Nome', 'item.name', 'Hulk', 44, 800, 812, 88, WHITE, { maxLines: 1 }),
      left('Tipo', 'item.type', 'Traje', 48, 868, 390, 34, SKY, { maxLines: 1 }),
      right('Conjunto', 'item.set', 'Conjunto Hulk', 852, 868, 440, 30, SOFT, { maxLines: 1 }),
      rect('Painel do prazo', 450, 948, 812, 88, 'rgba(63, 162, 255, 0.16)', { rx: 18, ry: 18 }),
      boundImage('Ícone de V-Bucks', 'art.vbuck', 104, 948, 60, 60, 'dynamic_image', 'contain'),
      left('Preço', 'item.price', '1.500', 146, 950, 250, 54, YELLOW, { maxLines: 1 }),
      right('Prazo ou ausência', 'item.away', 'Até 01/01 às 21h', 832, 950, 470, 38, WHITE, { maxLines: 1 }),
      ...([['Passagens', 'item.times', '14', 178], ['Primeira vez', 'item.first', '09/12/2022', 450], ['Última vez', 'item.last', 'Hoje', 722]] as const).flatMap(([label, field, sample, x]) => [
        rect(`Painel: ${label}`, x, 1058, 260, 100, 'rgba(255, 255, 255, 0.07)', { rx: 16, ry: 16 }),
        textbox(`Título: ${label}`, null, label.toUpperCase(), x, 1032, 240, 22, SOFT, { strokeWidth: 0 }),
        textbox(label, field, sample, x, 1074, 240, 38, WHITE, { strokeWidth: 0, maxLines: 1 }),
      ]),
      left('Bot', 'item.brand', '@LojaFortniteBot   •   Comunidade FNBR', 48, 1162, 480, 24, WHITE),
      right('Fonte dos dados', 'item.source', 'Fonte: Fortnite-API.com', 852, 1162, 320, 22, SOFT),
    ],
  },
};

/** Palpites da próxima loja (/previsao) e o resultado deles depois da virada. */
const PREDICTION: DefaultRenderTemplate = {
  code: 'lojafn_previsao', name: 'Previsão da Loja (/previsao e postagem)', width: 1400, height: 1000,
  canvas: {
    version: FABRIC_VERSION,
    objects: [
      ...backdrop(1400, 1000),
      left('Título', 'shop.title', 'PREVISÃO DA LOJA', 36, 82, 900, 96, WHITE, { shadow: { color: 'rgba(4, 8, 40, 0.55)', blur: 0, offsetX: 0, offsetY: 7 }, maxLines: 1 }),
      left('Resumo', 'shop.summary', 'Palpites feitos com o histórico da loja. Não é informação oficial.', 42, 158, 1200, 30, SOFT, { maxLines: 1 }),
      plate('Placa da data', 956, 42, 408, 70, YELLOW),
      textbox('Data', 'shop.date', 'Loja de 29/12/2026', 1160, 78, 370, 40, DEEP, { strokeWidth: 0, maxLines: 1 }),
      rect('Área das skins', 700, 556, 1352, 728, 'rgba(56, 189, 248, 0.08)', {
        customType: 'mosaic_grid', bindField: 'mosaic.grid', mosaicTheme: { maxColumns: 5, itemGap: 16, rowGap: 16, categoryGap: 20 } }),
      ...footer(1400, 965, 28),
      right('Fonte dos dados', 'shop.source', 'Fonte: Fortnite-API.com', 1364, 965, 400, 25, SOFT),
    ],
  },
};

export const LOJAFORTNITE_DEFAULT_TEMPLATES: DefaultRenderTemplate[] = [SHOP, ITEM, PREDICTION];
