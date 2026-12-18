import { Pool, PoolClient } from 'pg';

type Queryable = Pick<Pool | PoolClient, 'query'>;

export interface TelegramProfile {
  id: number | string;
  firstName?: string | null;
  lastName?: string | null;
  username?: string | null;
  photoUrl?: string | null;
}

export interface TelegramAccount {
  userId: string;
  status: 'active' | 'suspended' | 'banned';
  roleName: string;
  isAdmin: boolean;
}

/**
 * Devolve a conta do usuário do Telegram, criando-a com o papel padrão no primeiro contato.
 * Nome e @ são atualizados quando mudam; campos ausentes não apagam o que já existe.
 * Chame fora de transações: numa corrida entre duas criações, uma das instruções falha e é ignorada.
 */
export async function ensureTelegramUser(db: Queryable, profile: TelegramProfile): Promise<TelegramAccount> {
  const telegramId = String(profile.id);
  const data = Object.fromEntries(Object.entries({
    first_name: profile.firstName,
    last_name: profile.lastName,
    username: profile.username,
    photo_url: profile.photoUrl,
  }).filter(([, value]) => value !== undefined && value !== null && value !== ''));

  const select = `
    SELECT u.id_user, u.status, r.name AS role_name, r.is_admin
    FROM iam.tb_user_identity i
    JOIN iam.tb_user u ON u.id_user = i.fk_id_user
    JOIN iam.tb_role r ON r.id_role = u.fk_id_role
    WHERE i.provider = 'telegram' AND i.provider_user_id = $1`;
  const params = [telegramId, JSON.stringify(data)];

  let result = await db.query(
    `WITH touched AS (
       UPDATE iam.tb_user_identity
       SET provider_data = provider_data || $2::jsonb, updated_at = CURRENT_TIMESTAMP
       WHERE provider = 'telegram' AND provider_user_id = $1 AND NOT provider_data @> $2::jsonb
     ) ${select}`,
    params,
  );
  if (!result.rows[0]) {
    await db.query(
      `WITH account AS (
         INSERT INTO iam.tb_user (fk_id_role, metadata)
         SELECT r.id_role, jsonb_build_object('real_name', COALESCE($2::jsonb->>'first_name', $2::jsonb->>'username', 'Usuário'))
         FROM iam.tb_role r
         WHERE r.is_default
         RETURNING id_user
       )
       INSERT INTO iam.tb_user_identity (fk_id_user, provider, provider_user_id, provider_data)
       SELECT id_user, 'telegram', $1, $2::jsonb FROM account`,
      params,
    ).catch((error: { code?: string }) => {
      // Outra requisição criou a conta primeiro: a instrução inteira foi desfeita.
      if (error.code !== '23505') throw error;
    });
    result = await db.query(select, [telegramId]);
  }
  const row = result.rows[0];
  if (!row) throw new Error('A conta do Telegram não pôde ser criada.');
  return { userId: row.id_user, status: row.status, roleName: row.role_name, isAdmin: row.is_admin };
}

export interface TelegramChat {
  id: number | string;
  title?: string | null;
  type: 'group' | 'supergroup' | 'channel';
  username?: string | null;
  isForum?: boolean;
  memberCount?: number | null;
}

/** Devolve a comunidade do chat, registrando-a no primeiro contato. Não reativa as desativadas no painel. */
export async function ensureTelegramCommunity(db: Queryable, chat: TelegramChat): Promise<{ communityId: string; status: string }> {
  const result = await db.query(
    `INSERT INTO community.tb_comunidade AS c
       (name, platform, platform_id, username, type, visibility, is_forum, member_count, fk_id_mode)
     VALUES (COALESCE($1, 'Grupo ' || $2), 'telegram', $2::varchar, $3::varchar, $4, CASE WHEN $3::varchar IS NULL THEN 'private' ELSE 'public' END,
             COALESCE($5, FALSE), $6, (SELECT id_mode FROM community.tb_mode ORDER BY (name = 'Geral') DESC, id_mode LIMIT 1))
     ON CONFLICT (platform, platform_id) DO UPDATE
     SET username = EXCLUDED.username,
         type = EXCLUDED.type,
         status = CASE WHEN c.status = 'kicked' THEN 'active' ELSE c.status END,
         is_forum = COALESCE($5, c.is_forum),
         member_count = COALESCE($6, c.member_count),
         updated_at = CURRENT_TIMESTAMP
     RETURNING id_comunidade, status`,
    [chat.title || null, String(chat.id), chat.username || null, chat.type, chat.isForum ?? null, chat.memberCount ?? null],
  );
  return { communityId: result.rows[0].id_comunidade, status: result.rows[0].status };
}
