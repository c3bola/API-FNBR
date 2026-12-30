import { pool } from '../../infra/database/postgres.config';
import { Queryable, transaction } from '../../infra/database/transaction';
import { callGateway } from '../../shared/gateway-client';
import { HttpError } from '../../shared/http';
import { personJson } from '../../shared/person';
import { supportService } from '../support/support.service';
import { ClubPlan, clubPlansService } from '../vips/club-plans.service';
import { clubUpgradeOrders } from '../vips/club-upgrade-orders';
import { clubBenefitsService } from '../vips/club-benefits.service';
import { affordable } from '../vips/club-upgrades';
import { NewPayment, vipsService } from '../vips/vips.service';
import { MercadoPagoClient, mercadoPagoClient } from './mercado-pago.client';
import { parsePixId } from './pix-code';
import {
  CalculatedPlanOption,
  calculatePlanOptions,
  cpfMiddle6,
  expectedCollector,
  extractPayerInfo,
  hashCpf,
  isIncomingPixPayment,
  isValidCpf,
  maskCpf,
  maskDocument,
  matchPayerProfile,
  MercadoPagoPaymentPayload,
  normalizeEmail,
  normalizeText,
  PayerAccount,
  payerAccount,
  REVERSED_STATUSES,
  StoredPayerProfile,
  verifyMercadoPagoSignature,
} from './mercado-pago.utils';

export interface PayerProfileInput {
  fullName: string;
  cpf: string;
  email?: string | null;
}

export interface PayerProfileView {
  userId: string;
  fullName: string;
  cpfMasked: string;
  email: string | null;
  updatedAt: string;
}

export interface WebhookInput {
  query: Record<string, unknown>;
  body: Record<string, unknown>;
  headers: Record<string, string | string[] | undefined>;
}

/** Aviso ainda não entregue e livre para ser reservado. */
const NOTIFY_PENDING = `
  notified_at IS NULL AND notify_attempts < 30 AND (last_notify_at IS NULL OR last_notify_at < NOW() - INTERVAL '90 seconds')
  AND status IN ('awaiting_choice', 'unmatched', 'ambiguous', 'refunded')`;

/** Tentativas de informar o ID de um Pix por pessoa e hora: sobra para corrigir um erro e não serve para adivinhar. */
const MAX_CLAIMS = 10;
const CLAIM_WINDOW_MS = 3_600_000;

/** Quanto tempo atrás a conferência da conta olha: cobre a API parada por até alguns dias. */
const SYNC_DAYS = 3;

const ACCOUNTS_BASE = `
  SELECT a.id_payer_account AS id, a.label, ${personJson('u')} AS user, l.name AS "linkedBy", a.updated_at AS "linkedAt",
         p.total AS "paymentCount", p.last AS "lastPaymentAt"
  FROM economy.tb_mp_payer_account a
  JOIN iam.vw_user_profile u ON u.id_user = a.fk_id_user
  LEFT JOIN iam.vw_user_profile l ON l.id_user = a.fk_id_linked_by
  CROSS JOIN LATERAL (SELECT COUNT(*)::int AS total, MAX(created_at) AS last FROM economy.tb_mp_pix_payment WHERE payer_account_key = a.account_key) p`;
const ACCOUNTS = `${ACCOUNTS_BASE} ORDER BY u.name, a.created_at`;

const formatBrl = (value: number): string => `R$ ${value.toFixed(2).replace('.', ',')}`;

const headerString = (headers: WebhookInput['headers'], key: string): string | undefined => {
  const value = headers[key] ?? headers[key.toLowerCase()];
  if (Array.isArray(value)) return value[0];
  return typeof value === 'string' ? value : undefined;
};

const queryString = (query: Record<string, unknown>, key: string): string | undefined => {
  const direct = query[key];
  if (typeof direct === 'string' && direct.trim()) return direct.trim();
  // Express com extended query parser pode transformar `data.id` em `{ data: { id: '...' } }`
  if (key === 'data.id' && typeof query.data === 'object' && query.data !== null) {
    const nested = Reflect.get(query.data, 'id');
    if (typeof nested === 'string' && nested.trim()) return nested.trim();
  }
  return undefined;
};

class MercadoPagoService {
  private readonly claims = new Map<string, number[]>();
  private syncing: Promise<number> | null = null;

  constructor(private readonly client: MercadoPagoClient = mercadoPagoClient) {}

  // ---- Cadastro prévio do pagador (via SorteioFnbrBot) ----

  async getProfile(userId: string, db: Queryable = pool): Promise<PayerProfileView | null> {
    const result = await db.query(
      `SELECT fk_id_user AS "userId", full_name AS "fullName", cpf_masked AS "cpfMasked", email, updated_at AS "updatedAt"
       FROM economy.tb_mp_payer_profile WHERE fk_id_user = $1`,
      [userId],
    );
    return result.rows[0] ?? null;
  }

  /** A dica do cadastro automático, que o bot manda no privado de quem ainda não o fez. */
  async remindersEnabled(userId: string): Promise<boolean> {
    return !(await pool.query(`SELECT 1 FROM bot_engine.tb_muted_reminder WHERE fk_id_user = $1 AND reminder = 'mp_register'`, [userId])).rowCount;
  }

  async setReminders(userId: string, isEnabled: boolean): Promise<void> {
    await pool.query(isEnabled ? `DELETE FROM bot_engine.tb_muted_reminder WHERE fk_id_user = $1 AND reminder = 'mp_register'`
      : `INSERT INTO bot_engine.tb_muted_reminder (fk_id_user, reminder) VALUES ($1, 'mp_register') ON CONFLICT DO NOTHING`, [userId]);
  }

