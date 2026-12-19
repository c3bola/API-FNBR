import { PoolClient } from 'pg';
import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';

const MAX_ATTEMPTS = 3;
const LEASE = `INTERVAL '2 minutes'`;

interface AnnouncementInput { botId: string; title: string; content: string; targetIds: string[]; scheduleDate?: string | null; draft?: boolean }

const ANNOUNCEMENTS = `
  SELECT a.id_announcement AS id, a.fk_id_bot AS "botId", a.title, LEFT(REGEXP_REPLACE(a.content, '\\s+', ' ', 'g'), 140) AS excerpt, a.content,
         CASE WHEN a.status = 'scheduled' AND a.scheduled_at <= NOW() THEN 'Enviando'
              ELSE (ARRAY['Rascunho', 'Agendado', 'Enviando', 'Enviado'])[ARRAY_POSITION(ARRAY['draft', 'scheduled', 'sending', 'sent'], a.status::text)] END AS status,
         COALESCE(a.finished_at, a.scheduled_at, a.created_at) AS date,
         t.names AS targets, t.ids AS "targetIds", t.delivered AS "deliveredCount", t.failed AS "failedCount", t.reach
  FROM bot_engine.tb_announcement a
  LEFT JOIN LATERAL (
    SELECT COALESCE(json_agg(c.name ORDER BY c.name), '[]'::json) AS names, COALESCE(json_agg(c.id_comunidade ORDER BY c.name), '[]'::json) AS ids,
           COUNT(*) FILTER (WHERE at.status = 'sent')::int AS delivered, COUNT(*) FILTER (WHERE at.status = 'failed')::int AS failed,
           COALESCE(SUM(c.member_count) FILTER (WHERE at.status = 'sent'), 0)::int AS reach
    FROM bot_engine.tb_announcement_target at JOIN community.tb_comunidade c ON c.id_comunidade = at.fk_id_comunidade
    WHERE at.fk_id_announcement = a.id_announcement
  ) t ON TRUE`;

class AnnouncementsService {
  async list() {
    const { rows } = await pool.query(`${ANNOUNCEMENTS} ORDER BY a.created_at DESC LIMIT 200`);
    return {
      data: rows,
      stats: {
        totalSent: rows.filter((row) => row.status === 'Enviado').length,
        totalReach: rows.reduce((total, row) => total + row.reach, 0),
        scheduled: rows.filter((row) => row.status === 'Agendado').length,
      },
    };
  }

  async get(id: string) {
    const result = await pool.query(`${ANNOUNCEMENTS} WHERE a.id_announcement = $1`, [id]);
    if (!result.rows[0]) throw new HttpError(404, 'Comunicado não encontrado.');
    return result.rows[0];
  }

  async create(input: AnnouncementInput, authorId: string) {
    this.assertTargets(input);
    const id = await transaction(async (client) => {
      const result = await client.query(
        `INSERT INTO bot_engine.tb_announcement (fk_id_bot, fk_id_author, title, content, status, scheduled_at)
         VALUES ($1, $2, $3, $4, $5::varchar, CASE WHEN $5::varchar = 'draft' THEN $6::timestamptz ELSE COALESCE($6::timestamptz, NOW()) END) RETURNING id_announcement`,
        [input.botId, authorId, input.title, input.content, input.draft ? 'draft' : 'scheduled', input.scheduleDate ?? null]);
      await this.saveTargets(client, result.rows[0].id_announcement, input.targetIds);
      return result.rows[0].id_announcement as string;
    });
    return this.get(id);
  }

  async update(id: string, input: AnnouncementInput) {
    this.assertTargets(input);
    await transaction(async (client) => {
      const result = await client.query(
        `UPDATE bot_engine.tb_announcement
         SET fk_id_bot = $2, title = $3, content = $4, status = $5::varchar, updated_at = NOW(),
             scheduled_at = CASE WHEN $5::varchar = 'draft' THEN $6::timestamptz ELSE COALESCE($6::timestamptz, NOW()) END
         WHERE id_announcement = $1 AND (status = 'draft' OR (status = 'scheduled' AND scheduled_at > NOW()))`,
        [id, input.botId, input.title, input.content, input.draft ? 'draft' : 'scheduled', input.scheduleDate ?? null]);
      if (!result.rowCount) throw new HttpError(409, 'Só é possível alterar rascunhos e comunicados ainda não enviados.');
      await client.query('DELETE FROM bot_engine.tb_announcement_target WHERE fk_id_announcement = $1', [id]);
      await this.saveTargets(client, id, input.targetIds);
    });
    return this.get(id);
  }

  async delete(id: string): Promise<void> {
    const result = await pool.query('DELETE FROM bot_engine.tb_announcement WHERE id_announcement = $1', [id]);
    if (!result.rowCount) throw new HttpError(404, 'Comunicado não encontrado.');
  }

