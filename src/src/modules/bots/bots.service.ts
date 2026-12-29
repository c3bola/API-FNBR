import { threadOrGeneral } from './topics.service';
import { pool } from '../../infra/database/postgres.config';
import { Queryable } from '../../infra/database/transaction';
import { invalidateGatewayCache } from '../../shared/gateway-client';
import { HttpError } from '../../shared/http';
import { personJson } from '../../shared/person';
import { ensureTelegramUser, TelegramProfile } from '../../shared/telegram/telegram-identity';

export type BotRole = 'owner' | 'admin' | 'moderator';

const BOT_COLUMNS = `
  b.id_bot AS id, b.name, b.username, b.category, b.theme_color AS "themeColor", b.icon, b.status, b.is_active AS "isActive", b.fk_id_source_bot AS "sourceBotId",
  (SELECT COUNT(*)::int FROM bot_engine.tb_comunidade_bot_setting s
   JOIN community.tb_comunidade c ON c.id_comunidade = s.fk_id_comunidade AND c.status = 'active'
   WHERE s.fk_id_bot = b.id_bot AND s.is_enabled) AS "activeGroups"`;

/** O dia dos relatórios e limites diários segue o horário de Brasília. */
export const TODAY = `(CURRENT_TIMESTAMP AT TIME ZONE 'America/Sao_Paulo')::date`;

const ADMIN_SELECT = `
  SELECT a.id_bot_admin AS id, ${personJson('p')} AS user, a.role, a.fk_id_comunidade AS "groupId", c.name AS "groupName", a.created_at AS "createdAt"
  FROM bot_engine.tb_bot_admin a
  JOIN iam.vw_user_profile p ON p.id_user = a.fk_id_user
  LEFT JOIN community.tb_comunidade c ON c.id_comunidade = a.fk_id_comunidade`;

export type StoppedStatus = 'maintenance' | 'offline';
/** O que o bot responde enquanto não está no ar, até alguém escrever outro texto no painel. */
const STATUS_MESSAGES: Record<StoppedStatus, string> = {
  maintenance: '🛠 Estou em manutenção e volto em breve. Tente novamente mais tarde!',
  offline: '😴 Estou desligado no momento. Assim que eu voltar, é só chamar de novo!',
};
export function statusMessages(config: unknown): Record<StoppedStatus, string> {
  const saved = ((config as Record<string, unknown> | null)?.statusMessages ?? {}) as Record<string, unknown>;
  const text = (status: StoppedStatus) => typeof saved[status] === 'string' && saved[status].trim() ? saved[status] : STATUS_MESSAGES[status];
  return { maintenance: text('maintenance'), offline: text('offline') };
}

class BotsService {
  async list(category?: string) {
    const result = await pool.query(
      `SELECT ${BOT_COLUMNS} FROM bot_engine.tb_bot b WHERE b.is_active AND ($1::text IS NULL OR b.category = $1) ORDER BY b.sort_order`,
      [category ?? null],
    );
    return result.rows;
  }

  async get(botId: string) {
    const result = await pool.query(`SELECT ${BOT_COLUMNS}, b.config_data AS config FROM bot_engine.tb_bot b WHERE b.id_bot = $1`, [botId]);
    if (!result.rows[0]) throw new HttpError(404, 'Bot não encontrado.');
    return { ...result.rows[0], statusMessages: statusMessages(result.rows[0].config) };
  }

  async update(botId: string, input: { name?: string; status?: string; config?: object; statusMessages?: Partial<Record<StoppedStatus, string>> }, isStarted = false) {
    if (input.status === 'online' && !isStarted) {
      const current = await this.get(botId);
      if (current.sourceBotId && current.status === 'offline') throw new HttpError(409, 'Este bot é uma cópia desligada. Use "Ativar bot" para conferir o Telegram antes de ligá-lo.');
    }
    // Um texto igual ao padrão não é guardado: se o padrão mudar, o bot acompanha.
    const messages = input.statusMessages && Object.fromEntries(Object.entries({ ...statusMessages((await this.get(botId)).config), ...input.statusMessages })
      .map(([status, text]) => [status, text.trim()]).filter(([status, text]) => text && text !== STATUS_MESSAGES[status as StoppedStatus]));
    const config = input.config || messages ? { ...input.config, ...(messages ? { statusMessages: messages } : {}) } : null;
    await pool.query(
      `UPDATE bot_engine.tb_bot
       SET name = COALESCE($2, name), status = COALESCE($3, status), config_data = config_data || COALESCE($4::jsonb, '{}'::jsonb),
           updated_at = CURRENT_TIMESTAMP
       WHERE id_bot = $1`,
      [botId, input.name ?? null, input.status ?? null, config ? JSON.stringify(config) : null],
    );
    const updated = await this.get(botId);
    const botStatus = input.status === 'online' || input.status === 'maintenance' || input.status === 'offline' ? input.status : undefined;
    await invalidateGatewayCache({ botId, scopes: ['communities'], botStatus });
    return updated;
  }

