import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { callGateway, invalidateGatewayCache } from '../../shared/gateway-client';
import { HttpError } from '../../shared/http';
import { ensureTelegramUser } from '../../shared/telegram/telegram-identity';
import { GROUP_RULE_COLUMNS, groupDecision, groupRuleJoins, isDiagnostic, strictest } from './group-policy';

export interface PresenceReport {
  source: 'event' | 'check';
  /** Momento do evento no Telegram, ou do início da consulta. */
  at: string;
  presence?: 'present' | 'absent';
  botStatus?: string | null;
  rights?: Record<string, boolean>;
  memberCount?: number | null;
  title?: string | null;
  /** Falha ao consultar: não altera a presença conhecida. */
  error?: string | null;
}

export interface MembershipReport {
  telegramUserId: number; chatId: number;
  status: 'active' | 'left' | 'kicked' | 'unknown';
  firstName?: string | null; lastName?: string | null; username?: string | null;
}

interface PolicyInput { id: number; state: 'inherit' | 'allow' | 'block'; blockMessage?: string | null }
export interface PermissionsInput { revision: number; modules: PolicyInput[]; commands: PolicyInput[] }

/** Direitos sem os quais parte do bot não funciona, por categoria. */
const REQUIRED_RIGHTS: Record<string, string[]> = {
  'Moderação': ['can_delete_messages', 'can_restrict_members', 'can_pin_messages', 'can_invite_users'],
  'Sorteios': ['can_pin_messages', 'can_promote_members'],
};

const CHANGED = 'As permissões deste grupo foram alteradas por outra pessoa. Recarregue a página antes de salvar.';

class BotGroupsService {
  // ---- Presença ----

  async presence(botId: string) {
    const bot = await this.bot(botId);
    const result = await pool.query(
      `SELECT c.id_comunidade AS id, c.platform_id::float8 AS "chatId", c.name, c.type, c.is_official AS "isOfficial", c.is_vip AS "isVip", c.status,
              s.is_enabled AS "isEnabled", s.presence, s.bot_status AS "botStatus", s.bot_rights AS rights, s.presence_event_at AS "lastEventAt",
              s.presence_checked_at AS "lastCheckedAt", s.presence_error AS error,
              EXISTS (SELECT 1 FROM bot_engine.tb_bot_channel ch WHERE ch.fk_id_bot = s.fk_id_bot AND ch.chat_id::text = c.platform_id
                      AND (ch.purpose LIKE 'log%' OR ch.purpose LIKE 'ticket:%')) AS "isStaff",
              (SELECT COUNT(*)::int FROM bot_engine.tb_group_policy p WHERE p.fk_id_bot = s.fk_id_bot AND p.fk_id_comunidade = c.id_comunidade) AS "customRules"
       FROM bot_engine.tb_comunidade_bot_setting s JOIN community.tb_comunidade c ON c.id_comunidade = s.fk_id_comunidade
       WHERE s.fk_id_bot = $1 AND c.platform = 'telegram' AND c.type IN ('group', 'supergroup') ORDER BY c.is_official DESC, c.name`, [botId]);
    const required = REQUIRED_RIGHTS[bot.category] ?? [];
    return {
      groups: result.rows.map(({ rights, ...row }) => ({
        ...row, missingRights: row.presence === 'present' && row.botStatus ? required.filter((right) => rights?.[right] !== true) : [],
      })),
    };
  }

  /** Chats que o gateway deve conferir, inclusive os desligados no painel. */
  async knownChats(botId: string) {
    const result = await pool.query(
      `SELECT c.platform_id::float8 AS "chatId", s.presence FROM bot_engine.tb_comunidade_bot_setting s
       JOIN community.tb_comunidade c ON c.id_comunidade = s.fk_id_comunidade
       WHERE s.fk_id_bot = $1 AND c.platform = 'telegram' AND c.status <> 'inactive' ORDER BY s.presence_checked_at NULLS FIRST`, [botId]);
    return result.rows;
  }