  async upsertProfile(userId: string, input: PayerProfileInput): Promise<PayerProfileView> {
    const fullName = input.fullName.trim().replace(/\s+/g, ' ');
    const normalizedName = normalizeText(fullName);
    if (normalizedName.split(' ').length < 2 || fullName.length < 5 || fullName.length > 160) {
      throw new HttpError(400, 'Informe seu nome e sobrenome exatamente como consta na sua conta bancária.');
    }
    if (!isValidCpf(input.cpf)) {
      throw new HttpError(400, 'CPF inválido. Informe os 11 dígitos do seu CPF.');
    }
    const rawEmail = input.email?.trim() || null;
    const emailNormalized = rawEmail ? normalizeEmail(rawEmail) : null;
    if (rawEmail && !emailNormalized) {
      throw new HttpError(400, 'E-mail inválido. Verifique o endereço informado ou deixe em branco.');
    }

    const masked = maskCpf(input.cpf);
    const middle6 = cpfMiddle6(input.cpf);
    const hash = hashCpf(input.cpf);

    const result = await pool.query(
      `INSERT INTO economy.tb_mp_payer_profile
         (fk_id_user, full_name, normalized_name, cpf_masked, cpf_middle_6, cpf_hash, email, email_normalized)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (fk_id_user) DO UPDATE SET
         full_name = EXCLUDED.full_name,
         normalized_name = EXCLUDED.normalized_name,
         cpf_masked = EXCLUDED.cpf_masked,
         cpf_middle_6 = EXCLUDED.cpf_middle_6,
         cpf_hash = EXCLUDED.cpf_hash,
         email = EXCLUDED.email,
         email_normalized = EXCLUDED.email_normalized,
         updated_at = NOW()
       RETURNING fk_id_user AS "userId", full_name AS "fullName", cpf_masked AS "cpfMasked", email, updated_at AS "updatedAt"`,
      [userId, fullName, normalizedName, masked, middle6, hash, emailNormalized, emailNormalized],
    );
    await this.claimEarlierPayments(userId).catch((error) => {
      console.warn('[MercadoPago] Cadastro salvo, mas a busca por pagamentos anteriores falhou:', error instanceof Error ? error.message : error);
    });
    return result.rows[0];
  }

  async deleteProfile(userId: string): Promise<{ deleted: boolean }> {
    const result = await pool.query('DELETE FROM economy.tb_mp_payer_profile WHERE fk_id_user = $1', [userId]);
    return { deleted: Boolean(result.rowCount) };
  }

  // ---- Webhook de recebimento PIX ----

  async handleWebhook(input: WebhookInput): Promise<{ status: string; paymentId?: string; reason?: string }> {
    const bodyData = typeof input.body?.data === 'object' && input.body.data !== null ? input.body.data as Record<string, unknown> : null;
    const type = String(input.body?.type ?? queryString(input.query, 'type') ?? queryString(input.query, 'topic') ?? '').toLowerCase();
    const queryDataId = queryString(input.query, 'data.id') ?? queryString(input.query, 'id');
    const bodyDataId = bodyData?.id !== undefined && bodyData?.id !== null ? String(bodyData.id).trim() : undefined;
    const paymentId = queryDataId || bodyDataId;

    // Sem a assinatura secreta não dá para saber quem chamou: melhor recusar do que aceitar qualquer um.
    const secret = process.env.MERCADO_PAGO_WEBHOOK_SECRET?.trim();
    if (!secret) throw new HttpError(503, 'MERCADO_PAGO_WEBHOOK_SECRET não configurado.');
    const valid = verifyMercadoPagoSignature({
      xSignature: headerString(input.headers, 'x-signature'),
      xRequestId: headerString(input.headers, 'x-request-id'),
      dataId: paymentId,
      secret,
    });
    if (!valid) throw new HttpError(401, 'Assinatura do webhook do Mercado Pago inválida.');

    if (type !== 'payment') {
      return { status: 'ignored', reason: `unsupported_topic_${type || 'empty'}` };
    }
    if (!paymentId) {
      return { status: 'ignored', reason: 'missing_payment_id' };
    }
    // "Simular notificação" no painel do Mercado Pago manda `live_mode: false` e um id que não existe.
    if (input.body?.live_mode === false || input.body?.live_mode === 'false') {
      return { status: 'ignored', paymentId, reason: 'test_notification' };
    }

    let payment: MercadoPagoPaymentPayload;
    try {
      payment = await this.client.getPayment(paymentId);
    } catch (error) {
      // Um id que não existe não vai passar a existir: responder erro só faria o Mercado Pago repetir por dias.
      if (error instanceof HttpError && error.statusCode === 404) return { status: 'ignored', paymentId, reason: 'payment_not_found' };
      throw error;
    }
    return this.processPayment(paymentId, payment);
  }