  async dashboard(botId: string) {
    await this.get(botId);
    const result = await pool.query(
      `WITH usage AS (
         SELECT u.*, c.command_trigger
         FROM bot_engine.tb_command_usage u
         JOIN bot_engine.tb_command c ON c.id_command = u.fk_id_command
         JOIN bot_engine.tb_module m ON m.id_module = c.fk_id_module AND m.fk_id_bot = $1
         WHERE u.usage_date > ${TODAY} - 7
       )
       SELECT
         (SELECT COALESCE(SUM(executions), 0)::int FROM usage WHERE usage_date = ${TODAY}) AS "commandsToday",
         (SELECT COALESCE(SUM(executions), 0)::int FROM usage) AS "commandsWeek",
         (SELECT COUNT(DISTINCT fk_id_user)::int FROM usage) AS "activeUsersWeek",
         (SELECT COUNT(*)::int FROM bot_engine.tb_comunidade_bot_setting WHERE fk_id_bot = $1 AND is_enabled) AS "activeGroups",
         (SELECT json_agg(json_build_object('date', d::date, 'total', COALESCE(t.total, 0)) ORDER BY d)
          FROM generate_series(${TODAY} - 6, ${TODAY}, INTERVAL '1 day') d
          LEFT JOIN (SELECT usage_date, SUM(executions)::int AS total FROM usage GROUP BY 1) t ON t.usage_date = d::date) AS daily,
         (SELECT COALESCE(json_agg(json_build_object('trigger', command_trigger, 'total', total) ORDER BY total DESC), '[]'::json)
          FROM (SELECT command_trigger, SUM(executions)::int AS total FROM usage GROUP BY 1 ORDER BY 2 DESC LIMIT 5) t) AS "topCommands",
         (SELECT COALESCE(json_agg(json_build_object('user', ${personJson('p')}, 'total', t.total) ORDER BY t.total DESC), '[]'::json)
          FROM (SELECT fk_id_user, SUM(executions)::int AS total FROM usage GROUP BY 1 ORDER BY 2 DESC LIMIT 5) t
          JOIN iam.vw_user_profile p ON p.id_user = t.fk_id_user) AS "topUsers"`,
      [botId],
    );
    return result.rows[0];
  }

  async globalDashboard() {
    const result = await pool.query(
      `SELECT
         (SELECT COUNT(*)::int FROM iam.tb_user) AS members,
         (SELECT COUNT(*)::int FROM iam.tb_user WHERE created_at > NOW() - INTERVAL '7 days') AS "newMembersWeek",
         (SELECT COUNT(*)::int FROM community.tb_comunidade WHERE status = 'active') AS groups,
         (SELECT COUNT(*)::int FROM bot_engine.tb_bot WHERE is_active AND status = 'online') AS "onlineBots",
         (SELECT COUNT(*)::int FROM bot_engine.tb_bot WHERE is_active) AS "totalBots",
         (SELECT COUNT(*)::int FROM economy.tb_subscription WHERE status = 'active' AND end_date >= ${TODAY}) AS "activeVips",
         (SELECT COALESCE(SUM(executions), 0)::int FROM bot_engine.tb_command_usage WHERE usage_date = ${TODAY}) AS "commandsToday",
         (SELECT COUNT(*)::int FROM economy.tb_giveaway WHERE status = 'open') AS "openGiveaways",
         (SELECT json_agg(json_build_object('date', d::date, 'total',
                   (SELECT COUNT(*)::int FROM iam.tb_user WHERE (created_at AT TIME ZONE 'America/Sao_Paulo')::date <= d::date)) ORDER BY d)
          FROM generate_series(${TODAY} - 29, ${TODAY}, INTERVAL '1 day') d) AS "memberGrowth",
         (SELECT COALESCE(json_agg(json_build_object(
                   'botId', b.id_bot, 'name', b.name, 'icon', b.icon, 'themeColor', b.theme_color, 'status', b.status,
                   'commandsWeek', (SELECT COALESCE(SUM(u.executions), 0)::int FROM bot_engine.tb_command_usage u
                     JOIN bot_engine.tb_command c ON c.id_command = u.fk_id_command
                     JOIN bot_engine.tb_module m ON m.id_module = c.fk_id_module
                     WHERE m.fk_id_bot = b.id_bot AND u.usage_date > ${TODAY} - 7)) ORDER BY b.sort_order), '[]'::json)
          FROM bot_engine.tb_bot b WHERE b.is_active) AS bots,
         (SELECT COALESCE(json_agg(json_build_object('type', e.type, 'title', e.title, 'description', e.description, 'date', e.date) ORDER BY e.date DESC), '[]'::json)
          FROM (
            SELECT * FROM (
              (SELECT a.type::text AS type, p.name AS title, COALESCE(a.reason, 'Sem motivo informado') AS description, a.created_at AS date
               FROM community.tb_moderation_action a JOIN iam.vw_user_profile p ON p.id_user = a.fk_id_user
               ORDER BY a.created_at DESC LIMIT 8)
              UNION ALL
              (SELECT 'giveaway', g.title, 'Sorteio em ' || c.name, g.created_at
               FROM economy.tb_giveaway g JOIN community.tb_comunidade c ON c.id_comunidade = g.fk_id_comunidade
               ORDER BY g.created_at DESC LIMIT 8)
              UNION ALL
              (SELECT 'announcement', title, 'Comunicado criado', created_at FROM bot_engine.tb_announcement ORDER BY created_at DESC LIMIT 8)
              UNION ALL
              (SELECT 'member', name, 'Novo membro registrado', created_at FROM iam.vw_user_profile ORDER BY created_at DESC LIMIT 8)
            ) events ORDER BY date DESC LIMIT 8
          ) e) AS "recentActivity"`,
    );
    return result.rows[0];
  }

