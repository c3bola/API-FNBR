import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../../shared/http';
import { rarityArt, rarityKey } from '../cosmetics/rarity-art';
import { mosaicTheme } from '../render/mosaic-theme';
import { drawImage } from '../render/render-queue';
import { PageSection, paginateShop } from '../render/shop-pages';
import { CatalogItem, rarityName, ShopRecord } from './lojafortnite.catalog';
import { Prediction } from './prediction.service';
import { brDate, dateOf, dayOf, momentLabel, Offer, OfferType, priceLabel, sectionsOf, turnOf } from './shop.offers';

export const SHOP_TEMPLATE = 'lojafn_loja';
export const ITEM_TEMPLATE = 'lojafn_item';
export const PREDICTION_TEMPLATE = 'lojafn_previsao';
const COLUMNS = 6;
const LINES_PER_PAGE = 5;
const SHOP_THEME = { maxColumns: COLUMNS, itemGap: 12, rowGap: 12, categoryGap: 20 };
const PREDICTION_THEME = { maxColumns: 5, itemGap: 16, rowGap: 16, categoryGap: 20 };
const BRAND = '@LojaFortniteBot   •   Comunidade FNBR';
/** Uma página com 30 artes ainda não baixadas demora mais que uma prévia comum. */
const DRAW_WAIT_MS = 60_000;
const SOURCE = 'Fonte: Fortnite-API.com';

export interface OfferCard {
  name: string; subtitle: string | null; priceLabel: string; priceText: string; hasCoin: boolean; oldPrice: string | null; imageUrl: string | null;
  rarityColor: string | null; paintName: null; paintColor: null; badge: string | null; colors: string[];
  /** Palpite da previsão que se confirmou. */
  isHit?: boolean;
}
export type VisibleShop = Pick<{ shopDate: string; offers: Offer[] }, 'shopDate' | 'offers'>;

const amount = (value: number, one: string, many: string) => `${value} ${value === 1 ? one : many}`;

function cardOf(offer: Offer, shopDate: string): OfferCard {
  const isNew = dayOf(offer.inAt) === dayOf(shopDate);
  const isLast = Boolean(offer.outAt) && new Date(offer.outAt!).getTime() <= turnOf(shopDate).getTime();
  const text = priceLabel(offer.price);
  return {
    name: offer.name, subtitle: offer.typeName, priceLabel: `${text} V-Bucks`, priceText: text, hasCoin: true, oldPrice: offer.regularPrice ? priceLabel(offer.regularPrice) : null,
    imageUrl: offer.imageUrl, rarityColor: offer.colors[0] ?? null, paintName: null, paintColor: null, badge: isNew ? 'Novo' : isLast ? 'Último dia' : null, colors: offer.colors,
  };
}

export const visibleOffers = (offers: Offer[], hiddenTypes: OfferType[]): Offer[] => offers.filter(({ type }) => !hiddenTypes.includes(type));

function pagesOf({ offers, shopDate }: VisibleShop) {
  const sections = sectionsOf(offers).map(({ title, offers: list }): PageSection<OfferCard> => {
    const ends = new Set(list.map(({ outAt }) => outAt));
    const [end] = ends;
    // O prazo só vai no título quando vale para a seção inteira.
    return { title, subtitle: ends.size === 1 && end ? `Até ${momentLabel(end)}` : null, upcoming: false, items: list.map((offer) => cardOf(offer, shopDate)) };
  });
  return paginateShop(sections, { columns: COLUMNS, linesPerPage: LINES_PER_PAGE });
}
export const pageCount = (shop: VisibleShop): number => pagesOf(shop).length;

const twoDigits = (value: number) => String(value).padStart(2, '0');

export function shopPayload(shop: VisibleShop, pageIndex = 0, title = 'LOJA DO DIA') {
  const pages = pagesOf(shop);
  const index = Math.max(0, Math.min(pageIndex, pages.length - 1));
  return {
    page: index + 1, pages: Math.max(1, pages.length),
    payload: {
      layout: 'shop' as const, style: 'fortnite' as const, title, theme: mosaicTheme(SHOP_THEME), backgroundUrl: null, bands: [], shopSections: pages[index]?.sections ?? [],
      fields: {
        'shop.title': title, 'shop.date': brDate(shop.shopDate), 'shop.until': `Vale até ${momentLabel(turnOf(shop.shopDate))}`,
        'shop.summary': [amount(shop.offers.length, 'oferta', 'ofertas'), amount(sectionsOf(shop.offers).length, 'seção', 'seções')].join('   •   '),
        'shop.pageNumber': twoDigits(index + 1), 'shop.pageTotal': `/ ${twoDigits(Math.max(1, pages.length))}`, 'shop.brand': BRAND, 'shop.source': SOURCE,
      },
      images: { 'art.vbuck': '/uploads/lojafortnite/vbuck.png' },
    },
  };
}

export const daysLabel = (days: number): string => amount(days, 'dia', 'dias');

