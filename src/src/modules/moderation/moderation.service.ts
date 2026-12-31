import { PoolClient } from 'pg';
import { pool } from '../../infra/database/postgres.config';
import { Queryable, transaction } from '../../infra/database/transaction';
import { callGateway } from '../../shared/gateway-client';
import { HttpError } from '../../shared/http';
import { personJson } from '../../shared/person';
import { botEventsService } from '../bots/bot-events.service';
import { botsService, TODAY } from '../bots/bots.service';
import { clubSuspended, globalChats, globalScope, inForce, TargetChat } from './in-force';
import { moderationConfig } from './moderation-config';

export type ActionType = 'ban' | 'mute' | 'warn';

export interface NewAction {
  botId: string;
  userId: string;
  communityId: string | null;
  moderatorId: string | null;
  type: ActionType;
  source: string;
  reason: string | null;
  durationHours: number | null;
}

export interface ActionRecord {
  id: string; type: ActionType; source: string; reason: string | null; status: string;
  groupId: string | null; groupName: string | null; moderator: string | null; expiresAt: Date | null; createdAt: Date;
  /** Registro do bot antigo: não prova que a punição ainda vale no Telegram. */
  isLegacy: boolean;
}

interface Outcome {
  action: ActionRecord; warnCount: number; warnLimit: number; escalation: ActionRecord | null;
  /** Onde o banimento ou silenciamento vale; vazio numa advertência sem consequência. */
  chatIds: number[];
  /** A pessoa assina o Clubinho e perdeu os benefícios com esta punição. */
  clubSuspended: boolean;
}
interface GatewayResult { wasBanned?: boolean; failedChatIds?: (string | number)[]; log?: { chatId: number; messageId: number } | null }

const RECORD = `
  SELECT a.id_action AS id, a.type, a.source, a.reason,
         CASE WHEN a.status = 'active' AND a.expires_at <= NOW() THEN 'expired' ELSE a.status END AS status,
         a.fk_id_comunidade AS "groupId", c.name AS "groupName", m.name AS moderator, a.expires_at AS "expiresAt", a.created_at AS "createdAt",
         a.is_legacy AS "isLegacy"
  FROM community.tb_moderation_action a
  LEFT JOIN community.tb_comunidade c ON c.id_comunidade = a.fk_id_comunidade
  LEFT JOIN iam.vw_user_profile m ON m.id_user = a.fk_id_moderator`;

class ModerationService {
  record(input: NewAction): Promise<Outcome> {
    return transaction((client) => this.apply(client, input));
  }

  /** Punição pedida no painel: só é gravada se o gateway aceitar executá-la no Telegram. */
  async applyFromPanel(input: Omit<NewAction, 'botId' | 'source'>) {
    if (input.moderatorId && input.userId === input.moderatorId) {
      throw new HttpError(409, 'Você não pode moderar a própria conta.');
    }
    const people = await pool.query(
      'SELECT id_user, is_owner, is_admin FROM iam.vw_user_profile WHERE id_user = ANY($1::uuid[])',
      [input.moderatorId ? [input.userId, input.moderatorId] : [input.userId]],
    );
    const target = people.rows.find((row) => row.id_user === input.userId);
    const actor = input.moderatorId ? people.rows.find((row) => row.id_user === input.moderatorId) : null;
    if (target?.is_owner) throw new HttpError(403, 'A conta de um SuperAdmin não pode ser moderada.');
    if (target?.is_admin && !actor?.is_owner) throw new HttpError(403, 'Somente um SuperAdmin pode moderar administradores.');

    const { botId, chats } = await this.targets(input.communityId);
    let telegramUserId: number | null = null;
    return transaction(async (client) => {
      telegramUserId = await this.telegramId(client, input.userId);
      const outcome = await this.apply(client, { ...input, botId, source: 'panel' });
      // A punição de um assinante vale em todos os grupos, mesmo pedida para um só.
      const punished = outcome.escalation ?? outcome.action;
      const affected = punished.type !== 'warn' && !punished.groupId ? await globalChats(botId, punished.type, client) : chats;
      const result = await callGateway<GatewayResult>(`/internal/bots/${encodeURIComponent(botId)}/moderate`, {
        operation: 'apply', telegramUserId, ...outcome, chatIds: affected.map((chat) => Number(chat.platform_id)),
      });
      if (result.log) await this.saveLog(client, outcome.action.id, result.log.chatId, result.log.messageId);
      const failed = new Set((result.failedChatIds ?? []).map(String));
      return { ...outcome, failedGroups: affected.filter((chat) => failed.has(chat.platform_id)).map((chat) => chat.name) };
    }).catch(async (error) => {
      // A pessoa pode já ter perdido o cargo do Clubinho por uma punição que não chegou a valer.
      if (telegramUserId) await this.syncClubTitle(telegramUserId);
      throw error;
    });
  }

