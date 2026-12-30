import { PoolClient } from 'pg';
import { pool } from '../../infra/database/postgres.config';
import { Queryable, transaction } from '../../infra/database/transaction';
import { callGateway } from '../../shared/gateway-client';
import { HttpError } from '../../shared/http';
import { TODAY } from '../bots/bots.service';
import { clubSuspended } from '../moderation/in-force';
import { ALL_BENEFITS, BenefitKey, ClubPlan, clubPlansService } from './club-plans.service';
import { clubRightsService } from './club-rights.service';
import { addPlanDays, applyUpgrade, DAYS_PER_MONTH, Segment } from './club-timeline';
import { planRef, UpgradeOption, upgradeOptions } from './club-upgrades';
import { promotionsService } from './promotions.service';

const EXPIRING_DAYS = 7;
const NOTICE_DAYS = 3;
const DAY_MS = 86_400_000;

export interface NewPayment {
  userId: string;
  registeredBy: string | null;
  amount?: number;
  months?: number;
  startDate?: string;
  endDate?: string;
  paymentMethod?: string;
  /** Sem plano, vale o da última assinatura ou o padrão. */
  planId?: number;
  receiptFileId?: string;
  receiptUniqueId?: string;
  /** Verdadeiro quando registrado automaticamente pelo fluxo do Mercado Pago. */
  isAutomatic?: boolean;
  /** Verdadeiro quando o pagamento ficou com plano a definir junto à equipe. */
  planPending?: boolean;
  /** ID do pagamento no Mercado Pago, impedindo registro duplicado. */
  mpPaymentId?: string | null;
  /** Troca para um plano mais caro por `months` meses, ou por tudo o que falta. Exige `planId` e não muda a validade. */
  isUpgrade?: boolean;
  /** Preço travado no pedido de upgrade. */
  agreedPrice?: number;
}

/** O que `plan_schedule` guarda. */
interface ScheduleItem { versionId: number | null; until: string }

interface CashConfig { baseValue: number; rafflePercent: number; communityPercent: number; pixKey: string | null; pixHolder: string | null }

const SUBSCRIPTION_STATUS = `
  CASE WHEN s.status <> 'active' OR s.end_date < ${TODAY} THEN 'Inativo'
       WHEN s.end_date <= ${TODAY} + ${EXPIRING_DAYS} THEN 'Expirando' ELSE 'Ativo' END`;

/** Cada assinante aparece uma vez, com a assinatura mais recente. Benefícios ausentes do perfil valem como ligados. */
const VIPS = `
  SELECT p.id_user AS id, p.telegram_id::float8 AS "telegramId", p.name, p.username, p.avatar_url AS avatar, s.id_subscription AS "subscriptionId",
         ROUND(COALESCE(last.amount_paid / last.months_added, 0), 2)::float8 AS "monthlyAmount",
         ${SUBSCRIPTION_STATUS} AS status, s.start_date::text AS "startedAt", s.end_date::text AS "expiresAt", v.custom_tag AS "customTag",
         json_build_object('id', plan.fk_id_plan, 'name', plan.name) AS plan,
         '${ALL_BENEFITS}'::jsonb || plan.benefits || COALESCE(v.benefits, '{}'::jsonb) AS benefits,
         ${clubSuspended('s.fk_id_user')} AS "isSuspended"
  FROM (SELECT DISTINCT ON (fk_id_user) * FROM economy.tb_subscription ORDER BY fk_id_user, (status = 'active') DESC, end_date DESC, id_subscription DESC) s
  JOIN iam.vw_user_profile p ON p.id_user = s.fk_id_user
  LEFT JOIN economy.tb_vip_profile v ON v.fk_id_user = s.fk_id_user
  JOIN LATERAL (SELECT pv.fk_id_plan, pv.benefits, pl.name FROM economy.tb_club_plan_version pv JOIN economy.tb_club_plan pl ON pl.id_plan = pv.fk_id_plan
                WHERE pv.id_plan_version = s.fk_id_plan_version OR (s.fk_id_plan_version IS NULL AND pl.is_default) ORDER BY pv.version DESC LIMIT 1) plan ON TRUE
  LEFT JOIN LATERAL (SELECT amount_paid, months_added FROM economy.tb_subscription_transaction t
                     WHERE t.fk_id_subscription = s.id_subscription AND NOT t.is_upgrade ORDER BY id_transaction DESC LIMIT 1) last ON TRUE`;

class VipsService {
  async list(status?: string) {
    const result = await pool.query(`SELECT * FROM (${VIPS}) v WHERE $1::text IS NULL OR v.status = $1 ORDER BY v."expiresAt" DESC, v.name`, [status ?? null]);
    return result.rows;
  }

