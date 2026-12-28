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
  ItemShopSection,
} from './itemshop.client';
import { colorArt, paintLabel, rarityLabel, sectionLabel, typeLabel } from './lojarl.texts';

export const LOJARL_SHOP_TEMPLATE = 'lojarl_shop';
export const LOJARL_ITEM_TEMPLATE = 'lojarl_item';
const COLUMNS = 4;
/** Fileiras de cards por imagem. Uma loja maior que `MAX_SHOP_PAGES` imagens, o limite de um álbum do Telegram, põe mais por página. */
const LINES_PER_PAGE = 3;
export const MAX_SHOP_PAGES = 10;
/** Artes fixas do cabeçalho, em `public/lojarl/`. */
const HEADER_ART = {
  'art.arena': '/uploads/lojarl/arena.webp', 'art.boost': '/uploads/lojarl/impulso.webp', 'art.car': '/uploads/lojarl/carro.webp', 'art.logo': '/uploads/lojarl/logo.webp',
};
const SHOP_THEME = { maxColumns: COLUMNS, itemGap: 16, rowGap: 24, categoryGap: 24 };

export interface ShopCardItemPayload {
  name: string;
  subtitle: string | null;
  priceLabel: string;
  /** Preço sem o nome da moeda, que sai como ícone. */
  priceText: string;
  hasCoin: boolean;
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
  /** Quantos cards vão em cada fileira. */
  lines: number[];
  /** Seções pequenas com o mesmo número dividem uma fileira. */
  row: number;
}

export interface ShopPageSlice {
  page: number;
  totalPages: number;
  sections: ShopSectionBandPayload[];
  itemCount: number;
}

/** "Até 29/12/2026 às 17h", no horário de Brasília. */
function untilLabel(iso: string | null | undefined): string | null {
  if (!iso || Number.isNaN(Date.parse(iso))) return null;
  const [date, time] = formatBrasiliaDate(iso).split(', ');
  return `Até ${date} às ${time.replace(':00', 'h').replace(':', 'h')}`;
}

function priceOf(item: ItemShopItem): { text: string; hasCoin: boolean } {
  if (item.soldOut) return { text: 'ESGOTADO', hasCoin: false };
  const label = formatItemPrice(item.price);
  const text = label.replace(/\s*credits?\b/i, '').replace(/\s+each$/i, ' cada').trim();
  return /credits?\b/i.test(label) && text ? { text, hasCoin: true } : { text: label, hasCoin: false };
}

function toCardItem(item: ItemShopItem): ShopCardItemPayload {
  const price = priceOf(item);
  return {
    name: item.name,
    subtitle: item.contents?.length ? `Pacote com ${item.contents.length} ${item.contents.length === 1 ? 'item' : 'itens'}` : typeLabel(item),
    priceLabel: item.soldOut ? 'ESGOTADO' : formatItemPrice(item.price),
    priceText: price.text,
    hasCoin: price.hasCoin,
    imageUrl: itemArtUrl(item),
    rarityColor: item.rarity?.color ?? null,
    paintName: item.paint ? paintLabel(item.paint.name) : null,
    paintColor: item.paint?.color ?? null,
    badge: item.badge === 'New' ? 'Novo' : item.badge ?? null,
  };
}

/** Divide os cards em fileiras de tamanho parecido, sem deixar um sozinho no fim. As menores, de cards maiores, vêm primeiro. */
export function splitLines(total: number, columns = COLUMNS): number[] {
  const lines = Math.ceil(total / columns);
  const base = Math.floor(total / lines);
  return Array.from({ length: lines }, (_, index) => base + (index >= lines - (total % lines) ? 1 : 0));
}

/** Uma ou mais seções que dividem a mesma fileira, ou uma fileira de uma seção maior. */
type ShopLine = { section: ItemShopSection; items: ItemShopItem[] }[];

function linesOf(sections: ItemShopSection[]): ShopLine[] {
  const lines: ShopLine[] = [];
  let canShare = false;
  for (const section of sections) {
    const { items } = section;
    const last = lines.at(-1);
    if (canShare && last && last.reduce((sum, group) => sum + group.items.length, 0) + items.length <= COLUMNS) {
      last.push({ section, items });
      continue;
    }
    let start = 0;
    for (const count of splitLines(items.length)) lines.push([{ section, items: items.slice(start, start += count) }]);
    canShare = items.length < COLUMNS;
  }
  return lines;
}

/** Divide a loja em páginas com um número parecido de fileiras. Uma seção que continua na página seguinte repete o nome. */
export function paginateShopSections(sections: ItemShopSection[], linesPerPage = LINES_PER_PAGE): ShopPageSlice[] {
  const lines = linesOf(sections.filter((section) => section.items.length > 0));
  if (!lines.length) return [];
  const totalPages = Math.min(MAX_SHOP_PAGES, Math.ceil(lines.length / linesPerPage));
  let start = 0;
  return Array.from({ length: totalPages }, (_, index) => {
    const count = Math.floor(lines.length / totalPages) + (index < lines.length % totalPages ? 1 : 0);
    const bands: ShopSectionBandPayload[] = [];
    let previous: ItemShopSection | null = null;
    for (const [row, line] of lines.slice(start, start += count).entries()) {
      for (const { section, items } of line) {
        const cards = items.map(toCardItem);
        const band = bands.at(-1);
        if (band && previous === section) { band.items.push(...cards); band.lines.push(cards.length); }
        else bands.push({ title: sectionLabel(section.title), subtitle: untilLabel(section.endsAt), upcoming: section.upcoming, items: cards, lines: [cards.length], row });
        previous = section;
      }
    }
    return { page: index + 1, totalPages, sections: bands, itemCount: bands.reduce((sum, band) => sum + band.items.length, 0) };
  });
}

