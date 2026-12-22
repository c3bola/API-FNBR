import { pool } from '../../infra/database/postgres.config';
import { ensureTelegramUser, TelegramAccount, TelegramProfile } from '../../shared/telegram/telegram-identity';

export interface AuthUser {
  id_user: string;
  role_name: string;
  status: string;
  name: string;
  username: string;
  avatar_url: string;
}

export class AuthRepository {
  async findUserByProvider(provider: string, providerUserId: string): Promise<AuthUser | null> {
    const result = await pool.query(
      `SELECT u.id_user, u.status, r.name AS role_name, ui.provider_data
       FROM iam.tb_user u
       JOIN iam.tb_user_identity ui ON ui.fk_id_user = u.id_user
       JOIN iam.tb_role r ON r.id_role = u.fk_id_role
       WHERE ui.provider = $1 AND ui.provider_user_id = $2`,
      [provider, providerUserId],
    );
    const row = result.rows[0];
    if (!row) return null;
    const data = row.provider_data ?? {};
    return {
      id_user: row.id_user,
      role_name: row.role_name,
      status: row.status,
      name: data.first_name || data.name || data.username || 'Usuário',
      username: data.username || '',
      avatar_url: data.photo_url || '',
    };
  }

  ensureTelegramUser(profile: TelegramProfile): Promise<TelegramAccount> {
    return ensureTelegramUser(pool, profile);
  }

  async createUserWithProvider(provider: string, providerUserId: string, payload: { username?: string; email?: string; name?: string; photoUrl?: string }): Promise<AuthUser> {
    const name = payload.name || payload.username || 'Novo Usuário';
    const result = await pool.query(
      `WITH account AS (
         INSERT INTO iam.tb_user (fk_id_role, metadata)
         SELECT id_role, jsonb_build_object('real_name', $3::text) FROM iam.tb_role WHERE is_default
         RETURNING id_user, fk_id_role, status
       ), identity AS (
         INSERT INTO iam.tb_user_identity (fk_id_user, provider, provider_user_id, provider_data)
         SELECT id_user, $1, $2, $4::jsonb FROM account
       )
       SELECT a.id_user, a.status, r.name AS role_name
       FROM account a JOIN iam.tb_role r ON r.id_role = a.fk_id_role`,
      [provider, providerUserId, name,
        JSON.stringify({ username: payload.username, email: payload.email, first_name: payload.name, photo_url: payload.photoUrl })],
    );
    if (!result.rows[0]) throw new Error('Nenhum papel padrão está configurado.');
    return { ...result.rows[0], name, username: payload.username || '', avatar_url: payload.photoUrl || '' };
  }

  async getUserSessionData(userId: string) {
    // As colunas dos bots são listadas uma a uma para que bot_token nunca saia daqui.
    const result = await pool.query(
      `SELECT u.id_user,
              r.name AS role_name,
              r.is_admin,
              r.is_owner,
              COALESCE(identity.provider_data->>'first_name', u.metadata->>'real_name', 'Usuário') AS first_name,
              identity.provider_data->>'username' AS username,
              identity.provider_data->>'photo_url' AS photo_url,
              (SELECT COALESCE(json_agg(json_build_object(
                        'id', b.id_bot, 'name', b.name, 'username', b.username, 'category', b.category,
                        'status', b.status, 'is_active', b.is_active, 'route', b.route,
                        'icon', b.icon, 'theme_color', b.theme_color) ORDER BY b.sort_order), '[]'::json)
               FROM bot_engine.tb_bot b WHERE b.is_active AND r.is_admin AND (r.is_owner OR EXISTS (
                 SELECT 1 FROM iam.tb_user_permission g JOIN iam.tb_permission p ON p.id_permission = g.fk_id_permission AND p.code = 'bots.manage'
                 WHERE g.fk_id_user = u.id_user AND g.target_type = 'bot' AND g.target_id = b.id_bot))) AS bots,
              -- Uma permissão filha aparece no menu como a mãe dela (menu = a tela; a filha só libera parte dela).
              (SELECT COALESCE(json_agg(json_build_object(
                        'code', p.code, 'label', COALESCE(parent.label, p.label), 'section', COALESCE(parent.section, p.section),
                        'route', COALESCE(parent.route, p.route), 'icon', COALESCE(parent.icon, p.icon))
                        ORDER BY COALESCE(parent.sort_order, p.sort_order), COALESCE(parent.id_permission, p.id_permission)), '[]'::json)
               FROM iam.tb_permission p LEFT JOIN iam.tb_permission parent ON parent.id_permission = p.fk_id_parent
               WHERE p.section <> 'BOTS' AND r.is_admin AND (r.is_owner OR EXISTS (
                 SELECT 1 FROM iam.tb_user_permission g
                 WHERE g.fk_id_user = u.id_user AND g.fk_id_permission = p.id_permission AND g.target_type = 'global'))) AS permissions
       FROM iam.tb_user u
       JOIN iam.tb_role r ON r.id_role = u.fk_id_role
       LEFT JOIN LATERAL (
         SELECT provider_data FROM iam.tb_user_identity
         WHERE fk_id_user = u.id_user ORDER BY (provider = 'telegram') DESC, id_identity LIMIT 1
       ) identity ON TRUE
       WHERE u.id_user = $1 AND u.status = 'active'`,
      [userId],
    );
    return result.rows[0] ?? null;
  }
}
