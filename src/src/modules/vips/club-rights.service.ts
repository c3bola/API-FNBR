import { pool } from '../../infra/database/postgres.config';
import { Queryable } from '../../infra/database/transaction';
import { TODAY } from '../bots/bots.service';
import { clubSuspended } from '../moderation/in-force';
import { ALL_BENEFITS, BENEFIT_KEYS, BenefitKey, Benefits } from './club-plans.service';

export type PromotionKind = 'group' | 'channel';
export interface QuotaBalance { limit: number; used: number; reserved: number; available: number }
export interface ClubRights {
  /** Nulos para um Super Admin que não assina. */
  subscriptionId: number | null; expiresAt: string | null;
  planId: number; planName: string; planVersionId: number;
  /** O saldo não acumula: volta ao limite em `renewsAt`. */
  cycleStart: string; renewsAt: string; benefits: Benefits; group: QuotaBalance; channel: QuotaBalance;
  /** Skins do Clube por mês no FortCards. Zero sem o benefício. */
  cardQuota: number;
  /** Pacotinhos que a pessoa pode dar na live por ciclo (`cycleStart` a `renewsAt`). Zero sem o benefício `cardsLive`. */
  streamCouponQuota: number; streamStarQuota: number;
  /** Punição em vigor: a assinatura continua, mas nenhum benefício vale. */
  isSuspended: boolean;
  /** Super Admin: vale por todos os planos. */
  isOwner?: boolean;
  /** Planos da assinatura, do atual ao último, quando há mais de um. */
  schedule: { planName: string; until: string }[];
}

/** Estados que ocupam uma unidade sem ainda tê-la gasto. */
export const HELD = `('reserved', 'in_review', 'publishing', 'uncertain')`;

/** Versão contratada; assinaturas gravadas por uma API antiga, sem versão, seguem o plano padrão. */
const VERSION = `
  JOIN LATERAL (
    SELECT v.*, p.name AS plan_name FROM economy.tb_club_plan_version v JOIN economy.tb_club_plan p ON p.id_plan = v.fk_id_plan
    WHERE v.id_plan_version = s.fk_id_plan_version OR (s.fk_id_plan_version IS NULL AND p.is_default) ORDER BY v.version DESC LIMIT 1) pv ON TRUE`;

/** O Super Admin tem os benefícios de todos os planos sem assinar, menos este: nas ações promocionais do Clubinho só entra quem assina. */
const GIVEAWAYS: BenefitKey = 'acoesPromocionais';

/** Condição SQL: é Super Admin, com a conta ativa e sem punição. Calculado, nunca gravado: deixar de ser tira os benefícios na hora. */
const ownerInForce = (userColumn: string) => `EXISTS (
  SELECT 1 FROM iam.tb_user staff JOIN iam.tb_role staff_role ON staff_role.id_role = staff.fk_id_role AND staff_role.is_owner
  WHERE staff.id_user = ${userColumn} AND staff.status = 'active' AND NOT ${clubSuspended('staff.id_user')})`;

/** Condição SQL: assina agora, sem punição. */
export const subscribesNow = (userColumn: string) => `EXISTS (
  SELECT 1 FROM economy.tb_subscription sub WHERE sub.fk_id_user = ${userColumn} AND sub.status = 'active' AND sub.end_date >= ${TODAY}
    AND NOT ${clubSuspended('sub.fk_id_user')})`;

/** Condição SQL: conta como membro do Clubinho, por assinar ou por ser Super Admin. */
export const inClub = (userColumn: string) => `(${ownerInForce(userColumn)} OR ${subscribesNow(userColumn)})`;

/** SQL: os planos que contam para a pessoa agora, como em `plansOf`. */
export const plansIn = (userColumn: string) => `(CASE WHEN ${ownerInForce(userColumn)} THEN ARRAY(SELECT id_plan FROM economy.tb_club_plan)
  ELSE ARRAY(SELECT pv.fk_id_plan FROM economy.tb_subscription s ${VERSION}
    WHERE s.fk_id_user = ${userColumn} AND s.status = 'active' AND s.end_date >= ${TODAY} AND NOT ${clubSuspended('s.fk_id_user')}) END)`;