  async revokeFromPanel(userId: string, actionId: string, moderatorId: string): Promise<ActionRecord> {
    const { action, telegramUserId } = await transaction(async (client) => {
      const current = await client.query(
        `SELECT a.type, a.fk_id_comunidade, a.fk_id_bot, a.is_legacy FROM community.tb_moderation_action a
         WHERE a.id_action = $1 AND a.fk_id_user = $2 AND (${inForce('a')} OR (a.is_legacy AND a.status = 'expired' AND a.type <> 'warn')) FOR UPDATE`,
        [actionId, userId],
      );
      const row = current.rows[0];
      // O registro antigo não prova que a punição vale, mas a equipe precisa poder liberar a pessoa no Telegram a partir dele.
      if (row?.is_legacy) {
        const newer = await client.query(
          `SELECT 1 FROM community.tb_moderation_action a WHERE a.fk_id_user = $1 AND a.type = $2 AND ${inForce('a')}
             AND (a.fk_id_comunidade IS NULL OR $3::uuid IS NULL OR a.fk_id_comunidade = $3)`, [userId, row.type, row.fk_id_comunidade]);
        if (newer.rowCount) throw new HttpError(409, 'Há uma punição mais recente em vigor. Retire-a em vez do registro antigo.');
      }
      if (!row) throw new HttpError(404, 'Punição ativa não encontrada.');
      await client.query(
        `UPDATE community.tb_moderation_action SET status = 'revoked', revoked_at = NOW(), fk_id_revoked_by = $2 WHERE id_action = $1`,
        [actionId, moderatorId],
      );
      const action = await this.find(client, actionId);
      if (row.type !== 'warn') {
        const { botId, chats } = await this.targets(row.fk_id_comunidade, row.fk_id_bot);
        const affected = row.fk_id_comunidade ? chats : await globalChats(botId, row.type, client);
        const id = await this.telegramId(client, userId);
        await callGateway(`/internal/bots/${encodeURIComponent(botId)}/moderate`, {
          operation: 'revoke', telegramUserId: id, chatIds: affected.map((chat) => Number(chat.platform_id)), action, by: await this.nameOf(client, moderatorId),
        });
        return { action, telegramUserId: id };
      }
      return { action, telegramUserId: null };
    });
    // Só depois de gravada a liberação os direitos do Clubinho voltam a constar.
    if (telegramUserId && action.type === 'ban') await this.tellUnbanned(telegramUserId, action.groupName);
    else if (telegramUserId) await this.syncClubTitle(telegramUserId);
    return action;
  }

  /**
   * Desfaz o banimento em todos os grupos, o do Clubinho incluído. Vale também para quem foi banido direto no Telegram, de que não há
   * registro, e pode ser repetido quando algum grupo não responde.
   */
  async releaseBan(userId: string, moderatorId: string) {
    const { botId } = await this.targets(null);
    const { telegramUserId, revoked, wasBanned, failedGroups } = await transaction(async (client) => {
      const id = await this.telegramId(client, userId);
      const closed = await client.query(
        `UPDATE community.tb_moderation_action a SET status = 'revoked', revoked_at = NOW(), fk_id_revoked_by = $2 WHERE a.fk_id_user = $1 AND a.type = 'ban' AND ${inForce('a')}`,
        [userId, moderatorId]);
      const blocked = await client.query(`UPDATE iam.tb_user SET status = 'active' WHERE id_user = $1 AND status = 'banned'`, [userId]);
      const chats = await globalChats(botId, 'ban', client);
      const result = await callGateway<GatewayResult>(`/internal/bots/${encodeURIComponent(botId)}/moderate`, {
        operation: 'revoke', telegramUserId: id, chatIds: chats.map((chat) => Number(chat.platform_id)), by: await this.nameOf(client, moderatorId),
        action: { type: 'ban', groupName: null },
      });
      const failed = new Set((result.failedChatIds ?? []).map(String));
      return {
        telegramUserId: id, revoked: closed.rowCount ?? 0, wasBanned: Boolean(closed.rowCount || blocked.rowCount || result.wasBanned),
        failedGroups: chats.filter((chat) => failed.has(chat.platform_id)).map((chat) => chat.name),
      };
    });
    return { revoked, wasBanned, failedGroups, isNotified: wasBanned && await this.tellUnbanned(telegramUserId, null) };
  }

