import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../../shared/http';
import { ElementalCatalog, groupByCategory, Variant } from '../fortme/elementals/elemental.catalog';
import { mosaicTheme } from '../render/mosaic-theme';
import { drawImage } from '../render/render-queue';
import { siteTemplate } from '../render/site-templates';

/** Conjuntos de arte em `public/elementario`. `padrao` é o visual geral do site. */
export const COLLECTION_THEMES = ['padrao', 'neon', 'tesouro', 'praia'] as const;
export type CollectionTheme = typeof COLLECTION_THEMES[number];

interface SeasonRow { name: string; chapter: number | null; number: number | null; mosaic: Record<string, unknown> | null; preset: string | null }

const PER_MINUTE = 6;
const MAX_DRAWING = 3;
const MAX_CACHED = 60;

const art = (theme: CollectionTheme, file: string) => `/uploads/elementario/${theme}/${file}`;

/** Dados que o image-worker usa. A prévia do Fabric passa pela mesma função, com uma coleção de exemplo. */
export function collectionPayload(variants: Variant[], season: SeasonRow, owner: string, forced?: CollectionTheme): object {
  const seasonal = season.mosaic ?? {};
  const theme = forced ?? COLLECTION_THEMES.find((item) => item === season.preset) ?? 'padrao';
  const custom = typeof seasonal.backgroundImageUrl === 'string' && seasonal.backgroundImageUrl.trim() ? seasonal.backgroundImageUrl.trim() : null;
  const owned = variants.filter((variant) => variant.isOwned).length;
  const period = [season.chapter && `Capítulo ${season.chapter}`, season.number && `Temporada ${season.number}`].filter(Boolean).join(' · ');
  return {
    layout: 'categories', title: null, backgroundUrl: null,
    theme: mosaicTheme({
      ...(typeof seasonal.gap === 'number' ? { itemGap: seasonal.gap } : {}),
      ...(typeof seasonal.missingOpacity === 'number' ? { missingOpacity: seasonal.missingOpacity / 100 } : {}),
      ...(typeof seasonal.spriteScale === 'number' ? { spriteScale: seasonal.spriteScale } : {}),
    }),
    fields: {
      'collection.owner': owner, 'collection.season': [season.name, period].filter(Boolean).join(' · '),
      'collection.progress': `${owned} de ${variants.length} coletados`, 'collection.percent': `${variants.length ? Math.floor((owned / variants.length) * 100) : 0}%`,
    },
    // Um fundo próprio da temporada ocupa a imagem inteira, sem as artes do tema por cima.
    images: {
      'collection.background': custom ?? art(theme, 'background.png'),
      'collection.top': custom ? null : art(theme, 'top.webp'), 'collection.bottom': custom ? null : art(theme, 'bottom.webp'),
    },
    bands: groupByCategory(variants).map((items) => ({
      name: items[0].categoryName,
      cardColor: items[0].cardColor, panelColor: items[0].panelColor, borderColor: items[0].borderColor, progressColor: items[0].progressColor,
      items: items.map(({ imageUrl, isOwned, isDominated }) => ({ imageUrl, isOwned, isDominated })),
    })),
  };
}

export async function collectionSeason(seasonId: number | null): Promise<SeasonRow | null> {
  return (await pool.query(
    `SELECT s.name, s.chapter, s.season_number AS number, s.mosaic_config AS mosaic,
            (SELECT t.config->>'preset' FROM gamification.tb_elemental_season_theme t WHERE t.fk_id_season = s.id_season AND t.is_published) AS preset
     FROM gamification.tb_elemental_season s WHERE CASE WHEN $1::int IS NULL THEN s.is_active ELSE s.id_season = $1 END LIMIT 1`, [seasonId])).rows[0] ?? null;
}

/** A imagem do botão "Gerar imagem". Nada fica gravado: a mesma coleção volta do cache, e desenhos novos são limitados por endereço. */
class CollectionImageService {
  private readonly catalog = new ElementalCatalog();
  private readonly cache = new Map<string, string>();
  private readonly recent = new Map<string, number[]>();
  private drawing = 0;

  async draw(userId: string, seasonId: number, client: string): Promise<{ image: string }> {
    const [season, template, variants, person] = await Promise.all([
      collectionSeason(seasonId), siteTemplate('elementario_collection'), this.catalog.variants(userId, { seasonId }),
      pool.query(
        `SELECT COALESCE(config.display_name, person.name) AS name FROM iam.vw_user_profile person
         LEFT JOIN gamification.tb_elemental_user_config config ON config.fk_id_user = person.id_user WHERE person.id_user = $1`, [userId])]);
    if (!season) throw new HttpError(404, 'Temporada não encontrada.');
    if (!variants.length) throw new HttpError(409, 'Os elementais desta temporada ainda não foram liberados.');
    if (!template) throw new HttpError(503, 'O modelo desta imagem ainda não está pronto. Tente de novo em instantes.');
    const payload = collectionPayload(variants, season, person.rows[0]?.name ?? 'Colecionador');
    const key = `${template.id}:${JSON.stringify(payload)}`;
    const cached = this.cache.get(key);
    if (cached) return { image: cached };
    this.limit(client);
    if (this.drawing >= MAX_DRAWING) throw new HttpError(503, 'Muitas imagens sendo desenhadas agora. Tente de novo em instantes.');
    this.drawing += 1;
    try {
      const { width, height, canvas } = template;
      const { image } = await drawImage({ kind: 'mosaic', width, height, canvas: JSON.stringify(canvas), payload, output: 'jpeg' });
      const url = `data:image/jpeg;base64,${image.toString('base64')}`;
      this.cache.set(key, url);
      if (this.cache.size > MAX_CACHED) this.cache.delete(this.cache.keys().next().value!);
      return { image: url };
    } finally {
      this.drawing -= 1;
    }
  }

  private limit(client: string): void {
    const now = Date.now();
    const times = (this.recent.get(client) ?? []).filter((time) => now - time < 60_000);
    if (times.length >= PER_MINUTE) throw new HttpError(429, 'Muitas imagens em pouco tempo. Espere um minuto e tente de novo.');
    if (this.recent.size > 5_000) this.recent.clear();
    this.recent.set(client, [...times, now]);
  }
}

export const collectionImageService = new CollectionImageService();