  async admins(botId: string) {
    const result = await pool.query(`${ADMIN_SELECT} WHERE a.fk_id_bot = $1 ORDER BY ARRAY_POSITION(ARRAY['owner','admin','moderator'], a.role::text), p.name`, [botId]);
    return result.rows;
  }

  /** Inclui também administradores do painel, para manter o runtime do gateway coerente com botsService.role(). */
  async effectiveAdmins(botId: string) {
    const result = await pool.query(
      `WITH combined AS (
         SELECT a.id_bot_admin AS id, p.id_user, ${personJson('p')} AS "user", a.role::text AS role,
                a.fk_id_comunidade AS "groupId", c.name AS "groupName", a.created_at AS "createdAt"
         FROM bot_engine.tb_bot_admin a
         JOIN iam.vw_user_profile p ON p.id_user = a.fk_id_user
         LEFT JOIN community.tb_comunidade c ON c.id_comunidade = a.fk_id_comunidade
         WHERE a.fk_id_bot = $1
         UNION ALL
         SELECT 0 AS id, p.id_user, ${personJson('p')} AS "user",
                CASE WHEN p.is_owner THEN 'owner' ELSE 'admin' END AS role,
                NULL::uuid AS "groupId", NULL::text AS "groupName", p.created_at AS "createdAt"
         FROM iam.vw_user_profile p
         WHERE p.is_admin AND p.status = 'active' AND p.telegram_id IS NOT NULL
       ),
       ranked AS (
         SELECT DISTINCT ON (id_user, "groupId") id, "user", role, "groupId", "groupName", "createdAt"
         FROM combined
         ORDER BY id_user, "groupId", ARRAY_POSITION(ARRAY['owner','admin','moderator'], role), id DESC
       )
       SELECT id, "user", role, "groupId", "groupName", "createdAt" FROM ranked
       ORDER BY ARRAY_POSITION(ARRAY['owner','admin','moderator'], role), ("user"->>'name')`,
      [botId],
    );
    return result.rows;
  }

  async requirePanelOwner(actorId: string, message: string): Promise<void> {
    const result = await pool.query('SELECT is_owner FROM iam.vw_user_profile WHERE id_user = $1 AND status = \'active\'', [actorId]);
    if (!result.rows[0]?.is_owner) throw new HttpError(403, message);
  }

  /** Pelo ID do Telegram ou pelo @. O Telegram não informa quem é dono de um @ a um bot: ele só é encontrado se já falou com algum. */
  async addAdminFromPanel(botId: string, person: { telegramId?: number; username?: string }, role: BotRole, communityId: string | null, addedBy: string) {
    const username = person.username?.trim().replace(/^@/, '').toLowerCase();
    if (!person.telegramId && !username) throw new HttpError(400, 'Informe o ID do Telegram ou o @ da pessoa.');
    if (communityId && !(await pool.query('SELECT 1 FROM community.tb_comunidade WHERE id_comunidade = $1', [communityId])).rowCount) {
      throw new HttpError(404, 'Grupo não encontrado.');
    }
    const telegramId = person.telegramId ?? (await pool.query(
      `SELECT provider_user_id::float8 AS id FROM iam.tb_user_identity
       WHERE provider = 'telegram' AND LOWER(provider_data->>'username') = $1 ORDER BY updated_at DESC LIMIT 1`, [username])).rows[0]?.id as number | undefined;
    if (!telegramId) throw new HttpError(404, `Ninguém com o @${username} falou com os bots ainda. Peça para a pessoa enviar /start ou informe o ID do Telegram.`);
    if (role === 'owner') {
      await this.requirePanelOwner(addedBy, 'Somente um SuperAdmin pode conceder o papel de dono de um bot.');
    }
    return this.addAdmin(botId, { id: telegramId }, role, communityId, addedBy);
  }

