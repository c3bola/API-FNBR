import { pool } from '../../infra/database/postgres.config';
import { TODAY } from '../bots/bots.service';
import { MEMBER_DAYS } from '../metrics/metrics.service';
import { cleanGames } from '../games/games.store';
import { AUDIT_DAYS } from './audit.service';

const INTERVAL_MS = 6 * 60 * 60 * 1000;
let timer: NodeJS.Timeout | null = null;

/** Apaga o que passou de 12 meses: a auditoria e as contagens por pessoa. Os totais de cada grupo ficam. Os jogos têm prazos menores. */
export async function applyRetention(): Promise<void> {
  await pool.query(`DELETE FROM audit.tb_event WHERE created_at < NOW() - INTERVAL '${AUDIT_DAYS} days'`);
  await pool.query(`DELETE FROM metrics.tb_member_day WHERE day <= ${TODAY} - ${MEMBER_DAYS}`);
  await pool.query('DELETE FROM metrics.tb_person p WHERE NOT EXISTS (SELECT 1 FROM metrics.tb_member_day m WHERE m.telegram_user_id = p.telegram_user_id)');
  await pool.query(`DELETE FROM metrics.tb_batch WHERE received_at < NOW() - INTERVAL '2 days'`);
  await cleanGames();
}

const run = () => void applyRetention().catch((error) => console.error('[Retenção] Os registros antigos não foram apagados:', error instanceof Error ? error.message : error));

export function startRetention(): void {
  if (timer) return;
  run();
  timer = setInterval(run, INTERVAL_MS);
  timer.unref();
}

export function stopRetention(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
