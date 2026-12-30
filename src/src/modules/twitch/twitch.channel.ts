import { PoolClient } from 'pg';
import { pool } from '../../infra/database/postgres.config';
import { ApiCall, callApi, callAsApp, callbackUrl, refreshTokens, revokeToken, seal, TwitchError, TwitchTokens, unseal, validateToken, webhookSecret } from './twitch.client';
import { onAir } from './twitch.live';

/** Autorização de cada canal e as assinaturas dele no webhook. Não conhece a coleção. */
export interface Channel {
  userId: string; twitchId: string; login: string; channelName: string; avatarUrl: string | null; status: 'connected' | 'revoked' | 'disconnected'; isBlocked: boolean;
  accessToken: string | null; refreshToken: string | null; expiresAt: Date | null; overlayToken: string; overlaySeenAt: Date | null; connectedAt: Date; canReadFollows: boolean; /** Conectado com a permissão de criar recompensas. */ canGiveCards: boolean; onlyLive: boolean; isOnAir: boolean;
}
const MARGIN_MS = 5 * 60_000;
const EVENTS = ['channel.channel_points_custom_reward_redemption.add', 'channel.channel_points_custom_reward.update', 'channel.channel_points_custom_reward.remove', 'stream.online', 'stream.offline'];
export const REVOKED = new TwitchError(401, 'A Twitch não aceita mais a autorização deste canal.');

const CHANNEL = `SELECT fk_id_user AS "userId", twitch_id AS "twitchId", login, channel_name AS "channelName", avatar_url AS "avatarUrl", status, is_blocked AS "isBlocked", access_token AS "accessToken",
  refresh_token AS "refreshToken", token_expires_at AS "expiresAt", overlay_token AS "overlayToken", overlay_seen_at AS "overlaySeenAt", connected_at AS "connectedAt", can_read_follows AS "canReadFollows", can_give_cards AS "canGiveCards",
  only_live AS "onlyLive", ${onAir('s')} AS "isOnAir" FROM gamification.tb_fortcards_streamer s`;

export const channelOf = async (userId: string): Promise<Channel | null> => (await pool.query<Channel>(`${CHANNEL} WHERE fk_id_user = $1`, [userId])).rows[0] ?? null;
export const channelByTwitch = async (twitchId: string): Promise<Channel | null> => (await pool.query<Channel>(`${CHANNEL} WHERE twitch_id = $1`, [twitchId])).rows[0] ?? null;

/** Uma tarefa por vez em cada canal: duas renovações ao mesmo tempo invalidam uma à outra, e duas criações dariam duas recompensas. */
const tails = new Map<string, Promise<unknown>>();
export function inTurn<T>(name: string, work: () => Promise<T>): Promise<T> {
  const turn = (tails.get(name) ?? Promise.resolve()).then(work, work);
  const tail = turn.catch(() => undefined).finally(() => { if (tails.get(name) === tail) tails.delete(name); });
  tails.set(name, tail);
  return turn;
}

export async function saveTokens(userId: string, { accessToken, refreshToken, expiresAt }: TwitchTokens): Promise<void> {
  await pool.query('UPDATE gamification.tb_fortcards_streamer SET access_token = $2, refresh_token = $3, token_expires_at = $4 WHERE fk_id_user = $1', [userId, seal(accessToken), seal(refreshToken), expiresAt]);
}

/** A pessoa desconectou o aplicativo ou trocou a senha: só ela pode autorizar de novo. */
export async function markRevoked(userId: string): Promise<void> {
  await pool.query(
    `UPDATE gamification.tb_fortcards_streamer SET status = 'revoked', access_token = NULL, refresh_token = NULL, token_expires_at = NULL WHERE fk_id_user = $1 AND status = 'connected'`, [userId]);
}

const accessTokenOf = (userId: string, refused?: string): Promise<string> => inTurn(`token:${userId}`, async () => {
  const channel = await channelOf(userId);
  const [access, refresh] = [channel?.accessToken, channel?.refreshToken].map((sealed) => sealed ? unseal(sealed) : null);
  if (channel?.status !== 'connected') throw REVOKED;
  // Outro pedido já pode ter renovado o que foi recusado.
  if (access && access !== refused && channel.expiresAt && channel.expiresAt.getTime() > Date.now() + MARGIN_MS) return access;
  if (refresh) {
    try {
      const tokens = await refreshTokens(refresh);
      await saveTokens(userId, tokens);
      return tokens.accessToken;
    } catch (error) {
      if (!(error instanceof TwitchError) || ![400, 401].includes(error.status)) throw error;
    }
  }
  await markRevoked(userId);
  throw REVOKED;
});

