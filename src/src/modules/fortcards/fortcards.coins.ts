import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../../shared/http';
import { COINS, Coin, COIN_DEFAULTS, CoinStyle, CREW, FORTCARDS_BOT, Source, SOURCES } from './fortcards.config';

export interface CoinInfo { coin: Coin; name: string; plural: string; icon: string; description: string; imageUrl: string | null; sources: Source[] }
/** As moedas que abrem pacotinhos. Os V-Bucks compram na loja. */
const PACK_COINS: Coin[] = ['coupon', 'star'];
const CODES = Object.keys(COIN_DEFAULTS) as Coin[];
/** O nome entra nas mensagens em HTML do bot. */
const SAFE = /^[^<>&]+$/;
export const IMAGE = /^(\/uploads\/|https:\/\/)\S+$/;

export const textOf = (value: unknown, max: number): string | null => typeof value === 'string' && value.trim() && value.trim().length <= max && SAFE.test(value) ? value.trim() : null;

/** O que faltar ou não servir volta ao original: o pacotinho nunca para por um ajuste ruim. */
export function normalizeCoins(value: unknown): Record<Coin, CoinStyle> {
  const input = (typeof value === 'object' && value !== null ? value : {}) as Partial<Record<Coin, Record<string, unknown>>>;
  return Object.fromEntries(CODES.map((coin) => {
    const [saved, usual] = [input[coin] ?? {}, COIN_DEFAULTS[coin]];
    const sources = Array.isArray(saved.sources) ? [...new Set(saved.sources.filter((source): source is Source => typeof source === 'string' && Object.hasOwn(SOURCES, source) && source !== CREW))] : [];
    return [coin, {
      label: textOf(saved.name, 30) ?? usual.label, plural: textOf(saved.plural, 30) ?? usual.plural, icon: textOf(saved.icon, 8) ?? usual.icon,
      description: typeof saved.description === 'string' ? saved.description.trim().slice(0, 300) : usual.description,
      imageUrl: typeof saved.imageUrl === 'string' && IMAGE.test(saved.imageUrl) ? saved.imageUrl : null,
      sources: PACK_COINS.includes(coin) && sources.length ? sources : [...usual.sources],
    }];
  })) as Record<Coin, CoinStyle>;
}

/** Lida ao iniciar a API e a cada mudança. `COINS` é o mesmo objeto em todo o código, então quem o usa passa a ver os valores novos. */
export async function loadCoins(): Promise<void> {
  const saved = (await pool.query(`SELECT config_data->'coins' AS coins FROM bot_engine.tb_bot WHERE id_bot = $1`, [FORTCARDS_BOT])).rows[0]?.coins;
  const coins = normalizeCoins(saved);
  for (const coin of CODES) Object.assign(COINS[coin], coins[coin]);
}

class FortcardsCoins {
  list(): CoinInfo[] {
    return CODES.map((coin) => { const { label, plural, icon, description, imageUrl, sources } = COINS[coin]; return { coin, name: label, plural, icon, description, imageUrl, sources: [...sources] }; });
  }

  async save({ coins }: { coins: CoinInfo[] }): Promise<{ coins: CoinInfo[] }> {
    if (new Set(coins.map(({ coin }) => coin)).size !== CODES.length) throw new HttpError(400, 'Envie cada moeda uma vez.');
    for (const { coin, name, plural, icon, imageUrl, sources } of coins) {
      if (![name, plural, icon].every((value) => value.trim())) throw new HttpError(400, 'Cada moeda precisa de nome, plural e ícone.');
      if (imageUrl && !IMAGE.test(imageUrl)) throw new HttpError(400, `A imagem de ${name.trim()} precisa ser da biblioteca ou um endereço https.`);
      if (sources.includes(CREW)) throw new HttpError(400, 'As skins do Clube não saem em pacotinhos: elas vêm do /clube.');
      if (PACK_COINS.includes(coin) && !sources.length) throw new HttpError(400, `Escolha pelo menos uma origem de cards para ${name.trim()}.`);
    }
    const input = Object.fromEntries(coins.map(({ coin, sources, ...info }) => [coin, { ...info, name: info.name.trim(), plural: info.plural.trim(), icon: info.icon.trim(), description: info.description.trim(), sources: PACK_COINS.includes(coin) ? sources : [] }]));
    const saved = await pool.query(
      `UPDATE bot_engine.tb_bot SET config_data = config_data || jsonb_build_object('coins', $2::jsonb), updated_at = NOW() WHERE id_bot = $1`, [FORTCARDS_BOT, JSON.stringify(input)]);
    if (!saved.rowCount) throw new HttpError(404, 'O FortCards não está cadastrado.');
    await loadCoins();
    return { coins: this.list() };
  }
}

export const fortcardsCoins = new FortcardsCoins();
