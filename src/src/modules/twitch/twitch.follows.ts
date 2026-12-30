import { pool } from '../../infra/database/postgres.config';
import { inClub } from '../vips/club-rights.service';
import { callAsChannel } from './twitch.channel';
import { TwitchError } from './twitch.client';
import { TWITCH_CHAT } from './twitch.profile';

/** Quantos canais uma pessoa vê, e a Twitch confere, de cada vez. Os seguidos saem da lista e dão lugar aos próximos. */
const MAX_CHANNELS = 20;
const AT_ONCE = 5;
export interface FollowableChannel { name: string; url: string }

/** Canais de quem assina o Clubinho, ligou "Sou streamer" e deixou conferir os seguidores, menos os que a pessoa já segue. */
const channelsFor = async (userId: string) => (await pool.query<{ streamerId: string; twitchId: string; name: string; login: string }>(
  `SELECT s.fk_id_user AS "streamerId", s.twitch_id AS "twitchId", s.channel_name AS name, s.login FROM gamification.tb_fortcards_streamer s
   JOIN gamification.tb_elemental_user_config config ON config.fk_id_user = s.fk_id_user AND config.is_streamer
   WHERE s.status = 'connected' AND NOT s.is_blocked AND s.can_read_follows AND s.fk_id_user <> $1 AND ${inClub('s.fk_id_user')}
     AND NOT EXISTS (SELECT 1 FROM gamification.tb_fortcards_stream_follow f WHERE f.fk_id_streamer = s.fk_id_user AND f.fk_id_user = $1)
   ORDER BY s.connected_at, s.fk_id_user LIMIT ${MAX_CHANNELS}`, [userId])).rows;

export const followableChannels = async (userId: string): Promise<FollowableChannel[]> =>
  (await channelsFor(userId)).map(({ name, login }) => ({ name, url: `https://www.twitch.tv/${login.toLowerCase()}` }));

/** Pergunta a cada canal se a pessoa o segue e guarda os que ela segue. Sem a Twitch no ar, tudo fica para a próxima conferência. */
export async function checkFollows(userId: string): Promise<void> {
  const viewer = (await pool.query(`SELECT provider_user_id AS id FROM iam.tb_user_identity WHERE fk_id_user = $1 AND provider = 'twitch'`, [userId])).rows[0]?.id as string | undefined;
  if (!viewer) return;
  const channels = await channelsFor(userId);
  for (let start = 0; start < channels.length; start += AT_ONCE) {
    const results = await Promise.allSettled(channels.slice(start, start + AT_ONCE).map(async ({ streamerId, twitchId }) => {
      const { data } = await callAsChannel<{ data: { user_id: string }[] }>(streamerId, '/channels/followers', { query: { broadcaster_id: twitchId, user_id: viewer } });
      if (data.some((follower) => follower.user_id === viewer)) {
        await pool.query('INSERT INTO gamification.tb_fortcards_stream_follow (fk_id_streamer, fk_id_user) VALUES ($1, $2) ON CONFLICT DO NOTHING', [streamerId, userId]);
      }
    }));
    const failures = results.flatMap((result) => result.status === 'rejected' ? [result.reason as unknown] : []);
    if (failures.length) console.warn('[Twitch] Seguidores não conferidos:', failures[0] instanceof Error ? failures[0].message : failures[0]);
    if (failures.some((error) => error instanceof TwitchError && error.isTemporary)) return;
  }
}

// Canal escolhido na missão ---------------------------------------------------------------------------------------
/** Quem não aparece em nenhuma das duas não pôde ser conferido, e nada muda para a pessoa. */
export interface FollowAnswer { joined: string[]; left: string[] }
const CAN_CHECK = `s.status = 'connected' AND s.can_read_follows AND NOT s.is_blocked`;

/** Pergunta aos canais `twitch:<ID>` se a pessoa os segue agora. Vale para qualquer canal que permitiu a conferência, com ou sem o Clubinho. */
export async function checkChannels(userId: string, chats: string[]): Promise<FollowAnswer> {
  const answer: FollowAnswer = { joined: [], left: [] };
  const { rows } = await pool.query<{ streamerId: string; twitchId: string; viewer: string }>(
    `SELECT s.fk_id_user AS "streamerId", s.twitch_id AS "twitchId", i.provider_user_id AS viewer FROM gamification.tb_fortcards_streamer s
     JOIN iam.tb_user_identity i ON i.fk_id_user = $1 AND i.provider = 'twitch' AND i.provider_user_id <> s.twitch_id
     WHERE '${TWITCH_CHAT}' || s.twitch_id = ANY($2::text[]) AND ${CAN_CHECK}`, [userId, chats]);
  for (let start = 0; start < rows.length; start += AT_ONCE) {
    await Promise.all(rows.slice(start, start + AT_ONCE).map(async ({ streamerId, twitchId, viewer }) => {
      try {
        const { data } = await callAsChannel<{ data: { user_id: string }[] }>(streamerId, '/channels/followers', { query: { broadcaster_id: twitchId, user_id: viewer } });
        answer[data.some((follower) => follower.user_id === viewer) ? 'joined' : 'left'].push(TWITCH_CHAT + twitchId);
      } catch (error) { console.warn('[Twitch] Seguidor não conferido:', error instanceof Error ? error.message : error); }
    }));
  }
  return answer;
}

export const canCheckChannel = async (chat: string): Promise<boolean> =>
  Boolean((await pool.query(`SELECT 1 FROM gamification.tb_fortcards_streamer s WHERE '${TWITCH_CHAT}' || s.twitch_id = $1 AND ${CAN_CHECK}`, [chat])).rowCount);

/** Para o painel: quem ligou "Sou streamer", assinante ou não, e os canais que já estão em alguma missão. */
export async function questChannels() {
  return (await pool.query(
    `SELECT '${TWITCH_CHAT}' || c.twitch_id AS chat, COALESCE(s.channel_name, c.name, s.login, p.name) AS name, LOWER(COALESCE(s.login, c.login)) AS login, COALESCE(s.avatar_url, c.avatar) AS "avatarUrl", p.name AS "personName",
            ${inClub('p.id_user')} AS "isMember", COALESCE(${CAN_CHECK}, FALSE) AS "canCheck", COALESCE(s.is_blocked, FALSE) AS "isBlocked"
     FROM (SELECT i.fk_id_user, i.provider_user_id AS twitch_id, i.provider_data->>'first_name' AS name, i.provider_data->>'username' AS login, i.provider_data->>'photo_url' AS avatar FROM iam.tb_user_identity i WHERE i.provider = 'twitch') c
     JOIN iam.vw_user_profile p ON p.id_user = c.fk_id_user AND p.status = 'active'
     LEFT JOIN gamification.tb_fortcards_streamer s ON s.fk_id_user = c.fk_id_user
     LEFT JOIN gamification.tb_elemental_user_config config ON config.fk_id_user = c.fk_id_user
     WHERE (COALESCE(config.is_streamer, FALSE) AND NOT COALESCE(s.is_blocked, FALSE)) OR EXISTS (SELECT 1 FROM gamification.tb_fortcards_quest q WHERE q.chat = '${TWITCH_CHAT}' || c.twitch_id)
     ORDER BY "canCheck" DESC, LOWER(COALESCE(s.channel_name, c.name, p.name)), c.twitch_id`)).rows;
}