  /**
   * Grava o que o Telegram informou sobre o bot neste grupo. Eventos podem chegar fora de ordem e consultas podem
   * terminar depois de um evento mais novo: só o registro mais recente prevalece.
   * Nunca liga nem desliga o bot: isso é decisão do operador.
   */
  async reportPresence(botId: string, communityId: string, report: PresenceReport): Promise<{ applied: boolean; presence: string }> {
    const target = [communityId, botId];
    if (!report.presence) {
      await pool.query(
        `UPDATE bot_engine.tb_comunidade_bot_setting SET presence_error = $3 WHERE fk_id_comunidade = $1 AND fk_id_bot = $2`,
        [...target, (report.error ?? 'Falha ao consultar o Telegram.').slice(0, 300)]);
      return { applied: false, presence: await this.currentPresence(botId, communityId) };
    }
    const result = await pool.query(
      `UPDATE bot_engine.tb_comunidade_bot_setting
       SET presence = $3, bot_status = $4, bot_rights = $5::jsonb, presence_error = NULL, updated_at = NOW(),
           presence_event_at = CASE WHEN $6 THEN $7::timestamptz ELSE presence_event_at END, presence_checked_at = GREATEST(presence_checked_at, $7::timestamptz)
       WHERE fk_id_comunidade = $1 AND fk_id_bot = $2 AND (presence_event_at IS NULL OR presence_event_at <= $7::timestamptz)
       RETURNING presence`,
      [...target, report.presence, report.botStatus ?? null, JSON.stringify(report.rights ?? {}), report.source === 'event', report.at]);
    if (!result.rows[0]) return { applied: false, presence: await this.currentPresence(botId, communityId) };
    if (report.memberCount != null) {
      await pool.query('UPDATE community.tb_comunidade SET member_count = $2, updated_at = NOW() WHERE id_comunidade = $1 AND member_count IS DISTINCT FROM $2',
        [communityId, report.memberCount]);
    }
    return { applied: true, presence: result.rows[0].presence };
  }

  async reconcile(botId: string, groupId?: string) {
    await this.bot(botId);
    const chatId = groupId ? Number((await this.group(botId, groupId)).platform_id) : undefined;
    const result = await callGateway<{ checked: number; present: number; absent: number; failed: number }>(
      `/internal/bots/${encodeURIComponent(botId)}/presence`, { chatId });
    return { ...result, ...(await this.presence(botId)) };
  }

  // ---- Vínculo das pessoas com os grupos ----

  /** Vínculos que este bot deve conferir: os nunca confirmados primeiro, depois os mais antigos. Cada grupo é de um bot só. */
  async membershipsToVerify(botId: string, limit: number) {
    const result = await pool.query(
      `SELECT p.telegram_id::float8 AS "telegramUserId", c.platform_id::float8 AS "chatId"
       FROM community.tb_comunidade_member m
       JOIN community.tb_comunidade c ON c.id_comunidade = m.fk_id_comunidade AND c.platform = 'telegram' AND c.status = 'active' AND c.type <> 'channel'
       JOIN iam.vw_user_profile p ON p.id_user = m.fk_id_user AND p.telegram_id IS NOT NULL
       WHERE m.status = 'active' AND (m.verified_at IS NULL OR m.verified_at < NOW() - INTERVAL '7 days')
         AND (m.verify_attempt_at IS NULL OR m.verify_attempt_at < NOW() - INTERVAL '1 day')
         AND $1 = (SELECT s.fk_id_bot FROM bot_engine.tb_comunidade_bot_setting s JOIN bot_engine.tb_bot b ON b.id_bot = s.fk_id_bot AND b.is_active
                   WHERE s.fk_id_comunidade = c.id_comunidade AND s.presence = 'present'
                   ORDER BY (s.bot_status = 'administrator') DESC NULLS LAST, b.sort_order LIMIT 1)
       ORDER BY m.verified_at NULLS FIRST LIMIT $2`, [botId, limit]);
    return result.rows;
  }