  async overview() {
    const data = await this.list();
    const revenue = await pool.query(
      `SELECT COALESCE(SUM(amount_paid), 0)::float8 AS total FROM economy.tb_subscription_transaction
       WHERE DATE_TRUNC('month', payment_date AT TIME ZONE 'America/Sao_Paulo') = DATE_TRUNC('month', ${TODAY}::timestamp)`);
    const count = (status: string) => data.filter((vip) => vip.status === status).length;
    const active = count('Ativo') + count('Expirando');
    return {
      data,
      // Quem deixou de assinar continua na lista para renovar e consultar o histórico, mas não conta como membro.
      stats: { total: active, active, expiring: count('Expirando'), former: count('Inativo'), revenue: revenue.rows[0].total },
    };
  }

  async get(userId: string, db: Queryable = pool) {
    const result = await db.query(`${VIPS} WHERE p.id_user = $1`, [userId]);
    if (!result.rows[0]) throw new HttpError(404, 'Esta pessoa nunca assinou o Clubinho.');
    return result.rows[0];
  }

  /**
   * De quem o bot cuida do título: quem assina ou já assinou e os Super Admins, que o têm sem assinar. Um Super Admin aparece uma vez,
   * sempre com os benefícios ligados.
   */
  async titleHolders() {
    const owners = (await pool.query(
      `SELECT p.id_user AS id, p.telegram_id::float8 AS "telegramId", p.name, v.custom_tag AS "customTag", ${clubSuspended('p.id_user')} AS "isSuspended"
       FROM iam.vw_user_profile p LEFT JOIN economy.tb_vip_profile v ON v.fk_id_user = p.id_user
       WHERE p.is_owner AND p.status = 'active' AND p.telegram_id IS NOT NULL ORDER BY p.name`)).rows;
    const ids = new Set(owners.map((owner) => owner.id));
    const members = (await this.list()).filter((vip) => vip.telegramId && !ids.has(vip.id));
    return [
      ...owners.map(({ id: _id, ...owner }) => ({ ...owner, status: 'Ativo', benefits: JSON.parse(ALL_BENEFITS), isOwner: true })),
      ...members.map(({ telegramId, name, customTag, isSuspended, status, benefits }) => ({ telegramId, name, customTag, isSuspended, status, benefits, isOwner: false })),
    ];
  }

  /** Assinatura vigente ou Super Admin, sem punição: é o que abre comandos e benefícios. */
  isSubscriber(userId: string, db: Queryable = pool): Promise<boolean> {
    return clubRightsService.isActive(userId, db);
  }

  /** Trechos da assinatura vigente a partir de hoje. Vazio para quem não assina. */
  private async timeline(userId: string, db: Queryable): Promise<{ today: string; subscriptionId: number | null; segments: Segment[] }> {
    const row = (await db.query(
      `SELECT ${TODAY}::text AS today, s.id_subscription AS id, s.end_date::text AS ends, s.plan_schedule AS schedule, s.fk_id_plan_version AS "versionId"
       FROM (SELECT 1) one LEFT JOIN economy.tb_subscription s ON s.fk_id_user = $1 AND s.status = 'active' AND s.end_date >= ${TODAY}`, [userId])).rows[0];
    if (!row.id) return { today: row.today, subscriptionId: null, segments: [] };
    const saved = (row.schedule as ScheduleItem[]).length ? row.schedule as ScheduleItem[] : [{ versionId: row.versionId as number | null, until: row.ends as string }];
    // O último trecho vai sempre até o vencimento, mesmo que a equipe o tenha mudado.
    const items = saved.filter(({ until }, index) => until >= row.today && (index === 0 || saved[index - 1].until < row.ends));
    const kept = items.length ? items : [saved.at(-1)!];
    const versions = (await db.query(
      `SELECT v.id_plan_version AS "versionId", v.fk_id_plan AS "planId", v.monthly_price::float8 AS price, p.is_default AND v.version = MAX(v.version) OVER (PARTITION BY p.id_plan) AS fallback
       FROM economy.tb_club_plan_version v JOIN economy.tb_club_plan p ON p.id_plan = v.fk_id_plan`)).rows;
    let from = Date.parse(row.today);
    const segments = kept.map(({ versionId, until }, index) => {
      const { planId, price, versionId: known } = versions.find((item) => versionId === null ? item.fallback : item.versionId === versionId);
      const end = Date.parse(index === kept.length - 1 || until > row.ends ? row.ends : until);
      const days = Math.round((end - from) / DAY_MS);
      from = end;
      return { planId, price, versionId: known, days };
    });
    return { today: row.today, subscriptionId: row.id, segments };
  }

