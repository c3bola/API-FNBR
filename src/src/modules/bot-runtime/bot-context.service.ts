import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../../shared/http';
import { ensureTelegramCommunity, ensureTelegramUser, TelegramChat, TelegramProfile } from '../../shared/telegram/telegram-identity';
import { BotRole, botsService, TODAY } from '../bots/bots.service';
import { vipsService } from '../vips/vips.service';

export interface CommandAccess {
  trigger: string;
  allowed: boolean;
  reason: 'ok' | 'unknown' | 'disabled' | 'group_not_authorized' | 'club_only' | 'admin_only';
  responseText: string | null;
  responseMediaUrl: string | null;
  responseConfig: Record<string, unknown>;
  customConfig: object;
  /** Criado no painel: o gateway responde com o texto e a imagem configurados. */
  isCustom: boolean;
}

export interface BotContext {
  userId: string;
  userStatus: 'active' | 'suspended' | 'banned';
  communityId: string | null;
  communityName: string | null;
  communityStatus: string | null;
  isVipCommunity: boolean;
  isEnabled: boolean;
  role: BotRole | null;
  isSubscriber: boolean;
  command: CommandAccess | null;
}

class BotContextService {
  /**
   * Ponto único de entrada dos bots: registra pessoa e chat no primeiro contato e decide se o comando pode rodar.
   * Bots de moderação só passam a valer num grupo depois do /registergroup ou da ativação no painel.
   * `countCustom`: o FortMe consulta o acesso antes do gateway; sem isso, um comando do painel contaria dois usos.
   */
  async resolve(botId: string, user: TelegramProfile, chat?: TelegramChat | null, command?: string, countCustom = true): Promise<BotContext> {
    const bot = await pool.query('SELECT category, status FROM bot_engine.tb_bot WHERE id_bot = $1 AND is_active', [botId]);
    if (!bot.rows[0]) throw new HttpError(404, 'Bot não encontrado ou inativo.');
    const botStatus = bot.rows[0].status as string;
    const account = await ensureTelegramUser(pool, user);
    const community = chat ? await this.community(botId, bot.rows[0].category !== 'Moderação', account.userId, chat) : null;
    const [role, isSubscriber] = await Promise.all([
      botsService.role(pool, botId, account.userId, community?.id ?? null), vipsService.isSubscriber(account.userId)]);
    const botAllowsExecution = botStatus === 'online' || (botStatus === 'maintenance' && role !== null);
    const context: BotContext = {
      userId: account.userId, userStatus: account.status, communityId: community?.id ?? null, communityName: community?.name ?? null,
      communityStatus: community?.status ?? null, isVipCommunity: community?.isVip ?? false,
      isEnabled: (community?.isEnabled ?? true) && botAllowsExecution,
      role, isSubscriber, command: null,
    };
    if (command) context.command = await this.evaluate(botId, command, context, countCustom);
    return context;
  }

  private async community(botId: string, enabledByDefault: boolean, userId: string, chat: TelegramChat) {
    const { communityId } = await ensureTelegramCommunity(pool, chat);
    await pool.query(
      'INSERT INTO bot_engine.tb_comunidade_bot_setting (fk_id_comunidade, fk_id_bot, is_enabled) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
      [communityId, botId, enabledByDefault]);
    // Uma gravação por minuto basta para a última interação e evita disputa em grupos movimentados.
    await pool.query(
      `INSERT INTO community.tb_comunidade_member AS m (fk_id_user, fk_id_comunidade, registered_by_bot, registration_action) VALUES ($1, $2, $3, 'command')
       ON CONFLICT (fk_id_user, fk_id_comunidade) DO UPDATE SET last_interaction_at = NOW(), status = 'active'
       WHERE m.status <> 'active' OR m.last_interaction_at < NOW() - INTERVAL '1 minute'`, [userId, communityId, botId]);
    const result = await pool.query(
      `SELECT c.id_comunidade AS id, c.name, c.status, c.is_vip AS "isVip", s.is_enabled AND c.status = 'active' AS "isEnabled"
       FROM community.tb_comunidade c JOIN bot_engine.tb_comunidade_bot_setting s ON s.fk_id_comunidade = c.id_comunidade AND s.fk_id_bot = $2
       WHERE c.id_comunidade = $1`, [communityId, botId]);
    return result.rows[0] as { id: string; name: string; status: string; isVip: boolean; isEnabled: boolean };
  }

  private async evaluate(botId: string, command: string, context: BotContext, countCustom: boolean): Promise<CommandAccess> {
    const trigger = `/${command.replace(/^\/+/, '').toLowerCase()}`;
    const result = await pool.query(
      // Um módulo em teste responde só aos administradores do bot.
      `SELECT c.id_command, c.command_trigger, CASE WHEN m.status = 'testing' THEN 'admin' ELSE c.access_level END AS access_level, c.response_config, c.custom_config, c.is_custom, c.is_active AND m.status <> 'inactive' AS is_active,
              NOT EXISTS (SELECT 1 FROM bot_engine.tb_command_authorized_group g WHERE g.fk_id_command = c.id_command)
                OR EXISTS (SELECT 1 FROM bot_engine.tb_command_authorized_group g WHERE g.fk_id_command = c.id_command AND g.fk_id_comunidade = $3) AS group_allowed
       FROM bot_engine.tb_command c JOIN bot_engine.tb_module m ON m.id_module = c.fk_id_module
       WHERE m.fk_id_bot = $1 AND (c.command_trigger = $2 OR $2 = ANY(c.aliases)) ORDER BY (c.command_trigger = $2) DESC LIMIT 1`,
      [botId, trigger, context.communityId]);
    const row = result.rows[0];
    if (!row) return { trigger, allowed: false, reason: 'unknown', responseText: null, responseMediaUrl: null, responseConfig: {}, customConfig: {}, isCustom: false };
    const isAdmin = context.role !== null;
    const reason = !row.is_active ? 'disabled'
      : row.access_level === 'admin' && !isAdmin ? 'admin_only'
        : row.access_level === 'club' && !isAdmin && !context.isSubscriber ? 'club_only'
          : context.communityId && !row.group_allowed ? 'group_not_authorized' : 'ok';
    if (reason === 'ok' && context.userStatus === 'active' && context.isEnabled && (countCustom || !row.is_custom)) {
      await pool.query(
        `INSERT INTO bot_engine.tb_command_usage AS u (fk_id_command, usage_date, fk_id_user) VALUES ($1, ${TODAY}, $2)
         ON CONFLICT (fk_id_command, usage_date, fk_id_user) DO UPDATE SET executions = u.executions + 1`, [row.id_command, context.userId]);
    }
    return {
      trigger: row.command_trigger, allowed: reason === 'ok', reason, customConfig: row.custom_config, isCustom: row.is_custom,
      responseText: row.response_config?.text || null, responseMediaUrl: row.response_config?.mediaUrl || null,
      responseConfig: (row.response_config && typeof row.response_config === 'object' ? row.response_config : {}) as Record<string, unknown>,
    };
  }
}

export const botContextService = new BotContextService();