  /**
   * Confere os recebimentos direto na conta. O webhook não basta: um Pix enviado para a chave, sem cobrança criada
   * pela API, pode não gerar notificação nenhuma. O `mp_payment_id` único impede que os dois caminhos dupliquem.
   */
  async syncRecentPayments(): Promise<number> {
    const payments = await this.client.recentPayments(SYNC_DAYS);
    const ids = payments.map((payment) => String(payment.id));
    const known = new Map<string, { status: string; hasAccount: boolean }>((await pool.query(
      `SELECT mp_payment_id AS id, mp_status AS status, payer_account_key IS NOT NULL AS "hasAccount"
       FROM economy.tb_mp_pix_payment WHERE mp_payment_id = ANY($1::text[])`, [ids],
    )).rows.map((row) => [row.id, row]));
    let processed = 0;
    for (const payment of payments) {
      const id = String(payment.id);
      const status = String(payment.status ?? '').toLowerCase();
      const saved = known.get(id);
      try {
        // Recebimentos gravados antes de a conta de origem ser guardada.
        const account = saved && !saved.hasAccount ? payerAccount(payment) : null;
        if (account) {
          await pool.query('UPDATE economy.tb_mp_pix_payment SET payer_account_key = $2, payer_account_label = $3 WHERE mp_payment_id = $1', [id, account.key, account.label]);
        }
        if (saved && (saved.status === status || !REVERSED_STATUSES.includes(status))) continue;
        const result = await this.processPayment(id, payment);
        if (!['ignored', 'duplicate'].includes(result.status)) processed += 1;
      } catch (error) {
        // Um pagamento com problema não pode segurar os outros; ele volta na próxima conferência.
        console.error(`[MercadoPago] Falha ao registrar o recebimento ${id}:`, error instanceof Error ? error.message : error);
      }
    }
    return processed;
  }

  /** Grava um recebimento Pix novo, ou a devolução de um já gravado, e avisa. Repetir não duplica. */
  private async processPayment(paymentId: string, payment: MercadoPagoPaymentPayload): Promise<{ status: string; paymentId: string; reason?: string }> {
    const existing = (await pool.query('SELECT id_mp_payment AS id FROM economy.tb_mp_pix_payment WHERE mp_payment_id = $1', [paymentId])).rows[0];
    if (existing) {
      const mpStatus = String(payment.status ?? '').toLowerCase();
      if (REVERSED_STATUSES.includes(mpStatus)) {
        await pool.query(
          `UPDATE economy.tb_mp_pix_payment SET status = 'refunded', mp_status = $2, reversed_at = NOW(),
                  notified_at = NULL, notify_attempts = 0, last_notify_at = NULL, updated_at = NOW()
           WHERE id_mp_payment = $1 AND mp_status <> $2`, [existing.id, mpStatus]);
        await this.notify(existing.id);
        return { status: 'refunded', paymentId };
      }
      // O aviso anterior pode ter falhado; `notify` não repete um que já foi entregue.
      await this.notify(existing.id);
      return { status: 'duplicate', paymentId };
    }

    const pixCheck = isIncomingPixPayment(payment, expectedCollector());
    if (!pixCheck.ok) {
      return { status: 'ignored', paymentId, reason: pixCheck.reason };
    }

    const amount = Math.round(Number(payment.transaction_amount) * 100) / 100;
    const payerInfo = extractPayerInfo(payment);
    const account = payerAccount(payment);
    const accountOwner = account && await this.accountOwner(account.key);
    // A conta que a equipe (ou a própria pessoa) já confirmou vale mais do que a comparação de nomes.
    const profileMatch = accountOwner ? null : matchPayerProfile(payerInfo, await this.loadProfiles());
    const matched = accountOwner ? { userId: accountOwner, method: 'account' }
      : profileMatch?.status === 'matched' ? { userId: profileMatch.profile.userId, method: profileMatch.method } : null;
    const unresolved = profileMatch?.status === 'ambiguous' ? 'ambiguous' : 'unmatched';
    const options = matched ? calculatePlanOptions(amount, await clubPlansService.list(true), await clubBenefitsService.context()) : [];
    const payerCpf = maskDocument(payerInfo.cpfRaw);

    const sanitizedRaw = {
      id: payment.id,
      status: payment.status,
      status_detail: payment.status_detail,
      operation_type: payment.operation_type,
      payment_method_id: payment.payment_method_id,
      payment_type_id: payment.payment_type_id,
      transaction_amount: amount,
      currency_id: payment.currency_id ?? 'BRL',
      date_approved: payment.date_approved ?? null,
      payer_name: payerInfo.name,
      payer_cpf_raw: payerCpf,
      payer_email: payerInfo.emailRaw,
      payer_bank: payerInfo.bankName,
      e2e_id: payerInfo.endToEndId,
    };

    const inserted = await pool.query(
      `INSERT INTO economy.tb_mp_pix_payment
         (mp_payment_id, status, amount, currency_id, mp_status, mp_payment_method, mp_payment_type,
          payer_name, payer_cpf_raw, payer_email, match_method, fk_id_user, is_automatic, plan_pending, calculated_options, raw_payload,
          payer_account_key, payer_account_label)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, TRUE, $13, $14::jsonb, $15::jsonb, $16, $17)
       ON CONFLICT (mp_payment_id) DO NOTHING
       RETURNING id_mp_payment AS id`,
      [
        paymentId,
        matched ? 'awaiting_choice' : unresolved,
        amount,
        payment.currency_id ?? 'BRL',
        String(payment.status ?? 'approved'),
        payment.payment_method_id ?? null,
        payment.payment_type_id ?? null,
        payerInfo.name,
        payerCpf,
        payerInfo.emailRaw,
        matched?.method ?? (unresolved === 'ambiguous' ? 'ambiguous' : 'none'),
        matched?.userId ?? null,
        !matched,
        JSON.stringify(options),
        JSON.stringify(sanitizedRaw),
        account?.key ?? null,
        account?.label ?? null,
      ],
    );
    if (!inserted.rows[0]) return { status: 'duplicate', paymentId };

    await this.notify(inserted.rows[0].id);
    return { status: matched ? 'matched' : unresolved, paymentId };
  }

