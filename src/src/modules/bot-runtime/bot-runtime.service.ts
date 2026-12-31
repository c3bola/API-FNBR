import { threadOrGeneral } from '../bots/topics.service';
import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { invalidateGatewayConfig } from '../../shared/gateway-client';
import { HttpError } from '../../shared/http';
import { ensureTelegramCommunity, ensureTelegramUser, TelegramChat } from '../../shared/telegram/telegram-identity';
import { personJson } from '../../shared/person';
import { botGroupsService } from '../bots/bot-groups.service';
import { BotRole, botsService } from '../bots/bots.service';
import { blockedChatsService } from '../groups/blocked-chats.service';
import { groupsService } from '../groups/groups.service';
import { globalChats } from '../moderation/in-force';
import { moderationConfig } from '../moderation/moderation-config';
import { moderationService } from '../moderation/moderation.service';

type JsonObject = Record<string, unknown>;

const isObject = (value: unknown): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value);

function mergeDeep(base: JsonObject, changes: JsonObject): JsonObject {
  const result = { ...base };
  for (const [key, value] of Object.entries(changes)) {
    const current = result[key];
    result[key] = isObject(current) && isObject(value) ? mergeDeep(current, value) : value;
  }
  return result;
}

const COMMUNITIES = `
  SELECT c.id_comunidade AS id, c.platform_id::float8 AS "chatId", c.name, c.type, c.is_forum AS "isForum", c.is_vip AS "isVip", m.name AS mode,
         s.is_enabled AS "isEnabled", s.config_data AS config, s.state_data AS state, b.category
  FROM bot_engine.tb_comunidade_bot_setting s
  JOIN community.tb_comunidade c ON c.id_comunidade = s.fk_id_comunidade AND c.platform = 'telegram'
  JOIN community.tb_mode m ON m.id_mode = c.fk_id_mode
  JOIN bot_engine.tb_bot b ON b.id_bot = s.fk_id_bot`;

function toCommunity({ category, ...row }: JsonObject) {
  return { ...row, config: category === 'Moderação' ? moderationConfig(row.config) : row.config };
}

class BotRuntimeService {
  /** Operações sensíveis são conferidas aqui também, e não só no gateway. */
  async requireRole(botId: string, telegramId: number, allowed: BotRole[], communityId: string | null = null): Promise<string> {
    const userId = await this.userId(telegramId);
    const role = await botsService.role(pool, botId, userId, communityId);
    if (!role || !allowed.includes(role)) throw new HttpError(403, 'Você não tem permissão para fazer isso.');
    return userId;
  }

  /** Punir e liberar exige papel no grupo afetado, qualquer que seja o nível configurado para o comando. */
  async requireModerator(botId: string, telegramId: number | null | undefined, communityId: string | null): Promise<string> {
    if (!telegramId) throw new HttpError(403, 'Uma punição manual precisa identificar quem a aplicou.');
    return this.requireRole(botId, telegramId, ['owner', 'admin', 'moderator'], communityId);
  }

  /** Banir direto, sem votação, é só do SuperAdmin da aplicação: ser administrador do grupo ou do bot não basta. */
  async requireSuperAdmin(telegramId: number | null | undefined): Promise<string> {
    if (!telegramId) throw new HttpError(403, 'Um banimento direto precisa identificar quem o aplicou.');
    const userId = await this.userId(telegramId);
    await botsService.requirePanelOwner(userId, 'Só um Super Admin pode banir diretamente. Membros do Clubinho podem abrir uma votação.');
    return userId;
  }

  async assertPunishable(botId: string, userId: string, communityId: string | null): Promise<void> {
    if (await botsService.role(pool, botId, userId, communityId)) throw new HttpError(403, 'Não é possível punir alguém da equipe.');
  }

  async userId(telegramId: number): Promise<string> {
    const result = await pool.query('SELECT id_user FROM iam.vw_user_profile WHERE telegram_id = $1', [telegramId]);
    if (!result.rows[0]) throw new HttpError(404, 'Usuário não encontrado.');
    return result.rows[0].id_user;
  }

  async communityId(chatId: number): Promise<string> {
    const result = await pool.query(`SELECT id_comunidade FROM community.tb_comunidade WHERE platform = 'telegram' AND platform_id = $1`, [String(chatId)]);
    if (!result.rows[0]) throw new HttpError(404, 'Grupo não encontrado.');
    return result.rows[0].id_comunidade;
  }

  optionalCommunityId(chatId: number | null | undefined): Promise<string | null> {
    return chatId ? this.communityId(chatId) : Promise.resolve(null);
  }

  async communities(botId: string) {
    const result = await pool.query(`${COMMUNITIES} WHERE s.fk_id_bot = $1 AND s.is_enabled AND c.status <> 'inactive' AND s.presence <> 'absent' ORDER BY c.name`, [botId]);
    return result.rows.map(toCommunity);
  }

