import { PoolClient } from 'pg';
import { pool } from '../../infra/database/postgres.config';
import { Queryable, transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';

/** Ausente no plano e na pessoa, o benefício vale como ligado. */
export const BENEFIT_KEYS = [
  'acoesPromocionais', 'tagCustomizada', 'bypassSlowMode', 'falarGrupoFechado', 'opinarDecisoes', 'divulgacao', 'votarBan', 'publicarCombos',
  'receberCards', 'maisCards', 'maisTrocas', 'paginasAlbum', 'seloPerfil', 'capaJardim', 'cardsLive',
] as const;
export type BenefitKey = typeof BENEFIT_KEYS[number];
export type Benefits = Record<BenefitKey, boolean>;
export const ALL_BENEFITS = JSON.stringify(Object.fromEntries(BENEFIT_KEYS.map((key) => [key, true])));

export interface ClubPlan {
  id: number; versionId: number; version: number; code: string; name: string; isDefault: boolean; isActive: boolean;
  monthlyPrice: number | null; groupQuota: number; channelQuota: number; cardQuota: number; cycleDays: number; benefits: Benefits; subscribers: number;
  /** Cards de cada pacotinho que a pessoa pode dar na live, por ciclo. */
  streamCouponQuota: number; streamStarQuota: number;
  /** O que aparece no perfil de quem assina, nos sites: a imagem ou, sem ela, o emoji. */
  badgeImageUrl: string | null; badgeIcon: string | null;
}
export interface PlanInput {
  name: string; monthlyPrice: number | null; groupQuota: number; channelQuota: number; cycleDays: number; benefits: Benefits;
  /** Skins do Clube por mês no FortCards. Sem ela, fica como está; num plano novo, vale 1. */
  cardQuota?: number;
  /** Sem elas, ficam como estão; num plano novo, valem zero. */
  streamCouponQuota?: number; streamStarQuota?: number;
  /** Sem eles, ficam como estão. */
  badgeImageUrl?: string | null; badgeIcon?: string | null;
}
export interface PlanUpdate extends PlanInput { isActive: boolean; applyToCurrent: boolean }

const IMAGE = /^(\/uploads\/|https:\/\/)\S+$/;
const formatBrl = (value: number): string => `R$ ${value.toFixed(2).replace('.', ',')}`;

const PLANS = `
  SELECT p.id_plan AS id, v.id_plan_version AS "versionId", v.version, p.code, p.name, p.is_default AS "isDefault", p.is_active AS "isActive",
         v.monthly_price::float8 AS "monthlyPrice", v.group_quota AS "groupQuota", v.channel_quota AS "channelQuota", v.card_quota AS "cardQuota", v.stream_coupon_quota AS "streamCouponQuota", v.stream_star_quota AS "streamStarQuota", v.cycle_days AS "cycleDays",
         p.badge_url AS "badgeImageUrl", p.badge_icon AS "badgeIcon",
         '${ALL_BENEFITS}'::jsonb || v.benefits AS benefits,
         (SELECT COUNT(*)::int FROM economy.tb_subscription s JOIN economy.tb_club_plan_version sv ON sv.id_plan_version = s.fk_id_plan_version
          WHERE sv.fk_id_plan = p.id_plan AND s.status = 'active' AND s.end_date >= (CURRENT_TIMESTAMP AT TIME ZONE 'America/Sao_Paulo')::date) AS subscribers
  FROM economy.tb_club_plan p
  JOIN LATERAL (SELECT * FROM economy.tb_club_plan_version WHERE fk_id_plan = p.id_plan ORDER BY version DESC LIMIT 1) v ON TRUE`;

function badgeOf({ badgeImageUrl, badgeIcon }: Pick<PlanInput, 'badgeImageUrl' | 'badgeIcon'>): [string | null, string | null] {
  const [url, icon] = [badgeImageUrl?.trim() || null, badgeIcon?.trim() || null];
  if (url && !IMAGE.test(url)) throw new HttpError(400, 'A imagem do plano precisa ser da biblioteca ou um endereço https.');
  return [url, icon];
}

class ClubPlansService {
  async list(onlyActive = false, db: Queryable = pool): Promise<ClubPlan[]> {
    return (await db.query(`${PLANS} WHERE p.is_active OR NOT $1 ORDER BY p.sort_order, p.id_plan`, [onlyActive])).rows;
  }

  async get(id: number, db: Queryable = pool): Promise<ClubPlan> {
    const plan = (await db.query(`${PLANS} WHERE p.id_plan = $1`, [id])).rows[0];
    if (!plan) throw new HttpError(404, 'Plano não encontrado.');
    return plan;
  }

  async create(input: PlanInput, userId: string): Promise<ClubPlan> {
    const code = input.name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30);
    if (!code) throw new HttpError(400, 'O nome do plano precisa ter letras ou números.');
    return transaction(async (client) => {
      await this.requireMinimum(client, input.monthlyPrice);
      const created = await client.query(
        `INSERT INTO economy.tb_club_plan (code, name, sort_order, badge_url, badge_icon) VALUES ($1, $2, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM economy.tb_club_plan), $3, $4)
         ON CONFLICT (code) DO NOTHING RETURNING id_plan`, [code, input.name.trim(), ...badgeOf(input)]);
      if (!created.rows[0]) throw new HttpError(409, 'Já existe um plano com este nome.');
      await this.publish(client, created.rows[0].id_plan, { ...input, cardQuota: input.cardQuota ?? 1, streamCouponQuota: input.streamCouponQuota ?? 0, streamStarQuota: input.streamStarQuota ?? 0 }, userId);
      return this.get(created.rows[0].id_plan, client);
    });
  }

  /** Mudar preço, cotas ou benefícios cria outra versão. Quem já assina só passa a ela no próximo pagamento, ou agora com `applyToCurrent`. */
  async update(id: number, { cardQuota, streamCouponQuota, streamStarQuota, badgeImageUrl, badgeIcon, ...changes }: PlanUpdate, userId: string): Promise<ClubPlan> {
    return transaction(async (client) => {
      await client.query('SELECT 1 FROM economy.tb_club_plan WHERE id_plan = $1 FOR UPDATE', [id]);
      const current = await this.get(id, client);
      const input = { ...changes, cardQuota: cardQuota ?? current.cardQuota, streamCouponQuota: streamCouponQuota ?? current.streamCouponQuota, streamStarQuota: streamStarQuota ?? current.streamStarQuota };
      if (current.isDefault && !input.isActive) throw new HttpError(409, 'O plano padrão não pode ser desligado.');
      if (current.isDefault && input.monthlyPrice === null) throw new HttpError(400, 'O plano padrão precisa de um preço.');
      if (input.isActive) await this.requireMinimum(client, input.monthlyPrice);
      const badge = badgeOf({ badgeImageUrl: badgeImageUrl === undefined ? current.badgeImageUrl : badgeImageUrl, badgeIcon: badgeIcon === undefined ? current.badgeIcon : badgeIcon });
      await client.query('UPDATE economy.tb_club_plan SET name = $2, is_active = $3, badge_url = $4, badge_icon = $5 WHERE id_plan = $1', [id, input.name.trim(), input.isActive, ...badge]);
      const changed = (['monthlyPrice', 'groupQuota', 'channelQuota', 'cardQuota', 'streamCouponQuota', 'streamStarQuota', 'cycleDays'] as const).some((key) => current[key] !== input[key])
        || BENEFIT_KEYS.some((key) => current.benefits[key] !== input.benefits[key]);
      if (changed) await this.publish(client, id, input, userId);
      const saved = await this.get(id, client);
      if (input.applyToCurrent) {
        await client.query(
          `UPDATE economy.tb_subscription s SET fk_id_plan_version = $2, updated_at = NOW() FROM economy.tb_club_plan_version v
           WHERE v.id_plan_version = s.fk_id_plan_version AND v.fk_id_plan = $1 AND s.status = 'active' AND v.id_plan_version <> $2`, [id, saved.versionId]);
        // Os trechos futuros deste plano também passam à versão nova.
        await client.query(
          `UPDATE economy.tb_subscription s SET updated_at = NOW(), plan_schedule = (
             SELECT JSONB_AGG(CASE WHEN v.fk_id_plan = $1 THEN JSONB_SET(item, '{versionId}', TO_JSONB($2::int)) ELSE item END ORDER BY place)
             FROM JSONB_ARRAY_ELEMENTS(s.plan_schedule) WITH ORDINALITY list(item, place) LEFT JOIN economy.tb_club_plan_version v ON v.id_plan_version = (item->>'versionId')::int)
           WHERE s.status = 'active' AND JSONB_ARRAY_LENGTH(s.plan_schedule) > 0`, [id, saved.versionId]);
      }
      return saved;
    });
  }

  /** Nenhum plano à venda pode custar menos que o valor mínimo. A trava na configuração impede que ele mude no meio. */
  private async requireMinimum(client: PoolClient, price: number | null): Promise<void> {
    if (price === null) return;
    const minimum = (await client.query('SELECT base_value::float8 AS value FROM economy.tb_cash_config FOR SHARE')).rows[0]?.value as number | undefined;
    if (minimum !== undefined && price < minimum) throw new HttpError(400, `O preço do plano não pode ser menor que o valor mínimo (${formatBrl(minimum)}).`);
  }

  /** O valor mínimo só sobe até o preço do plano à venda mais barato. Chame com a configuração já travada. */
  async requireNoPlanBelow(client: PoolClient, minimum: number): Promise<void> {
    const below = (await this.list(true, client)).filter((plan) => plan.monthlyPrice !== null && plan.monthlyPrice < minimum);
    if (!below.length) return;
    const names = below.map((plan) => `${plan.name} (${formatBrl(plan.monthlyPrice!)})`).join(', ');
    throw new HttpError(409, `Há planos mais baratos que ${formatBrl(minimum)}: ${names}. Ajuste o preço deles antes de subir o valor mínimo.`);
  }

  /** Plano de um pagamento: o escolhido, o da última assinatura ou o padrão. */
  async forPayment(db: Queryable, userId: string, planId?: number): Promise<ClubPlan> {
    const last = (await db.query(
      `SELECT v.fk_id_plan AS id FROM economy.tb_subscription s JOIN economy.tb_club_plan_version v ON v.id_plan_version = s.fk_id_plan_version
       WHERE s.fk_id_user = $1 ORDER BY s.end_date DESC, s.id_subscription DESC LIMIT 1`, [userId])).rows[0]?.id as number | undefined;
    const plans = await this.list(false, db);
    const plan = plans.find((item) => item.id === (planId ?? last)) ?? (planId ? undefined : plans.find((item) => item.isDefault));
    if (!plan) throw new HttpError(404, 'Plano não encontrado.');
    if (!plan.isActive && plan.id !== last) throw new HttpError(409, `O plano ${plan.name} não aceita novas assinaturas.`);
    return plan;
  }

  private async publish(client: PoolClient, planId: number, input: Required<Omit<PlanInput, 'badgeImageUrl' | 'badgeIcon'>>, userId: string): Promise<void> {
    const benefits = Object.fromEntries(BENEFIT_KEYS.map((key) => [key, input.benefits[key]]));
    await client.query(
      `INSERT INTO economy.tb_club_plan_version (fk_id_plan, version, monthly_price, group_quota, channel_quota, card_quota, cycle_days, benefits, fk_id_created_by, stream_coupon_quota, stream_star_quota)
       VALUES ($1, (SELECT COALESCE(MAX(version), 0) + 1 FROM economy.tb_club_plan_version WHERE fk_id_plan = $1), $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10)`,
      [planId, input.monthlyPrice, input.groupQuota, input.channelQuota, input.cardQuota, input.cycleDays, JSON.stringify(benefits), userId, input.streamCouponQuota, input.streamStarQuota]);
  }
}

export const clubPlansService = new ClubPlansService();
