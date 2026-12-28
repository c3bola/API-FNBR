import { HttpError } from '../../shared/http';

const API_BASE = 'https://itemshop.gg/api/v1';
const USER_AGENT = 'FNBR-LojaRLBot/1.0';
export const ROCKET_LEAGUE_SLUG = 'rocket-league';
const DEFAULT_ATTRIBUTION_URL = 'https://itemshop.gg/rocket-league';

export interface ItemShopMeta {
  generatedAt?: string;
  attribution?: { text?: string; url?: string };
  docs?: string;
  terms?: string;
}

export interface ItemShopEnvelope<T> {
  data: T;
  meta: ItemShopMeta;
}

export interface ItemShopGame {
  slug: string;
  name: string;
  url: string;
  shopUrl: string;
  currency?: { name?: string | null; icon?: string | null } | null;
  reset?: { hourUtc?: number | null; minuteUtc?: number | null; weekday?: number | null; timeZone?: string | null } | null;
  historyUrl?: string | null;
  historyFrom?: string | null;
  itemHistory?: boolean;
}

export interface ItemShopRotationEntry {
  fingerprint: string;
  changedAt: string | null;
}

export interface ItemShopItemPrice {
  amount: number | null;
  label: string | null;
  currency: string | null;
  currencyIcon?: string | null;
  regular?: number | null;
}

export interface ItemShopItem {
  id: string;
  itemKey: string;
  name: string;
  type: string | null;
  rarity: { name: string; color: string | null } | null;
  price: ItemShopItemPrice | null;
  images: { card: string | null; render: string | null } | null;
  badge: string | null;
  availability: { from: string | null; until: string | null; untilLabel: string | null } | null;
  bundle: unknown;
  contents: Array<{ name?: string | null; type?: string | null; paint?: { name?: string | null; color?: string | null } | null }> | null;
  soldOut: boolean | null;
  sourceUrl: string | null;
  paint: { name: string; color: string | null } | null;
}

export interface ItemShopSection {
  title: string;
  upcoming: boolean;
  endsAt: string | null;
  items: ItemShopItem[];
}

export interface ItemShopData {
  game: string;
  shopDate: string | null;
  updatedAt: string | null;
  expiresAt: string | null;
  stale: boolean;
  itemCount: number;
  images: string[];
  sections: ItemShopSection[];
  nextRotations?: unknown[];
  /** Só no histórico: falso quando a loja não mudou no dia pedido e vale a última anterior. */
  exact?: boolean;
}

/** Resposta de `/history/{jogo}/{data}`: a loja vem dentro de `shop`. */
interface ItemShopHistoryDay { date: string; shopDate: string; exact: boolean; shop: ItemShopData }

/** Uma passagem do item pela loja. `end` é nulo enquanto ele está à venda; `currency` só vem quando não é a moeda do jogo. */
export interface ItemShopStay {
  start: string;
  end: string | null;
  shop: string | null;
  price: number | null;
  currency: string | null;
  state: 'past' | 'now' | 'upcoming';
  days: number;
}

export interface ItemShopItemHistory { item: ItemShopItem; stays: ItemShopStay[] }

interface CacheEntry<T> {
  etag: string | null;
  expiresAt: number;
  value: ItemShopEnvelope<T>;
}

const SHOP_TTL_MS = 2 * 60_000;
const ROTATION_TTL_MS = 60_000;
const STATIC_TTL_MS = 10 * 60_000;
const MAX_CACHED = 200;

export function hasItemShopKey(): boolean {
  return Boolean(process.env.ITEMSHOP_API_KEY?.trim());
}

export function attributionUrlOf(meta?: ItemShopMeta | null): string {
  return meta?.attribution?.url?.trim() || DEFAULT_ATTRIBUTION_URL;
}

export function formatItemPrice(price: ItemShopItemPrice | null | undefined): string {
  if (!price) return 'Sem preço';
  if (price.amount === null || price.amount === undefined) {
    return price.label?.trim() || 'Incluso';
  }
  const currency = price.currency?.trim() || 'Credits';
  if (/^[A-Z]{3}$/.test(currency)) {
    try {
      return new Intl.NumberFormat('pt-BR', { style: 'currency', currency }).format(price.amount);
    } catch {
      return `${price.amount.toLocaleString('pt-BR')} ${currency}`;
    }
  }
  return `${price.amount.toLocaleString('pt-BR')} ${currency}`;
}

