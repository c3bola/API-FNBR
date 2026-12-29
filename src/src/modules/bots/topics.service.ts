import { pool } from '../../infra/database/postgres.config';
import { callGateway } from '../../shared/gateway-client';
import { HttpError } from '../../shared/http';

export interface SeenTopic { chatId: number; threadId: number; name: string; isClosed?: boolean; /** Nome de quando o tópico foi criado, que pode ter mudado. */ isOriginal?: boolean }

/** O tópico Geral não aceita ser citado no envio: sem número, a mensagem já vai para ele. */
export const threadOrGeneral = (threadId?: number | null): number | null => threadId && threadId > 1 ? threadId : null;

/** Tópicos que os bots viram. O Telegram não tem como listá-los. */
class TopicsService {
  async list(chatId: number) {
    const { rows } = await pool.query(
      `SELECT known.thread_id::float8 AS "threadId", t.name, COALESCE(t.is_closed, FALSE) AS "isClosed"
       FROM (SELECT thread_id FROM community.tb_telegram_topic WHERE chat_id = $1
             UNION SELECT thread_id FROM bot_engine.tb_bot_channel WHERE chat_id = $1 AND thread_id IS NOT NULL) known
       LEFT JOIN community.tb_telegram_topic t ON t.chat_id = $1 AND t.thread_id = known.thread_id
       ORDER BY t.name IS NULL, LOWER(t.name), known.thread_id`, [chatId]);
    const group = await pool.query(`SELECT is_forum FROM community.tb_comunidade WHERE platform = 'telegram' AND platform_id = $1::text`, [chatId]);
    return { isForum: Boolean(group.rows[0]?.is_forum) || rows.length > 0, topics: rows };
  }

  async create(botId: string, chatId: number, name: string) {
    const title = name.trim();
    if (!title) throw new HttpError(400, 'Informe o nome do tópico.');
    const { threadId } = await callGateway<{ threadId: number }>(`/internal/bots/${encodeURIComponent(botId)}/topics`, { chatId, name: title });
    await this.seen({ chatId, threadId, name: title });
    return { threadId, name: title, isClosed: false };
  }

  async seen({ chatId, threadId, name, isClosed, isOriginal }: SeenTopic): Promise<void> {
    if (!threadOrGeneral(threadId) || !name.trim()) return;
    await pool.query(
      `INSERT INTO community.tb_telegram_topic (chat_id, thread_id, name, is_closed) VALUES ($1, $2, LEFT($3, 128), COALESCE($4, FALSE))
       ON CONFLICT (chat_id, thread_id) DO UPDATE
         SET name = CASE WHEN $5 THEN tb_telegram_topic.name ELSE EXCLUDED.name END, is_closed = COALESCE($4, tb_telegram_topic.is_closed), updated_at = NOW()`,
      [chatId, threadId, name.trim(), isClosed ?? null, Boolean(isOriginal)]);
  }
}

export const topicsService = new TopicsService();
