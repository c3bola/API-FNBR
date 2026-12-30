import { randomBytes } from 'crypto';
import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { COINS } from '../fortcards/fortcards.config';
import type { PackCoin } from '../fortcards/fortcards.draw';
import { Page } from '../fortcards/fortcards.filter';
import { elementarioMembers } from '../elementario/elementario.members';
import { Channel, channelOf, checkAuthorization, cleanChannel, ensureRevocationNotice, ensureSubscriptions, inTurn, REVOKED, rewardIdsOf, saveTokens } from './twitch.channel';
import { exchangeCode, FOLLOWS_SCOPE, isTwitchConfigured, readable, REWARDS_SCOPE, revokeToken, twitchClientId, TwitchError } from './twitch.client';
import { clearOldEvents } from './twitch.overlay';
import { refreshLive } from './twitch.live';
import { twitchLogin } from './twitch.profile';
import { drainChannel, listRedemptions, processRedemptions, recover } from './twitch.redemptions';
import { givesCards, minCostOf, quotasOf, Reward, rewardsOf, syncRewards } from './twitch.rewards';
import { readStreamerSettings, saveStreamerSettings, settingsView, STREAM_COINS, StreamerSettings } from './twitch.settings';

const NO_BENEFIT = 'O seu plano do Clubinho não inclui pacotinhos para dar na live.';
const BLOCKED = 'Este canal foi bloqueado pela equipe.';
const OFF = 'A integração com a Twitch está desligada no momento.';
const RECENT = 10;
const newOverlayToken = () => randomBytes(24).toString('base64url');

const rewardView = ({ coin, isEnabled, cost, title, maxPerViewer, maxPerStream, rewardId, applied, error }: Reward) => ({
  coin, isEnabled, cost, title, maxPerViewer, maxPerStream, isLive: Boolean(rewardId && applied?.is_enabled), isPaused: Boolean(rewardId && applied?.is_enabled && applied.is_paused), error });

const warn = (what: string) => (error: unknown) => { if (error !== REVOKED) console.warn(`[Twitch] ${what}:`, error instanceof Error ? error.message : error); };

class TwitchStreamers {
  // Quem faz live ----------------------------------------------------------------------------------------------
  async mine(userId: string) {
    const [settings, { rights, quotas }, channel, rewards, recent, profile] = await Promise.all([
      readStreamerSettings(), quotasOf(userId), channelOf(userId), rewardsOf(userId), listRedemptions({ streamerId: userId, page: 1, pageSize: RECENT }), this.profile(userId)]);
    const isConnected = channel !== null && channel.status !== 'disconnected';
    const givesPacks = isConnected && channel.canGiveCards;
    const isAllowed = givesCards(rights);
    return {
      ...profile, isAvailable: settings.isEnabled && isTwitchConfigured(), isAllowed, planName: isAllowed ? rights.planName : null, renewsAt: isAllowed ? rights.renewsAt : null, quotas,
      channel: isConnected ? { login: channel.login, name: channel.channelName, avatarUrl: channel.avatarUrl, status: channel.status, isBlocked: channel.isBlocked, canReadFollows: channel.canReadFollows, canGiveCards: channel.canGiveCards, onlyLive: channel.onlyLive, isOnAir: channel.isOnAir } : null,
      rewards: givesPacks ? rewards.map((reward) => ({ ...rewardView(reward), minCost: minCostOf(settings, reward.coin) })) : [],
      overlayToken: givesPacks ? channel.overlayToken : null, recent: recent.items,
    };
  }

  private async profile(userId: string): Promise<{ isStreamer: boolean; twitchLogin: string | null }> {
    return (await pool.query(
      `SELECT COALESCE((SELECT is_streamer FROM gamification.tb_elemental_user_config WHERE fk_id_user = $1), FALSE) AS "isStreamer", ${twitchLogin('$1')} AS "twitchLogin"`, [userId])).rows[0];
  }

  /** "Sou streamer": o canal aparece no perfil público dos dois sites. Não depende do Clubinho nem de conectar os resgates. */
  async showOnProfile(userId: string, isStreamer: boolean) {
    if (isStreamer && !(await this.profile(userId)).twitchLogin) {
      throw (await channelOf(userId))?.isBlocked ? new HttpError(403, BLOCKED) : new HttpError(409, 'Ligue a sua Twitch em Configurações antes de ativar.');
    }
    await elementarioMembers.update(userId, { isStreamer });
    return this.mine(userId);
  }

