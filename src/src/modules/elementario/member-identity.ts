import { transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { authService } from '../auth/auth.routes';
import { TelegramLoginInput } from '../auth/auth.service';
import { verifyGoogleCredential } from '../auth/google-identity';
import { configuredTelegramClientIds } from '../auth/telegram-identity';
import { joinCollections, rememberGoogle } from '../fortcards/fortcards.merge';
import { removeAvatar } from './avatar-store';
import { mergeMembers } from './elementario.members';

type Provider = 'telegram' | 'google';
interface Account { id_user: string; status: string; role_name: string; is_admin: boolean; providers: string[] }

const PROVIDER_NAMES: Record<Provider, string> = { telegram: 'Telegram', google: 'Google' };

export async function linkTelegram(userId: string, data: TelegramLoginInput) {
  const verified = await authService.resolveTelegramLogin(data);
  const profile = { first_name: verified.firstName, last_name: verified.lastName, username: verified.username, photo_url: verified.photoUrl };
  return link(userId, 'telegram', String(verified.id), profile);
}

export async function linkGoogle(userId: string, credential: string) {
  const google = await verifyGoogleCredential(credential);
  return link(userId, 'google', google.id, { first_name: google.name, photo_url: google.photoUrl });
}

/**
 * Liga o provedor à conta atual. Se ele já for de outra conta e uma das duas tiver sido criada só pelo Google,
 * as duas viram uma: fica a do Telegram, que é a usada pelos bots, e a sessão passa para ela.
 */
async function link(userId: string, provider: Provider, providerUserId: string, data: object): Promise<{ token: string }> {
  const { account, avatar } = await transaction(async (client) => {
    const owner = await client.query('SELECT fk_id_user FROM iam.tb_user_identity WHERE provider = $1 AND provider_user_id = $2', [provider, providerUserId]);
    const ownerId = (owner.rows[0]?.fk_id_user ?? null) as string | null;
    const ids = [...new Set([userId, ...(ownerId ? [ownerId] : [])])];
    await client.query('SELECT 1 FROM iam.tb_user WHERE id_user = ANY($1::uuid[]) ORDER BY id_user FOR UPDATE', [ids]);
    const { rows } = await client.query<Account>(
      `SELECT u.id_user, u.status, r.name AS role_name, r.is_admin, ARRAY(SELECT provider::text FROM iam.tb_user_identity WHERE fk_id_user = u.id_user) AS providers
       FROM iam.tb_user u JOIN iam.tb_role r ON r.id_role = u.fk_id_role WHERE u.id_user = ANY($1::uuid[])`, [ids]);
    const current = rows.find((row) => row.id_user === userId)!;
    if (ownerId === userId) return { account: current, avatar: null };
    if (current.providers.includes(provider)) throw new HttpError(409, `Sua conta já está ligada a outro usuário do ${PROVIDER_NAMES[provider]}.`);
    if (!ownerId) {
      await client.query('INSERT INTO iam.tb_user_identity (fk_id_user, provider, provider_user_id, provider_data) VALUES ($1, $2, $3, $4)',
        [userId, provider, providerUserId, JSON.stringify(data)]);
      await rememberGoogle(client, userId);
      return { account: current, avatar: null };
    }
    const other = rows.find((row) => row.id_user === ownerId)!;
    const [kept, dropped] = current.providers.includes('telegram') ? [current, other] : [other, current];
    const canMerge = kept.status === 'active' && dropped.status === 'active' && !dropped.is_admin
      && !kept.providers.includes('google') && dropped.providers.join() === 'google';
    if (!canMerge) throw new HttpError(409, `Este usuário do ${PROVIDER_NAMES[provider]} já está ligado a outra conta.`);
    const google = await client.query(`SELECT provider_user_id AS id FROM iam.tb_user_identity WHERE fk_id_user = $1 AND provider = 'google'`, [dropped.id_user]);
    await joinCollections(client, dropped.id_user, kept.id_user, google.rows[0].id);
    const unused = await mergeMembers(client, dropped.id_user, kept.id_user);
    await client.query('UPDATE iam.tb_user_identity SET fk_id_user = $2 WHERE fk_id_user = $1', [dropped.id_user, kept.id_user]);
    await client.query('DELETE FROM iam.tb_user WHERE id_user = $1', [dropped.id_user]);
    return { account: kept, avatar: unused };
  });
  await removeAvatar(avatar);
  return { token: authService.issueToken(account, provider) };
}

/** Provedores disponíveis. O Client ID do Telegram vem do ambiente ou do prefixo numérico do token do bot. */
export function loginSettings() {
  return {
    telegramBotId: configuredTelegramClientIds()[0] ?? null,
    googleClientId: process.env.GOOGLE_CLIENT_ID?.trim() || null,
  };
}