  private async saveTimeline(db: Queryable, subscriptionId: number, segments: Segment[]): Promise<void> {
    let days = 0;
    const offsets = segments.map((item) => ({ versionId: item.versionId, days: days += item.days }));
    await db.query(
      `UPDATE economy.tb_subscription SET fk_id_plan_version = $2, updated_at = NOW(),
         plan_schedule = CASE WHEN JSONB_ARRAY_LENGTH($3::jsonb) < 2 THEN '[]'::jsonb ELSE
           (SELECT JSONB_AGG(JSONB_BUILD_OBJECT('versionId', (item->'versionId'), 'until', (${TODAY} + (item->>'days')::int)::text) ORDER BY place) FROM JSONB_ARRAY_ELEMENTS($3::jsonb) WITH ORDINALITY list(item, place)) END
       WHERE id_subscription = $1`, [subscriptionId, segments[0].versionId, JSON.stringify(offsets)]);
  }

  /** Quem terminou os meses de um plano passa ao seguinte. Repetir não muda nada. */
  async advancePlans(): Promise<number> {
    const due = (await pool.query(
      `SELECT fk_id_user AS id FROM economy.tb_subscription
       WHERE status = 'active' AND end_date >= ${TODAY} AND JSONB_ARRAY_LENGTH(plan_schedule) > 0 AND (plan_schedule->0->>'until')::date < ${TODAY}`)).rows;
    for (const { id } of due) {
      await transaction(async (client) => {
        await client.query('SELECT 1 FROM iam.tb_user WHERE id_user = $1 FOR UPDATE', [id]);
        await this.advance(client, id);
      });
    }
    return due.length;
  }

  private async advance(client: PoolClient, userId: string): Promise<void> {
    const { subscriptionId, segments } = await this.timeline(userId, client);
    if (!subscriptionId) return;
    const before = await clubRightsService.paid(userId, client);
    if (before!.planVersionId === segments[0].versionId) return;
    await this.saveTimeline(client, subscriptionId, segments);
    const { name } = await clubPlansService.get(segments[0].planId, client);
    await this.recordChange(client, userId, 'plan', name, null, null, 'Fim dos meses do plano anterior');
  }

  /** Planos maiores e o preço de cada quantidade de meses. Vazio para quem não assina. */
  async upgrades(userId: string, db: Queryable = pool): Promise<UpgradeOption[]> {
    const { today, segments } = await this.timeline(userId, db);
    return segments.length ? upgradeOptions(segments, today, await clubPlansService.list(true, db)) : [];
  }

  /** Cobra a diferença dos meses escolhidos, ou de tudo o que falta. O pagamento automático precisa cobrir o preço; a equipe pode combinar outro valor. */
  private async registerUpgrade(client: PoolClient, input: NewPayment) {
    if (!input.planId) throw new HttpError(400, 'Escolha o plano do upgrade.');
    const option = (await this.upgrades(input.userId, client)).find((item) => item.planId === input.planId);
    if (!option) throw new HttpError(409, 'Este upgrade não está disponível: é preciso ter uma assinatura vigente em um plano mais barato.');
    // Com menos tempo do que o pedido, por ter passado algum dia, vale tudo o que falta.
    const period = option.periods.find((item) => item.months === (input.months ?? option.months)) ?? option;
    const amount = input.amount ?? period.price;
    if (input.isAutomatic && amount + 0.001 < Math.min(period.price, input.agreedPrice ?? Infinity)) throw new HttpError(409, `O upgrade para ${option.planName} custa mais do que o valor pago.`);
    const plan = await clubPlansService.forPayment(client, input.userId, input.planId);
    const { subscriptionId, segments } = await this.timeline(input.userId, client);
    await this.saveTimeline(client, subscriptionId!, applyUpgrade(segments, planRef(plan), period.days));
    await this.recordChange(client, input.userId, 'plan', plan.name, null, input.registeredBy, `Upgrade de plano por ${period.days} dias`);
    return { subscriptionId: subscriptionId!, start: null, end: period.endDate, months: period.months, amount, plan };
  }