  /**
   * O canal é o da Twitch ligada à conta; quem ainda não a ligou fica com esta. Sem o benefício no plano, o canal só permite conferir quem o segue,
   * para as missões: isso não depende do Clubinho, de ser Afiliado nem de a integração dos pacotinhos estar ligada.
   */
  async connect(userId: string, { code, redirectUri }: { code: string; redirectUri: string }) {
    const settings = await readStreamerSettings();
    if (!isTwitchConfigured()) throw new HttpError(409, OFF);
    const isAllowed = givesCards((await quotasOf(userId)).rights);
    const { user, tokens } = await exchangeCode(code, redirectUri);
    const [asksRewards, readsFollows] = [REWARDS_SCOPE, FOLLOWS_SCOPE].map((scope) => tokens.scopes.includes(scope));
    if (!asksRewards && !readsFollows) throw new HttpError(409, 'A Twitch não liberou as permissões do canal. Conecte de novo e aceite.');
    if (asksRewards && !settings.isEnabled) throw new HttpError(409, OFF);
    if (asksRewards && !isAllowed) throw new HttpError(403, NO_BENEFIT);
    if (asksRewards && !user.broadcasterType) {
      await revokeToken(tokens.accessToken).catch(() => undefined);
      throw new HttpError(409, 'Os Pontos do Canal só existem em canais Afiliados ou Parceiros da Twitch.');
    }
    await transaction(async (client) => {
      const identities = (await client.query<{ userId: string; twitchId: string }>(
        `SELECT fk_id_user AS "userId", provider_user_id AS "twitchId" FROM iam.tb_user_identity WHERE provider = 'twitch' AND (fk_id_user = $1 OR provider_user_id = $2)`, [userId, user.id])).rows;
      if (identities.some((item) => item.userId !== userId)) throw new HttpError(409, 'Esta Twitch já está ligada a outra conta. Junte as duas em Contas conectadas e tente de novo.');
      if (identities.some((item) => item.twitchId !== user.id)) throw new HttpError(409, 'Você entrou na Twitch com um canal diferente do que está ligado à sua conta.');
      if (!identities.length) {
        await client.query(`INSERT INTO iam.tb_user_identity (fk_id_user, provider, provider_user_id, provider_data) VALUES ($1, 'twitch', $2, $3)`,
          [userId, user.id, JSON.stringify({ username: user.login, first_name: user.name, photo_url: user.photoUrl })]);
      }
      // Um canal bloqueado continua bloqueado, mesmo ligado por outra conta.
      const old = (await client.query('SELECT fk_id_user AS "userId", is_blocked AS "isBlocked" FROM gamification.tb_fortcards_streamer WHERE twitch_id = $1 OR fk_id_user = $2 FOR UPDATE', [user.id, userId])).rows;
      if (old.some((item) => item.isBlocked)) throw new HttpError(403, BLOCKED);
      await client.query('DELETE FROM gamification.tb_fortcards_streamer WHERE twitch_id = $1 AND fk_id_user <> $2', [user.id, userId]);
      await client.query(
        `INSERT INTO gamification.tb_fortcards_streamer (fk_id_user, twitch_id, login, channel_name, avatar_url, overlay_token, can_read_follows, can_give_cards) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (fk_id_user) DO UPDATE SET twitch_id = EXCLUDED.twitch_id, login = EXCLUDED.login, channel_name = EXCLUDED.channel_name, avatar_url = EXCLUDED.avatar_url, can_read_follows = EXCLUDED.can_read_follows, can_give_cards = EXCLUDED.can_give_cards, status = 'connected', connected_at = NOW(),
           live_started_at = NULL, live_ended_at = NULL`,
        [userId, user.id, user.login, user.name, user.photoUrl ?? null, newOverlayToken(), readsFollows, asksRewards]);
      for (const coin of asksRewards ? STREAM_COINS : []) {
        await client.query('INSERT INTO gamification.tb_fortcards_stream_reward (fk_id_user, coin, cost, title) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING',
          [userId, coin, minCostOf(settings, coin), `FortCards: ${COINS[coin].label}`.slice(0, 45)]);
      }
    });
    await saveTokens(userId, tokens);
    if (!asksRewards) return this.mine(userId);
    // O que falhar aqui é refeito pela conferência de cada canal.
    await ensureSubscriptions(user.id).catch(warn('Assinaturas do canal'));
    await refreshLive(user.id).catch(warn('Live do canal'));
    await syncRewards(userId).catch(warn('Recompensas do canal'));
    return this.mine(userId);
  }