  /**
   * Avisa a pessoa (ou só a equipe, quando ninguém foi identificado) sobre um recebimento já gravado.
   * A reserva em `last_notify_at` impede dois envios ao mesmo tempo; o que falhar volta em `retryNotifications`.
   */
  async notify(recordId: string): Promise<boolean> {
    if (await this.settleOrder(recordId)) return true;
    const claimed = await pool.query(
      `UPDATE economy.tb_mp_pix_payment SET notify_attempts = notify_attempts + 1, last_notify_at = NOW()
       WHERE id_mp_payment = $1 AND ${NOTIFY_PENDING} RETURNING id_mp_payment`, [recordId]);
    if (!claimed.rowCount) return false;
    const row = (await pool.query(
      `SELECT mp.mp_payment_id AS "mpPaymentId", mp.status, mp.amount::float8 AS amount, mp.payer_name AS "payerName",
              mp.payer_cpf_raw AS "payerCpf", mp.payer_email AS "payerEmail", mp.calculated_options AS options,
              mp.raw_payload->>'payer_bank' AS "payerBank", mp.raw_payload->>'e2e_id' AS "endToEndId",
              u.id_user AS "userId", u.telegram_id::float8 AS "telegramId", u.name, u.username
       FROM economy.tb_mp_pix_payment mp LEFT JOIN iam.vw_user_profile u ON u.id_user = mp.fk_id_user
       WHERE mp.id_mp_payment = $1`, [recordId])).rows[0];
    try {
      const upgrades = row.status === 'awaiting_choice' ? await this.affordableUpgrades(row.userId, row.amount) : [];
      const base = { paymentRecordId: recordId, mpPaymentId: row.mpPaymentId, amount: row.amount, payerCpf: row.payerCpf };
      if (row.status === 'awaiting_choice' && row.telegramId) {
        await callGateway('/internal/mercado-pago/notify', {
          ...base, payerName: row.payerName ?? row.name, options: row.options, upgrades,
          user: { id: row.userId, telegramId: row.telegramId, name: row.name, username: row.username },
        });
      } else {
        const { supportAlerted } = await callGateway<{ supportAlerted: boolean }>('/internal/mercado-pago/unmatched', {
          ...base, payerName: row.payerName, payerEmail: row.payerEmail, payerBank: row.payerBank, endToEndId: row.endToEndId,
          status: row.status === 'awaiting_choice' ? 'unmatched' : row.status,
        });
        if (!supportAlerted) throw new Error('nenhum grupo de atendimento recebeu o aviso');
      }
      await pool.query('UPDATE economy.tb_mp_pix_payment SET notified_at = NOW(), updated_at = NOW() WHERE id_mp_payment = $1', [recordId]);
      return true;
    } catch (error) {
      console.warn('[MercadoPago] Pagamento salvo, mas o aviso falhou e será repetido:', error instanceof Error ? error.message : error);
      return false;
    }
  }

  /**
   * O Pix no valor exato do pedido de upgrade confirma o pedido sozinho. Outro valor, ou um pedido que não vale mais, segue para a escolha da pessoa.
   * A notificação do upgrade sai como a de qualquer pagamento, no privado e no registro de assinaturas.
   */
  private async settleOrder(recordId: string): Promise<boolean> {
    const row = (await pool.query(
      `SELECT fk_id_user AS "userId", amount::float8 AS amount FROM economy.tb_mp_pix_payment WHERE id_mp_payment = $1 AND status = 'awaiting_choice' AND notified_at IS NULL`, [recordId])).rows[0];
    const order = row?.userId ? await clubUpgradeOrders.open(row.userId) : null;
    if (!order || Math.abs(order.price - row.amount) > 0.001) return false;
    try {
      const { subscriber } = await this.choosePlan(recordId, row.userId, order.planId, null, order.months);
      await vipsService.applyOnTelegram(subscriber, true);
      return true;
    } catch (error) {
      console.warn('[MercadoPago] O pedido de upgrade não pôde ser confirmado sozinho:', error instanceof Error ? error.message : error);
      return false;
    }
  }

  /** Repete os avisos que o gateway não entregou (reinício, Telegram fora do ar...). */
  async retryNotifications(): Promise<number> {
    const pending = await pool.query(
      `SELECT id_mp_payment AS id FROM economy.tb_mp_pix_payment
       WHERE ${NOTIFY_PENDING} AND updated_at > NOW() - INTERVAL '30 days' ORDER BY created_at LIMIT 10`);
    let sent = 0;
    for (const { id } of pending.rows) if (await this.notify(id)) sent += 1;
    return sent;
  }

