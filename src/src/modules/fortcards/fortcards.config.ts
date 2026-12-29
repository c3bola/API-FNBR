import { pool } from '../../infra/database/postgres.config';
import { Queryable } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';

/** Bot original. As cópias usam os mesmos cards, álbuns e ajustes. */
export const FORTCARDS_BOT = 'fortcards';
export const FORTCARDS_CATEGORY = 'Coleção de Cards';
/** Destino da vitrine de trocas, configurado com os demais canais do bot. */
export const TRADE_CHANNEL = 'trocas';

export type Coin = 'coupon' | 'star' | 'vbuck';

/** Como a skin foi lançada no jogo. O /card e o /estrela sorteiam as origens escolhidas para cada moeda, e o /clube, as do Clube. */
export const SOURCES = {
  itemshop: 'Loja de Itens', battlepass: 'Passe de Batalha', smallpass: 'Minipasse', crew: 'Clube do Fortnite', startpack: 'Pacote inicial', cash: 'Pacote pago',
  savetheworld: 'Salve o Mundo', playstation: 'PlayStation', xbox: 'Xbox', switch: 'Nintendo Switch', mobile: 'Celular', twitch: 'Twitch', nvidia: 'NVIDIA', intel: 'Intel',
} as const;
export type Source = keyof typeof SOURCES;
/** Com o artigo, para as frases. O site repete em `core/config/labels.ts`. */
const FROM: Record<Source, string> = {
  itemshop: 'da Loja de Itens', battlepass: 'do Passe de Batalha', smallpass: 'do Minipasse', crew: 'do Clube do Fortnite', startpack: 'dos pacotes iniciais', cash: 'dos pacotes pagos',
  savetheworld: 'do Salve o Mundo', playstation: 'do PlayStation', xbox: 'do Xbox', switch: 'do Nintendo Switch', mobile: 'do celular', twitch: 'da Twitch', nvidia: 'da NVIDIA', intel: 'da Intel',
};
/** `da Loja de Itens e do Passe de Batalha` */
export const originOf = (sources: Source[]): string => new Intl.ListFormat('pt-BR').format(sources.map((source) => FROM[source]));

/** `label` é o nome no singular. `sources`: de onde vêm os cards do pacotinho que a moeda abre. */
export interface CoinStyle { label: string; plural: string; icon: string; description: string; imageUrl: string | null; sources: Source[] }
export const COIN_DEFAULTS: Record<Coin, CoinStyle> = {
  coupon: { label: 'Cupom de skin', plural: 'Cupons de skin', icon: '🎟', description: '', imageUrl: null, sources: ['itemshop'] },
  star: { label: 'Estrela de batalha', plural: 'Estrelas de batalha', icon: '⭐️', description: '', imageUrl: null, sources: ['battlepass'] },
  vbuck: { label: 'V-Bucks', plural: 'V-Bucks', icon: '💰', description: '', imageUrl: null, sources: [] },
};
/** Os valores de agora, com o que o painel mudou (`fortcards.coins.ts`). */
export const COINS: Record<Coin, CoinStyle & { column: 'coupons' | 'stars' | 'vbucks' }> = {
  coupon: { ...COIN_DEFAULTS.coupon, column: 'coupons' }, star: { ...COIN_DEFAULTS.star, column: 'stars' }, vbuck: { ...COIN_DEFAULTS.vbuck, column: 'vbucks' } };
/** `2 Cupons de skin`: o nome certo para a quantidade, sem ela. */
export const coinName = (coin: Coin, amount: number): string => Math.abs(amount) === 1 ? COINS[coin].label : COINS[coin].plural;
/** Só assinantes do Clubinho recebem, pelo /clube, e só trocam entre si. */
export const CREW: Source = 'crew';
/** Série que o catálogo dá às skins do Clube do Fortnite. */
export const CREW_SERIES = 'CrewSeries';
export const sourceIcon = (source: Source): string => `/uploads/fortcards/types/${source}.webp`;

const AUTO_RELEASE = ['all', 'crew', 'none'] as const;
export type AutoRelease = (typeof AUTO_RELEASE)[number];

export interface FortcardsSettings {
  startCoupons: number;
  /** Horários de Brasília em que cada pessoa ganha um cupom. */
  freeCouponTimes: string[];
  /** Os cupons grátis param de chegar neste saldo. */
  couponLimit: number;
  /** Pacotinhos no mesmo dia para ganhar uma estrela. */
  couponsPerStar: number;
  starLimit: number;
  /** Cards por lado numa troca direta. */
  tradeCards: number;
  tradeMinutes: number;
  offerDays: number;
  /** Não vale mais: a cota vem do plano de cada assinante. Fica só para o painel anterior. */
  crewPerMonth: number;
  /** Skins lançadas que a sincronização libera sozinha: todas, só as do Clube do Fortnite ou nenhuma. */
  autoRelease: AutoRelease;
  /** Juntar cópias de um card libera o próximo estilo da skin. */
  evolutionEnabled: boolean;
  /** Cópias de um estágio que viram uma do seguinte. */
  evolutionCopies: number;
  /** Totais de cards, colecionadores e trocas na página inicial do site. */
  homeStatsEnabled: boolean;
  /** Texto do rodapé dos cards. Vazio, a camada sai da imagem. */
  signature: string;
}