  /** Sem os limites ou sem `onlyLive`, vale o que já estava. */
  async update(userId: string, { rewards, onlyLive }: { onlyLive?: boolean; rewards: { coin: PackCoin; isEnabled: boolean; cost: number; title: string; maxPerViewer?: number; maxPerStream?: number }[] }) {
    const channel = await this.connected(userId);
    if (channel.isBlocked) throw new HttpError(403, BLOCKED);
    if (!channel.canGiveCards) throw new HttpError(409, 'Conecte o canal de novo para liberar os pacotinhos na live.');
    if (new Set(rewards.map(({ coin }) => coin)).size !== rewards.length) throw new HttpError(400, 'A mesma recompensa apareceu duas vezes.');
    const [settings, { quotas }, current] = await Promise.all([readStreamerSettings(), quotasOf(userId), rewardsOf(userId)]);
    for (const { coin, isEnabled, cost, title } of rewards) {
      if (!title.trim()) throw new HttpError(400, 'Informe o nome da recompensa.');
      if (cost < minCostOf(settings, coin)) throw new HttpError(400, `${COINS[coin].label}: o preço mínimo é ${minCostOf(settings, coin).toLocaleString('pt-BR')} pontos.`);
      if (isEnabled && !quotas.find((quota) => quota.coin === coin)!.limit) throw new HttpError(409, `${COINS[coin].label}: o seu plano não inclui estes pacotinhos.`);
    }
    const titles = current.map((reward) => (rewards.find(({ coin }) => coin === reward.coin) ?? reward).title.trim().toLowerCase());
    if (new Set(titles).size !== titles.length) throw new HttpError(400, 'As duas recompensas precisam de nomes diferentes.');
    await transaction(async (client) => {
      await client.query('UPDATE gamification.tb_fortcards_streamer SET only_live = COALESCE($2, only_live) WHERE fk_id_user = $1', [userId, onlyLive ?? null]);
      for (const { coin, isEnabled, cost, title, maxPerViewer, maxPerStream } of rewards) {
        await client.query(
          `UPDATE gamification.tb_fortcards_stream_reward SET is_enabled = $3, cost = $4, title = $5, max_per_viewer = COALESCE($6, max_per_viewer), max_per_stream = COALESCE($7, max_per_stream)
           WHERE fk_id_user = $1 AND coin = $2`, [userId, coin, isEnabled, cost, title.trim(), maxPerViewer ?? null, maxPerStream ?? null]);
      }
    });
    await refreshLive(channel.twitchId).catch(warn('Live do canal'));
    await syncRewards(userId).catch((error) => { throw error === REVOKED ? new HttpError(409, 'A Twitch não aceita mais a autorização. Conecte o canal de novo.') : readable(error); });
    return this.mine(userId);
  }

  async disconnect(userId: string) {
    const channel = await this.connected(userId);
    await drainChannel(userId);
    const fresh = await channelOf(userId);
    await inTurn(`rewards:${userId}`, async () => {
      await cleanChannel(fresh ?? channel, await rewardIdsOf(userId));
      await transaction(async (client) => {
        await client.query(
          `UPDATE gamification.tb_fortcards_streamer SET status = 'disconnected', access_token = NULL, refresh_token = NULL, token_expires_at = NULL, overlay_token = $2 WHERE fk_id_user = $1`, [userId, newOverlayToken()]);
        await client.query('UPDATE gamification.tb_fortcards_stream_reward SET twitch_reward_id = NULL, applied = NULL, error = NULL, is_enabled = FALSE WHERE fk_id_user = $1', [userId]);
      });
    });
    return this.mine(userId);
  }

  async renewOverlay(userId: string) {
    await this.connected(userId);
    await pool.query('UPDATE gamification.tb_fortcards_streamer SET overlay_token = $2, overlay_seen_at = NULL WHERE fk_id_user = $1', [userId, newOverlayToken()]);
    return this.mine(userId);
  }

  private async connected(userId: string): Promise<Channel> {
    const channel = await channelOf(userId);
    if (!channel || channel.status === 'disconnected') throw new HttpError(409, 'Conecte o seu canal da Twitch primeiro.');
    return channel;
  }

  // Painel -----------------------------------------------------------------------------------------------------
  async list({ search, page = 1, pageSize = 20 }: { search?: string } & Page) {
    const where = `WHERE s.status <> 'disconnected' OR s.is_blocked`;
    const match = `AND ($1::text IS NULL OR POSITION(LOWER($1) IN LOWER(s.channel_name || ' ' || s.login || ' ' || p.name)) > 0)`;
    const from = `FROM gamification.tb_fortcards_streamer s JOIN iam.vw_user_profile p ON p.id_user = s.fk_id_user ${where.replace('WHERE', 'WHERE (')}) ${match}`;
    const text = search?.trim() || null;
    const [total, { rows }] = await Promise.all([
      pool.query(`SELECT COUNT(*)::int AS total ${from}`, [text]),
      pool.query<{ id: string }>(`SELECT s.fk_id_user AS id ${from} ORDER BY s.connected_at DESC, s.fk_id_user LIMIT $2 OFFSET $3`, [text, pageSize, (page - 1) * pageSize])]);
    return { items: await Promise.all(rows.map(({ id }) => this.get(id))), total: total.rows[0].total as number };
  }

