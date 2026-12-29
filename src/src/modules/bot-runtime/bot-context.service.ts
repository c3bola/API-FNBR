import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../../shared/http';
import { ensureTelegramCommunity, ensureTelegramUser, TelegramChat, TelegramProfile } from '../../shared/telegram/telegram-identity';
import { BotRole, botsService, statusMessages, StoppedStatus, TODAY } from '../bots/bots.service';
import { GROUP_RULE_COLUMNS, GroupDecision, groupDecision, groupRuleJoins, strictest } from '../bots/group-policy';
import { vipsService } from '../vips/vips.service';

export interface CommandAccess {
  trigger: string;
  allowed: boolean;
  reason: 'ok' | 'unknown' | 'disabled' | 'group_not_authorized' | 'club_only' | 'admin_only' | 'private_only' | 'not_addressed';
  responseText: string | null;
  responseMediaUrl: string | null;
  responseConfig: Record<string, unknown>;
  customConfig: object;
  /** Criado no painel: o gateway responde com o texto e a imagem configurados. */
  isCustom: boolean;
  /** Aviso escrito no painel para o bloqueio neste grupo. Nulo = o bot não responde. */
  blockMessage: string | null;
  blockSource: GroupDecision['source'] | null;
  /** Escolha do painel: num grupo, só quem enviou o comando vê a resposta. */
  isEphemeral: boolean;
  /** Num grupo, outro bot no ar também atende por este nome: só responde a `/comando@Bot`. */
  isShared: boolean;
}

/**
 * Outro bot no ar responde pelo mesmo gatilho ou apelido. Uma cópia é o mesmo bot: só conta quando está no mesmo grupo.
 * $1 bot, $2 gatilho digitado, $3 grupo.
 */
const SHARED = `EXISTS (
  SELECT 1 FROM bot_engine.tb_bot other
  JOIN bot_engine.tb_module om ON om.fk_id_bot = other.id_bot AND om.status <> 'inactive'
  JOIN bot_engine.tb_command oc ON oc.fk_id_module = om.id_module AND oc.is_active AND (oc.command_trigger = $2 OR $2 = ANY(oc.aliases))
  JOIN bot_engine.tb_bot self ON self.id_bot = $1
  WHERE other.id_bot <> $1 AND other.is_active AND other.status <> 'offline'
    AND (COALESCE(other.fk_id_source_bot, other.id_bot) <> COALESCE(self.fk_id_source_bot, self.id_bot)
      OR EXISTS (SELECT 1 FROM bot_engine.tb_comunidade_bot_setting place
                 WHERE place.fk_id_bot = other.id_bot AND place.fk_id_comunidade = $3 AND place.presence = 'present')))`;

/** Quais execuções entram nas métricas: o FortMe consulta o acesso antes do gateway e deixa os comandos do painel para ele contar. */
export type UsageCount = 'all' | 'native' | 'none';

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
  /** O que dizer a quem o status do bot (manutenção ou desligado) impede de usá-lo. Num grupo em que o bot não atua, nada. */
  unavailableMessage?: string | null;
  command: CommandAccess | null;
}

