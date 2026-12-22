import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { HttpError } from '../../shared/http';

const KEYS_URL = 'https://oauth.telegram.org/.well-known/jwks.json';
const ISSUER = 'https://oauth.telegram.org';
const MIN_REFRESH_MS = 60_000;

export interface VerifiedTelegramUser {
  id: number;
  firstName: string;
  lastName?: string;
  username?: string;
  photoUrl?: string;
}

let keys = new Map<string, crypto.KeyObject>();
let expiresAt = 0;
let fetchedAt = 0;

/** Extrai todos os Client IDs / Bot IDs configurados no ambiente (ordem de prioridade para o Elementário). */
export function configuredTelegramClientIds(): string[] {
  const candidates = [
    process.env.ELEMENTARIO_TELEGRAM_CLIENT_ID,
    /^\d+(?=:)/.exec((process.env.ELEMENTARIO_BOT_TOKEN ?? '').trim())?.[0],
    process.env.TELEGRAM_CLIENT_ID,
    /^\d+(?=:)/.exec((process.env.TELEGRAM_BOT_TOKEN ?? '').trim())?.[0],
    process.env.AWARDS_TELEGRAM_CLIENT_ID,
    /^\d+(?=:)/.exec((process.env.AWARDS_BOT_TOKEN ?? '').trim())?.[0],
  ];
  return [...new Set(candidates.map((value) => (value ?? '').trim()).filter((value) => /^\d+$/.test(value)))];
}

async function publicKey(keyId: string): Promise<crypto.KeyObject | undefined> {
  const isStale = Date.now() > expiresAt || !keys.has(keyId);
  if (isStale && Date.now() - fetchedAt > MIN_REFRESH_MS) {
    const response = await fetch(KEYS_URL, { signal: AbortSignal.timeout(5000) }).catch(() => null);
    if (!response?.ok) throw new HttpError(503, 'O login pelo Telegram está indisponível. Tente de novo em instantes.');
    const body = await response.json() as { keys: (crypto.JsonWebKey & { kid?: string })[] };
    const next = new Map<string, crypto.KeyObject>();
    for (const key of body.keys ?? []) {
      if (!key.kid) continue;
      try { next.set(key.kid, crypto.createPublicKey({ key, format: 'jwk' })); } catch { /* ignora curva não suportada */ }
    }
    keys = next;
    fetchedAt = Date.now();
    expiresAt = fetchedAt + Number(/max-age=(\d+)/.exec(response.headers.get('cache-control') ?? '')?.[1] ?? 3600) * 1000;
  }
  return keys.get(keyId);
}

function verifyEdDsa(token: string, key: crypto.KeyObject): jwt.JwtPayload {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('malformed');
  const [headerB64, payloadB64, signatureB64] = parts;
  const ok = crypto.verify(null, Buffer.from(`${headerB64}.${payloadB64}`), key, Buffer.from(signatureB64, 'base64url'));
  if (!ok) throw new Error('invalid signature');
  return JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as jwt.JwtPayload;
}

/** https://core.telegram.org/bots/telegram-login (OpenID Connect id_token) */
export async function verifyTelegramIdToken(idToken: unknown): Promise<VerifiedTelegramUser> {
  const clientIds = configuredTelegramClientIds();
  if (!clientIds.length) throw new HttpError(503, 'O login pelo Telegram não está configurado.');
  const invalid = () => new HttpError(401, 'O login do Telegram é inválido ou expirou.');
  if (typeof idToken !== 'string' || !idToken.trim()) throw invalid();

  const decoded = jwt.decode(idToken, { complete: true });
  const keyId = decoded?.header?.kid;
  const alg = decoded?.header?.alg;
  const key = keyId ? await publicKey(keyId) : undefined;
  if (!key || !alg) throw invalid();

  let payload: jwt.JwtPayload;
  try {
    if (alg === 'EdDSA') {
      payload = verifyEdDsa(idToken, key);
      const now = Math.floor(Date.now() / 1000);
      if (payload.iss !== ISSUER) throw new Error('invalid iss');
      if (typeof payload.exp !== 'number' || payload.exp <= now) throw new Error('expired');
      const audiences: string[] = Array.isArray(payload.aud) ? payload.aud.map(String) : [String(payload.aud ?? '')];
      if (!audiences.some((aud) => clientIds.includes(aud))) throw new Error('invalid aud');
    } else if (alg === 'RS256' || alg === 'ES256') {
      payload = jwt.verify(idToken, key, {
        algorithms: [alg],
        issuer: ISSUER,
        audience: clientIds as [string, ...string[]],
      }) as jwt.JwtPayload;
    } else {
      throw new Error('unsupported alg');
    }
  } catch {
    throw invalid();
  }

  const rawId = (payload as Record<string, unknown>).id ?? payload.sub;
  const id = Number(rawId);
  if (!Number.isSafeInteger(id) || id <= 0) throw invalid();

  const rawName = typeof payload.name === 'string' ? payload.name.trim() : '';
  const username = typeof payload.preferred_username === 'string' && payload.preferred_username.trim()
    ? payload.preferred_username.trim() : undefined;
  const photoUrl = typeof payload.picture === 'string' && payload.picture.trim()
    ? payload.picture.trim() : undefined;

  return {
    id,
    firstName: rawName || username || 'Usuário',
    username,
    photoUrl,
  };
}
