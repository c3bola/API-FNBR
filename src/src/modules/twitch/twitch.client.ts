import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'crypto';
import { HttpError } from '../../shared/http';

const TIMEOUT_MS = 10_000;
const APP_TOKEN_MARGIN_MS = 5 * 60_000;
/** Criar, pausar e atualizar recompensas, e aprovar ou devolver os resgates delas. */
export const REWARDS_SCOPE = 'channel:manage:redemptions';
/** Ver se uma pessoa segue o canal. Sem ela, tudo funciona, menos a missão de seguir. */
export const FOLLOWS_SCOPE = 'moderator:read:followers';

/** Recusa da Twitch. `status` zero: ela não respondeu. */
export class TwitchError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'TwitchError';
  }
  /** Vale tentar de novo sem mudar nada. */
  get isTemporary(): boolean { return this.status === 0 || this.status === 429 || this.status >= 500; }
}

export interface TwitchTokens { accessToken: string; refreshToken: string; expiresAt: Date; scopes: string[] }
export interface TwitchUser { id: string; login: string; name: string; photoUrl?: string; /** Vazio para quem não é Afiliado nem Parceiro. */ broadcasterType: string }

const env = (name: string) => process.env[name]?.trim() || null;
const base = (name: string, usual: string) => (env(name) ?? usual).replace(/\/+$/, '');
const authUrl = () => base('TWITCH_AUTH_URL', 'https://id.twitch.tv/oauth2');
const apiUrl = () => base('TWITCH_API_URL', 'https://api.twitch.tv/helix');
/** Endereço público do webhook: a Twitch só aceita https na porta 443. */
export const callbackUrl = () => base('TWITCH_CALLBACK_URL', 'https://api.fortcards.me/api/v1/webhooks/twitch');
export const webhookSecret = () => env('TWITCH_WEBHOOK_SECRET');
/** Nulo sem as duas credenciais: o login pela Twitch some dos sites. */
export const twitchClientId = () => env('TWITCH_CLIENT_SECRET') ? env('TWITCH_CLIENT_ID') : null;
export const isTwitchConfigured = () => Boolean(twitchClientId() && webhookSecret());

function credentials(): { client_id: string; client_secret: string } {
  const [id, secret] = [twitchClientId(), env('TWITCH_CLIENT_SECRET')];
  if (!id || !secret) throw new HttpError(503, 'A integração com a Twitch não está configurada.');
  return { client_id: id, client_secret: secret };
}

async function send<T>(url: string, init: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new TwitchError(0, 'A Twitch não respondeu.');
  }
  const body = await response.json().catch(() => null) as (T & { message?: unknown }) | null;
  if (!response.ok) throw new TwitchError(response.status, typeof body?.message === 'string' ? body.message : `Erro ${response.status} da Twitch.`);
  return body as T;
}

const token = (fields: Record<string, string>) => send<{ access_token: string; refresh_token: string; expires_in: number; scope?: string[] }>(
  `${authUrl()}/token`, { method: 'POST', body: new URLSearchParams({ ...credentials(), ...fields }) });
const tokensOf = (body: Awaited<ReturnType<typeof token>>): TwitchTokens => ({
  accessToken: body.access_token, refreshToken: body.refresh_token, expiresAt: new Date(Date.now() + body.expires_in * 1000), scopes: body.scope ?? [] });

/** Uma resposta que a pessoa entende, para o que ela pediu na tela. */
export function readable(error: unknown): unknown {
  if (!(error instanceof TwitchError)) return error;
  return error.isTemporary ? new HttpError(503, 'A Twitch não respondeu. Tente de novo em instantes.') : new HttpError(502, 'A Twitch recusou o pedido. Tente de novo.');
}

/** Troca o código que a Twitch entregou ao site. O código vale uma vez só. */
export async function exchangeCode(code: unknown, redirectUri: unknown): Promise<{ user: TwitchUser; tokens: TwitchTokens }> {
  if (typeof code !== 'string' || !code || typeof redirectUri !== 'string' || !redirectUri) throw new HttpError(400, 'Informe o código do login da Twitch.');
  try {
    const tokens = tokensOf(await token({ grant_type: 'authorization_code', code, redirect_uri: redirectUri }));
    return { tokens, user: await twitchUser(tokens.accessToken) };
  } catch (error) {
    if (error instanceof TwitchError && !error.isTemporary) throw new HttpError(401, 'O login da Twitch é inválido ou expirou. Tente de novo.');
    throw readable(error);
  }
}

export const refreshTokens = async (refreshToken: string): Promise<TwitchTokens> => tokensOf(await token({ grant_type: 'refresh_token', refresh_token: refreshToken }));

export async function revokeToken(accessToken: string): Promise<void> {
  const response = await fetch(`${authUrl()}/revoke`, {
    method: 'POST', body: new URLSearchParams({ client_id: credentials().client_id, token: accessToken }), signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new TwitchError(response.status, 'A autorização não foi retirada.');
}

/** A Twitch exige esta conferência a cada hora de quem guarda autorizações. */
export const validateToken = (accessToken: string) => send<{ user_id: string }>(`${authUrl()}/validate`, { headers: { authorization: `OAuth ${accessToken}` } });

let app: { token: string; expiresAt: number } | null = null;
async function appToken(): Promise<string> {
  if (!app || app.expiresAt < Date.now() + APP_TOKEN_MARGIN_MS) {
    const body = await token({ grant_type: 'client_credentials' });
    app = { token: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 };
  }
  return app.token;
}

export type Query = Record<string, string>;
export interface ApiCall { method?: string; query?: Query; body?: object }
export function callApi<T>(accessToken: string, path: string, { method = 'GET', query, body }: ApiCall = {}): Promise<T> {
  return send<T>(`${apiUrl()}${path}${query ? `?${new URLSearchParams(query)}` : ''}`, {
    method, headers: { authorization: `Bearer ${accessToken}`, 'client-id': credentials().client_id, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
}

/** Pedido em nome do aplicativo: as assinaturas do webhook só aceitam este, e as lives não pedem a autorização de ninguém. */
export async function callAsApp<T>(path: string, call: ApiCall = {}): Promise<T> {
  try {
    return await callApi<T>(await appToken(), path, call);
  } catch (error) {
    if (!(error instanceof TwitchError) || error.status !== 401) throw error;
    app = null;
    return callApi<T>(await appToken(), path, call);
  }
}

async function twitchUser(accessToken: string): Promise<TwitchUser> {
  const { data: [user] } = await callApi<{ data: { id: string; login: string; display_name: string; profile_image_url?: string; broadcaster_type?: string }[] }>(accessToken, '/users');
  if (!user) throw new TwitchError(401, 'A Twitch não informou a conta.');
  return { id: user.id, login: user.login, name: user.display_name || user.login, photoUrl: user.profile_image_url || undefined, broadcasterType: user.broadcaster_type ?? '' };
}

// Autorizações guardadas ------------------------------------------------------------------------------------------
/** A chave vem do segredo do aplicativo: sem ele os tokens não servem para nada. Trocá-lo pede que os streamers conectem de novo. */
const key = () => Buffer.from(hkdfSync('sha256', credentials().client_secret, '', 'fnbr-twitch-tokens', 32));

export function seal(text: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
}

/** Nulo se a chave mudou ou o texto foi alterado. */
export function unseal(sealed: string): string | null {
  try {
    const data = Buffer.from(sealed, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', key(), data.subarray(0, 12), { authTagLength: 16 });
    decipher.setAuthTag(data.subarray(12, 28));
    return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8');
  } catch (error) {
    if (error instanceof HttpError) throw error;
    return null;
  }
}
