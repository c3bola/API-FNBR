import { createHash } from 'crypto';

/** Oferta como vem da Fortnite-API, só com o que usamos. */
export interface RawItem {
  id: string; name?: string; title?: string; artist?: string; type?: { value?: string; displayValue?: string }; albumArt?: string;
  images?: Record<string, unknown>; series?: { value?: string }; rarity?: { displayValue?: string };
}
export interface RawEntry {
  regularPrice?: number; finalPrice?: number; inDate?: string; outDate?: string | null; sortPriority?: number;
  bundle?: { name?: string; image?: string } | null; layout?: { name?: string; category?: string; rank?: number } | null;
  colors?: Record<string, string | undefined>; newDisplayAsset?: { renderImages?: { productTag?: string; image?: string }[] } | null;
  brItems?: RawItem[]; tracks?: RawItem[]; instruments?: RawItem[]; cars?: RawItem[]; legoKits?: RawItem[]; beans?: RawItem[];
}

export interface Offer {
  /** Identifica a oferta pelo conteúdo e pelo preço: o código da origem muda sem a oferta mudar. */
  key: string;
  name: string;
  type: OfferType;
  /** Tipo por extenso, como no jogo. */
  typeName: string;
  price: number;
  /** Preço antes do desconto; nulo sem desconto. */
  regularPrice: number | null;
  section: string;
  inAt: string;
  outAt: string | null;
  imageUrl: string | null;
  colors: string[];
  /** Ids do jogo, em minúsculas. O primeiro dá nome à oferta. */
  gameIds: string[];
  /** Troca do dia em que ela entrou: 1 é a virada da loja. */
  revision: number;
}

export type OfferType = 'bundle' | 'outfit' | 'emote' | 'pickaxe' | 'backpack' | 'glider' | 'wrap' | 'shoe' | 'sidekick' | 'track' | 'instrument' | 'car' | 'lego' | 'other';
export const OFFER_TYPES: Record<OfferType, string> = {
  bundle: 'Pacotes', outfit: 'Trajes', emote: 'Gestos', pickaxe: 'Picaretas', backpack: 'Acessórios para as costas', glider: 'Asas-deltas', wrap: 'Envelopamentos', shoe: 'Sapatos',
  sidekick: 'Mascotes', track: 'Músicas', instrument: 'Instrumentos', car: 'Carros', lego: 'Kits LEGO', other: 'Outros',
};
const FALLBACK_SECTION = 'Mais itens';

const isUrl = (value: unknown): value is string => typeof value === 'string' && value.startsWith('https://');
const color = (value: string | undefined) => /^[0-9a-f]{6}/i.test(value ?? '') ? `#${value!.slice(0, 6).toLowerCase()}` : null;

function itemsOf(entry: RawEntry): { item: RawItem; type: OfferType; typeName: string }[] {
  const as = (list: RawItem[] | undefined, type: OfferType, name: string) => (list ?? []).map((item) => ({ item, type, typeName: item.type?.displayValue?.trim() || name }));
  const br = (entry.brItems ?? []).map((item) => {
    const code = item.type?.value ?? '';
    return { item, type: (code !== 'bundle' && code in OFFER_TYPES ? code : 'other') as OfferType, typeName: item.type?.displayValue?.trim() || 'Item' };
  });
  // A skin dá nome à oferta, mesmo quando o acessório dela vem antes.
  br.sort((a, b) => Number(b.type === 'outfit') - Number(a.type === 'outfit'));
  return [...br, ...as(entry.tracks, 'track', 'Música'), ...as(entry.instruments, 'instrument', 'Instrumento'), ...as(entry.cars, 'car', 'Carro'),
    ...as(entry.legoKits, 'lego', 'Kit LEGO'), ...as(entry.beans, 'other', 'Fall Guys')];
}

function imageOf(entry: RawEntry, main: RawItem): string | null {
  const renders = entry.newDisplayAsset?.renderImages ?? [];
  const { featured, icon, large, small, smallIcon } = main.images ?? {};
  return [renders.find(({ productTag }) => productTag === 'Product.BR')?.image, renders[0]?.image, entry.bundle?.image, featured, large, icon, main.albumArt, small, smallIcon].find(isUrl) ?? null;
}