  /**
   * Leva o Clubinho de uma conta para a que fica com ela, na transação da união: assinatura, pagamentos, contas de onde saem os Pix e exceções.
   * Com as duas assinando, os dias que faltam se somam, cada um no plano em que foi pago. Diz se a assinatura vigente veio da outra conta.
   */
  async absorb(client: PoolClient, from: string, into: string): Promise<boolean> {
    const both = [from, into];
    await client.query(
      `UPDATE economy.tb_subscription SET status = 'expired', updated_at = NOW() WHERE fk_id_user = ANY($1::uuid[]) AND status = 'active' AND end_date < ${TODAY}`, [both]);
    const [brought, own] = [await this.timeline(from, client), await this.timeline(into, client)];
    if (brought.subscriptionId && own.subscriptionId) {
      const segments = brought.segments.reduce((list, item) => addPlanDays(list, item, item.days), own.segments);
      await client.query(`UPDATE economy.tb_subscription SET status = 'cancelled', cancel_reason = 'Somada à assinatura da conta com que foi unida', updated_at = NOW() WHERE id_subscription = $1`, [brought.subscriptionId]);
      await client.query(`UPDATE economy.tb_subscription SET end_date = ${TODAY} + $2::int, expiry_notified_at = NULL WHERE id_subscription = $1`,
        [own.subscriptionId, segments.reduce((sum, item) => sum + item.days, 0)]);
      if (segments.length) await this.saveTimeline(client, own.subscriptionId, segments);
    }
    await client.query(
      `INSERT INTO economy.tb_vip_profile AS mine (fk_id_user, custom_tag, benefits) SELECT $2, custom_tag, benefits FROM economy.tb_vip_profile WHERE fk_id_user = $1
       ON CONFLICT (fk_id_user) DO UPDATE SET custom_tag = COALESCE(mine.custom_tag, EXCLUDED.custom_tag), benefits = EXCLUDED.benefits || mine.benefits, updated_at = NOW()`, both);
    // Um pedido de upgrade foi calculado sobre a assinatura de antes.
    await client.query(`UPDATE economy.tb_club_upgrade_order SET status = 'cancelled', updated_at = NOW() WHERE fk_id_user = ANY($1::uuid[]) AND status = 'pending'`, [brought.subscriptionId ? both : [from]]);
    for (const table of ['tb_subscription', 'tb_promotion', 'tb_club_change', 'tb_club_upgrade_order', 'tb_mp_pix_payment', 'tb_mp_payer_account']) {
      await client.query(`UPDATE economy.${table} SET fk_id_user = $2 WHERE fk_id_user = $1`, both);
    }
    return Boolean(brought.subscriptionId);
  }

  /** Sem período informado, soma 30 dias por mês pago ao fim da assinatura vigente ou a partir de hoje. */
  async registerPayment(input: NewPayment) {
    return transaction(async (client) => (await this.registerPaymentInTransaction(client, input)).vip);
  }

  /** Versão que participa de uma transação existente e devolve também o ID da transação criada. */
  async registerPaymentInTransaction(client: PoolClient, input: NewPayment) {
    await client.query('SELECT 1 FROM iam.tb_user WHERE id_user = $1 FOR UPDATE', [input.userId]);
    await client.query(
      `UPDATE economy.tb_subscription SET status = 'expired', updated_at = NOW() WHERE fk_id_user = $1 AND status = 'active' AND end_date < ${TODAY}`, [input.userId]);
    const current = await client.query(
      `SELECT id_subscription FROM economy.tb_subscription WHERE fk_id_user = $1 AND status = 'active'`, [input.userId]);
    const subscriptionId = current.rows[0]?.id_subscription as number | undefined;
    if (input.isUpgrade) return this.savePayment(client, input, await this.registerUpgrade(client, input));

    const requested = input.months ?? (input.endDate ? null : 1);
    const period = await client.query(
      `SELECT start_date::text AS start, end_date::text AS end, (end_date - start_date) AS days FROM (
         SELECT start_date, COALESCE($2::date, start_date + $3::int * ${DAYS_PER_MONTH}) AS end_date FROM (
           SELECT COALESCE($1::date, (SELECT end_date FROM economy.tb_subscription WHERE id_subscription = $4), ${TODAY}) AS start_date) s) p`,
      [input.startDate ?? null, input.endDate ?? null, requested, subscriptionId ?? null]);
    const { start, end, days } = period.rows[0];
    if (days <= 0) throw new HttpError(400, 'O fim da assinatura deve ser depois do início.');
    const months = requested ?? Math.ceil(days / DAYS_PER_MONTH);
    const plan = await clubPlansService.forPayment(client, input.userId, input.planId);
    const amount = input.amount ?? (plan.monthlyPrice === null ? null : plan.monthlyPrice * months);
    if (amount === null) throw new HttpError(400, `O plano ${plan.name} ainda não tem preço. Informe o valor pago.`);
    const before = await clubRightsService.paid(input.userId, client);
    const { segments } = await this.timeline(input.userId, client);

    const saved = subscriptionId
      ? await client.query(
        `UPDATE economy.tb_subscription s SET end_date = GREATEST(s.end_date, $2::date), expiry_notified_at = NULL, updated_at = NOW()
         FROM (SELECT id_subscription, end_date FROM economy.tb_subscription WHERE id_subscription = $1) old
         WHERE s.id_subscription = old.id_subscription RETURNING s.id_subscription, (s.end_date - old.end_date)::int AS added`, [subscriptionId, end])
      : await client.query(
        'INSERT INTO economy.tb_subscription (fk_id_user, start_date, end_date, fk_id_plan_version) VALUES ($1, $2, $3, $4) RETURNING id_subscription',
        [input.userId, start, end, plan.versionId]);
    if (subscriptionId) {
      const { added } = saved.rows[0];
      // Sem tempo a mais, a equipe está corrigindo o plano da assinatura inteira.
      await this.saveTimeline(client, subscriptionId, added > 0 ? addPlanDays(segments, planRef(plan), added) : [{ ...planRef(plan), days: 0 }]);
    }
    const now = await clubRightsService.paid(input.userId, client);
    if (before && now && before.planId !== now.planId) {
      await this.recordChange(client, input.userId, 'plan', plan.name, null, input.registeredBy, input.isAutomatic ? 'Troca no pagamento automático' : 'Troca no pagamento');
    }
    return this.savePayment(client, input, { subscriptionId: saved.rows[0].id_subscription, start, end, months, amount, plan });
  }

