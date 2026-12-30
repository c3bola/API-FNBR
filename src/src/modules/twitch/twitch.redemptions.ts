import { PoolClient } from 'pg';
import { pool } from '../../infra/database/postgres.config';
import { Queryable, transaction } from '../../infra/database/transaction';
import { Notice } from '../fortme/fortme.session';
import type { PackCoin } from '../fortcards/fortcards.draw';
import { Filter, Page } from '../fortcards/fortcards.filter';
import { notify } from '../fortcards/fortcards.notices';
import { chooseCover, completeAndNotify, drawPack, keepPack, lockPlayer, notifyQuests, visit } from '../fortcards/fortcards.wallet';
import { callAsChannel, REVOKED } from './twitch.channel';
import { TwitchError } from './twitch.client';
import { refreshLive } from './twitch.live';
import { minCostOf, quotasOf, syncRewards } from './twitch.rewards';
import { readStreamerSettings } from './twitch.settings';

const PATH = '/channel_points/custom_rewards/redemptions';
/** Depois disto, a Twitch é consultada antes da entrega: o streamer pode ter devolvido os pontos enquanto a API estava fora do ar. */
const FRESH_MS = 2 * 60_000;
const GIVE_UP_MS = 3 * 24 * 60 * 60_000;
const BATCH = 4;
const LIST = new Intl.ListFormat('pt-BR');

/** `unlinked`: não ligou a Twitch. `own`: o próprio streamer. `empty`: sem card liberado. `gone`: já resolvido na Twitch. `account`: conta suspensa. `offline`: fora da live, e o streamer só dá pacotinhos nela. */
type Refusal = 'unlinked' | 'quota' | 'cost' | 'disabled' | 'own' | 'empty' | 'gone' | 'account' | 'offline';
interface Redemption {
  id: string; streamerId: string | null; channelName: string; rewardId: string; coin: PackCoin; cost: number; viewerTwitchId: string; viewerName: string;
  status: 'received' | 'delivered' | 'refused'; attempts: number; redeemedAt: Date;
}
const COLUMNS = `id_redemption AS id, fk_id_streamer AS "streamerId", channel_name AS "channelName", twitch_reward_id AS "rewardId", coin, cost, viewer_twitch_id AS "viewerTwitchId", viewer_name AS "viewerName",
  status, attempts, redeemed_at AS "redeemedAt"`;

export interface IncomingRedemption { id: string; user_id: string; user_name: string; redeemed_at: string; reward: { id: string; cost: number } }

/** Guarda o resgate uma vez só, pelo ID da Twitch. Recompensas que não são nossas são ignoradas. */
export async function receive({ id, user_id: viewerId, user_name: viewerName, redeemed_at: redeemedAt, reward }: IncomingRedemption): Promise<void> {
  await pool.query(
    `INSERT INTO gamification.tb_fortcards_stream_redemption (id_redemption, fk_id_streamer, channel_name, twitch_reward_id, coin, cost, viewer_twitch_id, viewer_name, redeemed_at)
     SELECT $1, s.fk_id_user, s.channel_name, r.twitch_reward_id, r.coin, $3, $4, LEFT($5, 100), $6 FROM gamification.tb_fortcards_stream_reward r JOIN gamification.tb_fortcards_streamer s ON s.fk_id_user = r.fk_id_user
     WHERE r.twitch_reward_id = $2 ON CONFLICT DO NOTHING`, [id, reward.id, reward.cost, viewerId, viewerName, redeemedAt]);
}

