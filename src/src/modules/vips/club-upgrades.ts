import { ClubPlan } from './club-plans.service';
import { DAYS_PER_MONTH, Segment, upgradePrice } from './club-timeline';

export interface UpgradePeriod { months: number; days: number; price: number; endDate: string }
export interface UpgradeOption extends UpgradePeriod {
  planId: number; planName: string; monthlyPrice: number;
  /** De um mês até tudo o que falta; os campos de cima são os do último. */
  periods: UpgradePeriod[];
}

const addDays = (date: string, days: number): string => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

export const planRef = (plan: ClubPlan) => ({ planId: plan.id, versionId: plan.versionId, price: plan.monthlyPrice });

/** Planos maiores e quanto custa cada quantidade de meses. A pessoa escolhe; o que ela já pagou depois desses meses continua no plano de antes. */
export function upgradeOptions(timeline: Segment[], today: string, plans: ClubPlan[]): UpgradeOption[] {
  const left = timeline.reduce((sum, item) => sum + item.days, 0);
  const lengths = Array.from({ length: Math.ceil(left / DAYS_PER_MONTH) }, (_, index) => index + 1);
  return plans
    .filter((plan) => plan.isActive && plan.monthlyPrice !== null)
    .sort((a, b) => a.monthlyPrice! - b.monthlyPrice!)
    .flatMap((plan) => {
      const periods = lengths.flatMap((months) => {
        const days = Math.min(left, months * DAYS_PER_MONTH);
        const price = upgradePrice(timeline, planRef(plan), days);
        return price === null ? [] : [{ months, days, price, endDate: addDays(today, days) }];
      });
      const longest = periods.at(-1);
      return longest ? [{ planId: plan.id, planName: plan.name, monthlyPrice: plan.monthlyPrice!, ...longest, periods }] : [];
    });
}

/** Só o que o valor recebido paga. */
export const affordable = (options: UpgradeOption[], amount: number): UpgradeOption[] => options.flatMap((option) => {
  const periods = option.periods.filter(({ price }) => price <= amount + 0.001);
  const best = periods.at(-1);
  return best ? [{ ...option, ...best, periods }] : [];
});