  async reportMemberships(items: MembershipReport[]): Promise<{ updated: number }> {
    let updated = 0;
    for (const item of items) {
      const { userId } = await ensureTelegramUser(pool, { id: item.telegramUserId, firstName: item.firstName, lastName: item.lastName, username: item.username });
      const result = await pool.query(
        `UPDATE community.tb_comunidade_member m
         SET status = CASE WHEN $3 = 'unknown' THEN m.status ELSE $3 END, verify_attempt_at = NOW(),
             verified_at = CASE WHEN $3 = 'unknown' THEN m.verified_at ELSE NOW() END
         FROM community.tb_comunidade c
         WHERE c.id_comunidade = m.fk_id_comunidade AND c.platform = 'telegram' AND c.platform_id = $2 AND m.fk_id_user = $1`,
        [userId, String(item.chatId), item.status]);
      updated += result.rowCount ?? 0;
    }
    return { updated };
  }

  // ---- Permissões do grupo ----

  async permissions(botId: string, groupId: string) {
    const group = await this.group(botId, groupId);
    const result = await pool.query(
      `SELECT m.id_module, m.code AS module_code, m.name AS module_name, m.icon AS module_icon, m.status AS module_status,
              c.id_command, c.aliases, c.description, c.is_active, c.access_level, c.min_access_level, ${GROUP_RULE_COLUMNS}
       FROM bot_engine.tb_module m LEFT JOIN bot_engine.tb_command c ON c.fk_id_module = m.id_module ${groupRuleJoins('$2')}
       WHERE m.fk_id_bot = $1 ORDER BY m.id_module, c.id_command`, [botId, groupId]);
    const modules = new Map<number, { id: number; code: string; name: string; icon: string; status: string; state: string; blockMessage: string | null; commands: object[] }>();
    for (const row of result.rows) {
      const module = modules.get(row.id_module) ?? {
        id: row.id_module, code: row.module_code, name: row.module_name, icon: row.module_icon, status: row.module_status,
        state: row.module_allowed === false ? 'block' : 'inherit', blockMessage: row.module_message, commands: [] as object[],
      };
      modules.set(row.id_module, module);
      if (!row.id_command) continue;
      const decision = groupDecision(row);
      const inherited = row.group_scope === 'all' || row.is_listed;
      const globallyOn = row.is_active && row.module_status !== 'inactive';
      module.commands.push({
        id: row.id_command, trigger: row.command_trigger, aliases: row.aliases, description: row.description, isCustom: row.is_custom,
        accessLevel: strictest(row.access_level, row.min_access_level), minAccessLevel: row.min_access_level, isActive: row.is_active,
        state: row.command_allowed === null ? 'inherit' : row.command_allowed ? 'allow' : 'block', blockMessage: row.command_message,
        isLocked: isDiagnostic(row), inheritedAllowed: inherited,
        effectiveAllowed: globallyOn && decision.allowed && group.reachable,
        effectiveReason: !group.reachable ? 'bot_unavailable' : !globallyOn ? 'disabled' : decision.allowed ? 'ok' : `${decision.source}_blocked`,
      });
    }
    return {
      groupId, groupName: group.name, isOfficial: group.is_official, presence: group.presence, isEnabled: group.is_enabled, revision: group.policy_revision,
      updatedBy: group.updated_by, updatedAt: group.updated_at, modules: [...modules.values()],
    };
  }