export const DEFAULT_SETTINGS: FortcardsSettings = {
  startCoupons: 4, freeCouponTimes: ['03:15', '09:15', '15:15', '21:15'], couponLimit: 12, couponsPerStar: 4, starLimit: 1, tradeCards: 3, tradeMinutes: 30, offerDays: 7, crewPerMonth: 1, autoRelease: 'all',
  evolutionEnabled: true, evolutionCopies: 4, homeStatsEnabled: false,
  signature: '@FortCardsBot & @FortniteBrasil — Telegram',
};
const LIMITS: Record<Exclude<keyof FortcardsSettings, 'freeCouponTimes' | 'autoRelease' | 'evolutionEnabled' | 'homeStatsEnabled' | 'signature'>, [min: number, max: number, label: string]> = {
  startCoupons: [0, 100, 'Cupons de boas-vindas'], couponLimit: [1, 1000, 'Limite de cupons'], couponsPerStar: [1, 100, 'Pacotinhos por estrela'],
  starLimit: [1, 100, 'Limite de estrelas'], tradeCards: [1, 5, 'Cards por troca'], tradeMinutes: [1, 1440, 'Prazo da troca'], offerDays: [1, 90, 'Prazo da oferta'],
  crewPerMonth: [1, 31, 'Skins do Clube por mês'], evolutionCopies: [2, 50, 'Cópias para evoluir'],
};
export const MAX_SIGNATURE = 80;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** O que falta ou está fora dos limites volta ao padrão: o bot nunca para por um ajuste ruim. */
export function normalizeSettings(value: unknown): FortcardsSettings {
  const input = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  const settings: FortcardsSettings = { ...DEFAULT_SETTINGS };
  for (const [key, [min, max]] of Object.entries(LIMITS) as [keyof typeof LIMITS, [number, number, string]][]) {
    const item = input[key];
    if (typeof item === 'number' && Number.isInteger(item) && item >= min && item <= max) settings[key] = item;
  }
  if (Array.isArray(input.freeCouponTimes)) settings.freeCouponTimes = [...new Set(input.freeCouponTimes.filter((time) => typeof time === 'string' && TIME.test(time)))].sort();
  settings.autoRelease = AUTO_RELEASE.find((option) => option === input.autoRelease) ?? DEFAULT_SETTINGS.autoRelease;
  for (const key of ['evolutionEnabled', 'homeStatsEnabled'] as const) { const item = input[key]; if (typeof item === 'boolean') settings[key] = item; }
  if (typeof input.signature === 'string' && input.signature.trim().length <= MAX_SIGNATURE) settings.signature = input.signature.trim();
  return settings;
}

export async function readSettings(db: Queryable = pool): Promise<FortcardsSettings> {
  const result = await db.query(`SELECT config_data->'cards' AS config FROM bot_engine.tb_bot WHERE id_bot = $1`, [FORTCARDS_BOT]);
  return normalizeSettings(result.rows[0]?.config);
}

/** O que não vier fica como está: um painel anterior não conhece os ajustes novos. */
export async function saveSettings(changes: Partial<FortcardsSettings>, db: Queryable = pool): Promise<FortcardsSettings> {
  const input = { ...await readSettings(db), ...changes };
  for (const [key, [min, max, label]] of Object.entries(LIMITS) as [keyof typeof LIMITS, [number, number, string]][]) {
    if (!(input[key] >= min && input[key] <= max)) throw new HttpError(400, `${label}: use de ${min} a ${max}.`);
  }
  if (input.freeCouponTimes.some((time) => !TIME.test(time))) throw new HttpError(400, 'Informe os horários dos cupons no formato 09:15.');
  if (input.signature.trim().length > MAX_SIGNATURE) throw new HttpError(400, `Assinatura dos cards: use até ${MAX_SIGNATURE} caracteres.`);
  const settings = normalizeSettings(input);
  const saved = await db.query(
    `UPDATE bot_engine.tb_bot SET config_data = config_data || jsonb_build_object('cards', $2::jsonb), updated_at = NOW() WHERE id_bot = $1`, [FORTCARDS_BOT, JSON.stringify(settings)]);
  if (!saved.rowCount) throw new HttpError(404, 'O FortCards não está cadastrado.');
  return settings;
}

/** O Brasil não tem horário de verão desde 2019. */
export const BRASILIA_OFFSET_MS = 3 * 60 * 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;
/** Cupons que a pessoa não veio buscar continuam valendo por este tempo. */
export const FREE_LOOKBACK_MS = 2 * DAY_MS;

/** Dia de Brasília, no formato 2026-01-31. */
export const brasiliaDay = (date: Date): string => new Date(date.getTime() - BRASILIA_OFFSET_MS).toISOString().slice(0, 10);

/** Mês de Brasília, no formato 2026-01. */
export const brasiliaMonth = (date: Date): string => brasiliaDay(date).slice(0, 7);

/** Quantos horários de cupom passaram depois de `from`, até `to` inclusive. */
export function freeCouponSlots(times: string[], from: Date, to: Date): number {
  const start = Math.max(from.getTime(), to.getTime() - FREE_LOOKBACK_MS);
  let total = 0;
  for (let midnight = Math.floor((start - BRASILIA_OFFSET_MS) / DAY_MS) * DAY_MS; midnight <= to.getTime(); midnight += DAY_MS) {
    for (const time of times) {
      const [hours, minutes] = time.split(':').map(Number);
      const slot = midnight + BRASILIA_OFFSET_MS + (hours * 60 + minutes) * 60_000;
      if (slot > start && slot <= to.getTime()) total += 1;
    }
  }
  return total;
}