/** Por que este resgate não vale agora. A ordem é a do que a pessoa pode resolver sozinha. */
async function check(redemption: Redemption, db: Queryable): Promise<{ refusal: Refusal } | { viewerId: string }> {
  const channel = redemption.streamerId ? (await db.query(
    `SELECT status, is_blocked AS "isBlocked", NOT only_live OR COALESCE($2 >= live_started_at AND (live_ended_at IS NULL OR $2 <= live_ended_at), FALSE) AS "isOpen"
     FROM gamification.tb_fortcards_streamer WHERE fk_id_user = $1`, [redemption.streamerId, redemption.redeemedAt])).rows[0] : null;
  const settings = await readStreamerSettings(db);
  if (!settings.isEnabled || channel?.status !== 'connected' || channel.isBlocked) return { refusal: 'disabled' };
  if (redemption.cost < minCostOf(settings, redemption.coin)) return { refusal: 'cost' };
  if (!channel.isOpen) return { refusal: 'offline' };
  const viewer = (await db.query(
    `SELECT u.id_user AS id, u.status FROM iam.tb_user_identity i JOIN iam.tb_user u ON u.id_user = i.fk_id_user WHERE i.provider = 'twitch' AND i.provider_user_id = $1`, [redemption.viewerTwitchId])).rows[0];
  if (!viewer) return { refusal: 'unlinked' };
  if (viewer.status !== 'active') return { refusal: 'account' };
  if (viewer.id === redemption.streamerId) return { refusal: 'own' };
  if (!(await quotasOf(redemption.streamerId!, db)).quotas.find(({ coin }) => coin === redemption.coin)!.available) return { refusal: 'quota' };
  return { viewerId: viewer.id };
}

const refuse = (db: Queryable, id: string, reason: Refusal, isSettled = false) => db.query(
  `UPDATE gamification.tb_fortcards_stream_redemption SET status = 'refused', reason = $2, decided_at = NOW(), is_settled = $3 WHERE id_redemption = $1 AND status = 'received'`, [id, reason, isSettled]);

/** Quem nunca jogou ganha a conta e o álbum aqui: o card não espera uma visita ao site. */
async function ensureAlbum(userId: string): Promise<void> {
  if ((await visit(userId)).hasAlbum) return;
  const { quests } = await chooseCover(userId, null);
  await transaction((client) => notifyQuests(client, userId, quests));
}

async function isStillOpen({ id, streamerId, rewardId }: Redemption, twitchId: string): Promise<boolean> {
  try {
    const { data } = await callAsChannel<{ data: { status: string }[] }>(streamerId!, PATH, { query: { broadcaster_id: twitchId, reward_id: rewardId, id } });
    return data[0]?.status?.toLowerCase() === 'unfulfilled';
  } catch (error) {
    if (error instanceof TwitchError && error.status === 404) return false;
    throw error;
  }
}

const channelId = async (streamerId: string | null): Promise<string | null> =>
  (await pool.query('SELECT twitch_id AS id FROM gamification.tb_fortcards_streamer WHERE fk_id_user = $1', [streamerId])).rows[0]?.id ?? null;

/** Decide o resgate: ou os cards, a cota e o aviso do overlay valem juntos, ou nada vale. */
async function decide(redemption: Redemption): Promise<'delivered' | 'refused'> {
  let first = await check(redemption, pool);
  if ('refusal' in first && first.refusal === 'offline') {
    // O aviso do começo da live pode ter se perdido.
    await refreshLive((await channelId(redemption.streamerId))!);
    first = await check(redemption, pool);
  }
  if ('refusal' in first) { await refuse(pool, redemption.id, first.refusal); return 'refused'; }
  if (Date.now() - redemption.redeemedAt.getTime() > FRESH_MS && !await isStillOpen(redemption, (await channelId(redemption.streamerId))!)) {
    await refuse(pool, redemption.id, 'gone', true);
    return 'refused';
  }
  await ensureAlbum(first.viewerId);
  return transaction(async (client) => {
    // Um resgate por vez em cada canal: dois ao mesmo tempo não passam da cota.
    await client.query('SELECT 1 FROM gamification.tb_fortcards_streamer WHERE fk_id_user = $1 FOR UPDATE', [redemption.streamerId]);
    const current = (await client.query('SELECT status FROM gamification.tb_fortcards_stream_redemption WHERE id_redemption = $1 FOR UPDATE', [redemption.id])).rows[0];
    if (current.status !== 'received') return current.status;
    const checked = await check(redemption, client);
    if ('refusal' in checked) { await refuse(client, redemption.id, checked.refusal); return 'refused'; }
    return deliver(client, redemption, checked.viewerId);
  });
}