  /** Grava o pagamento de uma assinatura já atualizada. Sem início, vale hoje. */
  private async savePayment(client: PoolClient, input: NewPayment,
    { subscriptionId, start, end, months, amount, plan }: { subscriptionId: number; start: string | null; end: string; months: number; amount: number; plan: ClubPlan }) {
    if (input.mpPaymentId) {
      const existing = await client.query('SELECT 1 FROM economy.tb_subscription_transaction WHERE mp_payment_id = $1', [input.mpPaymentId]);
      if (existing.rowCount) throw new HttpError(409, 'Este pagamento do Mercado Pago já foi registrado.');
    }
    const payment = await client.query(
      `INSERT INTO economy.tb_subscription_transaction
         (fk_id_subscription, fk_id_registered_by, amount_paid, months_added, start_date, end_date, payment_method, receipt_file_id, receipt_file_unique_id, fk_id_plan_version, is_automatic, plan_pending, mp_payment_id, is_upgrade)
       VALUES ($1, $2, $3, $4, COALESCE($5::date, ${TODAY}), $6, $7, $8, $9, $10, $11, $12, $13, $14)
       ON CONFLICT (receipt_file_unique_id) DO NOTHING RETURNING id_transaction, start_date::text AS start`,
      [subscriptionId, input.registeredBy, amount, months, start, end, input.paymentMethod || 'pix',
        input.receiptFileId ?? null, input.receiptUniqueId ?? null, plan.versionId,
        Boolean(input.isAutomatic), Boolean(input.planPending), input.mpPaymentId ?? null, Boolean(input.isUpgrade)]);
    if (!payment.rows[0]) throw new HttpError(409, 'Este comprovante já foi registrado.');
    return {
      vip: await this.get(input.userId, client),
      transactionId: Number(payment.rows[0].id_transaction),
      startDate: payment.rows[0].start as string,
      endDate: end,
      months,
      amount,
      plan,
    };
  }

  async payments(userId: string) {
    const result = await pool.query(
      `SELECT t.id_transaction AS id, t.amount_paid::float8 AS amount, t.months_added AS months, t.start_date::text AS "startDate",
              t.end_date::text AS "endDate", t.payment_method AS "paymentMethod", t.payment_date AS "paidAt", p.name AS "planName",
              t.is_automatic AS "isAutomatic", t.plan_pending AS "planPending", t.mp_payment_id AS "mpPaymentId", t.is_upgrade AS "isUpgrade"
       FROM economy.tb_subscription_transaction t JOIN economy.tb_subscription s ON s.id_subscription = t.fk_id_subscription
       LEFT JOIN economy.tb_club_plan_version v ON v.id_plan_version = t.fk_id_plan_version LEFT JOIN economy.tb_club_plan p ON p.id_plan = v.fk_id_plan
       WHERE s.fk_id_user = $1 ORDER BY t.payment_date DESC`, [userId]);
    return result.rows;
  }