  /** Quem foi desbanido está fora dos grupos: é no privado que fica sabendo, e o assinante recebe o convite do Clubinho. */
  private async tellUnbanned(telegramUserId: number, groupName: string | null): Promise<boolean> {
    return callGateway<{ isNotified: boolean }>('/internal/members/unbanned', { telegramUserId, groupName }).then(({ isNotified }) => isNotified === true, (error) => {
      console.warn('[Moderation] A pessoa desbanida não foi avisada:', error instanceof Error ? error.message : error);
      return false;
    });
  }

  private async nameOf(db: Queryable, userId: string): Promise<string | null> {
    return (await db.query('SELECT name FROM iam.vw_user_profile WHERE id_user = $1', [userId])).rows[0]?.name ?? null;
  }

  private async syncClubTitle(telegramUserId: number): Promise<void> {
    await callGateway('/internal/club/sync-member', { telegramUserId })
      .catch((error) => console.warn('[Moderation] O cargo do Clubinho não foi conferido:', error instanceof Error ? error.message : error));
  }

  /** Sem grupo, revoga as punições do tipo em todos os grupos. */
  async revoke(userId: string, type: ActionType, communityId: string | null, moderatorId: string | null, onlySource?: string): Promise<number> {
    const result = await pool.query(
      `UPDATE community.tb_moderation_action SET status = 'revoked', revoked_at = NOW(), fk_id_revoked_by = $4
       WHERE fk_id_user = $1 AND type = $2 AND status = 'active' AND ($3::uuid IS NULL OR fk_id_comunidade = $3 OR fk_id_comunidade IS NULL)
         AND ($5::text IS NULL OR source = $5)`,
      [userId, type, communityId, moderatorId, onlySource ?? null],
    );
    return result.rowCount ?? 0;
  }

  /** Encerra as punições vencidas do bot e informa onde liberar cada pessoa. */
  async expire(botId: string) {
    const result = await pool.query(
      `WITH ended AS (
         UPDATE community.tb_moderation_action SET status = 'expired'
         WHERE fk_id_bot = $1 AND status = 'active' AND expires_at <= NOW()
         RETURNING id_action, type, fk_id_user, fk_id_comunidade
       )
       SELECT e.id_action AS id, e.type, p.telegram_id::float8 AS "telegramUserId",
              ARRAY(SELECT c.platform_id::float8 FROM community.tb_comunidade c
                    JOIN bot_engine.tb_comunidade_bot_setting s ON s.fk_id_comunidade = c.id_comunidade AND s.fk_id_bot = $1 AND s.presence <> 'absent'
                    WHERE c.status = 'active' AND CASE WHEN e.fk_id_comunidade IS NULL THEN ${globalScope('c', 'e.type::text')}
                                                       ELSE c.id_comunidade = e.fk_id_comunidade AND s.is_enabled END
                      -- Outra punição igual, ainda em vigor no grupo, mantém a pessoa como está.
                      AND NOT EXISTS (SELECT 1 FROM community.tb_moderation_action o WHERE o.fk_id_user = e.fk_id_user AND o.type = e.type
                                        AND (o.fk_id_comunidade = c.id_comunidade OR (o.fk_id_comunidade IS NULL AND NOT (c.is_vip AND o.type = 'mute')))
                                        AND ${inForce('o')})) AS "chatIds"
       FROM ended e JOIN iam.vw_user_profile p ON p.id_user = e.fk_id_user
       WHERE e.type <> 'warn' AND p.telegram_id IS NOT NULL`,
      [botId],
    );
    return result.rows;
  }

