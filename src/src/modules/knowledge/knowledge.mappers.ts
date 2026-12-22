import { createHash } from 'node:crypto';

/** Converte as respostas da Fortnite-API nas linhas da base local. Só endereços https entram; o resto vira null. */

const text = (value: unknown, max: number): string | null =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;
const url = (value: unknown): string | null => (typeof value === 'string' && /^https:\/\/\S+$/.test(value) ? value : null);
const date = (value: unknown): string | null => (typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? value : null);

export interface PlaylistRow {
  game_id: string; name: string | null; sub_name: string | null; description: string | null; game_type: string | null;
  is_limited_time: boolean; is_tournament: boolean; showcase_url: string | null; mission_icon_url: string | null; added_at: string | null;
}

export interface BannerRow {
  game_id: string; dev_name: string | null; name: string | null; description: string | null; category: string | null;
  intro_chapter: number | null; intro_season: string | null; icon_url: string | null; small_icon_url: string | null;
}

export interface NewsRow {
  mode: 'br' | 'stw'; source_key: string; title: string | null; tab_title: string | null; body: string | null;
  image_url: string | null; tile_image_url: string | null;
}

type Raw = Record<string, unknown>;
const record = (value: unknown): Raw => (value && typeof value === 'object' ? value as Raw : {});

/** Descarta itens sem id e ids repetidos (a origem às vezes repete). */
function unique<T extends { game_id: string }>(rows: (T | null)[]): T[] {
  const seen = new Set<string>();
  return rows.filter((row): row is T => !!row && !seen.has(row.game_id) && !!seen.add(row.game_id));
}

export function mapPlaylists(data: unknown): PlaylistRow[] {
  if (!Array.isArray(data)) return [];
  return unique(data.map((raw): PlaylistRow | null => {
    const item = record(raw);
    const id = text(item.id, 150);
    if (!id) return null;
    const images = record(item.images);
    return {
      game_id: id,
      name: text(item.name, 200),
      sub_name: text(item.subName, 200),
      description: text(item.description, 4000),
      game_type: text(item.gameType, 100),
      is_limited_time: item.isLimitedTimeMode === true,
      is_tournament: item.isTournament === true,
      showcase_url: url(images.showcase),
      mission_icon_url: url(images.missionIcon),
      added_at: date(item.added),
    };
  }));
}

export function mapBanners(data: unknown): BannerRow[] {
  if (!Array.isArray(data)) return [];
  return unique(data.map((raw): BannerRow | null => {
    const item = record(raw);
    const id = text(item.id, 150);
    if (!id) return null;
    const images = record(item.images);
    const intro = record(item.introduction);
    return {
      game_id: id,
      dev_name: text(item.devName, 150),
      name: text(item.name, 200),
      description: text(item.description, 4000),
      category: text(item.category, 50),
      intro_chapter: Number(intro.chapter) || null,
      intro_season: text(intro.season, 20),
      icon_url: url(images.icon),
      small_icon_url: url(images.smallIcon),
    };
  }));
}

/** As mensagens do Salve o Mundo não têm id: a chave é derivada do título e da imagem. */
export function mapNews(data: unknown): NewsRow[] {
  const root = record(data);
  const rows: NewsRow[] = [];
  const seen = new Set<string>();
  const push = (row: NewsRow) => {
    const key = `${row.mode}:${row.source_key}`;
    if (!seen.has(key) && (row.title || row.image_url)) { seen.add(key); rows.push(row); }
  };
  const br = record(root.br);
  for (const raw of Array.isArray(br.motds) ? br.motds : []) {
    const item = record(raw);
    const id = text(item.id, 100);
    if (!id) continue;
    push({
      mode: 'br', source_key: id, title: text(item.title, 300), tab_title: text(item.tabTitle, 300), body: text(item.body, 4000),
      image_url: url(item.image), tile_image_url: url(item.tileImage),
    });
  }
  const stw = record(root.stw);
  for (const raw of Array.isArray(stw.messages) ? stw.messages : []) {
    const item = record(raw);
    const title = text(item.title, 300);
    const image = url(item.image);
    if (!title && !image) continue;
    push({
      mode: 'stw', source_key: createHash('sha1').update(`${title ?? ''}|${image ?? ''}`).digest('hex'), title, tab_title: null,
      body: text(item.body, 4000), image_url: image, tile_image_url: null,
    });
  }
  return rows;
}

/** Próxima execução diária às 00:01 UTC a partir de `now`. */
export function nextDailyRun(now: Date): Date {
  const slot = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 1, 0));
  return now.getTime() < slot.getTime() ? slot : new Date(slot.getTime() + 24 * 60 * 60 * 1000);
}

/** Horário de hoje (UTC) a partir do qual a execução diária fica devida. */
export function todaysSlot(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 1, 0));
}