/** Situação do item em relação à loja de hoje. */
export interface ItemStatus { offer: Offer | null; price: number | null; record: ShopRecord; shopDate: string }

export function itemFacts({ offer, record, shopDate }: ItemStatus) {
  const today = dayOf(shopDate);
  const last = record.stays.at(-1);
  return {
    isInShop: Boolean(offer), daysAway: last && !offer ? Math.max(1, today - last[1]) : null, times: record.stays.length,
    first: record.stays[0] ? brDate(dateOf(record.stays[0][0])) : null, last: last ? brDate(dateOf(last[1])) : null,
  };
}

export function itemPayload(item: CatalogItem, status: ItemStatus) {
  const { offer, price } = status;
  const facts = itemFacts(status);
  return {
    fields: {
      'item.name': item.name, 'item.type': item.typeName, 'item.rarity': rarityName(item), 'item.set': item.setName ? `Conjunto ${item.setName}` : '',
      // Os campos vazios tiram a camada do desenho.
      'item.price': price === null ? '' : priceLabel(price),
      'item.status': offer ? 'NA LOJA AGORA' : facts.last ? 'FORA DA LOJA' : 'NUNCA VEIO À LOJA',
      'item.away': offer ? (offer.outAt ? `Até ${momentLabel(offer.outAt)}` : 'Disponível hoje') : facts.daysAway === null ? 'Sem aparições registradas' : `Fora há ${daysLabel(facts.daysAway)}`,
      'item.times': String(facts.times), 'item.first': facts.first ?? '—', 'item.last': offer ? 'Hoje' : facts.last ?? '—',
      'item.inShop': offer ? 'sim' : '', 'item.outOfShop': offer ? '' : 'sim', 'item.brand': BRAND, 'item.source': SOURCE,
    },
    images: {
      'item.image': item.imageUrl, 'item.background': rarityArt(rarityKey(item.seriesCode, item.rarityCode)).background,
      'art.vbuck': price === null ? null : '/uploads/lojafortnite/vbuck.png',
    },
  };
}

const PALETTE = ['#2f6bff', '#1b2f9e'];
const HIT = ['#1fc16b', '#0b5a35'];

/** Palpites da próxima loja. Depois da virada, os que voltaram aparecem marcados. */
export function predictionPayload(prediction: Prediction, title = 'PREVISÃO DA LOJA') {
  const items = prediction.items.map((item): OfferCard => {
    const isHit = item.returnedOn === prediction.shopDate;
    return {
      name: item.name, subtitle: null, priceLabel: '', priceText: `Fora há ${daysLabel(item.daysAway)}`, hasCoin: false, oldPrice: null, imageUrl: item.imageUrl,
      rarityColor: null, paintName: null, paintColor: null, badge: isHit ? 'Acertou' : item.returnedOn ? `Voltou ${brDate(item.returnedOn).slice(0, 5)}` : null,
      colors: item.returnedOn ? HIT : PALETTE, isHit: Boolean(item.returnedOn),
    };
  });
  const [slice] = paginateShop([{ title: '', subtitle: null, upcoming: false, items }], { columns: 5, linesPerPage: 10 });
  return {
    layout: 'shop' as const, style: 'fortnite' as const, title, theme: mosaicTheme(PREDICTION_THEME), backgroundUrl: null, bands: [], shopSections: slice?.sections ?? [],
    fields: {
      'shop.title': title, 'shop.date': `Loja de ${brDate(prediction.shopDate)}`, 'shop.brand': BRAND, 'shop.source': SOURCE,
      'shop.summary': prediction.hitsNight === null ? 'Palpites feitos com o histórico da loja. Não é informação oficial.'
        : `${amount(prediction.hitsNight, 'acerto', 'acertos')} na noite   •   ${amount(prediction.items.length, 'palpite', 'palpites')}`,
    },
    images: {},
  };
}

/** Desenha um modelo publicado e espera a imagem. É o caminho das publicações, que seguem todas de uma vez. */
export async function drawTemplate(botId: string, code: string, payload: object): Promise<{ image: Buffer; width: number; height: number }> {
  const { rows: [template] } = await pool.query<{ width: number; height: number; canvas: object }>(
    `SELECT v.width, v.height, v.canvas_json AS canvas FROM bot_engine.tb_render_template t JOIN bot_engine.tb_render_template_version v ON v.id_version = t.fk_id_published_version
     WHERE t.fk_id_bot = $1 AND t.code = $2`, [botId, code]);
  if (!template) throw new HttpError(409, 'O modelo da imagem não foi encontrado no Fabric.');
  const { width, height, canvas } = template;
  // Em PNG, todas as páginas pesariam demais para uma publicação.
  const { image } = await drawImage({ kind: 'mosaic', width, height, canvas: JSON.stringify(canvas), payload, output: 'jpeg', waitMs: DRAW_WAIT_MS });
  return { image, width, height };
}