  async get(userId: string) {
    const [channel, { rights, quotas }, rewards, { rows: [person] }] = await Promise.all([channelOf(userId), quotasOf(userId), rewardsOf(userId), pool.query(
      `SELECT p.name, (SELECT COUNT(*)::int FROM gamification.tb_fortcards_stream_redemption x WHERE x.fk_id_streamer = p.id_user AND x.status = 'delivered') AS delivered FROM iam.vw_user_profile p WHERE p.id_user = $1`, [userId])]);
    if (!channel) throw new HttpError(404, 'Canal não encontrado.');
    const { login, channelName, status, isBlocked, connectedAt, overlaySeenAt } = channel;
    const hasPlan = givesCards(rights);
    return { id: userId, ...person, login, channelName, status, isBlocked, connectedAt, overlaySeenAt, planName: hasPlan ? rights.planName : null, renewsAt: hasPlan ? rights.renewsAt : null, quotas, rewards: rewards.map(rewardView) };
  }

  async setBlocked(userId: string, isBlocked: boolean) {
    const changed = await pool.query('UPDATE gamification.tb_fortcards_streamer SET is_blocked = $2 WHERE fk_id_user = $1', [userId, isBlocked]);
    if (!changed.rowCount) throw new HttpError(404, 'Canal não encontrado.');
    await syncRewards(userId).catch(warn('Recompensas do canal'));
    return this.get(userId);
  }

  async saveSettings(input: StreamerSettings) {
    await saveStreamerSettings(input);
    // Os canais seguem em segundo plano: são chamadas à Twitch, uma por recompensa.
    void this.syncAll();
    return settingsView();
  }

  private async syncAll(): Promise<void> {
    try {
      const { rows } = await pool.query<{ id: string }>(`SELECT fk_id_user AS id FROM gamification.tb_fortcards_streamer WHERE status = 'connected'`);
      for (const { id } of rows) await syncRewards(id).catch(warn('Recompensas do canal'));
    } catch (error) { warn('Atualização dos canais')(error); }
  }

  // Rotina -----------------------------------------------------------------------------------------------------
  /** Confere cada canal a cada 10 minutos: autorização, assinaturas, a live, resgates perdidos e a cota, que renova ou acaba com o plano. */
  async review(): Promise<void> {
    const { rows } = await pool.query<{ id: string; twitchId: string; givesPacks: boolean }>(
      `UPDATE gamification.tb_fortcards_streamer SET checked_at = NOW() WHERE fk_id_user IN (
         SELECT fk_id_user FROM gamification.tb_fortcards_streamer WHERE status = 'connected' AND (checked_at IS NULL OR checked_at < NOW() - INTERVAL '10 minutes') ORDER BY checked_at NULLS FIRST LIMIT 20)
       RETURNING fk_id_user AS id, twitch_id AS "twitchId", can_give_cards AS "givesPacks"`);
    for (const { id, twitchId, givesPacks } of rows) {
      try {
        await checkAuthorization(id);
        if (!givesPacks) continue;
        await ensureSubscriptions(twitchId);
        await refreshLive(twitchId);
        await recover(id, twitchId, await rewardIdsOf(id));
        await syncRewards(id);
      } catch (error) { warn('Conferência de um canal')(error); }
    }
  }
}

export const twitchStreamers = new TwitchStreamers();

const POLL_MS = 60_000;
let timer: NodeJS.Timeout | null = null;
let isRunning = false;
let hasNotice = false;

async function tick(): Promise<void> {
  if (isRunning || !isTwitchConfigured()) return;
  isRunning = true;
  try {
    if (!hasNotice && (await readStreamerSettings()).isEnabled) {
      await ensureRevocationNotice(twitchClientId()!).then(() => { hasNotice = true; }, (error: unknown) => { if (!(error instanceof TwitchError)) throw error; });
    }
    await twitchStreamers.review();
    await processRedemptions();
    await clearOldEvents();
  } catch (error) {
    console.error('[Twitch] A rotina dos canais falhou:', error instanceof Error ? error.message : error);
  } finally {
    isRunning = false;
  }
}

export function startTwitch(): void {
  if (timer) return;
  void tick();
  timer = setInterval(() => void tick(), POLL_MS);
  timer.unref();
}

export function stopTwitch(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
