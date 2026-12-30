import { pool } from '../../infra/database/postgres.config';
import { Queryable } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { FORTCARDS_BOT } from './fortcards.config';

/** `marked`: só o que a pessoa marcou para troca. `album`: também qualquer card de um álbum público. */
const COUNTER_FROM = ['marked', 'album'] as const;

/** O que o site mostra nas trocas e o que uma contraproposta pode pedir. */
export interface TradeOptions {
  showCounts: boolean;
  pickFilters: boolean;
  /** Filtro "Só os que não tenho", no lado que a pessoa recebe. */
  missingFilter: boolean;
  lastCopyWarning: boolean;
  counterFrom: (typeof COUNTER_FROM)[number];
  /** Os cards da própria oferta também podem ser pedidos, marcados ou não. */
  counterOffered: boolean;
}

const DEFAULTS: TradeOptions = { showCounts: true, pickFilters: true, missingFilter: true, lastCopyWarning: true, counterFrom: 'marked', counterOffered: true };
const FLAGS = ['showCounts', 'pickFilters', 'missingFilter', 'lastCopyWarning', 'counterOffered'] as const;

export function normalizeTradeOptions(value: unknown): TradeOptions {
  const input = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  const options: TradeOptions = { ...DEFAULTS, counterFrom: COUNTER_FROM.find((item) => item === input.counterFrom) ?? DEFAULTS.counterFrom };
  for (const key of FLAGS) { const item = input[key]; if (typeof item === 'boolean') options[key] = item; }
  return options;
}

export async function readTradeOptions(db: Queryable = pool): Promise<TradeOptions> {
  return normalizeTradeOptions((await db.query(`SELECT config_data->'tradeOptions' AS options FROM bot_engine.tb_bot WHERE id_bot = $1`, [FORTCARDS_BOT])).rows[0]?.options);
}

export async function saveTradeOptions(input: TradeOptions): Promise<TradeOptions> {
  const options = normalizeTradeOptions(input);
  const saved = await pool.query(
    `UPDATE bot_engine.tb_bot SET config_data = config_data || jsonb_build_object('tradeOptions', $2::jsonb), updated_at = NOW() WHERE id_bot = $1`, [FORTCARDS_BOT, JSON.stringify(options)]);
  if (!saved.rowCount) throw new HttpError(404, 'O FortCards não está cadastrado.');
  return options;
}
