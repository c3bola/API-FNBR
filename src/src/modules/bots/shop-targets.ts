import { pool } from '../../infra/database/postgres.config';

export interface PostTarget {
  key: string;
  label: string;
  chatId: number;
  threadId?: number;
  /** Recebe a postagem automática. */
  enabled: boolean;
}

/** Destinos ligados ou desligados um a um. Os que não estão em `targets` seguem `autoPostChannel` ou `autoPostGroups`. */
export interface TargetSettings { autoPostChannel: boolean; autoPostGroups: boolean; targets: Record<string, boolean> }

/** Todos os lugares que podem receber a loja de um bot, ligados ou não: o canal `shop:post` e os grupos em que ele está. */
export async function shopTargets(botId: string, settings: TargetSettings): Promise<PostTarget[]> {
  const targets: PostTarget[] = [];
  // O canal escolhido pode ser um dos grupos: cada conversa recebe a loja uma vez.
  const seen = new Set<number>();
  const { rows: channels } = await pool.query<{ chat_id: string; thread_id: string | null }>(
    `SELECT chat_id::text AS chat_id, thread_id::text AS thread_id FROM bot_engine.tb_bot_channel WHERE fk_id_bot = $1 AND purpose = 'shop:post'`, [botId]);
  for (const row of channels) {
    const chatId = Number(row.chat_id);
    const threadId = row.thread_id ? Number(row.thread_id) : undefined;
    if (seen.has(chatId)) continue;
    seen.add(chatId);
    const key = `channel:${chatId}:${threadId ?? 0}`;
    targets.push({ key, label: threadId ? 'Tópico da loja' : 'Canal da loja', chatId, threadId, enabled: settings.targets[key] ?? settings.autoPostChannel });
  }

  const { rows: groups } = await pool.query<{ name: string; platform_id: string }>(
    `SELECT c.name, c.platform_id
     FROM bot_engine.tb_comunidade_bot_setting s JOIN community.tb_comunidade c ON c.id_comunidade = s.fk_id_comunidade
     WHERE s.fk_id_bot = $1 AND s.is_enabled AND s.presence <> 'absent'
       AND NOT EXISTS (SELECT 1 FROM community.tb_blocked_chat b WHERE b.chat_id::text = c.platform_id)
       AND c.status = 'active' AND c.platform = 'telegram'
     ORDER BY c.name`, [botId]);
  for (const row of groups) {
    const chatId = Number(row.platform_id);
    if (!Number.isFinite(chatId) || seen.has(chatId)) continue;
    seen.add(chatId);
    const key = `group:${chatId}:0`;
    targets.push({ key, label: row.name, chatId, enabled: settings.targets[key] ?? settings.autoPostGroups });
  }
  return targets;
}
