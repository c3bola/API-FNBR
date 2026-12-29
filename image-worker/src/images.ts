import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createCanvas, ImageData, loadImage, type Image } from 'canvas';
import { env } from './env.js';
import { PermanentError } from './errors.js';

const MAX_BYTES = 10 * 1024 * 1024;
const TIMEOUT_MS = 15_000;
const CACHE_BYTES = 96 * 1024 * 1024;
const CACHE_MS = 60 * 60 * 1000;

interface Entry { data: Buffer; expiresAt: number }

const cache = new Map<string, Entry>();
let cachedBytes = 0;

/** Só baixa da própria API ou dos sites liberados em IMAGE_ALLOWED_HOSTS. */
function resolveUrl(reference: string): URL {
  const asset = /^asset:\/\/([0-9a-f-]{36})$/i.exec(reference);
  if (asset) return new URL(`/uploads/assets/${asset[1]}`, env.apiOrigin);
  if (reference.startsWith('/uploads/')) {
    const url = new URL(reference, env.apiOrigin);
    if (url.origin === new URL(env.apiOrigin).origin && url.pathname.startsWith('/uploads/')) return url;
  } else if (/^https:\/\//i.test(reference)) {
    const url = new URL(reference);
    if (env.allowedHosts.has(url.hostname.toLowerCase())) return url;
    throw new PermanentError(`O site ${url.hostname} não está em IMAGE_ALLOWED_HOSTS.`);
  }
  throw new PermanentError('Endereço de imagem não permitido.');
}

/** Conteúdo em PNG, JPEG ou GIF: o node-canvas não lê WebP, que é convertido aqui. */
export async function imageData(reference: string): Promise<Buffer> {
  const url = resolveUrl(reference).href;
  const hit = cached(url);
  if (hit) return hit;
  const data = await download(url);
  remember(url, data);
  return data;
}

async function download(url: string): Promise<Buffer> {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (response.status === 404) throw new PermanentError('A imagem original não existe mais.');
  if (!response.ok) throw new Error(`A imagem respondeu ${response.status}.`);
  if (Number(response.headers.get('content-length')) > MAX_BYTES) throw new PermanentError('A imagem original é grande demais.');
  const raw = Buffer.from(await response.arrayBuffer());
  if (raw.length > MAX_BYTES) throw new PermanentError('A imagem original é grande demais.');
  return raw.toString('latin1', 8, 12) === 'WEBP' ? webpToPng(raw) : raw;
}

export async function loadPicture(reference: string): Promise<Image> {
  return loadImage(await imageData(reference));
}

/** Arte reduzida para caber em `size`. Só a versão pequena fica guardada. */
export async function loadThumbnail(reference: string, size: number): Promise<Image> {
  const url = resolveUrl(reference).href;
  const key = `${size}:${url}`;
  const hit = cached(key);
  if (hit) return loadImage(hit);
  const picture = await loadImage(await download(url));
  const scale = size / Math.max(picture.width, picture.height);
  if (scale >= 1) return picture;
  const canvas = createCanvas(Math.max(1, Math.round(picture.width * scale)), Math.max(1, Math.round(picture.height * scale)));
  const context = canvas.getContext('2d');
  context.quality = 'best';
  context.drawImage(picture, 0, 0, canvas.width, canvas.height);
  const data = canvas.toBuffer('image/png', { compressionLevel: 3 });
  remember(key, data);
  return loadImage(data);
}

function cached(key: string): Buffer | null {
  const hit = cache.get(key);
  if (!hit || hit.expiresAt <= Date.now()) return null;
  // Reinserir mantém as mais usadas no fim da fila de descarte.
  cache.delete(key);
  cache.set(key, hit);
  return hit.data;
}

function remember(url: string, data: Buffer): void {
  cachedBytes += data.length - (cache.get(url)?.data.length ?? 0);
  cache.delete(url);
  cache.set(url, { data, expiresAt: Date.now() + CACHE_MS });
  for (const [key, entry] of cache) {
    if (cachedBytes <= CACHE_BYTES) break;
    cache.delete(key);
    cachedBytes -= entry.data.length;
  }
}

let decoder: Promise<typeof import('@jsquash/webp/decode.js')> | undefined;

async function webpToPng(data: Buffer): Promise<Buffer> {
  decoder ??= (async () => {
    // O decodificador foi feito para navegadores: fora deles, precisa do ImageData e do WASM entregues à mão.
    Object.assign(globalThis, { ImageData });
    const file = createRequire(import.meta.url).resolve('@jsquash/webp/codec/dec/webp_dec.wasm');
    const module = await import('@jsquash/webp/decode.js');
    await module.init(await WebAssembly.compile(await fs.readFile(file)));
    return module;
  })();
  const { default: decode } = await decoder;
  const image = await decode(new Uint8Array(data).buffer);
  const canvas = createCanvas(image.width, image.height);
  canvas.getContext('2d').putImageData(image as unknown as ImageData, 0, 0);
  return canvas.toBuffer('image/png');
}
