import type { DefaultRenderTemplate } from './default-templates';
import { boundImage, FABRIC_VERSION, rect, textbox } from './template-parts';

/** Layout da loja do Rocket League: cabeçalho e rodapé editáveis no Fabric, grade dinâmica em `mosaic.grid`. */
const LOJARL_SHOP: DefaultRenderTemplate = {
  code: 'lojarl_shop',
  name: 'Loja Rocket League (/loja e postagem)',
  revision: 1,
  width: 1400,
  height: 1800,
  canvas: {
    version: FABRIC_VERSION,
    objects: [
      rect('Fundo da loja', 700, 900, 1400, 1800, '#071022', { customType: 'background_layer' }),
      rect('Moldura externa', 700, 900, 1360, 1760, 'transparent', { stroke: '#38bdf8', strokeWidth: 5, rx: 28, ry: 28 }),
      rect('Painel do cabeçalho', 700, 118, 1300, 150, 'rgba(13, 25, 52, 0.92)', { stroke: '#0284c7', strokeWidth: 2, rx: 22, ry: 22 }),
      textbox('Título da loja', 'shop.title', 'LOJA ROCKET LEAGUE', 480, 92, 820, 52, '#ffffff', { textAlign: 'left', strokeWidth: 0 }),
      textbox('Subtítulo e contagem', 'shop.subtitle', '61 itens · 11 seções · Reset às 17h BRT', 480, 146, 820, 24, '#7dd3fc', { textAlign: 'left', strokeWidth: 0 }),
      textbox('Data da loja', 'shop.date', '28/12/2026', 1150, 92, 340, 38, '#fde047', { textAlign: 'right', strokeWidth: 0 }),
      textbox('Página', 'shop.page', 'PÁG. 1/4', 1150, 144, 340, 22, '#cbd5e1', { textAlign: 'right', strokeWidth: 0 }),
      rect('Área dos itens da loja', 700, 960, 1300, 1470, 'rgba(56, 189, 248, 0.08)', {
        stroke: '#38bdf8',
        strokeWidth: 2,
        rx: 20,
        ry: 20,
        customType: 'mosaic_grid',
        bindField: 'mosaic.grid',
        mosaicTheme: { maxColumns: 4, itemGap: 20, rowGap: 22, categoryGap: 32 },
      }),
      rect('Faixa do rodapé', 700, 1736, 1300, 56, 'rgba(10, 18, 38, 0.92)', { stroke: '#1e3a8a', strokeWidth: 2, rx: 14, ry: 14 }),
      textbox('Bot / Comunidade', 'shop.brand', '@LojaRLBot · Fortnite & Rocket League Brasil', 430, 1736, 720, 22, '#cbd5e1', { textAlign: 'left', strokeWidth: 0 }),
      textbox('Atribuição itemshop.gg', 'shop.attribution', 'Data from itemshop.gg', 1080, 1736, 480, 22, '#fde047', { textAlign: 'right', strokeWidth: 0 }),
    ],
  },
};

/** Card individual de um item do Rocket League (/buscar, /secoes, /aparicoes). */
const LOJARL_ITEM: DefaultRenderTemplate = {
  code: 'lojarl_item',
  name: 'Card do Item Rocket League (/buscar, /secoes)',
  revision: 1,
  width: 822,
  height: 1122,
  canvas: {
    version: FABRIC_VERSION,
    objects: [
      rect('Fundo do card', 411, 561, 822, 1122, '#071022', { customType: 'background_layer' }),
      rect('Moldura', 411, 561, 782, 1082, 'transparent', { stroke: '#38bdf8', strokeWidth: 6, rx: 30, ry: 30 }),
      rect('Cabeçalho', 411, 92, 718, 86, 'rgba(13, 25, 52, 0.92)', { stroke: '#0284c7', strokeWidth: 2, rx: 18, ry: 18 }),
      textbox('Seção', 'item.section', 'FEATURED SHOP', 250, 92, 340, 24, '#7dd3fc', { textAlign: 'left', strokeWidth: 0 }),
      textbox('Raridade', 'item.rarity', 'LIMITED', 580, 92, 320, 24, '#f59e0b', { textAlign: 'right', strokeWidth: 0 }),
      boundImage('Arte do item', 'item.image', 411, 440, 620, 540, 'dynamic_image', 'contain'),
      rect('Painel de detalhes', 411, 892, 718, 306, 'rgba(10, 18, 38, 0.94)', { stroke: '#1d4ed8', strokeWidth: 2, rx: 22, ry: 22 }),
      textbox('Nome do item', 'item.name', 'Marred Shard', 411, 792, 660, 48, '#ffffff', { strokeWidth: 0 }),
      textbox('Tipo do item', 'item.type', 'Limited Animated Decal', 411, 848, 660, 24, '#cbd5e1', { strokeWidth: 0 }),
      textbox('Cor / Pintura', 'item.paint', 'Pintura: Titanium White', 411, 888, 660, 24, '#7dd3fc', { strokeWidth: 0 }),
      textbox('Preço', 'item.price', '2.500 Credits', 411, 944, 660, 40, '#fde047', { strokeWidth: 0 }),
      textbox('Disponibilidade', 'item.availability', 'Disponível até 28/12 17:00', 411, 996, 660, 20, '#94a3b8', { strokeWidth: 0 }),
      textbox('Atribuição itemshop.gg', 'item.attribution', 'Data from itemshop.gg', 411, 1068, 660, 20, '#94a3b8', { strokeWidth: 0 }),
    ],
  },
};

export const LOJARL_DEFAULT_TEMPLATES: DefaultRenderTemplate[] = [LOJARL_SHOP, LOJARL_ITEM];
