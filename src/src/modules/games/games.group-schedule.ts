import { BRASILIA_OFFSET_MS } from '../fortcards/fortcards.config';

export type GroupFrequency = 'none' | 'daily' | 'weekly' | 'biweekly' | 'monthly';
/** `day`: de 1 (segunda) a 7 no semanal; o dia do mês no mensal; no quinzenal, o primeiro dos dois dias, e o outro vem 15 depois. */
export interface GroupSchedule { frequency: GroupFrequency; hour: number; day: number }

export const NO_SCHEDULE: GroupSchedule = { frequency: 'none', hour: 0, day: 1 };
const DAY_MS = 24 * 60 * 60 * 1000;
const FORTNIGHT = 15;
const LAST_DAY: Record<GroupFrequency, number> = { none: 28, daily: 28, weekly: 7, biweekly: 28 - FORTNIGHT, monthly: 28 };

export function scheduleProblem({ frequency, day }: GroupSchedule): string | null {
  return day <= LAST_DAY[frequency] ? null : `O dia deste reinício vai de 1 a ${LAST_DAY[frequency]}.`;
}

/** `date` já está no horário de Brasília, lido como se fosse UTC. */
function isDay({ frequency, day }: GroupSchedule, date: Date): boolean {
  if (frequency === 'daily') return true;
  if (frequency === 'weekly') return (date.getUTCDay() || 7) === day;
  if (frequency === 'biweekly') return date.getUTCDate() === day || date.getUTCDate() === day + FORTNIGHT;
  return frequency === 'monthly' && date.getUTCDate() === day;
}

/** O último reinício até `now` (`step` -1) ou o próximo depois dele (`step` 1). */
function find(schedule: GroupSchedule, now: Date, step: -1 | 1): Date | null {
  if (schedule.frequency === 'none') return null;
  const local = new Date(now.getTime() - BRASILIA_OFFSET_MS);
  const today = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), schedule.hour);
  for (let days = 0; days <= 31; days += 1) {
    const date = new Date(today + step * days * DAY_MS);
    const at = new Date(date.getTime() + BRASILIA_OFFSET_MS);
    if (isDay(schedule, date) && (step < 0 ? at <= now : at > now)) return at;
  }
  return null;
}
export const lastResetOf = (schedule: GroupSchedule, now: Date): Date | null => find(schedule, now, -1);
export const nextResetOf = (schedule: GroupSchedule, now: Date): Date | null => find(schedule, now, 1);
