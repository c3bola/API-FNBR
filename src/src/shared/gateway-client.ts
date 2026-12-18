import { HttpError } from './http';

const TIMEOUT_MS = 20_000;

/** Pede ao bot_gateway uma operação no Telegram. Falhas viram 502 com mensagem para o painel. */
export async function callGateway<T>(path: string, body: object): Promise<T> {
  const secret = process.env.GATEWAY_SECRET;
  if (!secret) throw new HttpError(503, 'A integração com o gateway dos bots não está configurada.');
  const base = (process.env.GATEWAY_URL || 'http://127.0.0.1:3015').replace(/\/+$/, '');
  let response: Response;
  try {
    response = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${secret}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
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

/** O cache de configurações expira sozinho; se o gateway estiver fora do ar, a alteração apenas demora mais a valer. */
export async function invalidateGatewayConfig(botId: string, chatId: string): Promise<void> {
  if (!process.env.GATEWAY_SECRET) return;
  await callGateway('/api/cache/invalidate', { botId, chatId }).catch(() => {
    console.warn('[Gateway] O cache de configuração não foi invalidado.', { botId });
  });
}