  async registerCommunity(botId: string, chat: TelegramChat) {
    if (await blockedChatsService.isBlocked(chat.id)) throw new HttpError(403, 'Este grupo está bloqueado.');
    const { category } = await botsService.get(botId);
    const { communityId } = await ensureTelegramCommunity(pool, chat);
    await pool.query(`UPDATE community.tb_comunidade SET status = 'active', updated_at = NOW() WHERE id_comunidade = $1 AND status <> 'active'`, [communityId]);
    await pool.query(
      `INSERT INTO bot_engine.tb_comunidade_bot_setting (fk_id_comunidade, fk_id_bot, is_enabled) VALUES ($1, $2, TRUE)
       ON CONFLICT (fk_id_comunidade, fk_id_bot) DO UPDATE SET is_enabled = TRUE, updated_at = NOW()`, [communityId, botId]);
    if (category === 'Moderação') {
      for (const id of await groupsService.releaseOtherModerators(pool, communityId, botId)) {
        await invalidateGatewayConfig(id, String(chat.id), false);
      }
      await groupsService.syncClubPromotions(Number(chat.id));
    }
    return this.community(botId, communityId);
  }

  async updateCommunity(botId: string, chatId: number, input: { isEnabled?: boolean; status?: string; memberCount?: number; config?: JsonObject; state?: JsonObject }) {
    const communityId = await this.communityId(chatId);
    await transaction(async (client) => {
      const current = await client.query(
        'SELECT config_data FROM bot_engine.tb_comunidade_bot_setting WHERE fk_id_comunidade = $1 AND fk_id_bot = $2 FOR UPDATE', [communityId, botId]);
      if (!current.rows[0]) throw new HttpError(404, 'O bot não está registrado neste grupo.');
      await client.query(
        `UPDATE bot_engine.tb_comunidade_bot_setting
         SET is_enabled = COALESCE($3, is_enabled), config_data = $4::jsonb, state_data = jsonb_strip_nulls(state_data || $5::jsonb), updated_at = NOW()
         WHERE fk_id_comunidade = $1 AND fk_id_bot = $2`,
        [communityId, botId, input.isEnabled ?? null, JSON.stringify(mergeDeep(current.rows[0].config_data, input.config ?? {})), JSON.stringify(input.state ?? {})]);
      await client.query(
        'UPDATE community.tb_comunidade SET member_count = COALESCE($2, member_count), updated_at = NOW() WHERE id_comunidade = $1', [communityId, input.memberCount ?? null]);
    });
    // Gateways antigos avisam a saída por aqui. Ela vale para este bot, e não para o grupo.
    if (input.status) {
      await botGroupsService.reportPresence(botId, communityId, {
        source: 'event', at: new Date().toISOString(), presence: input.status === 'kicked' ? 'absent' : 'present' });
    }
    return this.community(botId, communityId);
  }

  async removeAdmin(botId: string, telegramUserId: number, requestedBy: number): Promise<void> {
    await this.requireRole(botId, requestedBy, ['owner', 'admin']);
    const result = await pool.query(
      `DELETE FROM bot_engine.tb_bot_admin a USING iam.vw_user_profile p
       WHERE p.id_user = a.fk_id_user AND a.fk_id_bot = $1 AND p.telegram_id = $2 AND a.role <> 'owner'`, [botId, telegramUserId]);
    if (!result.rowCount) throw new HttpError(404, 'Esta pessoa não é administradora do bot ou não pode ser removida.');
  }

  async channels(botId: string) {
    const result = await pool.query(
      `SELECT purpose, chat_id::float8 AS "chatId", thread_id::float8 AS "threadId" FROM bot_engine.tb_bot_channel WHERE fk_id_bot = $1 ORDER BY purpose`, [botId]);
    return result.rows;
  }

  async saveChannel(botId: string, purpose: string, input: { chatId: number; threadId?: number | null }) {
    const result = await pool.query(
      `INSERT INTO bot_engine.tb_bot_channel (fk_id_bot, purpose, chat_id, thread_id) VALUES ($1, $2, $3, $4)
       ON CONFLICT (fk_id_bot, purpose) DO UPDATE SET chat_id = EXCLUDED.chat_id, thread_id = EXCLUDED.thread_id, updated_at = NOW()
       RETURNING purpose, chat_id::float8 AS "chatId", thread_id::float8 AS "threadId"`, [botId, purpose, input.chatId, threadOrGeneral(input.threadId)]);
    return result.rows[0];
  }

  async moderationStatus(botId: string, telegramUserId: number) {
    const result = await pool.query(`SELECT p.id_user, ${personJson('p')} AS user FROM iam.vw_user_profile p WHERE p.telegram_id = $1`, [telegramUserId]);
    const row = result.rows[0];
    const [actions, bans, mutes] = await Promise.all([
      row ? moderationService.history(row.id_user, true) : [], globalChats(botId, 'ban'), globalChats(botId, 'mute')]);
    const ids = (chats: { platform_id: string }[]) => chats.map((chat) => Number(chat.platform_id));
    // Onde o bot precisa liberar a pessoa quando a punição vale para todos os grupos.
    return { user: row?.user ?? null, actions, globalChatIds: { ban: ids(bans), mute: ids(mutes) } };
  }