  /** Quem pagou antes de se cadastrar recebe as opções assim que o CPF e o nome (ou e-mail) baterem com um PIX sem dono. */
  private async claimEarlierPayments(userId: string): Promise<void> {
    const profiles = await this.loadProfiles();
    const own = profiles.find((item) => item.userId === userId);
    if (!own) return;
    const orphans = await pool.query(
      `SELECT id_mp_payment AS id, amount::float8 AS amount, payer_name AS name, payer_cpf_raw AS cpf, payer_email AS email
       FROM economy.tb_mp_pix_payment
       WHERE status = 'unmatched' AND regexp_replace(payer_cpf_raw, '\\D', '', 'g') = $1 AND created_at > NOW() - INTERVAL '30 days'`,
      [own.cpfMiddle6]);
    if (!orphans.rowCount) return;
    const plans = await clubPlansService.list(true);
    for (const row of orphans.rows) {
      const info = extractPayerInfo({ payer: { first_name: row.name, email: row.email, identification: { number: row.cpf } } });
      const match = matchPayerProfile(info, profiles);
      // Só os 6 dígitos não bastam para entregar um pagamento antigo a quem acabou de se cadastrar.
      if (match.status !== 'matched' || match.profile.userId !== userId || match.method === 'cpf_middle_unique') continue;
      await this.offer(row, userId, match.method, plans);
    }
  }

  /**
   * A pessoa informa o ID do comprovante e recebe o Pix que ninguém reconheceu. É o que identifica o primeiro pagamento,
   * porque o Mercado Pago não diz quem pagou; ao escolher o plano, a conta de origem fica vinculada.
   */
  async claimByPixId(userId: string, input: string): Promise<{ amount: number; isSettled: boolean }> {
    const recent = (this.claims.get(userId) ?? []).filter((time) => time > Date.now() - CLAIM_WINDOW_MS);
    if (recent.length >= MAX_CLAIMS) throw new HttpError(429, 'Foram muitas tentativas. Tente de novo em uma hora ou envie o comprovante pelo bot.');
    const pixId = parsePixId(input);
    if (!pixId) throw new HttpError(400, 'Este não parece o ID da transação. Ele começa com E, tem 32 caracteres e aparece no comprovante do Pix.');
    if (this.claims.size > 5000) this.claims.clear();
    this.claims.set(userId, [...recent, Date.now()]);

    let payment = await this.findByPixId(pixId);
    if (!payment) {
      // Quem acabou de pagar não precisa esperar a próxima conferência da conta.
      await this.syncNow();
      payment = await this.findByPixId(pixId);
    }
    if (!payment) throw new HttpError(404, 'Ainda não encontramos este Pix. Confira o ID e tente de novo em um minuto.');
    if (payment.userId === userId && payment.status === 'awaiting_choice') return { amount: payment.amount, isSettled: false };
    const isOffered = ['unmatched', 'ambiguous'].includes(payment.status)
      && await this.offer(payment, userId, 'receipt', await clubPlansService.list(true), ['unmatched', 'ambiguous']);
    if (!isOffered) throw new HttpError(409, 'Este Pix já foi usado ou está com a equipe. Se ele é seu, fale com um administrador.');
    return { amount: payment.amount, isSettled: (await this.findByPixId(pixId))?.status === 'confirmed' };
  }

  private async findByPixId(pixId: string): Promise<{ id: string; amount: number; status: string; userId: string | null } | undefined> {
    return (await pool.query(
      `SELECT id_mp_payment AS id, amount::float8 AS amount, status, fk_id_user AS "userId" FROM economy.tb_mp_pix_payment
       WHERE LOWER(raw_payload->>'e2e_id') IN (LOWER($1), LOWER('PIX' || $1)) AND created_at > NOW() - INTERVAL '30 days' LIMIT 1`, [pixId])).rows[0];
  }

  /** Várias pessoas ao mesmo tempo esperam a mesma conferência. */
  private async syncNow(): Promise<void> {
    if (process.env.MERCADO_PAGO_POLL === '0' || !process.env.MERCADO_PAGO_ACCESS_TOKEN?.trim()) return;
    this.syncing ??= this.syncRecentPayments().finally(() => { this.syncing = null; });
    await this.syncing.catch((error) => console.warn('[MercadoPago] A conferência pedida por um ID de Pix falhou:', error instanceof Error ? error.message : error));
  }

  /** Entrega a alguém um recebimento ainda em aberto: a pessoa recebe as opções de plano no privado. */
  private async offer(payment: { id: string; amount: number }, userId: string, method: string, plans: ClubPlan[],
    from = ['unmatched', 'ambiguous', 'awaiting_choice']): Promise<boolean> {
    const updated = await pool.query(
      `UPDATE economy.tb_mp_pix_payment SET status = 'awaiting_choice', fk_id_user = $2, match_method = $3, plan_pending = FALSE,
              calculated_options = $4::jsonb, notified_at = NULL, notify_attempts = 0, last_notify_at = NULL, updated_at = NOW()
       WHERE id_mp_payment = $1 AND status = ANY($5::text[]) AND fk_id_user IS DISTINCT FROM $2`,
      [payment.id, userId, method, JSON.stringify(calculatePlanOptions(payment.amount, plans, await clubBenefitsService.context())), from]);
    if (updated.rowCount) await this.notify(payment.id);
    return Boolean(updated.rowCount);
  }

  // ---- Contas de onde saem os Pix de cada pessoa ----

  private async accountOwner(accountKey: string): Promise<string | null> {
    const result = await pool.query(
      `SELECT a.fk_id_user AS "userId" FROM economy.tb_mp_payer_account a JOIN iam.tb_user u ON u.id_user = a.fk_id_user
       WHERE a.account_key = $1 AND u.status = 'active'`, [accountKey]);
    return result.rows[0]?.userId ?? null;
  }