export function itemArtUrl(item: Pick<ItemShopItem, 'images'> | null | undefined): string | null {
  return item?.images?.render || item?.images?.card || null;
}

export function formatBrasiliaDate(iso: string | null | undefined, withTime = true): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}),
  }).format(date);
}

export function formatShopDateLabel(shopDate: string | null | undefined): string {
  if (!shopDate) return formatBrasiliaDate(new Date().toISOString(), false);
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(shopDate);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : shopDate;
}

/** Horário da troca em Brasília. O fuso vem da itemshop.gg: a do Rocket League segue Los Angeles, que tem horário de verão. */
export function resetTimeInBrasilia(reset: ItemShopGame['reset'], now = new Date()): string | null {
  if (reset?.hourUtc === null || reset?.hourUtc === undefined) return null;
  const wall = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), reset.hourUtc, reset.minuteUtc ?? 0);
  const zone = reset.timeZone || 'UTC';
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
  }).formatToParts(new Date(wall)).map(({ type, value }) => [type, Number(value)]));
  const offset = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute) - wall;
  return new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }).format(new Date(wall - offset));
}

export function normalizeSearchTerm(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

export class ItemShopClient {
  private readonly cache = new Map<string, CacheEntry<unknown>>();
  private rateLimitedUntil = 0;

  clearCache(): void {
    this.cache.clear();
  }

  cacheStats() {
    return {
      keyConfigured: hasItemShopKey(),
      cachedEndpoints: this.cache.size,
      rateLimitedUntil: this.rateLimitedUntil > Date.now() ? new Date(this.rateLimitedUntil).toISOString() : null,
    };
  }

  private async request<T>(path: string, options: { ttlMs: number; requiresKey?: boolean; fresh?: boolean }): Promise<ItemShopEnvelope<T>> {
    const key = process.env.ITEMSHOP_API_KEY?.trim() || '';
    if (options.requiresKey && !key) {
      throw new HttpError(
        503,
        'O histórico e o rastreio de itens exigem a variável ITEMSHOP_API_KEY configurada no servidor (itemshop.gg/account#api).',
      );
    }

    const now = Date.now();
    const cached = this.cache.get(path) as CacheEntry<T> | undefined;
    if (cached && !options.fresh && cached.expiresAt > now) {
      return cached.value;
    }

    if (this.rateLimitedUntil > now) {
      if (cached) return cached.value;
      const waitSec = Math.max(1, Math.ceil((this.rateLimitedUntil - now) / 1000));
      throw new HttpError(429, `Limite temporário da itemshop.gg atingido. Tente novamente em ${waitSec}s.`);
    }

    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': USER_AGENT,
    };
    if (key) headers.Authorization = `Bearer ${key}`;
    if (cached?.etag) headers['If-None-Match'] = cached.etag;

    let response: Response;
    try {
      response = await fetch(`${API_BASE}${path}`, { headers, signal: AbortSignal.timeout(15_000) });
    } catch {
      if (cached) return cached.value;
      throw new HttpError(503, 'Não foi possível consultar a itemshop.gg agora. Tente novamente em instantes.');
    }

    if (response.status === 304 && cached) {
      cached.expiresAt = Date.now() + options.ttlMs;
      return cached.value;
    }

    if (response.status === 429) {
      const retryAfter = Number.parseInt(response.headers.get('retry-after') ?? '30', 10);
      const waitSec = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 30;
      this.rateLimitedUntil = Date.now() + waitSec * 1000;
      if (cached) return cached.value;
      throw new HttpError(429, `A itemshop.gg pediu para aguardar ${waitSec}s antes de nova consulta.`);
    }

    const body = await response.json().catch(() => null) as (ItemShopEnvelope<T> & { error?: { code?: string; message?: string } }) | null;
    if (!response.ok) {
      const code = body?.error?.code;
      if (response.status === 401) {
        throw new HttpError(503, code === 'invalid_key'
          ? 'A chave ITEMSHOP_API_KEY configurada no servidor foi recusada pela itemshop.gg.'
          : 'Este recurso exige ITEMSHOP_API_KEY configurada no servidor.');
      }
      if (response.status === 404) {
        if (code === 'not_recorded') throw new HttpError(404, 'Não há registro de loja para essa data na itemshop.gg.');
        if (code === 'unknown_item') throw new HttpError(404, 'Esse item não foi encontrado no histórico da itemshop.gg.');
        if (code === 'no_items') throw new HttpError(404, 'Ainda não há histórico registrado para este jogo.');
        throw new HttpError(404, 'Dados não encontrados na itemshop.gg.');
      }
      if (response.status === 503 || response.status === 524) {
        if (cached) return cached.value;
        throw new HttpError(503, 'A itemshop.gg está temporariamente indisponível. Tente novamente em instantes.');
      }
      if (cached) return cached.value;
      throw new HttpError(502, body?.error?.message || `Erro ao consultar a itemshop.gg (HTTP ${response.status}).`);
    }

    if (!body || !('data' in body)) {
      throw new HttpError(502, 'Resposta inesperada da itemshop.gg.');
    }

    const etag = response.headers.get('etag');
    // As datas e os itens consultados não acabam: os mais antigos dão lugar aos novos.
    if (this.cache.size >= MAX_CACHED) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(path, { etag, expiresAt: Date.now() + options.ttlMs, value: body });
    return body;
  }

  async games(): Promise<ItemShopEnvelope<ItemShopGame[]>> {
    return this.request<ItemShopGame[]>('/games', { ttlMs: STATIC_TTL_MS });
  }

  async rocketLeagueGame(): Promise<{ game: ItemShopGame | null; meta: ItemShopMeta }> {
    const res = await this.games();
    const list = Array.isArray(res.data) ? res.data : [];
    return { game: list.find((item) => item.slug === ROCKET_LEAGUE_SLUG) ?? null, meta: res.meta };
  }

  /** `fresh` confere com a itemshop.gg antes dos dois minutos do cache (pelo ETag): só para quando a rotação mudou. */
  async shop(fresh = false): Promise<ItemShopEnvelope<ItemShopData>> {
    return this.request<ItemShopData>(`/shop/${ROCKET_LEAGUE_SLUG}`, { ttlMs: SHOP_TTL_MS, fresh });
  }

  async rotation(): Promise<{ entry: ItemShopRotationEntry | null; meta: ItemShopMeta }> {
    const res = await this.request<Record<string, ItemShopRotationEntry>>('/rotations', { ttlMs: ROTATION_TTL_MS });
    return { entry: res.data?.[ROCKET_LEAGUE_SLUG] ?? null, meta: res.meta };
  }

  /** Dias em que a loja mudou, do mais novo ao mais antigo. */
  async historyDays(): Promise<ItemShopEnvelope<string[]>> {
    return this.request<string[]>(`/history/${ROCKET_LEAGUE_SLUG}`, { ttlMs: STATIC_TTL_MS, requiresKey: true });
  }

  async historyDay(dateYmd: string): Promise<ItemShopEnvelope<ItemShopData>> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateYmd) || Number.isNaN(Date.parse(dateYmd))) {
      throw new HttpError(400, 'Informe uma data válida (ex.: 2026-12-25 ou 25/12/2026).');
    }
    const { data, meta } = await this.request<ItemShopHistoryDay>(`/history/${ROCKET_LEAGUE_SLUG}/${dateYmd}`, { ttlMs: STATIC_TTL_MS, requiresKey: true });
    return { data: { ...data.shop, shopDate: data.shopDate, exact: data.exact }, meta };
  }

  /** O histórico não separa as cores: a chave de um item pintado (`rl:4284:12`) só existe sem a cor (`rl:4284`). */
  async itemHistory(itemKey: string): Promise<ItemShopEnvelope<ItemShopItemHistory>> {
    const key = itemKey.trim().replace(/^(rl:\d+):\d+$/, '$1');
    if (!key) throw new HttpError(400, 'Informe o identificador (itemKey) do item.');
    return this.request<ItemShopItemHistory>(`/items/${ROCKET_LEAGUE_SLUG}/${encodeURIComponent(key)}`, { ttlMs: STATIC_TTL_MS, requiresKey: true });
  }
}

export const itemShopClient = new ItemShopClient();

/** Tipo do item para mostrar. A itemshop.gg manda "0 items" nos pacotes de que não conhece o conteúdo. */
export function itemTypeLabel(item: ItemShopItem): string | null {
  return /^0 items?$/i.test(item.type ?? '') ? 'Pacote' : item.type ?? null;
}