/** Um resgate é um pacotinho: gasta um da cota do streamer, e o plano do espectador diz quantos cards saem. */
async function deliver(client: PoolClient, { id, streamerId, channelName, coin, viewerName }: Redemption, viewerId: string): Promise<'delivered' | 'refused'> {
  await lockPlayer(client, viewerId);
  let pack: Awaited<ReturnType<typeof drawPack>>;
  try {
    pack = await drawPack(client, viewerId, coin);
  } catch (error) {
    if (!(error instanceof Notice)) throw error;
    await refuse(client, id, 'empty');
    return 'refused';
  }
  const [first, ...extras] = await keepPack(client, viewerId, pack.drawn);
  await client.query(
    `UPDATE gamification.tb_fortcards_stream_redemption SET status = 'delivered', fk_id_user = $2, fk_id_card = $3, extra_cards = $4, decided_at = NOW() WHERE id_redemption = $1`, [id, viewerId, first.card.id, extras.map(({ card }) => card.id)]);
  await client.query(
    'INSERT INTO gamification.tb_fortcards_stream_event (fk_id_user, coin, fk_id_card, amount, viewer, extra_cards, min_cards, max_cards) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
    [streamerId, coin, first.card.id, first.amount, viewerName, JSON.stringify(extras.map(({ card, amount }) => ({ cardId: card.id, amount }))), pack.range.min, pack.range.max]);
  await notify(client, 'bonus', extras.length
    ? { title: `Você ganhou ${pack.drawn.length} cards na live!`, body: `${LIST.format(pack.drawn.map(({ name }) => name))} chegaram ao seu álbum pela live de ${channelName}.`, link: '/conta/album' }
    : { title: 'Você ganhou um card na live!', body: `${first.card.name} chegou ao seu álbum pela live de ${channelName}.`, link: `/cards/${first.card.id}` }, { userId: viewerId });
  await completeAndNotify(client, viewerId);
  return 'delivered';
}

/** Conta à Twitch o que aconteceu: aprovado, ou recusado com os pontos de volta. Repetir é seguro, porque ela só aceita a primeira resposta. */
async function settle({ id, streamerId, rewardId }: Redemption, status: 'delivered' | 'refused'): Promise<void> {
  const twitchId = await channelId(streamerId);
  if (!twitchId) throw REVOKED;
  try {
    await callAsChannel(streamerId!, PATH, { method: 'PATCH', query: { broadcaster_id: twitchId, reward_id: rewardId, id }, body: { status: status === 'delivered' ? 'FULFILLED' : 'CANCELED' } });
  } catch (error) {
    if (!(error instanceof TwitchError) || error.status !== 404) throw error;
  }
  await pool.query('UPDATE gamification.tb_fortcards_stream_redemption SET is_settled = TRUE WHERE id_redemption = $1', [id]);
}

async function handle(redemption: Redemption): Promise<void> {
  try {
    const status = redemption.status === 'received' ? await decide(redemption) : redemption.status;
    // A recompensa pausa no último card da cota, antes que alguém gaste pontos à toa.
    if (redemption.status === 'received' && status === 'delivered') await syncRewards(redemption.streamerId!).catch(() => undefined);
    const isSettled = (await pool.query('SELECT is_settled AS ok FROM gamification.tb_fortcards_stream_redemption WHERE id_redemption = $1', [redemption.id])).rows[0]?.ok;
    if (isSettled === false) await settle(redemption, status);
  } catch (error) {
    if (!(error instanceof TwitchError)) console.error(`[Twitch] O resgate ${redemption.id} falhou e será tentado de novo:`, error instanceof Error ? error.message : error);
    if (Date.now() - redemption.redeemedAt.getTime() < GIVE_UP_MS) return;
    await pool.query(
      `UPDATE gamification.tb_fortcards_stream_redemption SET is_settled = NULL, reason = CASE WHEN status = 'received' THEN 'gone' ELSE reason END, decided_at = COALESCE(decided_at, NOW()),
         status = CASE WHEN status = 'received' THEN 'refused' ELSE status END WHERE id_redemption = $1`, [redemption.id]);
  }
}

