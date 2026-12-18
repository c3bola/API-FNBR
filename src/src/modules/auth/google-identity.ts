import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { HttpError } from '../../shared/http';

const KEYS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const ISSUERS: [string, string] = ['https://accounts.google.com', 'accounts.google.com'];
const MIN_REFRESH_MS = 60_000;

let keys = new Map<string, crypto.KeyObject>();
let expiresAt = 0;
let fetchedAt = 0;

/** O Google troca as chaves de tempos em tempos e informa no cache-control por quanto tempo valem. */
async function publicKey(keyId: string): Promise<crypto.KeyObject | undefined> {
  const isStale = Date.now() > expiresAt || !keys.has(keyId);
  // Tokens com chave inventada não podem provocar uma consulta ao Google a cada pedido.
  if (isStale && Date.now() - fetchedAt > MIN_REFRESH_MS) {
    const response = await fetch(KEYS_URL, { signal: AbortSignal.timeout(5000) }).catch(() => null);
    if (!response?.ok) throw new HttpError(503, 'O login pelo Google está indisponível. Tente de novo em instantes.');
    const body = await response.json() as { keys: (crypto.JsonWebKey & { kid: string })[] };
    keys = new Map(body.keys.map((key) => [key.kid, crypto.createPublicKey({ key, format: 'jwk' })]));
    fetchedAt = Date.now();
    expiresAt = fetchedAt + Number(/max-age=(\d+)/.exec(response.headers.get('cache-control') ?? '')?.[1] ?? 3600) * 1000;
  }
  return keys.get(keyId);
}

/** https://developers.google.com/identity/gsi/web/guides/verify-google-id-token */
export async function verifyGoogleCredential(credential: unknown): Promise<{ id: string; name?: string; photoUrl?: string }> {
  const audience = process.env.GOOGLE_CLIENT_ID?.trim();
  if (!audience) throw new HttpError(503, 'O login pelo Google não está configurado.');
  const invalid = () => new HttpError(401, 'O login do Google é inválido ou expirou.');
  const keyId = typeof credential === 'string' ? jwt.decode(credential, { complete: true })?.header.kid : undefined;
  const key = keyId ? await publicKey(keyId) : undefined;
  if (!key) throw invalid();
  try {
    const payload = jwt.verify(credential as string, key, { algorithms: ['RS256'], audience, issuer: ISSUERS }) as jwt.JwtPayload;
    if (!payload.sub) throw invalid();
    return { id: payload.sub, name: payload.name, photoUrl: payload.picture };
  } catch {
    throw invalid();
  }
}