  async removeAdminFromPanel(botId: string, adminId: number, actorId: string): Promise<void> {
    const existing = await pool.query('SELECT role FROM bot_engine.tb_bot_admin WHERE id_bot_admin = $1 AND fk_id_bot = $2', [adminId, botId]);
    if (!existing.rows[0]) throw new HttpError(404, 'Administrador não encontrado.');
    if (existing.rows[0].role === 'owner') {
      await this.requirePanelOwner(actorId, 'Somente um SuperAdmin pode remover um dono do bot.');
    }
    await this.removeAdmin(botId, adminId);
  }

  async addAdmin(botId: string, profile: TelegramProfile, role: BotRole, communityId: string | null, addedBy: string) {
    await this.get(botId);
    const { userId } = await ensureTelegramUser(pool, profile);
    const result = await pool.query(
      `INSERT INTO bot_engine.tb_bot_admin (fk_id_bot, fk_id_user, fk_id_comunidade, role, fk_id_added_by)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (fk_id_bot, fk_id_user, fk_id_comunidade) DO UPDATE SET role = EXCLUDED.role
       RETURNING id_bot_admin`,
      [botId, userId, communityId, role, addedBy],
    );
    const admin = await pool.query(`${ADMIN_SELECT} WHERE a.id_bot_admin = $1`, [result.rows[0].id_bot_admin]);
    await invalidateGatewayCache({ botId, scopes: ['admins'] });
    return admin.rows[0];
  }

  async removeAdmin(botId: string, adminId: number): Promise<void> {
    const result = await pool.query('DELETE FROM bot_engine.tb_bot_admin WHERE id_bot_admin = $1 AND fk_id_bot = $2', [adminId, botId]);
    if (!result.rowCount) throw new HttpError(404, 'Administrador não encontrado.');
    await invalidateGatewayCache({ botId, scopes: ['admins'] });
  }

  async channels(botId: string) {
    await this.get(botId);
    const result = await pool.query(
      `SELECT purpose, chat_id::float8 AS "chatId", thread_id::float8 AS "threadId"
       FROM bot_engine.tb_bot_channel WHERE fk_id_bot = $1 ORDER BY purpose`,
      [botId],
    );
    return result.rows;
  }

  async saveChannel(botId: string, purpose: string, input: { chatId: number; threadId?: number | null }) {
    await this.get(botId);
    const normalized = purpose.trim().toLowerCase();
    if (!/^[a-z0-9:_-]{1,50}$/.test(normalized)) throw new HttpError(400, 'Finalidade de canal inválida.');
    const result = await pool.query(
      `INSERT INTO bot_engine.tb_bot_channel (fk_id_bot, purpose, chat_id, thread_id) VALUES ($1, $2, $3, $4)
       ON CONFLICT (fk_id_bot, purpose) DO UPDATE SET chat_id = EXCLUDED.chat_id, thread_id = EXCLUDED.thread_id, updated_at = NOW()
       RETURNING purpose, chat_id::float8 AS "chatId", thread_id::float8 AS "threadId"`,
      [botId, normalized, input.chatId, threadOrGeneral(input.threadId)],
    );
    await invalidateGatewayCache({ botId, scopes: ['channels'] });
    return result.rows[0];
  }

  async deleteChannel(botId: string, purpose: string): Promise<void> {
    await this.get(botId);
    const result = await pool.query('DELETE FROM bot_engine.tb_bot_channel WHERE fk_id_bot = $1 AND purpose = $2', [botId, purpose.trim().toLowerCase()]);
    if (!result.rowCount) throw new HttpError(404, 'Canal não encontrado.');
    await invalidateGatewayCache({ botId, scopes: ['channels'] });
  }

  /** Papel do usuário no bot. Administradores do painel administram todos os bots. */
  async role(db: Queryable, botId: string, userId: string, communityId: string | null): Promise<BotRole | null> {
    const result = await db.query(
      `SELECT role FROM (
         SELECT CASE WHEN is_owner THEN 'owner' ELSE 'admin' END AS role FROM iam.vw_user_profile WHERE id_user = $2 AND is_admin AND status = 'active'
         UNION ALL
         SELECT role FROM bot_engine.tb_bot_admin
         WHERE fk_id_bot = $1 AND fk_id_user = $2 AND (fk_id_comunidade IS NULL OR fk_id_comunidade = $3)
       ) roles ORDER BY ARRAY_POSITION(ARRAY['owner','admin','moderator'], role::text) LIMIT 1`,
      [botId, userId, communityId],
    );
    return result.rows[0]?.role ?? null;
  }
}

export const botsService = new BotsService();
