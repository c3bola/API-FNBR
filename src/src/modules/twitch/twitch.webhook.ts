import { createHmac, timingSafeEqual } from 'crypto';
import { Request, Response } from 'express';
import { HttpError } from '../../shared/http';
import { channelByTwitch, markRevoked } from './twitch.channel';
import { webhookSecret } from './twitch.client';
import { IncomingRedemption, processRedemptions, receive } from './twitch.redemptions';
import { liveEnded, liveStarted } from './twitch.live';
import { adoptReward, forgetReward, syncRewards } from './twitch.rewards';

/** Uma mensagem mais antiga que isto pode ser uma cópia guardada por alguém. */
const MAX_AGE_MS = 10 * 60_000;
interface Message { challenge?: string; subscription?: { type?: string; status?: string; condition?: { broadcaster_user_id?: string } }; event?: Record<string, unknown> }

const isId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 100;

/** https://dev.twitch.tv/docs/eventsub/handling-webhook-events */
export function verifySignature(request: Request): void {
  const secret = webhookSecret();
  if (!secret) throw new HttpError(503, 'O webhook da Twitch não está configurado.');
  const [id, sentAt, signature] = ['id', 'timestamp', 'signature'].map((name) => request.get(`twitch-eventsub-message-${name}`) ?? '');
  const body: unknown = Reflect.get(request, 'rawBody');
  const expected = Buffer.from(`sha256=${createHmac('sha256', secret).update(id + sentAt).update(Buffer.isBuffer(body) ? body : '').digest('hex')}`);
  const given = Buffer.from(signature);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new HttpError(403, 'Assinatura inválida.');
  if (!(Math.abs(Date.now() - Date.parse(sentAt)) < MAX_AGE_MS)) throw new HttpError(403, 'Mensagem antiga.');
}

function redemptionOf(event: Record<string, unknown>): IncomingRedemption | null {
  const reward = event.reward as { id?: unknown; cost?: unknown } | undefined;
  const isValid = isId(event.id) && isId(event.user_id) && typeof event.user_name === 'string' && isId(reward?.id) && Number.isInteger(reward?.cost)
    && typeof event.redeemed_at === 'string' && !Number.isNaN(Date.parse(event.redeemed_at));
  return isValid ? event as unknown as IncomingRedemption : null;
}

const later = (work: Promise<unknown>) => void work.catch((error: unknown) => console.warn('[Twitch] Aviso não tratado:', error instanceof Error ? error.message : error));

/** Só guarda e responde: a Twitch desliga a assinatura de quem demora. A entrega acontece logo depois, pela fila do banco. */
export async function handleWebhook(request: Request, response: Response): Promise<void> {
  verifySignature(request);
  const { challenge, subscription, event } = request.body as Message;
  const kind = request.get('twitch-eventsub-message-type');
  if (kind === 'webhook_callback_verification') {
    response.status(200).type('text/plain').send(String(challenge ?? ''));
    return;
  }
  if (kind === 'revocation') {
    const twitchId = subscription?.condition?.broadcaster_user_id;
    if (subscription?.status === 'authorization_revoked' && isId(twitchId)) await revoke(twitchId);
    return;
  }
  if (kind !== 'notification' || !event) return;
  switch (subscription?.type) {
    case 'channel.channel_points_custom_reward_redemption.add': {
      const redemption = redemptionOf(event);
      if (!redemption) return;
      await receive(redemption);
      later(processRedemptions());
      return;
    }
    case 'channel.channel_points_custom_reward.update': if (isId(event.id)) later(adoptReward(event.id)); return;
    case 'channel.channel_points_custom_reward.remove': if (isId(event.id)) await forgetReward(event.id); return;
    case 'stream.online':
      if (isId(event.broadcaster_user_id) && typeof event.started_at === 'string' && !Number.isNaN(Date.parse(event.started_at))) followLive(await liveStarted(event.broadcaster_user_id, event.started_at));
      return;
    case 'stream.offline': if (isId(event.broadcaster_user_id)) followLive(await liveEnded(event.broadcaster_user_id)); return;
    case 'user.authorization.revoke': if (isId(event.user_id)) await revoke(event.user_id); return;
  }
}

/** Os resgates abrem e pausam junto com a live. */
function followLive(userId: string | null): void { if (userId) later(syncRewards(userId)); }

async function revoke(twitchId: string): Promise<void> {
  const channel = await channelByTwitch(twitchId);
  if (channel) await markRevoked(channel.userId);
}
