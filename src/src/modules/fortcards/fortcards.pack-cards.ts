import { randomInt } from 'crypto';
import { pool } from '../../infra/database/postgres.config';
import { Queryable } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { clubPlansService } from '../vips/club-plans.service';
import { FORTCARDS_BOT } from './fortcards.config';

/** Cards de um pacotinho. Iguais, a quantidade é fixa; diferentes, ela é sorteada entre os dois. */
export interface PackRange { min: number; max: number }
export type PackCoin = 'coupon' | 'star';
export type PackCards = Record<PackCoin, PackRange>;
export interface PackCardRules { members: PackCards; plans: Record<string, PackCards> }

/** Todos precisam caber na legenda da foto do bot. */
export const MAX_PACK_CARDS = 10;
const ONE: PackRange = { min: 1, max: 1 };

function rangeOf(value: unknown): PackRange {
  const { min, max } = (typeof value === 'object' && value !== null ? value : {}) as Partial<Record<keyof PackRange, unknown>>;
  const isAmount = (item: unknown): item is number => typeof item === 'number' && Number.isInteger(item) && item >= 1 && item <= MAX_PACK_CARDS;
  return isAmount(min) && isAmount(max) && min <= max ? { min, max } : { ...ONE };
}
function cardsOf(value: unknown): PackCards {
  const input = (typeof value === 'object' && value !== null ? value : {}) as Partial<Record<PackCoin, unknown>>;
  return { coupon: rangeOf(input.coupon), star: rangeOf(input.star) };
}

/** Sem nada salvo, todo pacotinho tem um card. */
export function normalizePackCards(value: unknown): PackCardRules {
  const input = (typeof value === 'object' && value !== null ? value : {}) as { members?: unknown; plans?: unknown };
  const plans = typeof input.plans === 'object' && input.plans !== null ? Object.entries(input.plans) : [];
  return { members: cardsOf(input.members), plans: Object.fromEntries(plans.map(([plan, cards]) => [plan, cardsOf(cards)])) };
}

/** A melhor regra entre os planos da pessoa. Um plano que ninguém configurou segue a de quem não assina. */
export function packRange({ members, plans }: PackCardRules, planIds: number[], coin: PackCoin): PackRange {
  const ranges = planIds.map((id) => (plans[id] ?? members)[coin]);
  return ranges.reduce((best, range) => range.min + range.max > best.min + best.max ? range : best, ranges[0] ?? members[coin]);
}

export async function readPackCards(db: Queryable = pool): Promise<PackCardRules> {
  return normalizePackCards((await db.query(`SELECT config_data->'packCards' AS rules FROM bot_engine.tb_bot WHERE id_bot = $1`, [FORTCARDS_BOT])).rows[0]?.rules);
}

/** Quantos cards saem neste pacotinho, e entre quais números foi o sorteio. */
export async function packSize(planIds: number[], coin: PackCoin, db: Queryable = pool): Promise<{ size: number; range: PackRange }> {
  const range = packRange(await readPackCards(db), planIds, coin);
  return { size: randomInt(range.min, range.max + 1), range };
}

class FortcardsPackCards {
  async get() {
    const [rules, plans] = await Promise.all([readPackCards(), clubPlansService.list()]);
    return { groups: [{ planId: null, name: 'Membros sem Clubinho', ...rules.members }, ...plans.map(({ id, name }) => ({ planId: id, name, ...(rules.plans[id] ?? rules.members) }))] };
  }

  async save({ groups }: { groups: (PackCards & { planId: number | null })[] }) {
    if (new Set(groups.map(({ planId }) => planId)).size !== groups.length) throw new HttpError(400, 'O mesmo plano apareceu duas vezes.');
    const members = groups.find(({ planId }) => planId === null);
    if (!members) throw new HttpError(400, 'Informe os cards de quem não assina o Clubinho.');
    if (groups.some(({ coupon, star }) => coupon.min > coupon.max || star.min > star.max)) throw new HttpError(400, 'O mínimo de cards não pode passar do máximo.');
    const known = new Set((await clubPlansService.list()).map(({ id }) => id));
    if (groups.some(({ planId }) => planId !== null && !known.has(planId))) throw new HttpError(400, 'Um dos planos não existe mais. Atualize a página.');
    const rules: PackCardRules = { members: cardsOf(members), plans: Object.fromEntries(groups.filter(({ planId }) => planId !== null).map((group) => [group.planId, cardsOf(group)])) };
    const saved = await pool.query(
      `UPDATE bot_engine.tb_bot SET config_data = config_data || jsonb_build_object('packCards', $2::jsonb), updated_at = NOW() WHERE id_bot = $1`, [FORTCARDS_BOT, JSON.stringify(rules)]);
    if (!saved.rowCount) throw new HttpError(404, 'O FortCards não está cadastrado.');
    return this.get();
  }
}

export const fortcardsPackCards = new FortcardsPackCards();
