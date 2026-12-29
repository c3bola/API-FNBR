import { pool } from '../../infra/database/postgres.config';
import { Queryable } from '../../infra/database/transaction';
import { callGateway, invalidateGatewayCache } from '../../shared/gateway-client';
import { HttpError } from '../../shared/http';
import { personJson } from '../../shared/person';

const TICKETS = `
  SELECT t.id_ticket AS id, t.fk_type AS type, tt.name AS "typeName", t.status, ${personJson('p')} AS user, a.name AS attendant, t.invite_link AS "inviteLink",
         ARRAY(SELECT i.link FROM community.tb_ticket_invite i WHERE i.fk_id_ticket = t.id_ticket AND i.revoked_at IS NULL ORDER BY i.id_invite) AS "activeLinks",
         t.service_chat_id::float8 AS "serviceChatId", t.service_thread_id::float8 AS "serviceThreadId", t.service_message_id::float8 AS "serviceMessageId",
         t.created_at AS "createdAt", t.closed_at AS "closedAt", t.fk_id_bot AS "botId"
  FROM community.tb_ticket t JOIN community.tb_ticket_type tt ON tt.code = t.fk_type
  JOIN iam.vw_user_profile p ON p.id_user = t.fk_id_user
  LEFT JOIN iam.vw_user_profile a ON a.id_user = t.fk_id_attendant`;

const extraColumns = 'keyword, text, media_type AS "mediaType", telegram_file_id AS "telegramFileId", fk_id_comunidade AS "groupId", updated_at AS "updatedAt"';

/** Marcam uma divulgação do Clubinho, por isso não podem ser respostas rápidas. */
const RESERVED_KEYWORDS = ['div', 'divulgacao', 'pub'];

export interface ExtraInput { text?: string | null; mediaType?: string | null; telegramFileId?: string | null }
export interface TicketChanges {
  status?: 'in_progress' | 'closed'; attendantUserId?: string; inviteLink?: string | null; serviceChatId?: number; serviceThreadId?: number | null; serviceMessageId?: number;
}

/** Quantos links vão ao Telegram de uma vez, e quanto esperar por eles. */
const REVOKE_BATCH = 200;
const REVOKE_TIMEOUT_MS = 90_000;

class SupportService {
  async tickets(status?: string) {
    return (await pool.query(`${TICKETS} WHERE $1::text IS NULL OR t.status = $1 ORDER BY (t.status = 'closed'), t.created_at DESC LIMIT 200`, [status ?? null])).rows;
  }

  async ticket(id: string, db: Queryable = pool) {
    const result = await db.query(`${TICKETS} WHERE t.id_ticket = $1`, [id.toLowerCase()]);
    if (!result.rows[0]) throw new HttpError(404, 'Atendimento não encontrado.');
    return result.rows[0];
  }

  /**
   * O que foi trocado no privado e, no grupo da equipe, tudo o que foi dito entre a boas-vindas do bot (o "offset")
   * e a saída da pessoa ou o fim do ticket. Uma mensagem copiada do privado para o grupo aparece uma vez só.
   */
  async ticketDetail(id: string) {
    const ticket = await this.ticket(id);
    const messages = await pool.query(
      `SELECT * FROM (
         SELECT m.id_message::int AS id, COALESCE(p.name, 'Conta removida') AS author, m.from_staff AS "fromStaff", m.text, m.created_at AS "createdAt", 'private' AS place
         FROM community.tb_ticket_message m LEFT JOIN iam.vw_user_profile p ON p.id_user = m.fk_id_author
         WHERE m.fk_id_ticket = $1
         UNION ALL
         SELECT -s.message_id::int, COALESCE(p.name, 'Conta removida'), s.fk_id_author IS DISTINCT FROM t.fk_id_user,
                COALESCE(s.text, CASE WHEN s.media_type IS NOT NULL THEN '[' || s.media_type || ']' END), s.sent_at, 'group'
         FROM community.tb_ticket t
         JOIN community.tb_support_chat_message s ON s.chat_id = t.joined_chat_id AND s.message_id >= t.joined_message_id
           AND s.sent_at <= COALESCE(t.left_at, t.closed_at, 'infinity'::timestamptz)
         LEFT JOIN iam.vw_user_profile p ON p.id_user = s.fk_id_author
         WHERE t.id_ticket = $1
           AND NOT EXISTS (SELECT 1 FROM community.tb_ticket_message m WHERE m.fk_id_ticket = t.id_ticket AND m.service_message_id = s.message_id)
       ) messages
       -- O Telegram dá a hora em segundos: no mesmo segundo, vale a ordem de chegada de cada origem.
       ORDER BY DATE_TRUNC('second', "createdAt"), place = 'group', ABS(id) LIMIT 1000`, [ticket.id]);
    return { ticket, messages: messages.rows };
  }

  /** A boas-vindas do bot no grupo da equipe é o marco de entrada. Voltar ao grupo no mesmo ticket mantém o primeiro marco. */
  async markJoined(id: string, chatId: number, messageId: number): Promise<void> {
    const result = await pool.query(
      `UPDATE community.tb_ticket SET joined_chat_id = COALESCE(joined_chat_id, $2), joined_message_id = COALESCE(joined_message_id, $3),
              joined_at = COALESCE(joined_at, NOW()), left_at = NULL
       WHERE id_ticket = $1 AND status <> 'closed'`, [id.toLowerCase(), chatId, messageId]);
    if (!result.rowCount) throw new HttpError(409, 'Este atendimento já foi encerrado.');
  }