  /** Cada conta é de uma pessoa só. Sem `replace`, uma conta que já tem dono continua com ele. */
  private async linkAccount(db: Queryable, account: PayerAccount, userId: string, linkedBy: string | null, replace: boolean): Promise<void> {
    await db.query(
      `INSERT INTO economy.tb_mp_payer_account (account_key, label, fk_id_user, fk_id_linked_by) VALUES ($1, $2, $3, $4)
       ON CONFLICT (account_key) DO UPDATE SET fk_id_user = EXCLUDED.fk_id_user, fk_id_linked_by = EXCLUDED.fk_id_linked_by, updated_at = NOW()
       WHERE $5 AND tb_mp_payer_account.fk_id_user <> EXCLUDED.fk_id_user`,
      [account.key, account.label, userId, linkedBy, replace]);
  }

  /** Os recebimentos em aberto da conta vão para o dono dela, inclusive os que esperavam a escolha do dono anterior. */
  private async offerOpenPayments(accountKey: string, userId: string): Promise<void> {
    const open = await pool.query(
      `SELECT id_mp_payment AS id, amount::float8 AS amount FROM economy.tb_mp_pix_payment
       WHERE payer_account_key = $1 AND status IN ('unmatched', 'ambiguous', 'awaiting_choice') AND fk_id_user IS DISTINCT FROM $2
         AND created_at > NOW() - INTERVAL '30 days' ORDER BY created_at`, [accountKey, userId]);
    if (!open.rowCount) return;
    const plans = await clubPlansService.list(true);
    for (const payment of open.rows) await this.offer(payment, userId, 'account', plans);
  }

  /** Contas cujos Pix já são reconhecidos como desta pessoa. */
  async linkedAccounts(userId: string): Promise<string[]> {
    return (await pool.query('SELECT label FROM economy.tb_mp_payer_account WHERE fk_id_user = $1 ORDER BY created_at', [userId])).rows.map((row) => row.label);
  }

  async listAccounts() {
    return (await pool.query(ACCOUNTS)).rows;
  }

  /** Corrige o dono de uma conta. Pagamentos já registrados não mudam de assinatura. */
  async transferAccount(accountId: string, userId: string, changedBy: string) {
    const updated = await pool.query(
      `UPDATE economy.tb_mp_payer_account SET fk_id_user = $2, fk_id_linked_by = $3, updated_at = NOW() WHERE id_payer_account = $1 RETURNING account_key AS key`,
      [accountId, userId, changedBy]);
    if (!updated.rows[0]) throw new HttpError(404, 'Conta não encontrada.');
    await this.offerOpenPayments(updated.rows[0].key, userId);
    return (await pool.query(`${ACCOUNTS_BASE} WHERE a.id_payer_account = $1`, [accountId])).rows[0];
  }

  async unlinkAccount(accountId: string): Promise<{ deleted: boolean }> {
    const result = await pool.query('DELETE FROM economy.tb_mp_payer_account WHERE id_payer_account = $1', [accountId]);
    if (!result.rowCount) throw new HttpError(404, 'Conta não encontrada.');
    return { deleted: true };
  }

  // ---- Conferência pela equipe no painel ----

  /**
   * Registra a assinatura de um recebimento que o bot não resolveu sozinho. O valor é sempre o recebido.
   * Com `linkAccount`, a conta de origem passa a ser desta pessoa e os próximos Pix dela são reconhecidos.
   */
  async registerByStaff(paymentRecordId: string, input: NewPayment, linkAccount = false) {
    const { vip, accountKey } = await transaction(async (client) => {
      const row = (await client.query(
        `SELECT mp_payment_id AS "mpPaymentId", status, amount::float8 AS amount, payer_account_key AS key, payer_account_label AS label
         FROM economy.tb_mp_pix_payment WHERE id_mp_payment = $1 FOR UPDATE`,
        [paymentRecordId])).rows[0];
      if (!row) throw new HttpError(404, 'Pagamento não encontrado.');
      if (['confirmed', 'refunded', 'ignored'].includes(row.status)) throw new HttpError(409, 'Este pagamento já foi resolvido.');
      const registered = await vipsService.registerPaymentInTransaction(client, {
        ...input, amount: row.amount, paymentMethod: 'pix', mpPaymentId: row.mpPaymentId,
      });
      await client.query(
        `UPDATE economy.tb_mp_pix_payment
         SET status = 'confirmed', plan_pending = FALSE, is_automatic = FALSE, fk_id_user = $2::uuid,
             match_method = CASE WHEN fk_id_user = $2::uuid THEN match_method ELSE 'staff' END,
             chosen_plan_id = $3, chosen_months = $4, fk_id_transaction = $5, resolved_at = NOW(), updated_at = NOW()
         WHERE id_mp_payment = $1`,
        [paymentRecordId, input.userId, registered.plan.id, input.isUpgrade ? null : registered.months, registered.transactionId]);
      if (linkAccount && row.key) await this.linkAccount(client, row, input.userId, input.registeredBy, true);
      return { vip: registered.vip, accountKey: linkAccount ? row.key as string | null : null };
    });
    await vipsService.applyOnTelegram(vip);
    // A assinatura já está salva: uma falha aqui só deixa os outros recebimentos da conta para a equipe.
    if (accountKey) {
      await this.offerOpenPayments(accountKey, input.userId).catch((error) => {
        console.warn('[MercadoPago] Conta vinculada, mas os outros recebimentos dela não foram entregues:', error instanceof Error ? error.message : error);
      });
    }
    return vip;
  }

