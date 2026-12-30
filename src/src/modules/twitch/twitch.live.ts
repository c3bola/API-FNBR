import { pool } from '../../infra/database/postgres.config';
import { callAsApp } from './twitch.client';

/** A lista de lives da Twitch demora a mudar: neste tempo depois de um aviso, vale o aviso. */
const LAG = `INTERVAL '10 minutes'`;

/** SQL: a live do canal `alias` está no ar. */
export const onAir = (alias: string) => `(${alias}.live_started_at IS NOT NULL AND ${alias}.live_ended_at IS NULL)`;

/** Aviso da Twitch de que a live começou. Devolve a conta do canal. */
export async function liveStarted(twitchId: string, startedAt: string): Promise<string | null> {
  return (await pool.query(
    `UPDATE gamification.tb_fortcards_streamer SET live_started_at = $2, live_ended_at = NULL WHERE twitch_id = $1 AND status = 'connected' RETURNING fk_id_user AS id`, [twitchId, startedAt])).rows[0]?.id ?? null;
}

export async function liveEnded(twitchId: string): Promise<string | null> {
  return (await pool.query(
    `UPDATE gamification.tb_fortcards_streamer s SET live_ended_at = NOW() WHERE twitch_id = $1 AND status = 'connected' AND ${onAir('s')} RETURNING fk_id_user AS id`, [twitchId])).rows[0]?.id ?? null;
}

/** Pergunta à Twitch, para o caso de um aviso perdido. */
export async function refreshLive(twitchId: string): Promise<void> {
  const { data } = await callAsApp<{ data: { type?: string; started_at: string }[] }>('/streams', { query: { user_id: twitchId } });
  const live = data.find(({ type }) => type === 'live');
  if (live) {
    await pool.query(
      `UPDATE gamification.tb_fortcards_streamer s SET live_started_at = $2, live_ended_at = NULL WHERE twitch_id = $1 AND NOT ${onAir('s')}
         AND (live_ended_at IS NULL OR live_ended_at < NOW() - ${LAG} OR live_started_at <> $2::timestamptz)`, [twitchId, live.started_at]);
  } else {
    await pool.query(`UPDATE gamification.tb_fortcards_streamer s SET live_ended_at = NOW() WHERE twitch_id = $1 AND ${onAir('s')} AND live_started_at < NOW() - ${LAG}`, [twitchId]);
  }
}