  async update(userId: string, input: { expiresAt?: string; customTag?: string | null }) {
    if (input.expiresAt) {
      const result = await pool.query(
        `UPDATE economy.tb_subscription SET end_date = $2, expiry_notified_at = NULL, updated_at = NOW()
         WHERE fk_id_user = $1 AND status = 'active' AND start_date <= $2::date`, [userId, input.expiresAt]);
      if (!result.rowCount) throw new HttpError(409, 'Não há assinatura ativa que aceite esta data.');
    }
    if (input.customTag !== undefined) await this.saveTag(userId, input.customTag);
    return this.get(userId);
  }

  async registerPaymentFromPanel(input: NewPayment) {
    const vip = await this.registerPayment(input);
    await this.applyOnTelegram(vip);
    return vip;
  }

  /** O pagamento já está salvo: uma falha aqui só atrasa o título até a próxima sincronização. */
  async applyOnTelegram(vip: { telegramId?: number | null; customTag?: string | null }, isFromSite = false): Promise<void> {
    if (!vip.telegramId) return;
    // `notify`: a pessoa recebe no privado a validade, os dias restantes, os benefícios e o link do Clubinho.
    await callGateway('/internal/subscriptions/apply', { telegramUserId: vip.telegramId, customTag: vip.customTag, notify: true, ...(isFromSite && { isFromSite }) })
      .catch((error) => console.warn('[Vips] Pagamento salvo, mas a aplicação do título no Telegram falhou:', error instanceof Error ? error.message : error));
  }

  async updateFromPanel(userId: string, { planId, ...input }: { expiresAt?: string; customTag?: string | null; planId?: number }, changedBy: string) {
    if (planId) await this.changePlan(userId, planId, changedBy);
    const vip = await this.update(userId, input);
    if (input.customTag !== undefined && vip.telegramId && vip.status !== 'Inativo') {
      await callGateway('/internal/subscriptions/apply', { telegramUserId: vip.telegramId, customTag: vip.customTag })
        .catch((error) => console.warn('[Vips] Tag salva, mas a atualização no Telegram falhou:', error instanceof Error ? error.message : error));
    }
    return vip;
  }

  async syncTelegram() {
    return callGateway<{ promoted: number; revoked: number; failed: number }>('/internal/subscriptions/sync', {});
  }

  async saveTag(userId: string, tag: string | null): Promise<void> {
    await pool.query(
      `INSERT INTO economy.tb_vip_profile (fk_id_user, custom_tag) VALUES ($1, $2)
       ON CONFLICT (fk_id_user) DO UPDATE SET custom_tag = EXCLUDED.custom_tag, updated_at = NOW()`, [userId, tag?.trim() || null]);
  }

  /** Troca o plano sem pagamento. O ciclo continua: o que já foi usado conta no novo limite. */
  private async changePlan(userId: string, planId: number, changedBy: string): Promise<void> {
    await transaction(async (client) => {
      const plan = await clubPlansService.forPayment(client, userId, planId);
      const result = await client.query(
        `UPDATE economy.tb_subscription SET fk_id_plan_version = $2, plan_schedule = '[]', updated_at = NOW() WHERE fk_id_user = $1 AND status = 'active'`, [userId, plan.versionId]);
      if (!result.rowCount) throw new HttpError(409, 'Não há assinatura ativa para trocar de plano.');
      await this.recordChange(client, userId, 'plan', plan.name, null, changedBy, null);
    });
  }

  private async recordChange(
    db: Queryable, userId: string, kind: 'plan' | 'benefit', item: string, isActive: boolean | null, changedBy: string | null, reason: string | null,
  ): Promise<void> {
    await db.query('INSERT INTO economy.tb_club_change (fk_id_user, kind, item, is_active, fk_id_changed_by, reason) VALUES ($1, $2, $3, $4, $5, $6)',
      [userId, kind, item, isActive, changedBy, reason]);
  }

  /** Plano, saldo, divulgações e alterações de uma pessoa, para o painel. */
  async usage(userId: string) {
    const [rights, promotions, changes] = await Promise.all([
      clubRightsService.of(userId), promotionsService.list({ userId }),
      pool.query(
        `SELECT c.id_change::int AS id, c.kind, c.item, c.is_active AS "isActive", c.reason, p.name AS "changedBy", c.created_at AS "createdAt"
         FROM economy.tb_club_change c LEFT JOIN iam.vw_user_profile p ON p.id_user = c.fk_id_changed_by
         WHERE c.fk_id_user = $1 ORDER BY c.created_at DESC LIMIT 50`, [userId])]);
    return { rights, promotions, changes: changes.rows };
  }