/**
 * Condição SQL: a pessoa assina agora, não está suspensa e tem o benefício pela versão contratada e pelas exceções dela.
 * Mesma regra de `of` e `holders`, para usar dentro de outra consulta. `benefit` vem de BENEFIT_KEYS, nunca de quem pede.
 */
export const holdsBenefit = (userColumn: string, benefit: BenefitKey) => `(${benefit === GIVEAWAYS ? 'FALSE' : ownerInForce(userColumn)} OR EXISTS (
  SELECT 1 FROM economy.tb_subscription s ${VERSION}
  LEFT JOIN economy.tb_vip_profile vp ON vp.fk_id_user = s.fk_id_user
  WHERE s.fk_id_user = ${userColumn} AND s.status = 'active' AND s.end_date >= ${TODAY} AND NOT ${clubSuspended('s.fk_id_user')}
    AND COALESCE((vp.benefits->>'${benefit}')::boolean, (pv.benefits->>'${benefit}')::boolean, TRUE)))`;

/** SQL: imagem ou ícone do plano que a pessoa assina agora, para o perfil dos sites. Nulo sem assinatura em vigor, sem o benefício `seloPerfil` ou num plano sem os dois. */
export const planBadge = (userColumn: string) => `(SELECT JSON_BUILD_OBJECT('name', plan.name, 'imageUrl', plan.badge_url, 'icon', plan.badge_icon)
  FROM economy.tb_subscription s ${VERSION} JOIN economy.tb_club_plan plan ON plan.id_plan = pv.fk_id_plan
  LEFT JOIN economy.tb_vip_profile vp ON vp.fk_id_user = s.fk_id_user
  WHERE s.fk_id_user = ${userColumn} AND s.status = 'active' AND s.end_date >= ${TODAY} AND NOT ${clubSuspended('s.fk_id_user')}
    AND COALESCE((vp.benefits->>'seloPerfil')::boolean, (pv.benefits->>'seloPerfil')::boolean, TRUE) AND (plan.badge_url IS NOT NULL OR plan.badge_icon IS NOT NULL) ORDER BY s.end_date DESC LIMIT 1)`;

const balance = (limit: number, used: number, reserved: number): QuotaBalance => ({ limit, used, reserved, available: Math.max(0, limit - used - reserved) });

class ClubRightsService {
  /** Assina ou é Super Admin, e não está suspenso por uma punição. */
  async isActive(userId: string, db: Queryable = pool): Promise<boolean> {
    return (await db.query(`SELECT ${inClub('$1::uuid')} AS ok`, [userId])).rows[0].ok;
  }

  /** Planos que contam para a pessoa agora: o contratado ou, para o Super Admin, todos. Vazio para quem não assina ou está suspenso. */
  async plansOf(userId: string, db: Queryable = pool): Promise<number[]> {
    return (await db.query(`SELECT ${plansIn('$1::uuid')} AS plans`, [userId])).rows[0].plans;
  }

  /** Os mesmos planos, só enquanto a pessoa tem o benefício. Sem ele, ela segue as regras de quem não assina. */
  async plansWith(userId: string, benefit: BenefitKey, db: Queryable = pool): Promise<number[]> {
    return await this.has(userId, benefit, db) ? this.plansOf(userId, db) : [];
  }

  /** O que a pessoa pode fazer agora. Nulo para quem não assina nem é Super Admin. */
  async of(userId: string, db: Queryable = pool): Promise<ClubRights | null> {
    const [paid, isOwner] = [await this.paid(userId, db), await db.query(`SELECT ${ownerInForce('$1::uuid')} AS ok`, [userId])];
    return isOwner.rows[0].ok ? this.ownerRights(userId, paid, db) : paid;
  }

