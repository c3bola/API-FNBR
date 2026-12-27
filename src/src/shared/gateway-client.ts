import { HttpError } from './http';

const TIMEOUT_MS = 20_000;

/** Pede ao bot_gateway uma operação no Telegram. Falhas viram 502 com mensagem para o painel. */
export async function callGateway<T>(path: string, body: object, timeoutMs = TIMEOUT_MS): Promise<T> {
  const secret = process.env.GATEWAY_SECRET;
  if (!secret) throw new HttpError(503, 'A integração com o gateway dos bots não está configurada.');
  const base = (process.env.GATEWAY_URL || 'http://127.0.0.1:3015').replace(/\/+$/, '');
  let response: Response;
  try {
    response = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${secret}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new HttpError(502, 'O gateway dos bots não respondeu.');
  }
  const data = await response.json().catch(() => null) as { message?: unknown } | null;
  if (!response.ok) {
    throw new HttpError(502, typeof data?.message === 'string' ? data.message : 'O Telegram recusou a operação.');
  }
  return data as T;
}

export type GatewayCacheScope = 'communities' | 'admins' | 'channels' | 'commands' | 'blacklist' | 'extras' | 'blocked';

export interface GatewayInvalidatePayload {
  botId?: string;
  chatId?: string | number;
  scopes?: GatewayCacheScope[];
  syncPermissions?: boolean;
  botStatus?: 'online' | 'maintenance' | 'offline';
}

/** Invalida o cache do bot_gateway e, quando aplicável, sincroniza permissões/status imediatamente no Telegram. */
export async function invalidateGatewayCache(payload: GatewayInvalidatePayload): Promise<void> {
  if (!process.env.GATEWAY_SECRET) {
    if (process.env.NODE_ENV !== 'test') {
      console.warn('[Gateway] GATEWAY_SECRET não configurado; o cache do bot_gateway não foi invalidado.', payload);
    }
    return;
  }
  await callGateway('/api/cache/invalidate', payload).catch((error) => {
    const reason = error instanceof Error ? error.message : String(error);
    console.warn('[Gateway] Falha ao invalidar cache/sincronizar configuração no gateway.', { ...payload, reason });
  });
}

/** Atalho compatível para invalidar e sincronizar a configuração de um grupo/bot. */
export async function invalidateGatewayConfig(botId: string, chatId: string, syncPermissions = true): Promise<void> {
  await invalidateGatewayCache({ botId, chatId, scopes: ['communities'], syncPermissions });
}
