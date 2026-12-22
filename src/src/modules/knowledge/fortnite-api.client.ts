/**
 * Cliente da Fortnite-API (https://fortnite-api.com). Os endpoints usados não pedem chave; se `FORTNITE_API_KEY` existir,
 * ela vai no cabeçalho Authorization. O idioma é o parâmetro `language`, sensível a maiúsculas: `pt-BR` funciona,
 * `pt-br` e `pt` dão 400, e sem ele a origem responde em inglês.
 */
export const FORTNITE_API_LANGUAGE = process.env.FORTNITE_API_LANGUAGE?.trim() || 'pt-BR';
const BASE_URL = (process.env.FORTNITE_API_URL?.trim() || 'https://fortnite-api.com').replace(/\/+$/, '');
const TIMEOUT_MS = 180_000;

export class FortniteApiError extends Error {}

/** Busca um endpoint e devolve o texto da resposta (o catálogo completo passa de 20 MB, então quem chama decide como ler). */
export async function fetchFortniteApi(path: string, { localized = true }: { localized?: boolean } = {}): Promise<string> {
  const url = new URL(`${BASE_URL}${path}`);
  if (localized) url.searchParams.set('language', FORTNITE_API_LANGUAGE);
  const key = process.env.FORTNITE_API_KEY?.trim();
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'fnbr-knowledge-sync', ...(key ? { Authorization: key } : {}) },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    throw new FortniteApiError(`Sem resposta da Fortnite-API em ${url.pathname}: ${(error as Error).message}`);
  }
  const text = await response.text();
  if (!response.ok) {
    let detail = '';
    try { detail = String(JSON.parse(text).error ?? ''); } catch { /* resposta sem JSON */ }
    throw new FortniteApiError(`A Fortnite-API respondeu ${response.status} em ${url.pathname}${detail ? `: ${detail}` : ''}.`);
  }
  return text;
}

/** Lê o envelope `{ status, data }` da origem. */
export function readEnvelope<T>(text: string, path: string): T {
  let parsed: { status?: number; data?: T };
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new FortniteApiError(`A Fortnite-API devolveu um conteúdo inválido em ${path}.`);
  }
  if (parsed.data === undefined || parsed.data === null) throw new FortniteApiError(`A Fortnite-API não devolveu dados em ${path}.`);
  return parsed.data;
}
