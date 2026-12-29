export const DAYS_PER_MONTH = 30;

export interface PlanRef { planId: number; versionId: number; price: number | null }
/** Um trecho da assinatura: quantos dias, a partir de hoje, a pessoa fica neste plano. */
export interface Segment extends PlanRef { days: number }

const total = (timeline: Segment[]) => timeline.reduce((sum, item) => sum + item.days, 0);

/** Tira trechos vazios e junta vizinhos do mesmo plano, que ficam com a versão do primeiro. */
function tidy(timeline: Segment[]): Segment[] {
  const result: Segment[] = [];
  for (const item of timeline) {
    if (item.days <= 0) continue;
    const last = result.at(-1);
    if (last?.planId === item.planId) result[result.length - 1] = { ...last, days: last.days + item.days };
    else result.push(item);
  }
  return result;
}

/** Separa os primeiros `days` dias do resto. */
function split(timeline: Segment[], days: number): [Segment[], Segment[]] {
  const [head, tail]: [Segment[], Segment[]] = [[], []];
  let left = days;
  for (const item of timeline) {
    const taken = Math.min(item.days, Math.max(0, left));
    left -= taken;
    head.push({ ...item, days: taken });
    tail.push({ ...item, days: item.days - taken });
  }
  return [tidy(head), tidy(tail)];
}

/** Diferença entre os preços por mês nos próximos `days` dias, arredondada para cima no centavo. Nulo se algum desses dias já é de um plano igual ou mais caro que outro. */
export function upgradePrice(timeline: Segment[], target: PlanRef, days: number): number | null {
  if (target.price === null || days <= 0 || days > total(timeline)) return null;
  const [replaced] = split(timeline, days);
  if (replaced.some((item) => item.price === null || (item.planId !== target.planId && item.price >= target.price!))) return null;
  const cents = replaced.reduce((sum, item) => sum + (item.planId === target.planId ? 0 : ((target.price! - item.price!) / DAYS_PER_MONTH) * item.days * 100), 0);
  return cents < 1e-6 ? null : Math.ceil(cents - 1e-6) / 100;
}

/** O plano maior vale já, pelos dias pagos; o que a pessoa já tinha comprado continua depois. O fim não muda. */
export const applyUpgrade = (timeline: Segment[], target: PlanRef, days: number): Segment[] => tidy([{ ...target, days }, ...split(timeline, days)[1]]);

/**
 * Soma dias de um plano. No mesmo plano, eles entram junto e passam à versão atual; num mais caro, valem antes dos mais baratos, que ficam para depois;
 * num mais barato, só depois do que já foi pago. Assim nenhum mês muda de plano sem ser pago nem se perde.
 */
export function addPlanDays(timeline: Segment[], target: PlanRef, days: number): Segment[] {
  const same = timeline.findIndex((item) => item.planId === target.planId);
  if (same >= 0) return tidy(timeline.map((item, index) => index === same ? { ...target, days: item.days + days } : item));
  const cheaper = timeline.findIndex((item) => target.price === null || item.price === null || item.price < target.price);
  const at = cheaper < 0 ? timeline.length : cheaper;
  return tidy([...timeline.slice(0, at), { ...target, days }, ...timeline.slice(at)]);
}