  /** Todos os benefícios e a maior cota entre os planos à venda e o da pessoa. Conta por mês do calendário, porque não há ciclo de pagamento. */
  private async ownerRights(userId: string, paid: ClubRights | null, db: Queryable): Promise<ClubRights> {
    const row = (await db.query(
      `WITH plans AS (
         SELECT DISTINCT ON (p.id_plan) p.id_plan, v.id_plan_version, v.group_quota, v.channel_quota, v.card_quota, v.stream_coupon_quota, v.stream_star_quota
         FROM economy.tb_club_plan p JOIN economy.tb_club_plan_version v ON v.fk_id_plan = p.id_plan WHERE p.is_active ORDER BY p.id_plan, v.version DESC
       ), used AS (
         SELECT kind, COUNT(*) FILTER (WHERE status = 'consumed')::int AS used, COUNT(*) FILTER (WHERE status IN ${HELD})::int AS held
         FROM economy.tb_promotion WHERE fk_id_user = $1 AND (created_at AT TIME ZONE 'America/Sao_Paulo')::date >= DATE_TRUNC('month', ${TODAY}::timestamp)::date GROUP BY kind
       )
       SELECT best.id_plan AS "planId", best.id_plan_version AS "planVersionId", (SELECT MAX(group_quota) FROM plans)::int AS "groupLimit",
              (SELECT MAX(channel_quota) FROM plans)::int AS "channelLimit", (SELECT MAX(card_quota) FROM plans)::int AS "cardLimit",
              (SELECT MAX(stream_coupon_quota) FROM plans)::int AS "streamCoupons", (SELECT MAX(stream_star_quota) FROM plans)::int AS "streamStars", DATE_TRUNC('month', ${TODAY}::timestamp)::date::text AS starts,
              (DATE_TRUNC('month', ${TODAY}::timestamp) + INTERVAL '1 month')::date::text AS renews,
              (SELECT COALESCE(JSON_OBJECT_AGG(kind, JSON_BUILD_OBJECT('used', used, 'held', held)), '{}'::json) FROM used) AS usage
       FROM (SELECT * FROM plans ORDER BY group_quota + channel_quota DESC, id_plan LIMIT 1) best`, [userId])).rows[0];
    const quota = (kind: PromotionKind, limit: number) =>
      balance(Math.max(limit, paid?.[kind].limit ?? 0), row.usage[kind]?.used ?? 0, row.usage[kind]?.held ?? 0);
    return {
      isOwner: true, subscriptionId: paid?.subscriptionId ?? null, expiresAt: paid?.expiresAt ?? null, isSuspended: false,
      planId: row.planId, planName: 'Super Admin (todos os planos)', planVersionId: row.planVersionId, cycleStart: row.starts, renewsAt: row.renews,
      benefits: { ...Object.fromEntries(BENEFIT_KEYS.map((key) => [key, true])), [GIVEAWAYS]: paid?.benefits[GIVEAWAYS] ?? false } as Benefits,
      group: quota('group', row.groupLimit), channel: quota('channel', row.channelLimit), cardQuota: Math.max(row.cardLimit, paid?.cardQuota ?? 0),
      streamCouponQuota: Math.max(row.streamCoupons, paid?.streamCouponQuota ?? 0), streamStarQuota: Math.max(row.streamStars, paid?.streamStarQuota ?? 0), schedule: paid?.schedule ?? [],
    };
  }