  async setBenefit(userId: string, benefit: BenefitKey, isActive: boolean, changedBy: string, reason?: string | null) {
    await this.get(userId);
    await this.recordChange(pool, userId, 'benefit', benefit, isActive, changedBy, reason?.trim() || null);
    await pool.query(
      `INSERT INTO economy.tb_vip_profile (fk_id_user, benefits) VALUES ($1, jsonb_build_object($2::text, $3::boolean))
       ON CONFLICT (fk_id_user) DO UPDATE SET benefits = tb_vip_profile.benefits || EXCLUDED.benefits, updated_at = NOW()`, [userId, benefit, isActive]);
    return this.get(userId);
  }

  async cancel(userId: string, reason: string | undefined, db: Queryable = pool) {
    const result = await db.query(
      `UPDATE economy.tb_subscription SET status = 'cancelled', cancel_reason = $2, updated_at = NOW()
       WHERE fk_id_user = $1 AND status = 'active'`, [userId, reason || null]);
    if (!result.rowCount) throw new HttpError(409, 'Não há assinatura ativa para cancelar.');
    return this.get(userId, db);
  }

  /**
   * Cancelamento pelo painel. O gateway retira o título na hora; se estiver fora do ar, a assinatura
   * continua na fila da rotina diária, que repete a remoção até confirmar.
   */
  async cancelFromPanel(userId: string, reason?: string) {
    const vip = await this.cancel(userId, reason);
    if (vip.telegramId) {
      await callGateway('/internal/subscriptions/revoke', { subscriptionId: vip.subscriptionId, telegramUserId: vip.telegramId })
        .catch(() => console.warn('[Vips] A remoção do título ficou para a rotina diária.'));
    }
    return vip;
  }

  /** Vence o que passou da data e devolve quem precisa ser avisado ou perder o título. */
  async daily() {
    await this.advancePlans();
    await pool.query(`UPDATE economy.tb_subscription SET status = 'expired', updated_at = NOW() WHERE status = 'active' AND end_date < ${TODAY}`);
    const expiring = await pool.query(
      `SELECT v.* FROM (${VIPS}) v JOIN economy.tb_subscription s ON s.id_subscription = v."subscriptionId"
       WHERE v.status = 'Expirando' AND s.end_date <= ${TODAY} + ${NOTICE_DAYS} AND s.expiry_notified_at IS NULL`);
    const expired = await pool.query(
      `SELECT v.* FROM (${VIPS}) v JOIN economy.tb_subscription s ON s.id_subscription = v."subscriptionId"
       WHERE v.status = 'Inativo' AND s.access_revoked_at IS NULL`);
    return { expiring: expiring.rows, expired: expired.rows };
  }

  async acknowledge(subscriptionId: number, event: 'expiry_notified' | 'access_revoked'): Promise<void> {
    const column = event === 'expiry_notified' ? 'expiry_notified_at' : 'access_revoked_at';
    const result = await pool.query(`UPDATE economy.tb_subscription SET ${column} = NOW() WHERE id_subscription = $1`, [subscriptionId]);
    if (!result.rowCount) throw new HttpError(404, 'Assinatura não encontrada.');
  }

  async cashConfig(db: Queryable | PoolClient = pool): Promise<CashConfig> {
    const result = await db.query(
      `SELECT base_value::float8 AS "baseValue", raffle_percent::float8 AS "rafflePercent", community_percent::float8 AS "communityPercent",
              pix_key AS "pixKey", pix_holder AS "pixHolder" FROM economy.tb_cash_config`);
    return result.rows[0];
  }

  /** `baseValue` é o valor mínimo: piso do preço dos planos e base da divisão do caixa. Não muda o preço de nenhum plano. */
  async saveCashConfig(input: CashConfig): Promise<CashConfig> {
    if (Math.abs(input.rafflePercent + input.communityPercent - 100) > 0.001) throw new HttpError(400, 'Os percentuais devem somar 100.');
    await transaction(async (client) => {
      await client.query(
        `UPDATE economy.tb_cash_config SET base_value = $1, raffle_percent = $2, community_percent = $3, pix_key = $4, pix_holder = $5, updated_at = NOW()`,
        [input.baseValue, input.rafflePercent, 100 - input.rafflePercent, input.pixKey || null, input.pixHolder || null]);
      await clubPlansService.requireNoPlanBelow(client, input.baseValue);
    });
    return this.cashConfig();
  }