  /** Recebimento que não é do Clubinho (venda, transferência entre contas próprias...). */
  async dismiss(paymentRecordId: string): Promise<{ dismissed: boolean }> {
    const result = await pool.query(
      `UPDATE economy.tb_mp_pix_payment SET status = 'ignored', plan_pending = FALSE, resolved_at = NOW(), updated_at = NOW()
       WHERE id_mp_payment = $1 AND status NOT IN ('confirmed', 'refunded', 'ignored')`, [paymentRecordId]);
    if (!result.rowCount) throw new HttpError(409, 'Este pagamento já foi resolvido ou não existe.');
    return { dismissed: true };
  }

  // ---- Escolha automática do plano pelo usuário no Telegram ----

  /** Upgrades que o valor recebido cobre agora, com a maior quantidade de meses. Calculados na hora, porque o preço cai a cada dia. */
  private async affordableUpgrades(userId: string, amount: number) {
    return affordable(await vipsService.upgrades(userId), amount);
  }

  /** Pagamentos da pessoa à espera da escolha, para o site. */
  async openPayments(userId: string) {
    const rows = (await pool.query(
      `SELECT id_mp_payment AS id, amount::float8 AS amount, created_at AS "receivedAt", calculated_options AS options FROM economy.tb_mp_pix_payment
       WHERE fk_id_user = $1 AND status = 'awaiting_choice' ORDER BY created_at LIMIT 10`, [userId])).rows as
      { id: string; amount: number; receivedAt: Date; options: CalculatedPlanOption[] | null }[];
    return Promise.all(rows.map(async ({ options, ...payment }) => ({
      ...payment, upgrades: await this.affordableUpgrades(userId, payment.amount),
      options: (options ?? []).map(({ planId, planName, monthlyPrice, description, monthOptions }) => ({ planId, planName, monthlyPrice, description, monthOptions })),
    })));
  }

  /** Sem `months`, o pagamento é usado para um upgrade de `upgradeMonths` meses, ou de tudo o que falta. */
  async choosePlan(paymentRecordId: string, userId: string, planId: number, months: number | null, upgradeMonths?: number) {
    return transaction(async (client) => {
      const row = (await client.query(
        `SELECT id_mp_payment AS id, mp_payment_id AS "mpPaymentId", status, amount::float8 AS amount,
                fk_id_user AS "userId", calculated_options AS options, fk_id_transaction AS "transactionId",
                payer_account_key AS key, payer_account_label AS label
         FROM economy.tb_mp_pix_payment WHERE id_mp_payment = $1 FOR UPDATE`,
        [paymentRecordId],
      )).rows[0];

      if (!row) throw new HttpError(404, 'Pagamento não encontrado.');
      if (row.userId !== userId) throw new HttpError(403, 'Este pagamento não pertence à sua conta.');
      if (row.status === 'confirmed') throw new HttpError(409, 'Este pagamento já foi confirmado e registrado na sua assinatura.');
      if (row.status === 'awaiting_admin') throw new HttpError(409, 'Este pagamento já foi encaminhado para atendimento com um administrador.');
      if (row.status !== 'awaiting_choice') throw new HttpError(409, 'Este pagamento não está mais disponível para escolha.');

      if (months !== null) {
        const options = (Array.isArray(row.options) ? row.options : []) as CalculatedPlanOption[];
        const planOption = options.find((item) => item.planId === planId);
        if (!planOption) throw new HttpError(400, 'Este plano não está disponível para o valor pago.');
        const monthOption = planOption.monthOptions.find((item) => item.months === months);
        if (!monthOption) throw new HttpError(400, 'Esta quantidade de meses não está disponível para o valor pago.');
      }

      const pending = months === null ? await clubUpgradeOrders.open(userId, client) : null;
      const order = pending?.planId === planId && pending.months === upgradeMonths ? pending : null;
      const registered = await vipsService.registerPaymentInTransaction(client, {
        userId,
        registeredBy: null,
        amount: row.amount,
        ...(months === null ? { isUpgrade: true, months: upgradeMonths, agreedPrice: order?.price } : { months }),
        paymentMethod: 'pix',
        planId,
        isAutomatic: true,
        planPending: false,
        mpPaymentId: row.mpPaymentId,
      });

      await client.query(
        `UPDATE economy.tb_mp_pix_payment
         SET status = 'confirmed', plan_pending = FALSE, is_automatic = TRUE,
             chosen_plan_id = $2, chosen_months = $3, fk_id_transaction = $4, resolved_at = NOW(), updated_at = NOW()
         WHERE id_mp_payment = $1`,
        [paymentRecordId, planId, months, registered.transactionId],
      );
      if (order) await clubUpgradeOrders.settle(order.id, paymentRecordId, client);
      // Identificada pelo cadastro, a pessoa confirmou o pagamento: a conta passa a ser reconhecida sozinha.
      if (row.key) await this.linkAccount(client, row, userId, null, false);

      return {
        paymentRecordId,
        mpPaymentId: row.mpPaymentId as string,
        amount: row.amount as number,
        months: registered.months,
        isUpgrade: months === null,
        planId,
        planName: registered.plan.name,
        startDate: registered.startDate,
        endDate: registered.endDate,
        isAutomatic: true,
        subscriber: registered.vip,
      };
    });
  }

  // ---- Encaminhamento para atendimento ("Falar com adm" + flag "a definir plano") ----

