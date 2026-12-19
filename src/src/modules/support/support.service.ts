import { pool } from '../../infra/database/postgres.config';
import { Queryable } from '../../infra/database/transaction';
import { callGateway, invalidateGatewayCache } from '../../shared/gateway-client';
import { HttpError } from '../../shared/http';
import { personJson } from '../../shared/person';

const TICKETS = `
  SELECT t.id_ticket AS id, t.fk_type AS type, tt.name AS "typeName", t.status, ${personJson('p')} AS user, a.name AS attendant, t.invite_link AS "inviteLink",
         t.service_chat_id::float8 AS "serviceChatId", t.service_thread_id::float8 AS "serviceThreadId", t.service_message_id::float8 AS "serviceMessageId",
         t.created_at AS "createdAt", t.closed_at AS "closedAt", t.fk_id_bot AS "botId"
  FROM community.tb_ticket t JOIN community.tb_ticket_type tt ON tt.code = t.fk_type
  JOIN iam.vw_user_profile p ON p.id_user = t.fk_id_user
  LEFT JOIN iam.vw_user_profile a ON a.id_user = t.fk_id_attendant`;

const PARTNERS = `
  SELECT pt.id_partner AS id, ${personJson('p')} AS user, pt.name, pt.description, pt.invite_link AS "inviteLink", pt.created_at AS "createdAt",
         (SELECT COUNT(*)::int FROM community.tb_partner_post po WHERE po.fk_id_partner = pt.id_partner AND po.created_at > NOW() - INTERVAL '30 days') AS posts
  FROM community.tb_partner pt JOIN iam.vw_user_profile p ON p.id_user = pt.fk_id_user`;

const extraColumns = 'keyword, text, media_type AS "mediaType", telegram_file_id AS "telegramFileId", fk_id_comunidade AS "groupId", updated_at AS "updatedAt"';

export interface ExtraInput { text?: string | null; mediaType?: string | null; telegramFileId?: string | null }
export interface TicketChanges {
  status?: 'in_progress' | 'closed'; attendantUserId?: string; inviteLink?: string | null; serviceChatId?: number; serviceThreadId?: number | null; serviceMessageId?: number;
}

class SupportService {
  async tickets(status?: string) {
    return (await pool.query(`${TICKETS} WHERE $1::text IS NULL OR t.status = $1 ORDER BY (t.status = 'closed'), t.created_at DESC LIMIT 200`, [status ?? null])).rows;
  }

  async ticket(id: string, db: Queryable = pool) {
    const result = await db.query(`${TICKETS} WHERE t.id_ticket = $1`, [id.toLowerCase()]);
    if (!result.rows[0]) throw new HttpError(404, 'Atendimento não encontrado.');
    return result.rows[0];
  }

  async ticketDetail(id: string) {
    const ticket = await this.ticket(id);
    const messages = await pool.query(
      `SELECT m.id_message::int AS id, COALESCE(p.name, 'Conta removida') AS author, m.from_staff AS "fromStaff", m.text, m.created_at AS "createdAt"
       FROM community.tb_ticket_message m LEFT JOIN iam.vw_user_profile p ON p.id_user = m.fk_id_author
       WHERE m.fk_id_ticket = $1 ORDER BY m.created_at LIMIT 500`, [ticket.id]);
    return { ticket, messages: messages.rows };
  }

  /** Cada pessoa tem no máximo um atendimento aberto. */
  async openTicket(botId: string, userId: string, type: string) {
    const result = await pool.query(
      `INSERT INTO community.tb_ticket (fk_id_user, fk_type, fk_id_bot) SELECT $1, code, $3 FROM community.tb_ticket_type WHERE code = $2
       ON CONFLICT (fk_id_user) WHERE status <> 'closed' DO NOTHING RETURNING id_ticket`, [userId, type, botId]);
    if (result.rows[0]) return { created: true, ticket: await this.ticket(result.rows[0].id_ticket) };
    const open = await this.findOpenTicket({ userId });
    if (!open) throw new HttpError(400, 'Tipo de atendimento inválido.');
    return { created: false, ticket: open };
  }