  async history(userId: string, onlyInForce = false): Promise<ActionRecord[]> {
    const result = await pool.query(
      `${RECORD} WHERE a.fk_id_user = $1 ${onlyInForce ? `AND ${inForce('a')}` : ''} ORDER BY a.created_at DESC LIMIT 200`, [userId]);
    return result.rows;
  }

  async update(botId: string, actionId: string, input: { reason?: string; logChatId?: number; logMessageId?: number; executionError?: string }): Promise<ActionRecord> {
    if (input.logChatId !== undefined && input.logMessageId !== undefined) await this.saveLog(pool, actionId, input.logChatId, input.logMessageId);
    if (input.reason) {
      await pool.query('UPDATE community.tb_moderation_action SET reason = $3 WHERE id_action = $1 AND fk_id_bot = $2', [actionId, botId, input.reason]);
    }
    // O Telegram recusou: a punição fica no histórico como falha e deixa de valer.
    if (input.executionError) {
      await pool.query(
        `UPDATE community.tb_moderation_action SET status = 'failed', execution_error = $3 WHERE id_action = $1 AND fk_id_bot = $2 AND status = 'active'`,
        [actionId, botId, input.executionError.slice(0, 300)]);
    }
    return this.find(pool, actionId);
  }

  /** Edita o motivo de uma punição pelo painel e atualiza a mensagem de log no Telegram quando houver. */
  async updateReasonFromPanel(userId: string, actionId: string, reason: string): Promise<ActionRecord> {
    const trimmed = reason.trim();
    if (!trimmed) throw new HttpError(400, 'Informe o motivo.');
    const result = await pool.query(
      `UPDATE community.tb_moderation_action
       SET reason = $3
       WHERE id_action = $1 AND fk_id_user = $2
       RETURNING fk_id_bot, log_chat_id::float8 AS "logChatId", log_message_id::float8 AS "logMessageId"`,
      [actionId, userId, trimmed],
    );
    const row = result.rows[0];
    if (!row) throw new HttpError(404, 'Punição não encontrada.');
    const action = await this.find(pool, actionId);
    if (row.fk_id_bot && row.logChatId && row.logMessageId) {
      const person = await pool.query(`SELECT ${personJson('p')} AS user FROM iam.vw_user_profile p WHERE p.id_user = $1`, [userId]);
      await callGateway<{ html?: string }>(`/internal/bots/${encodeURIComponent(row.fk_id_bot)}/moderate`, {
        operation: 'edit_reason',
        action,
        user: person.rows[0]?.user ?? null,
        logChatId: row.logChatId,
        logMessageId: row.logMessageId,
      }).then(({ html }) => html ? botEventsService.rewritten(row.fk_id_bot, row.logChatId, row.logMessageId, html, null) : undefined).catch((error) => console.warn('[Moderation] Não foi possível atualizar o log no Telegram:', error instanceof Error ? error.message : error));
    }
    return action;
  }

  /**
   * Denúncia entre dois assinantes: os dois ficam silenciados até o atendimento resolver. A API confere quem são; o bot só executa.
   */
  async clubConflict(botId: string, authorId: string, targetId: string, communityId: string) {
    if (authorId === targetId) throw new HttpError(409, 'Você não pode denunciar a si mesmo.');
    return transaction(async (client) => {
      const people = [authorId, targetId].sort();
      // Sempre na mesma ordem, para duas denúncias cruzadas não travarem uma à outra.
      for (const id of people) await client.query('SELECT 1 FROM iam.tb_user WHERE id_user = $1 FOR UPDATE', [id]);
      const active = await client.query(
        `SELECT s.fk_id_user FROM economy.tb_subscription s WHERE s.fk_id_user = ANY($1::uuid[]) AND s.status = 'active' AND s.end_date >= ${TODAY}
           AND NOT ${clubSuspended('s.fk_id_user')}`, [people]);
      const roles = await Promise.all(people.map((id) => botsService.role(client, botId, id, communityId)));
      if (active.rows.length < 2 || roles.some(Boolean)) return { isConflict: false, outcomes: [] };
      const outcomes = [];
      for (const userId of [authorId, targetId]) {
        outcomes.push(await this.apply(client, {
          botId, userId, communityId, moderatorId: null, type: 'mute', source: 'club-conflict',
          reason: 'Denúncia entre membros do Clubinho: aguardando atendimento.', durationHours: null }));
      }
      return { isConflict: true, outcomes };
    });
  }