  async updateMember(botId: string, telegramUserId: number, input: {
    chatId: number; customTag?: string | null; rulesAccepted?: boolean; status?: string; firstName?: string | null; lastName?: string | null; username?: string | null;
  }) {
    const { userId } = await ensureTelegramUser(pool, { id: telegramUserId, firstName: input.firstName, lastName: input.lastName, username: input.username });
    const communityId = await this.communityId(input.chatId);
    const result = await pool.query(
      `INSERT INTO community.tb_comunidade_member AS m (fk_id_user, fk_id_comunidade, registered_by_bot, registration_action, custom_tag, rules_accepted_at, status, verified_at)
       VALUES ($1, $2, $3, 'join', $5, CASE WHEN $6 THEN NOW() END, COALESCE($7, 'active'), CASE WHEN $7::text IS NOT NULL THEN NOW() END)
       ON CONFLICT (fk_id_user, fk_id_comunidade) DO UPDATE
       SET custom_tag = CASE WHEN $4 THEN $5 ELSE m.custom_tag END,
           rules_accepted_at = CASE WHEN $6 IS NULL THEN m.rules_accepted_at WHEN $6 THEN COALESCE(m.rules_accepted_at, NOW()) END,
           status = COALESCE($7, m.status), verified_at = COALESCE(EXCLUDED.verified_at, m.verified_at), last_interaction_at = NOW()
       RETURNING fk_id_user AS "userId", custom_tag AS "customTag", rules_accepted_at IS NOT NULL AS "rulesAccepted"`,
      [userId, communityId, botId, input.customTag !== undefined, input.customTag?.trim() || null, input.rulesAccepted ?? null, input.status ?? null]);
    const mutes = await moderationService.history(userId, true);
    // O silêncio de um assinante vale em todos os grupos, menos no do Clubinho.
    const isVip = (await pool.query('SELECT is_vip FROM community.tb_comunidade WHERE id_comunidade = $1', [communityId])).rows[0]?.is_vip === true;
    const underVote = (await pool.query(
      `SELECT 1 FROM community.tb_ban_vote WHERE fk_id_target = $1 AND fk_id_comunidade = $2 AND status IN ('opening', 'open', 'executing')`, [userId, communityId])).rowCount;
    return {
      ...result.rows[0],
      isMutedManually: Boolean(underVote) || mutes.some((action) => action.type === 'mute' && action.source !== 'rules' && ((action.groupId === null && !isVip) || action.groupId === communityId)),
    };
  }

  async scheduleCleanup(botId: string, input: { chatId: number; messageId: number; userId?: number | null; kind: string; delaySeconds: number }) {
    await pool.query(
      `INSERT INTO community.tb_message_cleanup (fk_id_bot, chat_id, message_id, telegram_user_id, kind, delete_at)
       VALUES ($1, $2, $3, $4, $5, NOW() + $6::int * INTERVAL '1 second') ON CONFLICT DO NOTHING`,
      [botId, input.chatId, input.messageId, input.userId ?? null, input.kind, input.delaySeconds]);
    const recent = await pool.query(
      `SELECT COUNT(*)::int AS total FROM community.tb_message_cleanup
       WHERE fk_id_bot = $1 AND chat_id = $2 AND telegram_user_id = $3 AND kind = 'gif' AND created_at > NOW() - INTERVAL '1 day'`,
      [botId, input.chatId, input.userId ?? null]);
    return { recentCount: recent.rows[0].total };
  }

  async dueCleanup(botId: string) {
    const result = await pool.query(
      `UPDATE community.tb_message_cleanup SET deleted_at = NOW() WHERE id_cleanup IN (
         SELECT id_cleanup FROM community.tb_message_cleanup WHERE fk_id_bot = $1 AND deleted_at IS NULL AND delete_at <= NOW()
         ORDER BY delete_at LIMIT 100 FOR UPDATE SKIP LOCKED)
       RETURNING chat_id::float8 AS "chatId", message_id::float8 AS "messageId", kind`, [botId]);
    await pool.query(`DELETE FROM community.tb_message_cleanup WHERE fk_id_bot = $1 AND deleted_at < NOW() - INTERVAL '7 days'`, [botId]);
    return result.rows;
  }

  private async community(botId: string, communityId: string) {
    const result = await pool.query(`${COMMUNITIES} WHERE s.fk_id_bot = $1 AND c.id_comunidade = $2`, [botId, communityId]);
    return toCommunity(result.rows[0]);
  }
}

export const botRuntimeService = new BotRuntimeService();