  /** Com `botId`, só os atendimentos daquele bot: ele não alcança o grupo da equipe de outro. Localiza pela pessoa, pelo ID ou por qualquer mensagem do atendimento no grupo da equipe. */
  async findOpenTicket(filter: { botId?: string; userId?: string; serviceMessageId?: number; ticketId?: string }) {
    const result = await pool.query(
      `${TICKETS} WHERE t.status <> 'closed' AND ($4::text IS NULL OR t.fk_id_bot = $4) AND (t.fk_id_user = $1 OR t.id_ticket = $2 OR t.service_message_id = $3
         OR EXISTS (SELECT 1 FROM community.tb_ticket_message m WHERE m.fk_id_ticket = t.id_ticket AND m.service_message_id = $3))
       ORDER BY t.created_at DESC LIMIT 1`, [filter.userId ?? null, filter.ticketId?.toLowerCase() ?? null, filter.serviceMessageId ?? null, filter.botId ?? null]);
    return result.rows[0] ?? null;
  }

  async updateTicket(id: string, input: TicketChanges) {
    await this.ticket(id);
    const result = await pool.query(
      `UPDATE community.tb_ticket
       SET status = COALESCE($2, status), fk_id_attendant = COALESCE($3, fk_id_attendant), invite_link = COALESCE($4, invite_link),
           service_chat_id = COALESCE($5, service_chat_id), service_thread_id = COALESCE($6, service_thread_id),
           service_message_id = COALESCE($7, service_message_id), closed_at = CASE WHEN $2 = 'closed' THEN NOW() END
       WHERE id_ticket = $1 AND status <> 'closed'`,
      [id.toLowerCase(), input.status ?? null, input.attendantUserId ?? null, input.inviteLink ?? null, input.serviceChatId ?? null,
        input.serviceThreadId ?? null, input.serviceMessageId ?? null]);
    if (!result.rowCount) throw new HttpError(409, 'Este atendimento já foi encerrado.');
    return this.ticket(id);
  }

  async addTicketMessage(id: string, authorId: string, input: { fromStaff: boolean; text?: string | null; serviceMessageId?: number | null }): Promise<void> {
    await pool.query(
      'INSERT INTO community.tb_ticket_message (fk_id_ticket, fk_id_author, from_staff, text, service_message_id) VALUES ($1, $2, $3, $4, $5)',
      [(await this.ticket(id)).id, authorId, input.fromStaff, input.text ?? null, input.serviceMessageId ?? null]);
  }

  async closeFromPanel(id: string, attendantUserId: string) {
    const closed = await this.updateTicket(id, { status: 'closed', attendantUserId });
    await callGateway('/internal/tickets/close', { ticket: closed })
      .catch((error) => console.warn('[Support] Ticket encerrado no banco, mas o aviso no Telegram falhou:', error instanceof Error ? error.message : error));
    return closed;
  }

  async replyFromPanel(id: string, attendantUserId: string, text: string) {
    const trimmed = text.trim();
    if (!trimmed) throw new HttpError(400, 'Informe a resposta.');
    const ticket = await this.ticket(id);
    if (ticket.status === 'closed') throw new HttpError(409, 'Este atendimento já foi encerrado.');
    if (ticket.status === 'open') {
      await this.updateTicket(id, { status: 'in_progress', attendantUserId });
    }
    const inserted = await pool.query(
      `INSERT INTO community.tb_ticket_message (fk_id_ticket, fk_id_author, from_staff, text)
       VALUES ($1, $2, TRUE, $3)
       RETURNING id_message AS id, from_staff AS "fromStaff", text, created_at AS "createdAt"`,
      [ticket.id, attendantUserId, trimmed],
    );
    const author = await pool.query('SELECT name FROM iam.vw_user_profile WHERE id_user = $1', [attendantUserId]);
    const message = { ...inserted.rows[0], author: author.rows[0]?.name ?? 'Equipe' };
    await callGateway('/internal/tickets/reply', { ticket, text: trimmed, author: message.author })
      .catch((error) => console.warn('[Support] Resposta salva, mas o envio no Telegram falhou:', error instanceof Error ? error.message : error));
    return message;
  }