  /** Grava a matriz inteira. `revision` é a que a tela leu: se mudou, outra pessoa salvou antes. */
  async savePermissions(botId: string, groupId: string, input: PermissionsInput, userId: string) {
    const group = await this.group(botId, groupId);
    if (input.modules.some((item) => item.state === 'allow')) throw new HttpError(400, 'Um módulo só pode ser herdado ou bloqueado.');
    await transaction(async (client) => {
      const locked = await client.query(
        `UPDATE bot_engine.tb_comunidade_bot_setting SET policy_revision = policy_revision + 1
         WHERE fk_id_bot = $1 AND fk_id_comunidade = $2 AND policy_revision = $3 RETURNING policy_revision`, [botId, groupId, input.revision]);
      if (!locked.rows[0]) throw new HttpError(409, CHANGED);
      const moduleIds = input.modules.map((item) => item.id);
      const commandIds = input.commands.map((item) => item.id);
      const owned = await client.query(
        `SELECT (SELECT COUNT(*)::int FROM bot_engine.tb_module WHERE fk_id_bot = $1 AND id_module = ANY($2::int[])) AS modules,
                (SELECT COUNT(*)::int FROM bot_engine.tb_command c JOIN bot_engine.tb_module m ON m.id_module = c.fk_id_module
                 WHERE m.fk_id_bot = $1 AND c.id_command = ANY($3::int[]) AND (c.command_trigger <> '/myid' OR c.is_custom)) AS commands`,
        [botId, moduleIds, commandIds]);
      if (owned.rows[0].modules !== new Set(moduleIds).size || owned.rows[0].commands !== new Set(commandIds).size) {
        throw new HttpError(400, 'Há um módulo ou comando que não pode ser configurado neste bot.');
      }
      await client.query('DELETE FROM bot_engine.tb_group_policy WHERE fk_id_bot = $1 AND fk_id_comunidade = $2', [botId, groupId]);
      for (const [kind, items] of [['fk_id_module', input.modules], ['fk_id_command', input.commands]] as const) {
        for (const item of items.filter(({ state }) => state !== 'inherit')) {
          await client.query(
            `INSERT INTO bot_engine.tb_group_policy (fk_id_bot, fk_id_comunidade, ${kind}, is_allowed, block_message, fk_id_updated_by) VALUES ($1, $2, $3, $4, $5, $6)`,
            [botId, groupId, item.id, item.state === 'allow', item.state === 'block' ? item.blockMessage?.trim() || null : null, userId]);
        }
      }
    });
    await invalidateGatewayCache({ botId, chatId: group.platform_id, scopes: ['communities', 'commands'], syncPermissions: false });
    return this.permissions(botId, groupId);
  }

  private async currentPresence(botId: string, communityId: string): Promise<string> {
    const result = await pool.query('SELECT presence FROM bot_engine.tb_comunidade_bot_setting WHERE fk_id_bot = $1 AND fk_id_comunidade = $2', [botId, communityId]);
    if (!result.rows[0]) throw new HttpError(404, 'O bot não está registrado neste grupo.');
    return result.rows[0].presence;
  }

  private async bot(botId: string): Promise<{ category: string }> {
    const result = await pool.query('SELECT category FROM bot_engine.tb_bot WHERE id_bot = $1', [botId]);
    if (!result.rows[0]) throw new HttpError(404, 'Bot não encontrado.');
    return result.rows[0];
  }

  private async group(botId: string, groupId: string) {
    const result = await pool.query(
      `SELECT c.name, c.platform_id, c.is_official, s.presence, s.is_enabled, s.policy_revision,
              s.is_enabled AND c.status <> 'inactive' AND s.presence <> 'absent' AS reachable, last.name AS updated_by, last.updated_at
       FROM bot_engine.tb_comunidade_bot_setting s JOIN community.tb_comunidade c ON c.id_comunidade = s.fk_id_comunidade
       LEFT JOIN LATERAL (SELECT p.updated_at, u.name FROM bot_engine.tb_group_policy p LEFT JOIN iam.vw_user_profile u ON u.id_user = p.fk_id_updated_by
                          WHERE p.fk_id_bot = s.fk_id_bot AND p.fk_id_comunidade = s.fk_id_comunidade ORDER BY p.updated_at DESC LIMIT 1) last ON TRUE
       WHERE s.fk_id_bot = $1 AND s.fk_id_comunidade = $2`, [botId, groupId]);
    if (!result.rows[0]) throw new HttpError(404, 'O bot não está registrado neste grupo.');
    return result.rows[0];
  }
}

export const botGroupsService = new BotGroupsService();