/** Pedido em nome do streamer, com a autorização renovada quando preciso. */
export async function callAsChannel<T>(userId: string, path: string, call: ApiCall = {}): Promise<T> {
  const access = await accessTokenOf(userId);
  try {
    return await callApi<T>(access, path, call);
  } catch (error) {
    if (!(error instanceof TwitchError) || error.status !== 401) throw error;
    return callApi<T>(await accessTokenOf(userId, access), path, call);
  }
}

export async function checkAuthorization(userId: string): Promise<void> {
  const access = await accessTokenOf(userId);
  try {
    await validateToken(access);
  } catch (error) {
    if (!(error instanceof TwitchError) || error.status !== 401) throw error;
    await accessTokenOf(userId, access);
  }
}

// Webhook ---------------------------------------------------------------------------------------------------------
interface Subscription { id: string; type: string; status: string; transport: { callback?: string } }

async function subscribe(type: string, condition: object): Promise<void> {
  try {
    await callAsApp('/eventsub/subscriptions', { method: 'POST', body: { type, version: '1', condition, transport: { method: 'webhook', callback: callbackUrl(), secret: webhookSecret() } } });
  } catch (error) {
    if (!(error instanceof TwitchError) || error.status !== 409) throw error; // Já existe.
  }
}
const isAlive = ({ status, transport }: Subscription) => transport.callback === callbackUrl() && ['enabled', 'webhook_callback_verification_pending'].includes(status);

export async function ensureSubscriptions(twitchId: string): Promise<void> {
  const { data } = await callAsApp<{ data: Subscription[] }>('/eventsub/subscriptions', { query: { user_id: twitchId } });
  const alive = new Set(data.filter(isAlive).map(({ type }) => type));
  for (const type of EVENTS) if (!alive.has(type)) await subscribe(type, { broadcaster_user_id: twitchId });
}

/** Avisa quando alguém desconecta o aplicativo na Twitch. Uma só, para todos os canais. */
export async function ensureRevocationNotice(clientId: string): Promise<void> {
  const { data } = await callAsApp<{ data: Subscription[] }>('/eventsub/subscriptions', { query: { type: 'user.authorization.revoke' } });
  if (!data.some(isAlive)) await subscribe('user.authorization.revoke', { client_id: clientId });
}

// Fim da ligação --------------------------------------------------------------------------------------------------
/** Tira da Twitch o que criamos no canal. Cada passo é tentado: uma recusa não impede a pessoa de se desconectar. */
export async function cleanChannel({ twitchId, accessToken }: Channel, rewardIds: string[]): Promise<void> {
  const access = accessToken ? unseal(accessToken) : null;
  const steps: (() => Promise<unknown>)[] = [
    ...(access ? rewardIds.map((id) => () => callApi(access, '/channel_points/custom_rewards', { method: 'DELETE', query: { broadcaster_id: twitchId, id } })) : []),
    async () => {
      const { data } = await callAsApp<{ data: Subscription[] }>('/eventsub/subscriptions', { query: { user_id: twitchId } });
      for (const { id } of data) await callAsApp('/eventsub/subscriptions', { method: 'DELETE', query: { id } });
    },
    ...(access ? [() => revokeToken(access)] : []),
  ];
  for (const step of steps) await step().catch((error: unknown) => console.warn('[Twitch] Um passo da desconexão falhou:', error instanceof Error ? error.message : error));
}

export const rewardIdsOf = async (userId: string): Promise<string[]> =>
  (await pool.query('SELECT twitch_reward_id AS id FROM gamification.tb_fortcards_stream_reward WHERE fk_id_user = $1 AND twitch_reward_id IS NOT NULL', [userId])).rows.map((row) => row.id as string);

/** Na união de contas, o canal e o histórico dele seguem com a conta que fica. */
export async function moveChannel(client: PoolClient, from: string, into: string): Promise<void> {
  if ((await client.query('SELECT 1 FROM gamification.tb_fortcards_streamer WHERE fk_id_user = $1', [from])).rowCount) {
    await client.query('DELETE FROM gamification.tb_fortcards_streamer WHERE fk_id_user = $1', [into]);
    await client.query('UPDATE gamification.tb_fortcards_streamer SET fk_id_user = $2 WHERE fk_id_user = $1', [from, into]);
  }
  await client.query('UPDATE gamification.tb_fortcards_stream_redemption SET fk_id_streamer = $2 WHERE fk_id_streamer = $1', [from, into]);
  await client.query(
    `INSERT INTO gamification.tb_fortcards_stream_follow (fk_id_streamer, fk_id_user, created_at)
     SELECT fk_id_streamer, $2, created_at FROM gamification.tb_fortcards_stream_follow WHERE fk_id_user = $1 AND fk_id_streamer <> $2 ON CONFLICT DO NOTHING`, [from, into]);
}
