import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../../shared/http';
import { mosaicTheme } from '../render/mosaic-theme';
import { drawImage } from '../render/render-queue';
import {
  formatBrasiliaDate,
  formatItemPrice,
  formatShopDateLabel,
  itemArtUrl,
  ItemShopData,
  ItemShopItem,
  ItemShopMeta,
  ItemShopSection, itemTypeLabel
} from './itemshop.client';

export const LOJARL_SHOP_TEMPLATE = 'lojarl_shop';
export const LOJARL_ITEM_TEMPLATE = 'lojarl_item';
const MAX_ITEMS_PER_PAGE = 16;

export interface ShopCardItemPayload {
  name: string;
  subtitle: string | null;
  priceLabel: string;
  imageUrl: string | null;
  rarityColor: string | null;
  paintName: string | null;
  paintColor: string | null;
  badge: string | null;
}

export interface ShopSectionBandPayload {
  title: string;
  subtitle: string | null;
  upcoming: boolean;
  items: ShopCardItemPayload[];
}

export interface ShopPageSlice {
  page: number;
  totalPages: number;
  sections: ShopSectionBandPayload[];
  itemCount: number;
}

function toCardItem(item: ItemShopItem): ShopCardItemPayload {
  const bundleHint = item.contents?.length ? `Pacote · ${item.contents.length} itens` : null;
  return {
    name: item.name,
    subtitle: bundleHint ?? itemTypeLabel(item) ?? null,
    priceLabel: item.soldOut ? 'ESGOTADO' : formatItemPrice(item.price),
    imageUrl: itemArtUrl(item),
    rarityColor: item.rarity?.color ?? null,
    paintName: item.paint?.name ?? null,
    paintColor: item.paint?.color ?? null,
    badge: item.badge ?? null,
  };
}

/** Divide as seções da loja em páginas legíveis (~16 itens/página) para o layout Fabric. */
export function paginateShopSections(sections: ItemShopSection[], maxPerPage = MAX_ITEMS_PER_PAGE): ShopPageSlice[] {
  const nonEmpty = sections.filter((section) => section.items.length > 0);
  if (!nonEmpty.length) return [];

  const buckets: ShopSectionBandPayload[][] = [];
  let current: ShopSectionBandPayload[] = [];
  let currentCount = 0;

  const flush = () => {
    if (current.length) {
      buckets.push(current);
      current = [];
      currentCount = 0;
    }
  };

  for (const section of nonEmpty) {
    const cards = section.items.map(toCardItem);
    const subtitle = section.endsAt ? `Até ${formatBrasiliaDate(section.endsAt)}` : null;

    if (cards.length > maxPerPage) {
      flush();
      for (let i = 0; i < cards.length; i += maxPerPage) {
        const chunk = cards.slice(i, i + maxPerPage);
        const part = Math.floor(i / maxPerPage) + 1;
        const totalParts = Math.ceil(cards.length / maxPerPage);
        buckets.push([{
          title: totalParts > 1 ? `${section.title} (${part}/${totalParts})` : section.title,
          subtitle,
          upcoming: section.upcoming,
          items: chunk,
        }]);
      }
      continue;
    }

    if (currentCount > 0 && currentCount + cards.length > maxPerPage) {
      flush();
    }
    current.push({ title: section.title, subtitle, upcoming: section.upcoming, items: cards });
    currentCount += cards.length;
  }
  flush();

  const totalPages = buckets.length;
  return buckets.map((bucket, idx) => ({
    page: idx + 1,
    totalPages,
    sections: bucket,
    itemCount: bucket.reduce((sum, s) => sum + s.items.length, 0),
  }));
}

export function buildShopMosaicPayload(shop: ItemShopData, meta: ItemShopMeta | undefined, pageIndex = 0) {
  const slices = paginateShopSections(shop.sections);
  const clamped = Math.max(0, Math.min(pageIndex, Math.max(0, slices.length - 1)));
  const slice = slices[clamped];
  const expires = shop.expiresAt ? ` · Até ${formatBrasiliaDate(shop.expiresAt)}` : '';

  return {
    page: slice?.page ?? 1,
    pages: Math.max(1, slices.length),
    payload: {
      layout: 'shop' as const,
      title: 'LOJA ROCKET LEAGUE',
      theme: mosaicTheme({ maxColumns: 4, itemGap: 20, rowGap: 22, categoryGap: 32 }),
      backgroundUrl: null,
      bands: [],
      shopSections: slice?.sections ?? [],
      fields: {
        'shop.title': 'LOJA ROCKET LEAGUE',
        'shop.date': formatShopDateLabel(shop.shopDate),
        'shop.subtitle': `${shop.itemCount} itens · ${shop.sections.length} seções${expires}`,
        'shop.page': slices.length > 1 ? `PÁG. ${clamped + 1}/${slices.length}` : 'LOJA COMPLETA',
        'shop.brand': '@LojaRLBot · Comunidade FNBR',
        'shop.attribution': meta?.attribution?.text?.trim() || 'Data from itemshop.gg',
      },
      images: {},
    },
  };
}

