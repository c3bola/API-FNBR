import { PoolClient } from 'pg';
import { pool } from '../../infra/database/postgres.config';
import { Queryable } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { Notice } from '../fortme/fortme.session';
import { clubPlansService } from '../vips/club-plans.service';
import { clubRightsService } from '../vips/club-rights.service';
import { FORTCARDS_BOT } from './fortcards.config';

/** `exact`: a troca diz os cards dos dois lados. `wanted`: só o que a pessoa quer, e quem aceita escolhe o que recebe. */
export type TradeMode = 'exact' | 'wanted';
const PERIODS = ['day', 'week', 'month'] as const;
export type TradePeriod = (typeof PERIODS)[number];
/** Nulo é sem limite; zero, não liberado. */
export type TradeLimit = Record<TradeMode, number | null>;
export interface TradeRules { period: TradePeriod; members: TradeLimit; plans: Record<string, TradeLimit> }
export interface TradeQuota extends Record<TradeMode, { limit: number | null; used: number }> { period: TradePeriod }

const FREE: TradeLimit = { exact: null, wanted: null };
const MAX_LIMIT = 10_000;
const PERIOD_TEXT: Record<TradePeriod, string> = { day: 'hoje', week: 'nesta semana', month: 'neste mês' };
const RENEWS: Record<TradePeriod, string> = { day: 'amanhã', week: 'na segunda-feira', month: 'no dia 1º' };

const isLimit = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_LIMIT;
function limitOf(value: unknown): TradeLimit {
  const input = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  return { exact: isLimit(input.exact) ? input.exact : null, wanted: isLimit(input.wanted) ? input.wanted : null };
}

/** Sem nada salvo, ninguém tem limite. */
export function normalizeRules(value: unknown): TradeRules {
  const input = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  const plans = typeof input.plans === 'object' && input.plans !== null ? Object.entries(input.plans) : [];
  return {
    period: PERIODS.find((period) => period === input.period) ?? 'month', members: input.members ? limitOf(input.members) : { ...FREE },
    plans: Object.fromEntries(plans.map(([plan, limit]) => [plan, limitOf(limit)])),
  };
}

/** O maior limite entre os planos da pessoa. Um plano que ninguém configurou segue o de quem não assina. */
export function limitFor({ members, plans }: TradeRules, planIds: number[]): TradeLimit {
  if (!planIds.length) return members;
  const limits = planIds.map((id) => plans[id] ?? members);
  const best = (mode: TradeMode) => limits.some((limit) => limit[mode] === null) ? null : Math.max(...limits.map((limit) => limit[mode]!));
  return { exact: best('exact'), wanted: best('wanted') };
}

export async function readRules(db: Queryable = pool): Promise<TradeRules> {
  return normalizeRules((await db.query(`SELECT config_data->'tradeLimits' AS rules FROM bot_engine.tb_bot WHERE id_bot = $1`, [FORTCARDS_BOT])).rows[0]?.rules);
}

/** Conta para quem abre a troca. A recusada, a cancelada e a vencida devolvem a vez. */
export async function tradeQuota(userId: string, db: Queryable = pool): Promise<TradeQuota> {
  const [rules, plans] = [await readRules(db), await clubRightsService.plansWith(userId, 'maisTrocas', db)];
  const limit = limitFor(rules, plans);
  const used = (await db.query<Record<TradeMode, number>>(
    `SELECT COUNT(*) FILTER (WHERE NOT is_wanted)::int AS exact, COUNT(*) FILTER (WHERE is_wanted)::int AS wanted FROM gamification.tb_fortcards_trade
     WHERE fk_id_user = $1 AND (status = 'done' OR (status = 'open' AND expires_at > NOW()))
       AND created_at >= DATE_TRUNC($2, NOW() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo'`, [userId, rules.period])).rows[0];
  return { period: rules.period, exact: { limit: limit.exact, used: used.exact }, wanted: { limit: limit.wanted, used: used.wanted } };
}

/** Trava a pessoa até o fim da transação: dois pedidos ao mesmo tempo não passam do limite. */
export async function requireQuota(client: PoolClient, userId: string, mode: TradeMode): Promise<void> {
  await client.query('SELECT 1 FROM gamification.tb_fortcards_player WHERE fk_id_user = $1 FOR UPDATE', [userId]);
  const quota = await tradeQuota(userId, client);
  const { limit, used } = quota[mode];
  if (limit === null || used < limit) return;
  const what = mode === 'exact' ? 'trocas com os cards definidos' : 'pedidos em aberto';
  if (!limit) throw new Notice(`🔁 Abrir ${what} não está liberado para você no momento.`);
  throw new Notice(`🔁 Você já usou ${limit === 1 ? 'a sua única vez' : `as suas ${limit} vezes`} de abrir ${what} ${PERIOD_TEXT[quota.period]}. O contador recomeça ${RENEWS[quota.period]}.`);
}

/** `Trocas neste mês: 2 de 10`. Vazio quando a pessoa não tem limite nenhum. */
export function quotaText({ period, exact, wanted }: TradeQuota): string {
  if (exact.limit === null && wanted.limit === null) return '';
  const line = ({ limit, used }: TradeQuota['exact']) => limit === null ? `${used} (sem limite)` : `${Math.min(used, limit)} de ${limit}`;
  return `📊 <b>Você abriu ${PERIOD_TEXT[period]}:</b>\nTrocas com os cards definidos: ${line(exact)}\nPedidos em aberto: ${line(wanted)}`;
}

class FortcardsTradeLimits {
  async get() {
    const [rules, plans] = await Promise.all([readRules(), clubPlansService.list()]);
    return {
      period: rules.period,
      groups: [{ planId: null, name: 'Membros sem Clubinho', ...rules.members }, ...plans.map(({ id, name }) => ({ planId: id, name, ...(rules.plans[id] ?? rules.members) }))],
    };
  }

  async save({ period, groups }: { period: TradePeriod; groups: (TradeLimit & { planId: number | null })[] }) {
    if (new Set(groups.map(({ planId }) => planId)).size !== groups.length) throw new HttpError(400, 'O mesmo plano apareceu duas vezes.');
    const members = groups.find(({ planId }) => planId === null);
    if (!members) throw new HttpError(400, 'Informe os limites de quem não assina o Clubinho.');
    const known = new Set((await clubPlansService.list()).map(({ id }) => id));
    if (groups.some(({ planId }) => planId !== null && !known.has(planId))) throw new HttpError(400, 'Um dos planos não existe mais. Atualize a página.');
    const rules: TradeRules = { period, members: limitOf(members), plans: Object.fromEntries(groups.filter(({ planId }) => planId !== null).map((group) => [group.planId, limitOf(group)])) };
    const saved = await pool.query(
      `UPDATE bot_engine.tb_bot SET config_data = config_data || jsonb_build_object('tradeLimits', $2::jsonb), updated_at = NOW() WHERE id_bot = $1`, [FORTCARDS_BOT, JSON.stringify(rules)]);
    if (!saved.rowCount) throw new HttpError(404, 'O FortCards não está cadastrado.');
    return this.get();
  }
}

export const fortcardsTradeLimits = new FortcardsTradeLimits();