const twoDigits = (value: number) => String(value).padStart(2, '0');
const amount = (value: number, one: string, many: string) => `${value} ${value === 1 ? one : many}`;
const summaryOf = (shop: ItemShopData) =>
  [formatShopDateLabel(shop.shopDate), amount(shop.itemCount, 'item', 'itens'), amount(shop.sections.length, 'seção', 'seções')].join('   •   ');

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
      theme: mosaicTheme(SHOP_THEME),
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
        'shop.source': 'Fonte: itemshop.gg',
        'shop.summary': summaryOf(shop),
        'shop.pageNumber': twoDigits(clamped + 1),
        'shop.pageTotal': `/ ${twoDigits(Math.max(1, slices.length))}`,
      },
      images: HEADER_ART,
    },
  };
}

export function buildItemCardPayload(item: ItemShopItem, sectionTitle: string, meta?: ItemShopMeta) {
  const available = item.availability?.untilLabel
    ?? (item.availability?.until ? `Disponível até ${formatBrasiliaDate(item.availability.until)}` : 'Disponível na loja atual');
  const price = priceOf({ ...item, soldOut: false });
  return {
    fields: {
      'item.section': sectionLabel(sectionTitle).toUpperCase(),
      'item.rarity': (item.rarity ? rarityLabel(item.rarity.name) : 'Item').toUpperCase(),
      'item.name': item.name,
      'item.type': item.contents?.length ? `Pacote com ${item.contents.length} ${item.contents.length === 1 ? 'item' : 'itens'}` : typeLabel(item) ?? 'Rocket League',
      'item.paint': item.paint ? `Pintura: ${paintLabel(item.paint.name)}` : 'Sem pintura especial',
      // Os campos vazios tiram a camada do desenho.
      'item.paintName': item.paint ? paintLabel(item.paint.name) : '',
      'item.price': price.hasCoin ? price.text : '',
      'item.coin': price.hasCoin ? 'sim' : '',
      // O que não é um valor em créditos vai para o outro lado do card.
      'item.priceNote': item.soldOut ? 'ESGOTADO' : price.hasCoin ? '' : price.text,
      'item.availability': available,
      'item.until': item.availability?.untilLabel ?? untilLabel(item.availability?.until) ?? 'Na loja de hoje',
      'item.attribution': meta?.attribution?.text?.trim() || 'Data from itemshop.gg',
      'item.source': 'Fonte: itemshop.gg',
    },
    images: {
      ...HEADER_ART,
      'item.image': itemArtUrl(item) ?? '/uploads/lojarl/sem-arte.webp',
      'item.paintDot': item.paint ? colorArt(item.paint.name, '-ponto') : null,
      'item.glow': colorArt(item.paint?.name) ?? colorArt(item.rarity?.name) ?? '/uploads/lojarl/cores/padrao.webp',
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
    // Em PNG, todas as páginas pesariam demais para uma publicação.
    output: 'jpeg',
  });
  return { image, page: built.page, totalPages: built.pages, width: template.width, height: template.height };
}

const sampleItem = (name: string, type: string, credits: number, rarity: [string, string], paint: [string, string] | null = null): ItemShopItem => ({
  id: name, itemKey: name, name, type, rarity: { name: rarity[0], color: rarity[1] }, price: { amount: credits, label: null, currency: 'Credits' }, images: null, badge: null,
  availability: null, bundle: null, contents: [], soldOut: false, sourceUrl: null, paint: paint && { name: paint[0], color: paint[1] },
});

/** Amostra usada na prévia do Fabric quando a loja real não puder ser consultada. */
export function sampleShopPayload() {
  const items = [
    sampleItem('Marred Shard', 'Limited Animated Decal', 2500, ['Limited', '#f08d3a'], ['Titanium White', '#e7e7e7']),
    sampleItem('Dueling Dragons', 'Black Market Goal Explosion', 2000, ['Black Market', '#d63cff']),
    sampleItem('Fennec', 'Import Body', 700, ['Import', '#e0413e'], ['Crimson', '#cb0000']),
    ...['Cristiano', 'Interstellar', 'Dissolver', 'Zomba'].map((name) => sampleItem(name, 'Wheels', 300, ['Very Rare', '#9b5cf0'], ['Sky Blue', '#27bce7'])),
  ];
  return buildShopMosaicPayload({
    game: 'rocket-league', shopDate: '2026-12-28', updatedAt: null, expiresAt: null, stale: false, itemCount: items.length, images: [],
    sections: [{ title: 'Featured Shop', upcoming: false, endsAt: '2026-12-29T20:00:00.000Z', items }],
  }, undefined).payload;
}

export const sampleItemPayload = () => buildItemCardPayload(sampleItem('Fennec', 'Import Body', 700, ['Import', '#e0413e'], ['Titanium White', '#e7e7e7']), 'Featured Shop');