export function buildItemCardPayload(item: ItemShopItem, sectionTitle: string, meta?: ItemShopMeta) {
  const until = item.availability?.untilLabel
    ?? (item.availability?.until ? `Disponível até ${formatBrasiliaDate(item.availability.until)}` : 'Disponível na loja atual');
  return {
    fields: {
      'item.section': sectionTitle.toUpperCase(),
      'item.rarity': (item.rarity?.name ?? 'ITEM').toUpperCase(),
      'item.name': item.name,
      'item.type': itemTypeLabel(item) ?? (item.contents?.length ? `Pacote com ${item.contents.length} itens` : 'Rocket League'),
      'item.paint': item.paint ? `Pintura: ${item.paint.name}` : 'Sem pintura especial',
      'item.price': item.soldOut ? 'ESGOTADO' : formatItemPrice(item.price),
      'item.availability': until,
      'item.attribution': meta?.attribution?.text?.trim() || 'Data from itemshop.gg',
    },
    images: {
      'item.image': itemArtUrl(item),
    },
  };
}

export async function publishedTemplateVersion(botId: string, code: string): Promise<{ id: string; width: number; height: number; canvas: object } | null> {
  const { rows } = await pool.query<{ id: string; width: number; height: number; canvas: object }>(
    `SELECT v.id_version AS id, v.width, v.height, v.canvas_json AS canvas
       FROM bot_engine.tb_render_template t
       JOIN bot_engine.tb_render_template_version v ON v.id_version = t.fk_id_published_version
      WHERE t.fk_id_bot = $1 AND t.code = $2`,
    [botId, code],
  );
  return rows[0] ?? null;
}

export async function renderShopPageImage(botId: string, shop: ItemShopData, meta: ItemShopMeta | undefined, pageIndex = 0) {
  const template = await publishedTemplateVersion(botId, LOJARL_SHOP_TEMPLATE);
  if (!template) throw new HttpError(409, 'Modelo Fabric da loja do Rocket League não encontrado.');
  const built = buildShopMosaicPayload(shop, meta, pageIndex);
  if (!built.payload.shopSections.length) {
    throw new HttpError(409, 'A loja atual do Rocket League não possui itens para desenhar.');
  }
  const { image } = await drawImage({
    kind: 'mosaic',
    width: template.width,
    height: template.height,
    canvas: JSON.stringify(template.canvas),
    payload: built.payload,
    // Em PNG, quatro páginas pesariam demais para uma publicação.
    output: 'jpeg',
  });
  return { image, page: built.page, totalPages: built.pages, width: template.width, height: template.height };
}

/** Amostra usada no editor Fabric quando a loja real não puder ser consultada. */
export function sampleShopPayload() {
  return {
    layout: 'shop' as const,
    title: 'LOJA ROCKET LEAGUE',
    theme: mosaicTheme({ maxColumns: 4, itemGap: 20, rowGap: 22, categoryGap: 32 }),
    backgroundUrl: null,
    bands: [],
    shopSections: [
      {
        title: 'Featured Shop',
        subtitle: 'Até 28/12 17:00',
        upcoming: false,
        items: [
          { name: 'Fennec', subtitle: 'Import Body', priceLabel: '700 Credits', imageUrl: null, rarityColor: '#ef4444', paintName: 'Titanium White', paintColor: '#e7e7e7', badge: null },
          { name: 'Marred Shard', subtitle: 'Limited Animated Decal', priceLabel: '2.500 Credits', imageUrl: null, rarityColor: '#f08d3a', paintName: 'Cobalt', paintColor: '#3b82f6', badge: null },
          { name: 'Dueling Dragons', subtitle: 'Black Market Goal Explosion', priceLabel: '2.000 Credits', imageUrl: null, rarityColor: '#a855f7', paintName: null, paintColor: null, badge: null },
          { name: 'Cristiano', subtitle: 'Very Rare Wheels', priceLabel: '300 Credits', imageUrl: null, rarityColor: '#38bdf8', paintName: 'Black', paintColor: '#111827', badge: null },
        ],
      },
    ],
    fields: {
      'shop.title': 'LOJA ROCKET LEAGUE',
      'shop.date': '28/12/2026',
      'shop.subtitle': '61 itens · 11 seções · Até 28/12 17:00',
      'shop.page': 'PÁG. 1/4',
      'shop.brand': '@LojaRLBot · Comunidade FNBR',
      'shop.attribution': 'Data from itemshop.gg',
    },
    images: {},
  };
}

export function sampleItemPayload() {
  return {
    fields: {
      'item.section': 'FEATURED SHOP',
      'item.rarity': 'IMPORT',
      'item.name': 'Fennec',
      'item.type': 'Import Body',
      'item.paint': 'Pintura: Titanium White',
      'item.price': '700 Credits',
      'item.availability': 'Disponível até 28/12 17:00',
      'item.attribution': 'Data from itemshop.gg',
    },
    images: { 'item.image': null },
  };
}