  async partnerPosts(partnerId: number) {
    const exists = await pool.query('SELECT 1 FROM community.tb_partner WHERE id_partner = $1', [partnerId]);
    if (!exists.rows[0]) throw new HttpError(404, 'Parceiro não encontrado.');
    const result = await pool.query(
      `SELECT po.id_post AS id, c.name AS "groupName", c.platform_id::float8 AS "chatId",
              po.telegram_message_id::float8 AS "messageId", po.created_at AS "createdAt"
       FROM community.tb_partner_post po
       JOIN community.tb_comunidade c ON c.id_comunidade = po.fk_id_comunidade
       WHERE po.fk_id_partner = $1
       ORDER BY po.created_at DESC LIMIT 50`,
      [partnerId],
    );
    return result.rows;
  }

  async partners() {
    return (await pool.query(`${PARTNERS} WHERE pt.is_active ORDER BY pt.name`)).rows;
  }

  async savePartner(userId: string, input: { name: string; description?: string | null; inviteLink?: string | null }) {
    await pool.query(
      `INSERT INTO community.tb_partner (fk_id_user, name, description, invite_link) VALUES ($1, $2, $3, $4)
       ON CONFLICT (fk_id_user) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description,
         invite_link = COALESCE(EXCLUDED.invite_link, tb_partner.invite_link), is_active = TRUE`,
      [userId, input.name, input.description ?? null, input.inviteLink ?? null]);
    return (await pool.query(`${PARTNERS} WHERE pt.fk_id_user = $1`, [userId])).rows[0];
  }

  async removePartner(filter: { id?: number; userId?: string }): Promise<void> {
    const result = await pool.query(
      'UPDATE community.tb_partner SET is_active = FALSE WHERE is_active AND (id_partner = $1 OR fk_id_user = $2)', [filter.id ?? null, filter.userId ?? null]);
    if (!result.rowCount) throw new HttpError(404, 'Parceiro não encontrado.');
  }

  async recordPartnerPost(userId: string, communityId: string, messageId: number) {
    const partner = (await pool.query(`${PARTNERS} WHERE pt.fk_id_user = $1 AND pt.is_active`, [userId])).rows[0];
    if (!partner) throw new HttpError(404, 'Parceiro não encontrado.');
    await pool.query(
      'INSERT INTO community.tb_partner_post (fk_id_partner, fk_id_comunidade, telegram_message_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
      [partner.id, communityId, messageId]);
    const today = await pool.query(
      `SELECT COUNT(*)::int AS total FROM community.tb_partner_post
       WHERE fk_id_partner = $1 AND (created_at AT TIME ZONE 'America/Sao_Paulo')::date = (NOW() AT TIME ZONE 'America/Sao_Paulo')::date`, [partner.id]);
    return { partner, postsToday: today.rows[0].total };
  }

  async extras() {
    return (await pool.query(`SELECT ${extraColumns} FROM community.tb_message_extra ORDER BY keyword`)).rows;
  }

  async saveExtra(keyword: string, input: ExtraInput, userId: string | null) {
    const normalized = keyword.trim().replace(/^#/, '').toLowerCase();
    if (!/^[\p{L}\p{N}_-]{1,50}$/u.test(normalized)) throw new HttpError(400, 'A palavra aceita letras, números, "_" e "-".');
    if (!input.text?.trim() && !input.telegramFileId) throw new HttpError(400, 'Informe o texto ou a mídia da resposta.');
    if (Boolean(input.mediaType) !== Boolean(input.telegramFileId)) throw new HttpError(400, 'A mídia da resposta está incompleta.');
    const result = await pool.query(
      `INSERT INTO community.tb_message_extra (keyword, text, media_type, telegram_file_id, fk_id_created_by) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (fk_id_comunidade, keyword) DO UPDATE
       SET text = EXCLUDED.text, media_type = EXCLUDED.media_type, telegram_file_id = EXCLUDED.telegram_file_id, updated_at = NOW()
       RETURNING ${extraColumns}`, [normalized, input.text ?? null, input.mediaType ?? null, input.telegramFileId ?? null, userId]);
    await invalidateGatewayCache({ scopes: ['extras'] });
    return result.rows[0];
  }

  async deleteExtra(keyword: string): Promise<void> {
    const result = await pool.query('DELETE FROM community.tb_message_extra WHERE keyword = $1', [keyword.trim().replace(/^#/, '').toLowerCase()]);
    if (!result.rowCount) throw new HttpError(404, 'Resposta não encontrada.');
    await invalidateGatewayCache({ scopes: ['extras'] });
  }
}

export const supportService = new SupportService();
