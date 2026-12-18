import { env } from './env.js';
import { PermanentError } from './errors.js';
import type { Destination } from './queue.js';

const TIMEOUT_MS = 90_000;

/** Entrega a imagem. O gateway reconhece o jobId: repetir um envio que já chegou não manda a imagem duas vezes. */
export async function deliver(destination: Destination, image: Buffer): Promise<void> {
  const isPng = image[0] === 0x89;
  const form = new FormData();
  form.set('metadata', JSON.stringify({ ...destination, status: 'ready' }));
  form.set('file', new Blob([new Uint8Array(image)], { type: isPng ? 'image/png' : 'image/jpeg' }), isPng ? 'imagem.png' : 'imagem.jpg');
  const response = await post(form);
  if (response.ok) return;
  const message = `O gateway respondeu ${response.status}: ${(await response.text()).slice(0, 200)}`;
  // 422: o Telegram recusou de vez (bot removido do grupo, por exemplo).
  throw response.status === 422 ? new PermanentError(message) : new Error(message);
}

/** A mensagem de espera vira um aviso de erro. */
export async function reportFailure(destination: Destination): Promise<void> {
  const response = await post(JSON.stringify({ ...destination, status: 'failed' }), { 'content-type': 'application/json' });
  if (!response.ok) throw new Error(`O gateway respondeu ${response.status}.`);
}

function post(body: FormData | string, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${env.gatewayUrl}/internal/fortme/delivery`, {
    method: 'POST', body, headers: { ...headers, authorization: `Bearer ${env.gatewaySecret}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
}
