import { pool } from '../../infra/database/postgres.config';
import { inClub } from '../vips/club-rights.service';
import { callAsChannel } from './twitch.channel';
import { TwitchError } from './twitch.client';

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
