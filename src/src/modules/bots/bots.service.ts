import { pool } from '../../infra/database/postgres.config';
import { Queryable } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { personJson } from '../../shared/person';
import { ensureTelegramUser, TelegramProfile } from '../../shared/telegram/telegram-identity';

export type BotRole = 'owner' | 'admin' | 'moderator';

const BOT_COLUMNS = `
  b.id_bot AS id, b.name, b.username, b.category, b.theme_color AS "themeColor", b.icon, b.status, b.is_active AS "isActive",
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
    return result.rows[0];
  }

  async update(botId: string, input: { name?: string; status?: string; config?: object }) {
    await pool.query(
      `UPDATE bot_engine.tb_bot
       SET name = COALESCE($2, name), status = COALESCE($3, status), config_data = config_data || COALESCE($4::jsonb, '{}'::jsonb),
           updated_at = CURRENT_TIMESTAMP
       WHERE id_bot = $1`,
      [botId, input.name ?? null, input.status ?? null, input.config ? JSON.stringify(input.config) : null],
    );
    return this.get(botId);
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
    return admin.rows[0];
  }

  async removeAdmin(botId: string, adminId: number): Promise<void> {
    const result = await pool.query('DELETE FROM bot_engine.tb_bot_admin WHERE id_bot_admin = $1 AND fk_id_bot = $2', [adminId, botId]);
    if (!result.rowCount) throw new HttpError(404, 'Administrador não encontrado.');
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