  /** Só o que veio da assinatura: vigência, plano contratado, exceções individuais e saldo. Nulo para quem não assina. */
  async paid(userId: string, db: Queryable = pool): Promise<ClubRights | null> {
    const result = await db.query(
      `WITH current AS (
         SELECT s.id_subscription, s.end_date, s.plan_schedule, pv.*, '${ALL_BENEFITS}'::jsonb || pv.benefits || COALESCE(vp.benefits, '{}'::jsonb) AS effective,
                s.start_date + GREATEST(0, ${TODAY} - s.start_date) / pv.cycle_days * pv.cycle_days AS cycle_start
         FROM economy.tb_subscription s ${VERSION}
         LEFT JOIN economy.tb_vip_profile vp ON vp.fk_id_user = s.fk_id_user
         WHERE s.fk_id_user = $1 AND s.status = 'active' AND s.end_date >= ${TODAY}
       )
       SELECT c.*, ${clubSuspended('$1')} AS suspended, c.end_date::text AS ends, c.cycle_start::text AS starts,
              (SELECT COALESCE(JSON_AGG(JSON_BUILD_OBJECT('planName', np.name, 'until', item->>'until') ORDER BY place), '[]') FROM JSONB_ARRAY_ELEMENTS(c.plan_schedule) WITH ORDINALITY list(item, place)
                 JOIN economy.tb_club_plan_version nv ON nv.id_plan_version = (item->>'versionId')::int JOIN economy.tb_club_plan np ON np.id_plan = nv.fk_id_plan WHERE (item->>'until')::date >= ${TODAY}) AS schedule, (c.cycle_start + c.cycle_days)::text AS renews,
              COUNT(*) FILTER (WHERE p.kind = 'group' AND p.status = 'consumed')::int AS group_used,
              COUNT(*) FILTER (WHERE p.kind = 'group' AND p.status IN ${HELD})::int AS group_held,
              COUNT(*) FILTER (WHERE p.kind = 'channel' AND p.status = 'consumed')::int AS channel_used,
              COUNT(*) FILTER (WHERE p.kind = 'channel' AND p.status IN ${HELD})::int AS channel_held
       FROM current c LEFT JOIN economy.tb_promotion p ON p.fk_id_subscription = c.id_subscription
         AND (p.created_at AT TIME ZONE 'America/Sao_Paulo')::date >= c.cycle_start
       GROUP BY c.id_subscription, c.end_date, c.plan_schedule, c.id_plan_version, c.fk_id_plan, c.version, c.monthly_price, c.group_quota, c.channel_quota, c.card_quota, c.stream_coupon_quota, c.stream_star_quota, c.cycle_days,
                c.benefits, c.fk_id_created_by, c.created_at, c.plan_name, c.effective, c.cycle_start`, [userId]);
    const row = result.rows[0];
    if (!row) return null;
    const suspended = row.suspended as boolean;
    const quota = (limit: number, used: number, held: number) => ({ ...balance(limit, used, held), ...(suspended && { available: 0 }) });
    return {
      isSuspended: suspended,
      subscriptionId: row.id_subscription, planId: row.fk_id_plan, planName: row.plan_name, planVersionId: row.id_plan_version, expiresAt: row.ends,
      cycleStart: row.starts, renewsAt: row.renews,
      benefits: suspended ? Object.fromEntries(Object.keys(row.effective).map((key) => [key, false])) as unknown as Benefits : row.effective,
      group: quota(row.group_quota, row.group_used, row.group_held), channel: quota(row.channel_quota, row.channel_used, row.channel_held),
      cardQuota: suspended || !row.effective.receberCards ? 0 : row.card_quota,
      streamCouponQuota: suspended || !row.effective.cardsLive ? 0 : row.stream_coupon_quota, streamStarQuota: suspended || !row.effective.cardsLive ? 0 : row.stream_star_quota, schedule: row.schedule,
    };
  }

  async has(userId: string, benefit: BenefitKey, db: Queryable = pool): Promise<boolean> {
    return Boolean((await this.of(userId, db))?.benefits[benefit]);
  }

  /** Assinantes vigentes e Super Admins, sem punição, com Telegram e com o benefício ligado. */
  async holders(benefit: BenefitKey, db: Queryable = pool): Promise<{ userId: string; telegramId: number }[]> {
    return (await db.query(
      `SELECT p.id_user AS "userId", p.telegram_id::float8 AS "telegramId" FROM iam.vw_user_profile p
       WHERE p.telegram_id IS NOT NULL AND p.status = 'active' AND ${holdsBenefit('p.id_user', benefit)}`)).rows;
  }
}

export const clubRightsService = new ClubRightsService();
