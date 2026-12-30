import { pool } from '../../infra/database/postgres.config';
import { Queryable } from '../../infra/database/transaction';
import type { PackCoin } from '../fortcards/fortcards.draw';
import { ClubRights, clubRightsService } from '../vips/club-rights.service';
import { callAsChannel, Channel, channelOf, inTurn, REVOKED } from './twitch.channel';
import { TwitchError } from './twitch.client';
import { readStreamerSettings, STREAM_COINS, StreamerSettings } from './twitch.settings';

const PATH = '/channel_points/custom_rewards';
const PROMPT = 'Ligue a sua Twitch em fortcards.me antes de resgatar: os cards vão para o seu álbum. Sem a ligação, os pontos voltam.';
const COLOR = '#00A99B';

/** O que a Twitch mostra. `applied` guarda a última versão enviada, para só mudar o canal quando algo mudou. */
interface Applied { title: string; cost: number; prompt: string; background_color: string; is_enabled: boolean; is_paused: boolean; is_max_per_user_per_stream_enabled: boolean; max_per_user_per_stream: number; should_redemptions_skip_request_queue: boolean }
export interface Reward { coin: PackCoin; isEnabled: boolean; cost: number; title: string; rewardId: string | null; applied: Applied | null; error: string | null }
export interface StreamQuota { coin: PackCoin; limit: number; used: number; available: number }

export const rewardsOf = async (userId: string): Promise<Reward[]> => (await pool.query<Reward>(
  `SELECT coin, is_enabled AS "isEnabled", cost, title, twitch_reward_id AS "rewardId", applied, error FROM gamification.tb_fortcards_stream_reward WHERE fk_id_user = $1 ORDER BY coin`, [userId])).rows;

const LIMITS = { coupon: 'streamCouponQuota', star: 'streamStarQuota' } as const;
/** Quem tem o benefício em algum dos pacotinhos. Uma cota zerada no plano é o mesmo que não ter. */
export const givesCards = (rights: ClubRights | null): rights is ClubRights => Boolean(rights && (rights.streamCouponQuota || rights.streamStarQuota));

/** A cota é do ciclo do plano, volta inteira em `renewsAt` e não acumula. Só conta o que foi entregue. */
export async function quotasOf(userId: string, db: Queryable = pool): Promise<{ rights: ClubRights | null; quotas: StreamQuota[] }> {
  const rights = await clubRightsService.of(userId, db);
  if (!givesCards(rights)) return { rights, quotas: STREAM_COINS.map((coin) => ({ coin, limit: 0, used: 0, available: 0 })) };
  const { rows } = await db.query<{ coin: PackCoin; used: number }>(
    `SELECT coin, COUNT(*)::int AS used FROM gamification.tb_fortcards_stream_redemption
     WHERE fk_id_streamer = $1 AND status = 'delivered' AND (decided_at AT TIME ZONE 'America/Sao_Paulo')::date >= $2::date GROUP BY coin`, [userId, rights.cycleStart]);
  return { rights, quotas: STREAM_COINS.map((coin) => {
    const [limit, used] = [rights[LIMITS[coin]], rows.find((row) => row.coin === coin)?.used ?? 0];
    return { coin, limit, used, available: Math.max(0, limit - used) };
  }) };
}

export const minCostOf = (settings: StreamerSettings, coin: PackCoin) => settings[coin].minCost;

const save = (userId: string, coin: PackCoin, rewardId: string | null, applied: Applied | null, error: string | null) => pool.query(
  'UPDATE gamification.tb_fortcards_stream_reward SET twitch_reward_id = $3, applied = $4, error = $5 WHERE fk_id_user = $1 AND coin = $2', [userId, coin, rewardId, applied && JSON.stringify(applied), error]);

function explain({ status, message }: TwitchError): string {
  if (/DUPLICATE_REWARD/i.test(message)) return 'O seu canal já tem uma recompensa com este nome. Escolha outro.';
  if (/TOO_MANY_REWARDS/i.test(message)) return 'O seu canal já tem 50 recompensas, o máximo da Twitch. Apague uma delas.';
  if (/AUTOMOD/i.test(message)) return 'A Twitch não aceitou este nome. Escolha outro.';
  if (status === 403) return 'A Twitch só libera recompensas para canais Afiliados ou Parceiros.';
  return `A Twitch recusou a recompensa: ${message}`.slice(0, 300);
}

/**
 * Deixa as recompensas do canal como devem estar agora: escondidas sem o benefício ou com a integração desligada, pausadas com a cota no fim e
 * nunca abaixo do custo mínimo. Pode ser chamada à vontade: sem mudança, não fala com a Twitch.
 */
export const syncRewards = (userId: string): Promise<void> => inTurn(`rewards:${userId}`, () => apply(userId));