  /** Punição publicada numa mensagem de log e a pessoa punida, para o bot reescrever essa mensagem. */
  async findByLog(botId: string, messageId: number) {
    const result = await pool.query(
      `SELECT a.id_action, ${personJson('p')} AS user FROM community.tb_moderation_action a JOIN iam.vw_user_profile p ON p.id_user = a.fk_id_user
       WHERE a.fk_id_bot = $1 AND a.log_message_id = $2 ORDER BY a.created_at DESC LIMIT 1`, [botId, messageId]);
    const row = result.rows[0];
    if (!row) throw new HttpError(404, 'Nenhuma punição corresponde a esta mensagem.');
    return { action: await this.find(pool, row.id_action), user: row.user };
  }

  /** Grava a punição e aplica as regras de advertência do grupo. */
  private async apply(client: PoolClient, input: NewAction): Promise<Outcome> {
    if (input.type === 'warn' && !input.communityId) throw new HttpError(400, 'Escolha o grupo da advertência.');
    const setting = await client.query(
      'SELECT config_data FROM bot_engine.tb_comunidade_bot_setting WHERE fk_id_bot = $1 AND fk_id_comunidade = $2', [input.botId, input.communityId]);
    const { punishments } = moderationConfig(setting.rows[0]?.config_data);
    const isSubscriber = Boolean((await client.query(
      `SELECT 1 FROM economy.tb_subscription WHERE fk_id_user = $1 AND status = 'active' AND end_date >= ${TODAY}`, [input.userId])).rows[0]);
    // Quem assina o Clubinho é punido em toda a comunidade e perde os benefícios; o silêncio das regras não é punição.
    const isClubPunishment = isSubscriber && input.source !== 'rules';
    const scope = isClubPunishment ? null : input.communityId;
    const outcome = async (partial: Omit<Outcome, 'chatIds' | 'clubSuspended'>): Promise<Outcome> => {
      const punished = partial.escalation ?? partial.action;
      if (punished.type === 'warn') return { ...partial, chatIds: [], clubSuspended: false };
      const chats = punished.groupId
        ? (await client.query('SELECT platform_id FROM community.tb_comunidade WHERE id_comunidade = $1', [punished.groupId])).rows as TargetChat[]
        : await globalChats(input.botId, punished.type, client);
      return { ...partial, chatIds: chats.map((chat) => Number(chat.platform_id)), clubSuspended: isClubPunishment };
    };
    // Serializa punições simultâneas da mesma pessoa para a contagem de advertências não se perder.
    await client.query('SELECT 1 FROM iam.tb_user WHERE id_user = $1 FOR UPDATE', [input.userId]);
    const action = await this.insert(client, input.type === 'warn' ? input : { ...input, communityId: scope });
    if (input.type !== 'warn') return outcome({ action, warnCount: 0, warnLimit: punishments.warnLimit, escalation: null });

    const count = await client.query(
      `SELECT COUNT(*)::int AS total FROM community.tb_moderation_action a
       WHERE a.fk_id_user = $1 AND a.fk_id_comunidade = $2 AND a.type = 'warn' AND ${inForce('a')}`,
      [input.userId, input.communityId],
    );
    const warnCount = count.rows[0].total as number;
    let escalation: ActionRecord | null = null;
    if (warnCount >= punishments.warnLimit) {
      escalation = await this.insert(client, {
        ...input, communityId: scope, type: 'ban', source: 'auto-warn', reason: `Limite de ${punishments.warnLimit} advertências atingido.`,
        durationHours: punishments.banType === 'temporario' ? punishments.banTimeHours : null,
      });
      // O ciclo recomeça do zero se a pessoa voltar ao grupo.
      await client.query(
        `UPDATE community.tb_moderation_action SET status = 'expired'
         WHERE fk_id_user = $1 AND fk_id_comunidade = $2 AND type = 'warn' AND status = 'active'`,
        [input.userId, input.communityId],
      );
    } else if (warnCount === punishments.warnLimit - 1 && punishments.preWarnAction !== 'nada') {
      escalation = await this.insert(client, {
        ...input, communityId: scope, type: 'mute', source: 'auto-warn', reason: 'Última advertência antes do banimento.',
        durationHours: punishments.preWarnAction === 'silenciar_temp' ? punishments.preWarnTimeHours : null,
      });
    }
    return outcome({ action, warnCount, warnLimit: punishments.warnLimit, escalation });
  }

