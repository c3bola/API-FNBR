import { HttpError } from '../../shared/http';

export type AwardMediaType = 'none' | 'image' | 'youtube';

export interface AwardMedia {
  type: AwardMediaType;
  url: string | null;
  caption: string | null;
  youtubeVideoId: string | null;
  embedUrl: string | null;
  thumbnailUrl: string | null;
}

export interface NormalizedAwardMedia {
  mediaType: AwardMediaType;
  mediaUrl: string | null;
  mediaCaption: string | null;
}

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const YOUTUBE_HOSTS = new Set([
  'youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com',
  'youtu.be', 'www.youtu.be', 'youtube-nocookie.com', 'www.youtube-nocookie.com',
]);

/** Gera um slug estável a partir de um título ou nome. */
export function slugify(value: string, fallback = 'item'): string {
  const clean = value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return clean || fallback;
}

/** Extrai o ID de 11 caracteres de qualquer link oficial do YouTube (watch, youtu.be, shorts, live, embed). */
export function extractYoutubeVideoId(input: string | null | undefined): string | null {
  const raw = (input ?? '').trim();
  if (!raw) return null;
  if (YOUTUBE_ID.test(raw)) return raw;

  let parsed: URL;
  try {
    parsed = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (!YOUTUBE_HOSTS.has(host)) return null;

  const segments = parsed.pathname.split('/').filter(Boolean);
  let candidate: string | null = null;
  if (host === 'youtu.be' || host === 'www.youtu.be') {
    candidate = segments[0] ?? null;
  } else if (segments[0] === 'watch') {
    candidate = parsed.searchParams.get('v');
  } else if (segments[0] === 'embed' || segments[0] === 'shorts' || segments[0] === 'live' || segments[0] === 'v') {
    candidate = segments[1] ?? null;
  } else if (parsed.searchParams.get('v')) {
    candidate = parsed.searchParams.get('v');
  }

  return candidate && YOUTUBE_ID.test(candidate) ? candidate : null;
}

export function youtubeEmbedUrl(videoId: string): string {
  return `https://www.youtube-nocookie.com/embed/${videoId}`;
}

export function youtubeWatchUrl(videoId: string): string {
  return `https://www.youtube.com/watch?v=${videoId}`;
}

export function youtubeThumbnailUrl(videoId: string): string {
  return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
}

/** Valida endereço de imagem: aceita upload local (/uploads/...) ou URL http(s) pública. */
export function normalizeImageUrl(input: string | null | undefined): string {
  const raw = (input ?? '').trim();
  if (!raw) throw new HttpError(400, 'Informe a imagem antes de salvar.');
  if (raw.startsWith('/uploads/') && !raw.includes('..')) return raw;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.toString();
  } catch {
    // cai no erro abaixo
  }
  throw new HttpError(400, 'URL de imagem inválida. Envie uma imagem pela biblioteca ou use um link http(s).');
}

export function normalizeMedia(input: {
  mediaType?: string | null;
  mediaUrl?: string | null;
  mediaCaption?: string | null;
}): NormalizedAwardMedia {
  const rawType = (input.mediaType ?? 'none').trim().toLowerCase();
  if (rawType !== 'none' && rawType !== 'image' && rawType !== 'youtube') {
    throw new HttpError(400, 'Tipo de mídia inválido. Use none, image ou youtube.');
  }
  const caption = (input.mediaCaption ?? '').trim().slice(0, 255) || null;
  if (rawType === 'none') {
    return { mediaType: 'none', mediaUrl: null, mediaCaption: null };
  }
  if (rawType === 'image') {
    return { mediaType: 'image', mediaUrl: normalizeImageUrl(input.mediaUrl), mediaCaption: caption };
  }
  const videoId = extractYoutubeVideoId(input.mediaUrl);
  if (!videoId) {
    throw new HttpError(400, 'Link do YouTube inválido. Use um endereço como youtube.com/watch?v=... ou youtu.be/...');
  }
  return { mediaType: 'youtube', mediaUrl: youtubeWatchUrl(videoId), mediaCaption: caption };
}

export function formatMedia(row: {
  media_type: string | null;
  media_url: string | null;
  media_caption: string | null;
}): AwardMedia {
  const type: AwardMediaType = row.media_type === 'image' || row.media_type === 'youtube' ? row.media_type : 'none';
  if (type === 'none' || !row.media_url) {
    return { type: 'none', url: null, caption: null, youtubeVideoId: null, embedUrl: null, thumbnailUrl: null };
  }
  if (type === 'youtube') {
    const videoId = extractYoutubeVideoId(row.media_url);
    return {
      type: 'youtube',
      url: row.media_url,
      caption: row.media_caption ?? null,
      youtubeVideoId: videoId,
      embedUrl: videoId ? youtubeEmbedUrl(videoId) : null,
      thumbnailUrl: videoId ? youtubeThumbnailUrl(videoId) : null,
    };
  }
  return {
    type: 'image',
    url: row.media_url,
    caption: row.media_caption ?? null,
    youtubeVideoId: null,
    embedUrl: null,
    thumbnailUrl: row.media_url,
  };
}
