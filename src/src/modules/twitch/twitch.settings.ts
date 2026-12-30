import { pool } from '../../infra/database/postgres.config';
import { Queryable } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { FORTCARDS_BOT } from '../fortcards/fortcards.config';
import type { PackCoin } from '../fortcards/fortcards.draw';
import { callbackUrl, isTwitchConfigured } from './twitch.client';

export const STREAM_COINS: PackCoin[] = ['coupon', 'star'];
export interface StreamerSettings { isEnabled: boolean; coupon: { minCost: number }; star: { minCost: number }; /** Resgates da mesma pessoa numa live. Zero não limita. */ maxPerViewer: number }

const MAX_COST = 10_000_000;
export const DEFAULT_STREAMER_SETTINGS: StreamerSettings = { isEnabled: false, coupon: { minCost: 500 }, star: { minCost: 1500 }, maxPerViewer: 1 };

const integer = (value: unknown, min: number, max: number, usual: number) => typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : usual;

export function normalizeStreamerSettings(value: unknown): StreamerSettings {
  const input = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  const rule = (coin: PackCoin) => ({ minCost: integer((input[coin] as { minCost?: unknown } | undefined)?.minCost, 1, MAX_COST, DEFAULT_STREAMER_SETTINGS[coin].minCost) });
  return { isEnabled: input.isEnabled === true, coupon: rule('coupon'), star: rule('star'), maxPerViewer: integer(input.maxPerViewer, 0, 1000, DEFAULT_STREAMER_SETTINGS.maxPerViewer) };
}

export async function readStreamerSettings(db: Queryable = pool): Promise<StreamerSettings> {
  return normalizeStreamerSettings((await db.query(`SELECT config_data->'twitch' AS twitch FROM bot_engine.tb_bot WHERE id_bot = $1`, [FORTCARDS_BOT])).rows[0]?.twitch);
}

export async function saveStreamerSettings(input: StreamerSettings): Promise<void> {
  if (input.isEnabled && !isTwitchConfigured()) throw new HttpError(409, 'Faltam as credenciais da Twitch no servidor. Sem elas, a integração não pode ser ligada.');
  const saved = await pool.query(
    `UPDATE bot_engine.tb_bot SET config_data = config_data || jsonb_build_object('twitch', $2::jsonb), updated_at = NOW() WHERE id_bot = $1`, [FORTCARDS_BOT, JSON.stringify(normalizeStreamerSettings(input))]);
  if (!saved.rowCount) throw new HttpError(404, 'O FortCards não está cadastrado.');
}

export const settingsView = async () => ({ ...await readStreamerSettings(), isConfigured: isTwitchConfigured(), callbackUrl: callbackUrl() });