  private async insert(client: PoolClient, input: NewAction): Promise<ActionRecord> {
    if (input.type !== 'warn') {
      // Só uma punição de cada tipo vigora por grupo; a nova substitui a anterior.
      await client.query(
        `UPDATE community.tb_moderation_action
         SET status = CASE WHEN expires_at <= NOW() THEN 'expired' ELSE 'revoked' END, revoked_at = NOW()
         WHERE fk_id_user = $1 AND type = $2 AND fk_id_comunidade IS NOT DISTINCT FROM $3 AND status = 'active'`,
        [input.userId, input.type, input.communityId],
      );
    }
    const result = await client.query(
      `INSERT INTO community.tb_moderation_action (fk_id_bot, fk_id_user, fk_id_comunidade, fk_id_moderator, type, source, reason, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, NOW() + $8::int * INTERVAL '1 hour') RETURNING id_action`,
      [input.botId, input.userId, input.communityId, input.moderatorId, input.type, input.source, input.reason, input.durationHours],
    );
    return this.find(client, result.rows[0].id_action);
  }

  private async find(db: Queryable, actionId: string): Promise<ActionRecord> {
    const result = await db.query(`${RECORD} WHERE a.id_action = $1`, [actionId]);
    if (!result.rows[0]) throw new HttpError(404, 'Punição não encontrada.');
    return result.rows[0];
  }

  private async saveLog(db: Queryable, actionId: string, chatId: number, messageId: number): Promise<void> {
    await db.query('UPDATE community.tb_moderation_action SET log_chat_id = $2, log_message_id = $3 WHERE id_action = $1', [actionId, chatId, messageId]);
  }

  private async telegramId(db: Queryable, userId: string): Promise<number> {
    const result = await db.query('SELECT telegram_id::float8 AS id FROM iam.vw_user_profile WHERE id_user = $1', [userId]);
    if (!result.rows[0]) throw new HttpError(404, 'Membro não encontrado.');
    if (!result.rows[0].id) throw new HttpError(409, 'Este membro não tem conta do Telegram vinculada.');
    return result.rows[0].id;
  }

  /** Grupos onde a punição será aplicada e o bot de moderação responsável por eles. */
  private async targets(communityId: string | null, preferredBotId?: string | null): Promise<{ botId: string; chats: TargetChat[] }> {
    const result = await pool.query(
      `SELECT s.fk_id_bot, c.platform_id, c.name
       FROM bot_engine.tb_comunidade_bot_setting s
       JOIN bot_engine.tb_bot b ON b.id_bot = s.fk_id_bot AND b.is_active AND b.category = 'Moderação'
       JOIN community.tb_comunidade c ON c.id_comunidade = s.fk_id_comunidade AND c.status = 'active' AND c.platform = 'telegram'
       WHERE s.is_enabled AND s.presence <> 'absent' AND ($1::uuid IS NULL OR c.id_comunidade = $1)
       ORDER BY (s.fk_id_bot = $2) DESC NULLS LAST, b.sort_order`,
      [communityId, preferredBotId ?? null],
    );
    const botId = result.rows[0]?.fk_id_bot;
    if (!botId) throw new HttpError(409, communityId ? 'Nenhum bot de moderação está ativo neste grupo.' : 'Nenhum bot de moderação está ativo.');
    return { botId, chats: result.rows.filter((row) => row.fk_id_bot === botId) };
  }
}

export const moderationService = new ModerationService();
