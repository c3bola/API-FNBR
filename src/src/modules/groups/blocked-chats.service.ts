import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { callGateway, invalidateGatewayCache } from '../../shared/gateway-client';
import { HttpError } from '../../shared/http';

interface LeaveResult { botId: string; status: 'left' | 'absent' | 'failed'; error: string | null }

const COLUMNS = `b.chat_id AS "chatId", COALESCE(c.name, b.name) AS name, COALESCE(c.type, b.type) AS type, b.reason, u.name AS "blockedBy", b.created_at AS "createdAt"`;
const FROM = `FROM community.tb_blocked_chat b
  LEFT JOIN community.tb_comunidade c ON c.platform = 'telegram' AND c.platform_id = b.chat_id
  LEFT JOIN iam.vw_user_profile u ON u.id_user = b.fk_id_created_by`;

/** Grupos e canais em que nenhum bot pode ficar. O gateway tira os bots e sai de novo se alguém os adicionar. */
class BlockedChatsService {
  async list() {
    return (await pool.query(`SELECT ${COLUMNS} ${FROM} ORDER BY b.created_at DESC`)).rows;
  }

  async ids(): Promise<number[]> {
    return (await pool.query('SELECT chat_id::float8 AS id FROM community.tb_blocked_chat')).rows.map((row) => row.id);
  }

  async isBlocked(chatId: string | number): Promise<boolean> {
    return Boolean((await pool.query('SELECT 1 FROM community.tb_blocked_chat WHERE chat_id = $1', [String(chatId)])).rowCount);
  }

  /** O bloqueio vale mesmo se o gateway não responder: cada bot sai ao receber a próxima atualização do chat. */
  async block(chatId: string, reason: string | null, userId: string) {
    await transaction(async (client) => {
      const community = (await client.query(
        `SELECT id_comunidade, name, type, status, is_official FROM community.tb_comunidade WHERE platform = 'telegram' AND platform_id = $1 FOR UPDATE`, [chatId])).rows[0];
      if (community?.is_official) throw new HttpError(409, 'Este é um grupo oficial. Para bloqueá-lo, tire antes a marca de oficial.');
      if ((await client.query('SELECT 1 FROM bot_engine.tb_bot_channel WHERE chat_id::text = $1 LIMIT 1', [chatId])).rowCount) {
        throw new HttpError(409, 'Um bot usa este chat para logs, atendimento ou avisos. Troque o canal nas configurações do bot antes de bloquear.');
      }
      const created = await client.query(
        `INSERT INTO community.tb_blocked_chat (chat_id, name, type, reason, previous_status, fk_id_created_by) VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (chat_id) DO NOTHING RETURNING chat_id`,
        [chatId, community?.name ?? null, community?.type ?? null, reason?.trim() || null, community?.status ?? null, userId]);
      if (!created.rowCount) throw new HttpError(409, 'Este chat já está bloqueado.');
      if (community) await client.query(`UPDATE community.tb_comunidade SET status = 'inactive', updated_at = NOW() WHERE id_comunidade = $1`, [community.id_comunidade]);
    });
    const result = await this.leave(chatId);
    const chat = (await pool.query(`SELECT ${COLUMNS} ${FROM} WHERE b.chat_id = $1`, [chatId])).rows[0];
    return { chat, ...result };
  }

  /** Os bots não voltam sozinhos: alguém precisa adicioná-los de novo. As configurações do grupo continuam guardadas. */
  async unblock(chatId: string): Promise<void> {
    await transaction(async (client) => {
      const removed = await client.query('DELETE FROM community.tb_blocked_chat WHERE chat_id = $1 RETURNING previous_status', [chatId]);
      if (!removed.rows[0]) throw new HttpError(404, 'Este chat não está bloqueado.');
      await client.query(
        `UPDATE community.tb_comunidade SET status = COALESCE($2, 'active'), updated_at = NOW() WHERE platform = 'telegram' AND platform_id = $1`,
        [chatId, removed.rows[0].previous_status]);
    });
    await invalidateGatewayCache({ scopes: ['blocked', 'communities'] });
  }

  private async leave(chatId: string) {
    try {
      const { results } = await callGateway<{ results: LeaveResult[] }>('/internal/chats/leave', { chatId: Number(chatId) }, 60_000);
      const gone = results.filter((item) => item.status !== 'failed').map((item) => item.botId);
      await pool.query(
        `UPDATE bot_engine.tb_comunidade_bot_setting s SET presence = 'absent', presence_event_at = NOW(), presence_checked_at = NOW(), presence_error = NULL, updated_at = NOW()
         FROM community.tb_comunidade c WHERE c.id_comunidade = s.fk_id_comunidade AND c.platform = 'telegram' AND c.platform_id = $1 AND s.fk_id_bot = ANY($2::text[])`, [chatId, gone]);
      const names = new Map((await pool.query('SELECT id_bot AS id, name FROM bot_engine.tb_bot')).rows.map((row) => [row.id as string, row.name as string]));
      return { bots: results.map((item) => ({ ...item, name: names.get(item.botId) ?? item.botId })), error: null };
    } catch (error) {
      console.warn(`[Groups] ${chatId} bloqueado, mas os bots ainda não saíram:`, error instanceof Error ? error.message : error);
      return { bots: [], error: error instanceof HttpError ? error.message : 'Não foi possível tirar os bots agora.' };
    }
  }
}

export const blockedChatsService = new BlockedChatsService();