  /** A pessoa saiu (ou foi retirada) do grupo da equipe: a conversa do ticket termina aqui. */
  async markLeft(chatId: number, userId: string): Promise<void> {
    await pool.query(
      `UPDATE community.tb_ticket SET left_at = NOW()
       WHERE fk_id_user = $2 AND joined_chat_id = $1 AND left_at IS NULL`, [chatId, userId]);
  }

  /** Grava a mensagem só se alguém com ticket em andamento estiver no grupo agora; fora disso o grupo é só da equipe. */
  async recordChatMessage(input: { chatId: number; messageId: number; threadId?: number | null; authorId: string | null; text?: string | null; mediaType?: string | null; sentAt: string }) {
    const result = await pool.query(
      `INSERT INTO community.tb_support_chat_message (chat_id, message_id, thread_id, fk_id_author, text, media_type, sent_at)
       SELECT $1, $2, $3, $4, $5, $6, $7
       WHERE EXISTS (SELECT 1 FROM community.tb_ticket t WHERE t.joined_chat_id = $1 AND t.joined_message_id <= $2 AND t.left_at IS NULL AND t.status <> 'closed')
       ON CONFLICT (chat_id, message_id) DO NOTHING`,
      [input.chatId, input.messageId, input.threadId ?? null, input.authorId, input.text?.slice(0, 4096) ?? null, input.mediaType ?? null, input.sentAt]);
    return { recorded: Boolean(result.rowCount) };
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
           service_message_id = COALESCE($7, service_message_id), closed_at = CASE WHEN $2 = 'closed' THEN NOW() END,
           left_at = CASE WHEN $2 = 'closed' AND joined_at IS NOT NULL THEN COALESCE(left_at, NOW()) ELSE left_at END
       WHERE id_ticket = $1 AND status <> 'closed'`,
      [id.toLowerCase(), input.status ?? null, input.attendantUserId ?? null, input.inviteLink ?? null, input.serviceChatId ?? null,
        input.serviceThreadId ?? null, input.serviceMessageId ?? null]);
    if (!result.rowCount) throw new HttpError(409, 'Este atendimento já foi encerrado.');
    if (input.inviteLink) {
      await pool.query(
        `INSERT INTO community.tb_ticket_invite (fk_id_ticket, chat_id, link)
         SELECT id_ticket, service_chat_id, $2 FROM community.tb_ticket WHERE id_ticket = $1 AND service_chat_id IS NOT NULL
         ON CONFLICT (fk_id_ticket, link) DO UPDATE SET revoked_at = NULL, created_at = NOW()`, [id.toLowerCase(), input.inviteLink]);
    }
    return this.ticket(id);
  }

  /** Links que o Telegram confirmou como revogados. */
  async markRevoked(links: string[]): Promise<void> {
    await pool.query('UPDATE community.tb_ticket_invite SET revoked_at = NOW() WHERE link = ANY($1::text[]) AND revoked_at IS NULL', [links]);
  }

  async activeInvites() {
    return (await pool.query('SELECT COUNT(*)::int AS active FROM community.tb_ticket_invite WHERE revoked_at IS NULL')).rows[0];
  }

  /** Revoga todos os links do grupo de atendimento, dos mais novos para os mais antigos. Só quem criou o link pode revogá-lo: cada bot cuida dos seus. */
  async revokeInvites() {
    const invites = (await pool.query(
      `SELECT t.fk_id_bot AS "botId", i.chat_id::float8 AS "chatId", i.link FROM community.tb_ticket_invite i JOIN community.tb_ticket t ON t.id_ticket = i.fk_id_ticket
       WHERE i.revoked_at IS NULL ORDER BY i.id_invite DESC LIMIT ${REVOKE_BATCH}`)).rows as { botId: string; chatId: number; link: string }[];
    let [revoked, error]: [number, string | null] = [0, null];
    for (const botId of new Set(invites.map((invite) => invite.botId))) {
      const mine = invites.filter((invite) => invite.botId === botId).map(({ chatId, link }) => ({ chatId, link }));
      try {
        const result = await callGateway<{ revoked: string[]; error: string | null }>('/internal/tickets/revoke-invites', { botId, invites: mine }, REVOKE_TIMEOUT_MS);
        await this.markRevoked(result.revoked);
        revoked += result.revoked.length;
        error ??= result.error;
      } catch (failure) {
        error ??= failure instanceof Error ? failure.message : 'O gateway dos bots não respondeu.';
      }
    }
    return { revoked, remaining: (await this.activeInvites()).active as number, error };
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
       RETURNING id_message::int AS id, from_staff AS "fromStaff", text, created_at AS "createdAt", 'private' AS place`,
      [ticket.id, attendantUserId, trimmed],
    );
    const author = await pool.query('SELECT name FROM iam.vw_user_profile WHERE id_user = $1', [attendantUserId]);
    const message = { ...inserted.rows[0], author: author.rows[0]?.name ?? 'Equipe' };
    await callGateway('/internal/tickets/reply', { ticket, text: trimmed, author: message.author })
      .catch((error) => console.warn('[Support] Resposta salva, mas o envio no Telegram falhou:', error instanceof Error ? error.message : error));
    return message;
  }

  async extras() {
    return (await pool.query(`SELECT ${extraColumns} FROM community.tb_message_extra ORDER BY keyword`)).rows;
  }

  async saveExtra(keyword: string, input: ExtraInput, userId: string | null) {
    const normalized = keyword.trim().replace(/^#/, '').toLowerCase();
    if (!/^[\p{L}\p{N}_-]{1,50}$/u.test(normalized)) throw new HttpError(400, 'A palavra aceita letras, números, "_" e "-".');
    if (RESERVED_KEYWORDS.includes(normalized)) throw new HttpError(409, `#${normalized} é reservada para as divulgações do Clubinho.`);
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
