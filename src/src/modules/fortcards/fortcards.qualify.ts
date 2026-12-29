import { PoolClient } from 'pg';
import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { completeAndNotify } from './fortcards.wallet';

/**
 * Uma oferta conta para as missões de abrir trocas quando completa uma hora na vitrine ou quando é aceita, o que vier primeiro. O momento fica
 * gravado: cancelar depois não apaga, e a missão não depende da hora em que a pessoa volta ao bot ou ao site.
 */
const IS_DUE = `qualified_at IS NULL AND (status = 'done' OR (status = 'open' AND kind = 'offer' AND created_at <= NOW() - INTERVAL '1 hour'))`;
const POLL_MS = 30_000;
const BATCH = 200;

/** Antes de encerrar uma oferta: se ela já cumpriu o tempo, passa a contar agora. Quem chama já travou a troca. */
export async function qualify(client: PoolClient, tradeId: string): Promise<void> {
  const { rows: [trade] } = await client.query<{ userId: string }>(
    `UPDATE gamification.tb_fortcards_trade SET qualified_at = CASE WHEN status = 'done' THEN finished_at ELSE NOW() END WHERE id_trade = $1 AND ${IS_DUE} RETURNING fk_id_user AS "userId"`, [tradeId]);
  if (trade) await completeAndNotify(client, trade.userId);
}

/** Uma transação para cada troca: a missão é paga junto com a marca, ou nenhuma das duas. */
export async function qualifyDue(): Promise<number> {
  const { rows } = await pool.query<{ id: string }>(`SELECT id_trade AS id FROM gamification.tb_fortcards_trade WHERE ${IS_DUE} ORDER BY created_at LIMIT ${BATCH}`);
  for (const { id } of rows) {
    await transaction(async (client) => {
      await client.query('SELECT 1 FROM gamification.tb_fortcards_trade WHERE id_trade = $1 FOR UPDATE', [id]);
      await qualify(client, id);
    });
  }
  return rows.length;
}

let timer: NodeJS.Timeout | null = null;
let isRunning = false;

async function tick(): Promise<void> {
  if (isRunning) return;
  isRunning = true;
  try {
    await qualifyDue();
  } catch (error) {
    console.warn('[FortCards] Ofertas não conferidas para as missões:', error instanceof Error ? error.message : error);
  } finally {
    isRunning = false;
  }
}

export function startFortcardsQualify(): void {
  if (timer) return;
  timer = setInterval(() => void tick(), POLL_MS);
  timer.unref();
}

export function stopFortcardsQualify(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
