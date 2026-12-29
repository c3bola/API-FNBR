import { auditService } from '../audit/audit.service';
import { PoolClient } from 'pg';
import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { cardScope, CardScope } from './fortcards.cards';

interface ScheduleInput extends CardScope { name: string; startsAt?: string | null; endsAt?: string | null; hideUntilStart?: boolean }

const POLL_MS = 30_000;
const OPEN = '((s.starts_at IS NOT NULL AND s.started_at IS NULL) OR (s.ends_at IS NOT NULL AND s.ended_at IS NULL))';
const SCHEDULE = `
  SELECT s.id_schedule AS id, s.name, CARDINALITY(s.card_ids) AS cards, s.starts_at AS "startsAt", s.ends_at AS "endsAt",
         CASE WHEN NOT ${OPEN} THEN 'done' WHEN s.starts_at IS NOT NULL AND s.started_at IS NULL THEN 'waiting' ELSE 'running' END AS state
  FROM gamification.tb_fortcards_schedule s`;

const setStatus = (client: PoolClient, cardIds: number[], status: 'available' | 'hidden') => client.query(
  `UPDATE gamification.tb_fortcards_card SET status = $2, is_auto = FALSE, updated_at = NOW() WHERE id_card = ANY($1::int[]) AND status <> $2`, [cardIds, status]);

function instant(value: string | null | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  if (!(date.getTime() > Date.now())) throw new HttpError(400, 'Escolha uma data futura.');
  return date;
}

/** Datas para um conjunto de cards começar e parar de sair nos pacotinhos. Os cards são os escolhidos ao agendar. */
class FortcardsSchedules {
  async list() {
    return (await pool.query(`${SCHEDULE} ORDER BY ${OPEN} DESC, COALESCE(s.starts_at, s.ends_at) DESC, s.id_schedule DESC LIMIT 100`)).rows;
  }

  async create({ name, startsAt, endsAt, hideUntilStart, ...scope }: ScheduleInput, userId: string | null) {
    const [starts, ends] = [instant(startsAt), instant(endsAt)];
    if (!starts && !ends) throw new HttpError(400, 'Informe quando os cards entram ou quando saem.');
    if (starts && ends && ends <= starts) throw new HttpError(400, 'O fim precisa vir depois do início.');
    if (!name.trim()) throw new HttpError(400, 'Informe o nome do agendamento.');
    const { ids, values } = cardScope(scope);
    const id = await transaction(async (client) => {
      const cardIds = (await client.query(ids, values)).rows.map((row) => row.id_card as number);
      if (!cardIds.length) throw new HttpError(400, 'Nenhum card escolhido.');
      if (starts && hideUntilStart) await setStatus(client, cardIds, 'hidden');
      // Sem isso, a sincronização liberaria antes da data um card que ainda está pendente.
      await client.query('UPDATE gamification.tb_fortcards_card SET is_auto = FALSE WHERE id_card = ANY($1::int[]) AND is_auto', [cardIds]);
      return (await client.query(
        `INSERT INTO gamification.tb_fortcards_schedule (name, card_ids, starts_at, ends_at, fk_id_created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id_schedule AS id`,
        [name.trim(), cardIds, starts, ends, userId])).rows[0].id as number;
    });
    return (await pool.query(`${SCHEDULE} WHERE s.id_schedule = $1`, [id])).rows[0];
  }

  /** Cancela o que ainda não aconteceu. Os cards ficam na situação em que estão. */
  async remove(scheduleId: number): Promise<void> {
    if (!(await pool.query('DELETE FROM gamification.tb_fortcards_schedule WHERE id_schedule = $1', [scheduleId])).rowCount) throw new HttpError(404, 'Agendamento não encontrado.');
  }

  /** Executa o que venceu, na ordem das datas, também depois de um tempo fora do ar. Cada data é marcada na mesma transação da mudança. */
  async runDue(): Promise<number> {
    return transaction(async (client) => {
      const { rows } = await client.query<{ id: number; cardIds: number[]; starts: Date | null; ends: Date | null }>(
        `SELECT id_schedule AS id, card_ids AS "cardIds", CASE WHEN started_at IS NULL AND starts_at <= NOW() THEN starts_at END AS starts,
                CASE WHEN ended_at IS NULL AND ends_at <= NOW() THEN ends_at END AS ends
         FROM gamification.tb_fortcards_schedule WHERE (started_at IS NULL AND starts_at <= NOW()) OR (ended_at IS NULL AND ends_at <= NOW()) ORDER BY id_schedule FOR UPDATE SKIP LOCKED`);
      const due = rows.flatMap(({ id, cardIds, starts, ends }) => [
        ...(starts ? [{ id, cardIds, at: starts, column: 'started_at', status: 'available' as const }] : []),
        ...(ends ? [{ id, cardIds, at: ends, column: 'ended_at', status: 'hidden' as const }] : [])]).sort((a, b) => a.at.getTime() - b.at.getTime());
      for (const { id, cardIds, column, status } of due) {
        await setStatus(client, cardIds, status);
        await client.query(`UPDATE gamification.tb_fortcards_schedule SET ${column} = NOW() WHERE id_schedule = $1`, [id]);
      }
      return due.length;
    });
  }
}

export const fortcardsSchedules = new FortcardsSchedules();

let timer: NodeJS.Timeout | null = null;
let isRunning = false;

async function tick(): Promise<void> {
  if (isRunning) return;
  isRunning = true;
  try {
    const done = await fortcardsSchedules.runDue();
    if (!done) return;
    console.log(`[FortCards] ${done} mudança(s) agendada(s) de cards executada(s).`);
    await auditService.record({ origin: 'system', area: 'fortcards', action: 'fortcards.schedules', summary: `Executou ${done} mudança(s) agendada(s) de cards` });
  } catch (error) {
    console.error('[FortCards] Erro ao executar os agendamentos de cards:', error);
  } finally {
    isRunning = false;
  }
}

export function startFortcardsSchedules(): void {
  if (timer) return;
  void tick();
  timer = setInterval(() => void tick(), POLL_MS);
  timer.unref();
}

export function stopFortcardsSchedules(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