async function apply(userId: string): Promise<void> {
  const channel = await channelOf(userId);
  if (channel?.status !== 'connected') return;
  const [settings, { quotas }, rewards] = await Promise.all([readStreamerSettings(), quotasOf(userId), rewardsOf(userId)]);
  for (const reward of rewards) {
    const { limit, available } = quotas.find(({ coin }) => coin === reward.coin)!;
    const wanted: Applied = {
      title: reward.title, cost: Math.max(reward.cost, minCostOf(settings, reward.coin)), prompt: PROMPT, background_color: COLOR,
      is_enabled: reward.isEnabled && settings.isEnabled && !channel.isBlocked && limit > 0, is_paused: available === 0,
      is_max_per_user_per_stream_enabled: settings.maxPerViewer > 0, max_per_user_per_stream: Math.max(1, settings.maxPerViewer), should_redemptions_skip_request_queue: false,
    };
    await applyReward(channel, reward, wanted);
  }
}

async function applyReward({ userId, twitchId }: Channel, { coin, ...reward }: Reward, wanted: Applied): Promise<void> {
  let { rewardId, applied } = reward;
  const differs = () => (Object.keys(wanted) as (keyof Applied)[]).some((key) => applied?.[key] !== wanted[key]);
  try {
    if (rewardId && differs()) {
      try {
        await callAsChannel(userId, PATH, { method: 'PATCH', query: { broadcaster_id: twitchId, id: rewardId }, body: wanted });
        applied = wanted;
      } catch (error) {
        if (!(error instanceof TwitchError) || error.status !== 404) throw error;
        [rewardId, applied] = [null, null]; // Apagada na Twitch.
      }
    }
    if (!rewardId && wanted.is_enabled) {
      const { is_paused: isPaused, ...body } = wanted;
      const { data: [created] } = await callAsChannel<{ data: { id: string }[] }>(userId, PATH, { method: 'POST', query: { broadcaster_id: twitchId }, body });
      [rewardId, applied] = [created.id, { ...wanted, is_paused: false }];
      // Guardada antes de pausar: sem o ID, a próxima tentativa criaria outra.
      await save(userId, coin, rewardId, applied, null);
      if (isPaused) {
        await callAsChannel(userId, PATH, { method: 'PATCH', query: { broadcaster_id: twitchId, id: rewardId }, body: { is_paused: true } });
        applied = wanted;
      }
    }
    if (reward.error || rewardId !== reward.rewardId || JSON.stringify(applied) !== JSON.stringify(reward.applied)) await save(userId, coin, rewardId, applied, null);
  } catch (error) {
    if (!(error instanceof TwitchError) || error === REVOKED || error.isTemporary) throw error;
    await save(userId, coin, rewardId, applied, explain(error));
  }
}

/** O streamer mexeu na recompensa pela Twitch: o nome, o preço e o desligar valem; um preço abaixo do mínimo volta. */
export async function adoptReward(rewardId: string): Promise<void> {
  const userId = await rewardOwner(rewardId);
  if (!userId) return;
  await inTurn(`rewards:${userId}`, async () => {
    const reward = (await rewardsOf(userId)).find((item) => item.rewardId === rewardId);
    const channel = await channelOf(userId);
    if (!reward?.applied || channel?.status !== 'connected') return;
    // Os avisos chegam fora de ordem, também sobre o que nós mesmos mudamos: vale o que a Twitch diz agora.
    const { data: [now] } = await callAsChannel<{ data: { title: string; cost: number; is_enabled: boolean; should_redemptions_skip_request_queue: boolean }[] }>(
      userId, PATH, { query: { broadcaster_id: channel.twitchId, id: rewardId } });
    if (!now) return;
    const minimum = minCostOf(await readStreamerSettings(), reward.coin);
    const applied = { ...reward.applied, title: now.title, cost: now.cost, is_enabled: now.is_enabled, should_redemptions_skip_request_queue: now.should_redemptions_skip_request_queue };
    await pool.query(
      'UPDATE gamification.tb_fortcards_stream_reward SET title = $3, cost = $4, is_enabled = is_enabled AND $5, applied = $6 WHERE fk_id_user = $1 AND coin = $2',
      [userId, reward.coin, now.title, now.cost < minimum ? Math.max(reward.cost, minimum) : now.cost, now.is_enabled || !reward.applied.is_enabled, JSON.stringify(applied)]);
    await apply(userId);
  });
}

/** Apagada na Twitch: fica desligada até o streamer ligar de novo. */
export async function forgetReward(rewardId: string): Promise<void> {
  await pool.query('UPDATE gamification.tb_fortcards_stream_reward SET twitch_reward_id = NULL, applied = NULL, is_enabled = FALSE WHERE twitch_reward_id = $1', [rewardId]);
}

const rewardOwner = async (rewardId: string): Promise<string | null> =>
  (await pool.query('SELECT fk_id_user AS id FROM gamification.tb_fortcards_stream_reward WHERE twitch_reward_id = $1', [rewardId])).rows[0]?.id ?? null;