/** Reserva os próximos. Um que falhe ou fique no meio volta sozinho, cada vez mais tarde, até uma hora. */
const claim = async (streamerId: string | null): Promise<Redemption[]> => (await pool.query<Redemption>(
  `UPDATE gamification.tb_fortcards_stream_redemption SET attempts = attempts + 1, next_at = NOW() + LEAST(INTERVAL '1 hour', INTERVAL '30 seconds' * POWER(2, LEAST(attempts, 7)))
   WHERE id_redemption IN (SELECT id_redemption FROM gamification.tb_fortcards_stream_redemption WHERE is_settled = FALSE AND next_at <= NOW() AND ($2::uuid IS NULL OR fk_id_streamer = $2)
     ORDER BY redeemed_at, id_redemption LIMIT $1 FOR UPDATE SKIP LOCKED) RETURNING ${COLUMNS}`, [BATCH, streamerId])).rows;

let running: Promise<void> | null = null;
let hasMore = false;

async function drain(streamerId: string | null = null): Promise<void> {
  for (let batch = await claim(streamerId); batch.length; batch = await claim(streamerId)) await Promise.all(batch.map(handle));
}

/** Trata a fila até o fim. Um resgate que chega no meio entra na mesma passada. */
export function processRedemptions(): Promise<void> {
  hasMore = true;
  running ??= (async () => {
    try {
      while (hasMore) { hasMore = false; await drain(); }
    } finally {
      running = null;
    }
  })();
  return running;
}

/** Antes de desconectar um canal: ao apagar a recompensa, a Twitch aprovaria o que ficou pendente sem entregar nada. */
export const drainChannel = (streamerId: string): Promise<void> => drain(streamerId);

/** Busca na Twitch o que o webhook possa ter perdido. */
export async function recover(userId: string, twitchId: string, rewardIds: string[]): Promise<void> {
  for (const rewardId of rewardIds) {
    const { data } = await callAsChannel<{ data: IncomingRedemption[] }>(userId, PATH, { query: { broadcaster_id: twitchId, reward_id: rewardId, status: 'UNFULFILLED', first: '50' } });
    for (const redemption of data) await receive(redemption);
  }
}

// Histórico -------------------------------------------------------------------------------------------------------
export function listRedemptions({ status, search, streamerId, ...page }: { status?: string; search?: string; streamerId?: string } & Page) {
  return new Filter().add(status, (value) => `x.status = ${value}`).add(streamerId, (value) => `x.fk_id_streamer = ${value}`)
    .add(search?.trim(), (value) => `(POSITION(LOWER(${value}) IN LOWER(x.channel_name)) > 0 OR POSITION(LOWER(${value}) IN LOWER(x.viewer_name)) > 0)`)
    .page(`x.id_redemption AS id, x.channel_name AS "streamerName", x.viewer_name AS "viewerName", x.coin, x.cost, x.status, x.reason, x.is_settled AS "isSettled", x.fk_id_card AS "cardId", c.name AS "cardName",
      ARRAY(SELECT o.name FROM UNNEST(x.extra_cards) WITH ORDINALITY e(id, place) JOIN gamification.tb_fortcards_card ek ON ek.id_card = e.id JOIN cosmetics.tb_cosmetic o ON o.id_cosmetic = ek.fk_id_cosmetic ORDER BY e.place) AS "extraCards", x.redeemed_at AS "createdAt"`,
      `FROM gamification.tb_fortcards_stream_redemption x LEFT JOIN gamification.tb_fortcards_card k ON k.id_card = x.fk_id_card LEFT JOIN cosmetics.tb_cosmetic c ON c.id_cosmetic = k.fk_id_cosmetic`,
      'x.redeemed_at DESC, x.id_redemption', page);
}
