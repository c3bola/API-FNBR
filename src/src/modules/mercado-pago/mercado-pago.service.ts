import { pool } from '../../infra/database/postgres.config';
import { Queryable, transaction } from '../../infra/database/transaction';
import { callGateway } from '../../shared/gateway-client';
import { HttpError } from '../../shared/http';
import { personJson } from '../../shared/person';
import { supportService } from '../support/support.service';
import { clubPlansService } from '../vips/club-plans.service';
import { NewPayment, vipsService } from '../vips/vips.service';
import { MercadoPagoClient, mercadoPagoClient } from './mercado-pago.client';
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

/** Quanto tempo atrás a conferência da conta olha: cobre a API parada por até alguns dias. */
const SYNC_DAYS = 3;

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
    const known = new Map<string, string>((await pool.query(
      'SELECT mp_payment_id AS id, mp_status AS status FROM economy.tb_mp_pix_payment WHERE mp_payment_id = ANY($1::text[])', [ids],
    )).rows.map((row) => [row.id, row.status]));
    let processed = 0;
    for (const payment of payments) {
      const id = String(payment.id);
      const status = String(payment.status ?? '').toLowerCase();
      if (known.has(id) && (known.get(id) === status || !REVERSED_STATUSES.includes(status))) continue;
      try {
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
    const match = matchPayerProfile(payerInfo, await this.loadProfiles());
    const options = match.status === 'matched' ? calculatePlanOptions(amount, await clubPlansService.list(true)) : [];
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
          payer_name, payer_cpf_raw, payer_email, match_method, fk_id_user, is_automatic, plan_pending, calculated_options, raw_payload)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, TRUE, $13, $14::jsonb, $15::jsonb)
       ON CONFLICT (mp_payment_id) DO NOTHING
       RETURNING id_mp_payment AS id`,
      [
        paymentId,
        match.status === 'matched' ? 'awaiting_choice' : match.status,
        amount,
        payment.currency_id ?? 'BRL',
        String(payment.status ?? 'approved'),
        payment.payment_method_id ?? null,
        payment.payment_type_id ?? null,
        payerInfo.name,
        payerCpf,
        payerInfo.emailRaw,
        match.status === 'matched' ? match.method : match.status === 'ambiguous' ? 'ambiguous' : 'none',
        match.status === 'matched' ? match.profile.userId : null,
        match.status !== 'matched',
        JSON.stringify(options),
        JSON.stringify(sanitizedRaw),
      ],
    );
    if (!inserted.rows[0]) return { status: 'duplicate', paymentId };

    await this.notify(inserted.rows[0].id);
    return { status: match.status, paymentId };
  }

  /**
   * Avisa a pessoa (ou só a equipe, quando ninguém foi identificado) sobre um recebimento já gravado.
   * A reserva em `last_notify_at` impede dois envios ao mesmo tempo; o que falhar volta em `retryNotifications`.
   */
  async notify(recordId: string): Promise<boolean> {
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
      const base = { paymentRecordId: recordId, mpPaymentId: row.mpPaymentId, amount: row.amount, payerCpf: row.payerCpf };
      if (row.status === 'awaiting_choice' && row.telegramId) {
        await callGateway('/internal/mercado-pago/notify', {
          ...base, payerName: row.payerName ?? row.name, options: row.options,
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
      const updated = await pool.query(
        `UPDATE economy.tb_mp_pix_payment SET status = 'awaiting_choice', fk_id_user = $2, match_method = $3, plan_pending = FALSE,
                calculated_options = $4::jsonb, notified_at = NULL, notify_attempts = 0, last_notify_at = NULL, updated_at = NOW()
         WHERE id_mp_payment = $1 AND status = 'unmatched'`,
        [row.id, userId, match.method, JSON.stringify(calculatePlanOptions(row.amount, plans))]);
      if (updated.rowCount) await this.notify(row.id);
    }
  }

  // ---- Conferência pela equipe no painel ----

  /** Registra a assinatura de um recebimento que o bot não resolveu sozinho. O valor é sempre o recebido. */
  async registerByStaff(paymentRecordId: string, input: NewPayment) {
    const vip = await transaction(async (client) => {
      const row = (await client.query(
        `SELECT mp_payment_id AS "mpPaymentId", status, amount::float8 AS amount FROM economy.tb_mp_pix_payment WHERE id_mp_payment = $1 FOR UPDATE`,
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
        [paymentRecordId, input.userId, registered.plan.id, registered.months, registered.transactionId]);
      return registered.vip;
    });
    await vipsService.applyOnTelegram(vip);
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

  async choosePlan(paymentRecordId: string, userId: string, planId: number, months: number) {
    return transaction(async (client) => {
      const row = (await client.query(
        `SELECT id_mp_payment AS id, mp_payment_id AS "mpPaymentId", status, amount::float8 AS amount,
                fk_id_user AS "userId", calculated_options AS options, fk_id_transaction AS "transactionId"
         FROM economy.tb_mp_pix_payment WHERE id_mp_payment = $1 FOR UPDATE`,
        [paymentRecordId],
      )).rows[0];

      if (!row) throw new HttpError(404, 'Pagamento não encontrado.');
      if (row.userId !== userId) throw new HttpError(403, 'Este pagamento não pertence à sua conta.');
      if (row.status === 'confirmed') throw new HttpError(409, 'Este pagamento já foi confirmado e registrado na sua assinatura.');
      if (row.status === 'awaiting_admin') throw new HttpError(409, 'Este pagamento já foi encaminhado para atendimento com um administrador.');
      if (row.status !== 'awaiting_choice') throw new HttpError(409, 'Este pagamento não está mais disponível para escolha.');

      const options = (Array.isArray(row.options) ? row.options : []) as CalculatedPlanOption[];
      const planOption = options.find((item) => item.planId === planId);
      if (!planOption) throw new HttpError(400, 'Este plano não está disponível para o valor pago.');
      const monthOption = planOption.monthOptions.find((item) => item.months === months);
      if (!monthOption) throw new HttpError(400, 'Esta quantidade de meses não está disponível para o valor pago.');

      const registered = await vipsService.registerPaymentInTransaction(client, {
        userId,
        registeredBy: null,
        amount: row.amount,
        months,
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

      return {
        paymentRecordId,
        mpPaymentId: row.mpPaymentId as string,
        amount: row.amount as number,
        months,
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
              mp.match_method AS "matchMethod", mp.is_automatic AS "isAutomatic", mp.plan_pending AS "planPending",
              mp.chosen_months AS "chosenMonths", pl.name AS "chosenPlanName", mp.fk_id_transaction AS "transactionId",
              mp.fk_id_ticket AS "ticketId", mp.notified_at AS "notifiedAt", mp.resolved_at AS "resolvedAt", mp.created_at AS "createdAt",
              CASE WHEN u.id_user IS NOT NULL THEN ${personJson('u')} ELSE NULL END AS user
       FROM economy.tb_mp_pix_payment mp
       LEFT JOIN iam.vw_user_profile u ON u.id_user = mp.fk_id_user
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