/** Ofertas na ordem do jogo. As seções de maior `rank` aparecem primeiro, e a mesma seção nunca se repete. */
export function normalizeOffers(entries: RawEntry[]): Offer[] {
  const layouts = new Map<string, Set<string>>();
  for (const { layout } of entries) if (layout?.category && layout.name) layouts.set(layout.category, (layouts.get(layout.category) ?? new Set()).add(layout.name));
  // Uma categoria com várias seções pequenas (os carros, cada um na sua) vira uma seção só.
  const sectionOf = ({ layout }: RawEntry) => (layout?.category && layouts.get(layout.category)!.size > 1 ? layout.category : layout?.name)?.trim() || FALLBACK_SECTION;
  const rank = new Map<string, number>();
  for (const entry of entries) rank.set(sectionOf(entry), Math.max(rank.get(sectionOf(entry)) ?? -1, entry.layout?.rank ?? -1));

  const seen = new Set<string>();
  return [...entries]
    .sort((a, b) => rank.get(sectionOf(b))! - rank.get(sectionOf(a))! || sectionOf(a).localeCompare(sectionOf(b)) || (b.sortPriority ?? 0) - (a.sortPriority ?? 0))
    .flatMap((entry): Offer[] => {
      const items = itemsOf(entry);
      const [main] = items;
      if (!main || !entry.inDate) return [];
      const price = Math.max(0, entry.finalPrice ?? 0);
      const gameIds = items.map(({ item }) => item.id.toLowerCase());
      const key = createHash('sha256').update(`${[...gameIds].sort().join()}|${price}|${entry.bundle?.name ?? ''}`).digest('hex').slice(0, 20);
      if (seen.has(key)) return [];
      seen.add(key);
      const isBundle = Boolean(entry.bundle?.name);
      return [{
        key, gameIds, price, name: (entry.bundle?.name ?? main.item.name ?? main.item.title ?? 'Item').trim(), type: isBundle ? 'bundle' : main.type,
        typeName: isBundle ? 'Pacote' : main.type === 'track' && main.item.artist ? main.item.artist.trim() : main.typeName,
        regularPrice: (entry.regularPrice ?? 0) > price ? entry.regularPrice! : null, section: sectionOf(entry), inAt: entry.inDate, outAt: entry.outDate ?? null,
        imageUrl: imageOf(entry, main.item), colors: ['color1', 'color2', 'color3'].map((name) => color(entry.colors?.[name])).filter((value) => value !== null), revision: 1,
      }];
    });
}

export const fingerprintOf = (offers: Offer[]): string => createHash('sha256').update(offers.map(({ key }) => key).sort().join()).digest('hex');

export interface OfferSection { title: string; offers: Offer[] }
/** As ofertas já vêm ordenadas por seção. */
export function sectionsOf(offers: Offer[]): OfferSection[] {
  const sections = new Map<string, Offer[]>();
  for (const offer of offers) sections.set(offer.section, [...(sections.get(offer.section) ?? []), offer]);
  return [...sections].map(([title, list]) => ({ title, offers: list }));
}

// Datas -------------------------------------------------------------------------------------------------------------
export const DAY_MS = 86_400_000;
/** Dias desde 1970, em UTC: a loja vira à meia-noite UTC, 21h de Brasília. */
export const dayOf = (date: string | Date | number): number => Math.floor(new Date(date).getTime() / DAY_MS);
export const dateOf = (day: number): string => new Date(day * DAY_MS).toISOString().slice(0, 10);
export const brDate = (date: string): string => date.split('-').reverse().join('/');

const BRASILIA = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
/** "30/12 às 21h", no horário de Brasília. A origem termina em 23:59:59.999. */
export function momentLabel(iso: string | Date | number): string {
  const parts = Object.fromEntries(BRASILIA.formatToParts(Math.ceil(new Date(iso).getTime() / 60_000) * 60_000).map(({ type, value }) => [type, value]));
  return `${parts.day}/${parts.month} às ${parts.hour}h${parts.minute === '00' ? '' : parts.minute}`;
}
/** Fim da loja do dia: a próxima virada. */
export const turnOf = (shopDate: string): Date => new Date((dayOf(shopDate) + 1) * DAY_MS);
export const priceLabel = (value: number): string => value.toLocaleString('pt-BR');