  async requestAdminSupport(paymentRecordId: string, userId: string) {
    const payment = await transaction(async (client) => {
      const row = (await client.query(
        `SELECT id_mp_payment AS id, mp_payment_id AS "mpPaymentId", status, amount::float8 AS amount,
                payer_name AS "payerName", payer_cpf_raw AS "payerCpf", fk_id_user AS "userId", fk_id_ticket AS "ticketId"
         FROM economy.tb_mp_pix_payment WHERE id_mp_payment = $1 FOR UPDATE`,
        [paymentRecordId],
      )).rows[0];

      if (!row) throw new HttpError(404, 'Pagamento não encontrado.');
      if (row.userId !== userId) throw new HttpError(403, 'Este pagamento não pertence à sua conta.');
      if (row.status === 'confirmed') throw new HttpError(409, 'Este pagamento já teve o plano escolhido e foi confirmado.');
      if (['refunded', 'ignored'].includes(row.status)) throw new HttpError(409, 'Este pagamento já foi encerrado pela equipe ou devolvido.');

      await client.query(
        `UPDATE economy.tb_mp_pix_payment
         SET status = 'awaiting_admin', plan_pending = TRUE, resolved_at = COALESCE(resolved_at, NOW()), updated_at = NOW()
         WHERE id_mp_payment = $1`,
        [paymentRecordId],
      );
      return row;
    });

    const supportBot = (await pool.query(
      `SELECT id_bot AS id, username FROM bot_engine.tb_bot
       WHERE is_active AND (id_bot = 'guardaoi' OR category = 'Moderação')
       ORDER BY (id_bot = 'guardaoi') DESC, sort_order LIMIT 1`,
    )).rows[0] as { id: string; username: string } | undefined;

    const supportBotId = supportBot?.id ?? 'guardaoi';
    const supportBotUsername = (supportBot?.username ?? 'GuardaOiBot').replace(/^@/, '');

    const { created, ticket } = await supportService.openTicket(supportBotId, userId, 'adms');
    const summary = [
      '💳 Pagamento PIX (Mercado Pago) — A DEFINIR PLANO',
      `Valor recebido: ${formatBrl(payment.amount)}`,
      `ID Mercado Pago: ${payment.mpPaymentId}`,
      payment.payerName ? `Nome no webhook: ${payment.payerName}` : null,
      payment.payerCpf ? `CPF no webhook: ${payment.payerCpf}` : null,
      'Flag: plan_pending = TRUE (a definir plano)',
    ].filter(Boolean).join('\n');

    await supportService.addTicketMessage(ticket.id, userId, { fromStaff: false, text: summary });
    await pool.query(
      'UPDATE economy.tb_mp_pix_payment SET fk_id_ticket = $2, updated_at = NOW() WHERE id_mp_payment = $1',
      [paymentRecordId, ticket.id],
    );

    return {
      paymentRecordId,
      mpPaymentId: payment.mpPaymentId as string,
      amount: payment.amount as number,
      payerName: (payment.payerName as string | null) ?? null,
      planPending: true,
      ticketCreated: created,
      ticket,
      supportBotId,
      supportBotUsername,
    };
  }

  // ---- Listagem para o painel administrativo ----

  async listPayments(status?: string) {
    const result = await pool.query(
      `SELECT mp.id_mp_payment AS id, mp.mp_payment_id AS "mpPaymentId", mp.status, mp.amount::float8 AS amount,
              mp.payer_name AS "payerName", mp.payer_cpf_raw AS "payerCpf", mp.payer_email AS "payerEmail",
              mp.raw_payload->>'payer_bank' AS "payerBank", mp.raw_payload->>'e2e_id' AS "endToEndId",
              mp.payer_account_label AS "accountLabel", CASE WHEN o.id_user IS NOT NULL THEN ${personJson('o')} END AS "accountOwner",
              mp.match_method AS "matchMethod", mp.is_automatic AS "isAutomatic", mp.plan_pending AS "planPending",
              mp.chosen_months AS "chosenMonths", pl.name AS "chosenPlanName", mp.fk_id_transaction AS "transactionId",
              mp.fk_id_ticket AS "ticketId", mp.notified_at AS "notifiedAt", mp.resolved_at AS "resolvedAt", mp.created_at AS "createdAt",
              CASE WHEN u.id_user IS NOT NULL THEN ${personJson('u')} ELSE NULL END AS user
       FROM economy.tb_mp_pix_payment mp
       LEFT JOIN iam.vw_user_profile u ON u.id_user = mp.fk_id_user
       LEFT JOIN economy.tb_mp_payer_account a ON a.account_key = mp.payer_account_key
       LEFT JOIN iam.vw_user_profile o ON o.id_user = a.fk_id_user
       LEFT JOIN economy.tb_club_plan pl ON pl.id_plan = mp.chosen_plan_id
       WHERE $1::text IS NULL OR mp.status = $1
       ORDER BY mp.created_at DESC
       LIMIT 100`,
      [status ?? null],
    );
    return result.rows;
  }

  private async loadProfiles(): Promise<StoredPayerProfile[]> {
    const result = await pool.query(
      `SELECT p.fk_id_user AS "userId", u.telegram_id::float8 AS "telegramId", u.name AS "telegramName", u.username AS "telegramUsername",
              p.full_name AS "fullName", p.normalized_name AS "normalizedName", p.cpf_masked AS "cpfMasked",
              p.cpf_middle_6 AS "cpfMiddle6", p.cpf_hash AS "cpfHash", p.email, p.email_normalized AS "emailNormalized"
       FROM economy.tb_mp_payer_profile p
       JOIN iam.vw_user_profile u ON u.id_user = p.fk_id_user
       WHERE u.status = 'active'`,
    );
    return result.rows;
  }
}

export const mercadoPagoService = new MercadoPagoService();
export { MercadoPagoService };
