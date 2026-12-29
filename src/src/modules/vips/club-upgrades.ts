import { ClubPlan } from './club-plans.service';

const DAYS_PER_MONTH = 30;

export interface UpgradeOption { planId: number; planName: string; monthlyPrice: number; price: number; days: number; endDate: string }

/** Diferença entre os preços por mês, só pelos dias que faltam e arredondada para cima no centavo. O plano contratado sem preço não tem com o que comparar. */
export function upgradeOptions(current: { planId: number; monthlyPrice: number | null; days: number; endDate: string }, plans: ClubPlan[]): UpgradeOption[] {
  const { monthlyPrice, days, endDate } = current;
  if (monthlyPrice === null || days <= 0) return [];
  return plans
    .filter((plan) => plan.isActive && plan.id !== current.planId && plan.monthlyPrice !== null && plan.monthlyPrice > monthlyPrice)
    .sort((a, b) => a.monthlyPrice! - b.monthlyPrice!)
    .map((plan) => ({
      planId: plan.id, planName: plan.name, monthlyPrice: plan.monthlyPrice!, days, endDate,
      price: Math.ceil(((plan.monthlyPrice! - monthlyPrice) / DAYS_PER_MONTH) * days * 100 - 1e-6) / 100,
    }));
}