class BotContextService {
  /**
   * Ponto único de entrada dos bots: registra pessoa e chat no primeiro contato e decide se o comando pode rodar.
   * Bots de moderação só passam a valer num grupo depois do /registergroup ou da ativação no painel.
   */
  async resolve(botId: string, user: TelegramProfile, chat?: TelegramChat | null, command?: string, count: UsageCount = 'all', isAddressed?: boolean): Promise<BotContext> {
    const bot = await pool.query('SELECT category, status, config_data AS config FROM bot_engine.tb_bot WHERE id_bot = $1 AND is_active', [botId]);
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
      unavailableMessage: botAllowsExecution || community?.isEnabled === false ? null : statusMessages(bot.rows[0].config)[botStatus as StoppedStatus] ?? null,
    };
    if (command) context.command = await this.evaluate(botId, command, context, count, isAddressed);
    return context;
  }

  /**
   * Autoriza um botão cuja ação vale em outro grupo, como os dos tópicos de log: o papel, a política e a presença
   * são os do grupo de origem, e não os do chat onde a pessoa clicou. Não conta como uso do comando.
   */
  async authorize(botId: string, userId: string, communityId: string | null, command: string): Promise<{ allowed: boolean; reason: string; role: BotRole | null }> {
    const account = await pool.query('SELECT status FROM iam.tb_user WHERE id_user = $1', [userId]);
    const setting = communityId ? await pool.query(
      `SELECT s.is_enabled AND c.status <> 'inactive' AND s.presence <> 'absent' AS enabled
       FROM bot_engine.tb_comunidade_bot_setting s JOIN community.tb_comunidade c ON c.id_comunidade = s.fk_id_comunidade
       WHERE s.fk_id_bot = $1 AND s.fk_id_comunidade = $2`, [botId, communityId]) : null;
    const [role, isSubscriber] = await Promise.all([botsService.role(pool, botId, userId, communityId), vipsService.isSubscriber(userId)]);
    const userStatus = account.rows[0]?.status ?? 'suspended';
    if (userStatus !== 'active') return { allowed: false, reason: 'user_blocked', role };
    if (setting && !setting.rows[0]?.enabled) return { allowed: false, reason: 'bot_unavailable', role };
    const access = await this.evaluate(botId, command, { userId, userStatus, communityId, role, isSubscriber, isEnabled: true }, 'none');
    // "Só no privado" limita onde o comando é digitado, e não os botões da equipe.
    const allowed = access.allowed || access.reason === 'private_only';
    return { allowed, reason: allowed ? 'ok' : access.reason, role };
  }

  private async community(botId: string, enabledByDefault: boolean, userId: string, chat: TelegramChat) {
    const { communityId } = await ensureTelegramCommunity(pool, chat);
    await pool.query(
      'INSERT INTO bot_engine.tb_comunidade_bot_setting (fk_id_comunidade, fk_id_bot, is_enabled) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
      [communityId, botId, enabledByDefault]);
    // Uma gravação por minuto basta para a última interação e evita disputa em grupos movimentados.
    await pool.query(
      `INSERT INTO community.tb_comunidade_member AS m (fk_id_user, fk_id_comunidade, registered_by_bot, registration_action, verified_at) VALUES ($1, $2, $3, 'command', NOW())
       ON CONFLICT (fk_id_user, fk_id_comunidade) DO UPDATE SET last_interaction_at = NOW(), status = 'active', verified_at = NOW()
       WHERE m.status <> 'active' OR m.last_interaction_at < NOW() - INTERVAL '1 minute'`, [userId, communityId, botId]);
    // Receber uma mensagem prova a presença. O intervalo evita que um update atrasado desfaça uma saída recente.
    await pool.query(
      `UPDATE bot_engine.tb_comunidade_bot_setting SET presence = 'present', presence_checked_at = NOW(), presence_error = NULL
       WHERE fk_id_comunidade = $1 AND fk_id_bot = $2 AND presence <> 'present'
         AND (presence_event_at IS NULL OR presence_event_at < NOW() - INTERVAL '2 minutes')`, [communityId, botId]);
    const result = await pool.query(
      `SELECT c.id_comunidade AS id, c.name, c.status, c.is_vip AS "isVip",
              s.is_enabled AND c.status <> 'inactive' AND s.presence <> 'absent' AS "isEnabled"
       FROM community.tb_comunidade c JOIN bot_engine.tb_comunidade_bot_setting s ON s.fk_id_comunidade = c.id_comunidade AND s.fk_id_bot = $2
       WHERE c.id_comunidade = $1`, [communityId, botId]);
    return result.rows[0] as { id: string; name: string; status: string; isVip: boolean; isEnabled: boolean };
  }

  /** `isAddressed`: a pessoa escreveu `/comando@Bot`. Sem a informação, o comando em comum continua valendo. */
  async evaluate(
    botId: string, command: string, context: Pick<BotContext, 'userId' | 'userStatus' | 'communityId' | 'role' | 'isSubscriber' | 'isEnabled'>, count: UsageCount,
    isAddressed?: boolean,
  ): Promise<CommandAccess> {
    const trigger = `/${command.replace(/^\/+/, '').toLowerCase()}`;
    const result = await pool.query(
      `SELECT c.id_command, c.access_level, c.min_access_level, c.response_config, c.custom_config, c.is_active, c.is_ephemeral, c.is_private_only, m.status AS module_status, $3::uuid IS NOT NULL AND ${SHARED} AS is_shared, ${GROUP_RULE_COLUMNS}
       FROM bot_engine.tb_command c JOIN bot_engine.tb_module m ON m.id_module = c.fk_id_module ${groupRuleJoins('$3')}
       WHERE m.fk_id_bot = $1 AND (c.command_trigger = $2 OR $2 = ANY(c.aliases)) ORDER BY (c.command_trigger = $2) DESC LIMIT 1`,
      [botId, trigger, context.communityId]);
    const row = result.rows[0];
    if (!row) {
      return {
        trigger, allowed: false, reason: 'unknown', responseText: null, responseMediaUrl: null, responseConfig: {}, customConfig: {}, isCustom: false,
        blockMessage: null, blockSource: null, isEphemeral: true, isShared: false,
      };
    }
    const isAdmin = context.role !== null;
    // Um módulo em teste responde só aos administradores do bot.
    const level = strictest(row.access_level, row.min_access_level, row.module_status === 'testing' ? 'admin' : 'community');
    const group = context.communityId ? groupDecision(row) : null;
    // Estado global, depois o grupo e só então a pessoa: um bloqueio superior prevalece.
    const reason = row.is_shared && isAddressed === false ? 'not_addressed'
      : !row.is_active || row.module_status === 'inactive' ? 'disabled'
      : group && !group.allowed ? 'group_not_authorized'
        : level === 'admin' && !isAdmin ? 'admin_only'
          : level === 'club' && !isAdmin && !context.isSubscriber ? 'club_only'
            // Por último: quem decide um botão de outro grupo (`authorize`) só ignora esta regra depois de passar por todas as outras.
            : row.is_private_only && context.communityId ? 'private_only' : 'ok';
    if (reason === 'ok' && context.userStatus === 'active' && context.isEnabled && (count === 'all' || (count === 'native' && !row.is_custom))) {
      await pool.query(
        `INSERT INTO bot_engine.tb_command_usage AS u (fk_id_command, usage_date, fk_id_user) VALUES ($1, ${TODAY}, $2)
         ON CONFLICT (fk_id_command, usage_date, fk_id_user) DO UPDATE SET executions = u.executions + 1`, [row.id_command, context.userId]);
    }
    return {
      trigger: row.command_trigger, allowed: reason === 'ok', reason, customConfig: row.custom_config, isCustom: row.is_custom,
      responseText: row.response_config?.text || null, responseMediaUrl: row.response_config?.mediaUrl || null,
      responseConfig: (row.response_config && typeof row.response_config === 'object' ? row.response_config : {}) as Record<string, unknown>,
      blockMessage: reason === 'group_not_authorized' ? group!.message : null,
      blockSource: reason === 'group_not_authorized' ? group!.source : null, isEphemeral: row.is_ephemeral, isShared: row.is_shared,
    };
  }
}

export const botContextService = new BotContextService();
