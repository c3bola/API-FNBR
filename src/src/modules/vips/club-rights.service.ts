import { pool } from '../../infra/database/postgres.config';
import { Queryable } from '../../infra/database/transaction';
import { TODAY } from '../bots/bots.service';
import { clubSuspended } from '../moderation/in-force';
import { ALL_BENEFITS, BenefitKey, Benefits } from './club-plans.service';

export type PromotionKind = 'group' | 'channel';
export interface QuotaBalance { limit: number; used: number; reserved: number; available: number }
export interface ClubRights {
  subscriptionId: number; planId: number; planName: string; planVersionId: number; expiresAt: string;
  /** O saldo não acumula: volta ao limite em `renewsAt`. */
  cycleStart: string; renewsAt: string; benefits: Benefits; group: QuotaBalance; channel: QuotaBalance;
  /** Punição em vigor: a assinatura continua, mas nenhum benefício vale. */
  isSuspended: boolean;
}

/** Estados que ocupam uma unidade sem ainda tê-la gasto. */
export const HELD = `('reserved', 'in_review', 'publishing', 'uncertain')`;

/** Versão contratada; assinaturas gravadas por uma API antiga, sem versão, seguem o plano padrão. */
const VERSION = `
  JOIN LATERAL (
    SELECT v.*, p.name AS plan_name FROM economy.tb_club_plan_version v JOIN economy.tb_club_plan p ON p.id_plan = v.fk_id_plan
    WHERE v.id_plan_version = s.fk_id_plan_version OR (s.fk_id_plan_version IS NULL AND p.is_default) ORDER BY v.version DESC LIMIT 1) pv ON TRUE`;

/**
 * Condição SQL: a pessoa assina agora, não está suspensa e tem o benefício pela versão contratada e pelas exceções dela.
 * Mesma regra de `of` e `holders`, para usar dentro de outra consulta. `benefit` vem de BENEFIT_KEYS, nunca de quem pede.
 */
export const holdsBenefit = (userColumn: string, benefit: BenefitKey) => `EXISTS (
  SELECT 1 FROM economy.tb_subscription s ${VERSION}
  LEFT JOIN economy.tb_vip_profile vp ON vp.fk_id_user = s.fk_id_user
  WHERE s.fk_id_user = ${userColumn} AND s.status = 'active' AND s.end_date >= ${TODAY} AND NOT ${clubSuspended('s.fk_id_user')}
    AND COALESCE((vp.benefits->>'${benefit}')::boolean, (pv.benefits->>'${benefit}')::boolean, TRUE))`;

const balance = (limit: number, used: number, reserved: number): QuotaBalance => ({ limit, used, reserved, available: Math.max(0, limit - used - reserved) });

class ClubRightsService {
  /** Assina e não está suspenso por uma punição. */
  async isActive(userId: string, db: Queryable = pool): Promise<boolean> {
    return Boolean((await db.query(
      `SELECT 1 FROM economy.tb_subscription s WHERE s.fk_id_user = $1 AND s.status = 'active' AND s.end_date >= ${TODAY} AND NOT ${clubSuspended('s.fk_id_user')}`,
      [userId])).rows[0]);
  }

  /** O que a pessoa pode fazer agora: vigência, plano contratado, exceções individuais e saldo. Nulo para quem não assina. */
  async of(userId: string, db: Queryable = pool): Promise<ClubRights | null> {
    const result = await db.query(
      `WITH current AS (
         SELECT s.id_subscription, s.end_date, pv.*, '${ALL_BENEFITS}'::jsonb || pv.benefits || COALESCE(vp.benefits, '{}'::jsonb) AS effective,
                s.start_date + GREATEST(0, ${TODAY} - s.start_date) / pv.cycle_days * pv.cycle_days AS cycle_start
         FROM economy.tb_subscription s ${VERSION}
         LEFT JOIN economy.tb_vip_profile vp ON vp.fk_id_user = s.fk_id_user
         WHERE s.fk_id_user = $1 AND s.status = 'active' AND s.end_date >= ${TODAY}
       )
       SELECT c.*, ${clubSuspended('$1')} AS suspended, c.end_date::text AS ends, c.cycle_start::text AS starts, (c.cycle_start + c.cycle_days)::text AS renews,
              COUNT(*) FILTER (WHERE p.kind = 'group' AND p.status = 'consumed')::int AS group_used,
              COUNT(*) FILTER (WHERE p.kind = 'group' AND p.status IN ${HELD})::int AS group_held,
              COUNT(*) FILTER (WHERE p.kind = 'channel' AND p.status = 'consumed')::int AS channel_used,
              COUNT(*) FILTER (WHERE p.kind = 'channel' AND p.status IN ${HELD})::int AS channel_held
       FROM current c LEFT JOIN economy.tb_promotion p ON p.fk_id_subscription = c.id_subscription
         AND (p.created_at AT TIME ZONE 'America/Sao_Paulo')::date >= c.cycle_start
       GROUP BY c.id_subscription, c.end_date, c.id_plan_version, c.fk_id_plan, c.version, c.monthly_price, c.group_quota, c.channel_quota, c.cycle_days,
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
    };
  }

  async has(userId: string, benefit: BenefitKey, db: Queryable = pool): Promise<boolean> {
    return Boolean((await this.of(userId, db))?.benefits[benefit]);
  }

  /** Assinantes vigentes, sem punição, com Telegram e com o benefício ligado. */
  async holders(benefit: BenefitKey, db: Queryable = pool): Promise<{ userId: string; telegramId: number }[]> {
    return (await db.query(
      `SELECT s.fk_id_user AS "userId", p.telegram_id::float8 AS "telegramId"
       FROM economy.tb_subscription s ${VERSION}
       JOIN iam.vw_user_profile p ON p.id_user = s.fk_id_user AND p.telegram_id IS NOT NULL AND p.status = 'active'
       LEFT JOIN economy.tb_vip_profile vp ON vp.fk_id_user = s.fk_id_user
       WHERE s.status = 'active' AND s.end_date >= ${TODAY} AND NOT ${clubSuspended('s.fk_id_user')}
         AND COALESCE((vp.benefits->>$1)::boolean, (pv.benefits->>$1)::boolean, TRUE)`, [benefit])).rows;
  }
}

export const clubRightsService = new ClubRightsService();