  /** Alterar um percentual ajusta o outro para a soma continuar 100. */
  async setCashValue(field: 'baseValue' | 'rafflePercent' | 'communityPercent', value: number): Promise<CashConfig> {
    const config = await this.cashConfig();
    if (field === 'baseValue') {
      if (value <= 0) throw new HttpError(400, 'O valor mínimo deve ser maior que zero.');
      return this.saveCashConfig({ ...config, baseValue: value });
    }
    if (value > 100) throw new HttpError(400, 'O percentual vai de 0 a 100.');
    const rafflePercent = field === 'rafflePercent' ? value : 100 - value;
    return this.saveCashConfig({ ...config, rafflePercent, communityPercent: 100 - rafflePercent });
  }

  /**
   * Cada pagamento é dividido pelos meses que cobre. Até o valor base, a parcela segue os percentuais;
   * o que passa do base fica com a comunidade, como um upgrade, cuja base já foi paga na assinatura. O mês corrente é uma previsão: assinantes ativos vezes o valor base.
   * Os custos entram no mês da apuração do sorteio.
   */
  /** Mês corrente como o assinante o vê: só o caixa de sorteio. Campos da comunidade não existem na resposta. */
  async publicCash() {
    const month = (await pool.query(`SELECT TO_CHAR(${TODAY}, 'YYYY-MM') AS month`)).rows[0].month as string;
    const current = (await this.cash(month)).months[0];
    return {
      months: [{
        month, subscribers: current?.subscribers ?? 0, raffleIncome: current?.raffleIncome ?? 0, raffleCosts: current?.raffleCosts ?? 0,
        raffleBalance: current?.raffleBalance ?? 0,
      }],
    };
  }

  async cash(month?: string) {
    if (month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new HttpError(400, 'Use o mês no formato AAAA-MM.');
    const result = await pool.query(
      `WITH config AS (SELECT * FROM economy.tb_cash_config),
       shares AS (
         SELECT TO_CHAR(t.start_date + n * INTERVAL '1 month', 'YYYY-MM') AS month, s.fk_id_user, t.amount_paid / t.months_added AS amount, t.is_upgrade
         FROM economy.tb_subscription_transaction t JOIN economy.tb_subscription s ON s.id_subscription = t.fk_id_subscription,
              GENERATE_SERIES(0, t.months_added - 1) n
       ),
       income AS (
         SELECT month, COUNT(DISTINCT fk_id_user)::int AS subscribers, SUM(amount) AS income,
                SUM(CASE WHEN is_upgrade THEN 0 ELSE LEAST(amount, base_value) * raffle_percent / 100 END) AS raffle
         FROM shares, config WHERE month <> TO_CHAR(${TODAY}, 'YYYY-MM') GROUP BY month
         UNION ALL
         SELECT TO_CHAR(${TODAY}, 'YYYY-MM'), COUNT(*)::int, COUNT(*) * base_value, COUNT(*) * base_value * raffle_percent / 100
         FROM economy.tb_subscription, config WHERE status = 'active' AND end_date >= ${TODAY} GROUP BY base_value, raffle_percent
       ),
       costs AS (
         SELECT TO_CHAR(drawn_at AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM') AS month, SUM(cost) AS cost
         FROM economy.tb_giveaway WHERE status = 'drawn' AND cost > 0 GROUP BY 1
       )
       SELECT month, COALESCE(i.subscribers, 0) AS subscribers, ROUND(COALESCE(i.income, 0), 2)::float8 AS income,
              ROUND(COALESCE(i.raffle, 0), 2)::float8 AS "raffleIncome", COALESCE(c.cost, 0)::float8 AS "raffleCosts",
              ROUND(COALESCE(i.raffle, 0) - COALESCE(c.cost, 0), 2)::float8 AS "raffleBalance",
              ROUND(COALESCE(i.income - i.raffle, 0), 2)::float8 AS "communityIncome"
       FROM income i FULL JOIN costs c USING (month)
       WHERE ($1::text IS NULL AND month <= TO_CHAR(${TODAY}, 'YYYY-MM')) OR month = $1 ORDER BY month DESC`,
      [month ?? null]);
    const months = result.rows;
    const subscribers = await pool.query(
      `SELECT COUNT(*)::int AS total FROM economy.tb_subscription WHERE status = 'active' AND end_date >= ${TODAY}`);
    const sum = (key: string) => Math.round(months.reduce((total, row) => total + row[key], 0) * 100) / 100;
    return {
      months,
      total: {
        month: month ?? 'total', subscribers: month ? months[0]?.subscribers ?? 0 : subscribers.rows[0].total, income: sum('income'),
        raffleIncome: sum('raffleIncome'), raffleCosts: sum('raffleCosts'), raffleBalance: sum('raffleBalance'), communityIncome: sum('communityIncome'),
      },
    };
  }
}

export const vipsService = new VipsService();