  /** Envio pedido pelo bot, para todos os grupos onde ele está ativo. Pode copiar uma mensagem existente. */
  async broadcast(botId: string, authorId: string, input: { title: string; content?: string; sourceChatId?: number; sourceMessageId?: number }) {
    const isCopy = input.sourceChatId !== undefined && input.sourceMessageId !== undefined;
    if (!isCopy && !input.content?.trim()) throw new HttpError(400, 'Informe a mensagem.');
    return transaction(async (client) => {
      const created = await client.query(
        `INSERT INTO bot_engine.tb_announcement (fk_id_bot, fk_id_author, title, content, source_chat_id, source_message_id, status, scheduled_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'scheduled', NOW()) RETURNING id_announcement`,
        [botId, authorId, input.title, input.content ?? '', isCopy ? input.sourceChatId : null, isCopy ? input.sourceMessageId : null]);
      const id = created.rows[0].id_announcement as string;
      const targets = await client.query(
        `INSERT INTO bot_engine.tb_announcement_target (fk_id_announcement, fk_id_comunidade)
         SELECT $1, c.id_comunidade FROM community.tb_comunidade c
         JOIN bot_engine.tb_comunidade_bot_setting s ON s.fk_id_comunidade = c.id_comunidade AND s.fk_id_bot = $2 AND s.is_enabled AND s.presence <> 'absent'
         WHERE c.status = 'active' AND c.platform = 'telegram'`, [id, botId]);
      if (!targets.rowCount) throw new HttpError(409, 'O bot não está ativo em nenhum grupo.');
      return { id, targets: targets.rowCount };
    });
  }

  /** Reserva entregas vencidas. A reserva expira sozinha se o gateway cair antes de responder. */
  async claimDeliveries() {
    return transaction(async (client) => {
      const lost = await client.query(
        `UPDATE bot_engine.tb_announcement_target SET status = 'failed', error_message = COALESCE(error_message, 'O envio foi interrompido.')
         WHERE status = 'sending' AND lease_expires_at <= NOW() AND attempt_count >= ${MAX_ATTEMPTS} RETURNING fk_id_announcement`);
      for (const id of new Set(lost.rows.map((row) => row.fk_id_announcement))) await this.finish(client, id);
      const claimed = await client.query(
        `WITH due AS (
           SELECT t.fk_id_announcement, t.fk_id_comunidade
           FROM bot_engine.tb_announcement_target t JOIN bot_engine.tb_announcement a ON a.id_announcement = t.fk_id_announcement
           WHERE a.status IN ('scheduled', 'sending') AND a.scheduled_at <= NOW()
             AND t.status IN ('pending', 'sending') AND (t.lease_expires_at IS NULL OR t.lease_expires_at <= NOW()) AND t.attempt_count < ${MAX_ATTEMPTS}
           ORDER BY a.scheduled_at LIMIT 20 FOR UPDATE OF t SKIP LOCKED
         )
         UPDATE bot_engine.tb_announcement_target t
         SET status = 'sending', attempt_count = t.attempt_count + 1, lease_expires_at = NOW() + ${LEASE}
         FROM due, bot_engine.tb_announcement a, community.tb_comunidade c
         WHERE t.fk_id_announcement = due.fk_id_announcement AND t.fk_id_comunidade = due.fk_id_comunidade
           AND a.id_announcement = t.fk_id_announcement AND c.id_comunidade = t.fk_id_comunidade
         RETURNING a.fk_id_bot AS "botId", a.id_announcement AS "announcementId", c.id_comunidade AS "communityId", c.platform_id::float8 AS "chatId",
                   a.title, a.content, a.source_chat_id::float8 AS "sourceChatId", a.source_message_id::float8 AS "sourceMessageId", t.attempt_count AS attempt`);
      await client.query(
        `UPDATE bot_engine.tb_announcement SET status = 'sending', updated_at = NOW() WHERE status = 'scheduled' AND id_announcement = ANY($1::uuid[])`,
        [claimed.rows.map((row) => row.announcementId)]);
      return claimed.rows;
    });
  }

  async recordDelivery(announcementId: string, communityId: string, result: { messageId?: number | null; error?: string | null; permanent?: boolean }): Promise<void> {
    await transaction(async (client) => {
      const delivered = !result.error;
      const updated = await client.query(
        `UPDATE bot_engine.tb_announcement_target
         SET status = CASE WHEN $3 THEN 'sent' WHEN $4 OR attempt_count >= ${MAX_ATTEMPTS} THEN 'failed' ELSE 'pending' END,
             telegram_message_id = $5, error_message = $6, sent_at = CASE WHEN $3 THEN NOW() END,
             lease_expires_at = CASE WHEN $3 THEN NULL ELSE NOW() + attempt_count * INTERVAL '30 seconds' END
         WHERE fk_id_announcement = $1 AND fk_id_comunidade = $2 AND status = 'sending'`,
        [announcementId, communityId, delivered, result.permanent ?? false, result.messageId ?? null, result.error ?? null]);
      // Repetir o mesmo resultado não é erro: o gateway pode reenviar a confirmação.
      if (updated.rowCount) await this.finish(client, announcementId);
    });
  }

  private async finish(client: PoolClient, id: string): Promise<void> {
    await client.query(
      `UPDATE bot_engine.tb_announcement SET status = 'sent', finished_at = NOW(), updated_at = NOW()
       WHERE id_announcement = $1 AND NOT EXISTS (
         SELECT 1 FROM bot_engine.tb_announcement_target WHERE fk_id_announcement = $1 AND status IN ('pending', 'sending'))`, [id]);
  }

  private assertTargets(input: AnnouncementInput): void {
    if (!input.draft && !input.targetIds.length) throw new HttpError(400, 'Escolha ao menos um grupo ou canal.');
  }

  private async saveTargets(client: PoolClient, id: string, targetIds: string[]): Promise<void> {
    await client.query(
      'INSERT INTO bot_engine.tb_announcement_target (fk_id_announcement, fk_id_comunidade) SELECT $1, UNNEST($2::uuid[])', [id, [...new Set(targetIds)]]);
  }
}

export const announcementsService = new AnnouncementsService();
