import { pool } from '../../../infra/database/postgres.config';
import { mosaicTheme } from '../../render/mosaic-theme';
import { groupByCategory, Variant } from './elemental.catalog';

/** Dados que o image-worker usa no mosaico. A prévia do painel passa pela mesma função, com uma coleção de exemplo. */
export async function mosaicPayload(botId: string, variants: Variant[], options: { single: boolean; isMissing: boolean; collector: string }): Promise<object> {
  const { single, isMissing, collector } = options;
  const [bot, activeSeason] = await Promise.all([
    pool.query('SELECT config_data FROM bot_engine.tb_bot WHERE id_bot = $1', [botId]),
    pool.query('SELECT code, name, mosaic_config FROM gamification.tb_elemental_season WHERE is_active LIMIT 1'),
  ]);
  const season = activeSeason.rows[0] as { code?: string; name?: string; mosaic_config?: Record<string, unknown> } | undefined;
  const seasonal = season?.mosaic_config ?? {};
  const theme = mosaicTheme({
    ...(bot.rows[0]?.config_data?.mosaic ?? {}),
    ...(typeof seasonal.columns === 'number' ? { maxColumns: seasonal.columns } : {}),
    ...(typeof seasonal.gap === 'number' ? { itemGap: seasonal.gap } : {}),
    ...(typeof seasonal.missingOpacity === 'number' ? { missingOpacity: seasonal.missingOpacity / 100 } : {}),
    ...(typeof seasonal.spriteScale === 'number' ? { spriteScale: seasonal.spriteScale } : {}),
  });
  const seasonBackground = typeof seasonal.backgroundImageUrl === 'string' ? seasonal.backgroundImageUrl.trim() : '';
  const owned = variants.filter((variant) => variant.isOwned).length;
  const seasonLabel = season?.name ? `${season.name}${season.code ? ` (${season.code})` : ''}` : 'Temporada ativa';
  return {
    layout: single ? 'sprite' : 'categories',
    title: single ? variants[0].spriteName : null,
    theme,
    backgroundUrl: seasonBackground || (bot.rows[0]?.config_data?.mosaicBackgroundUrl ?? await publishedBackground(botId)),
    fields: {
      'mosaic.title': single ? variants[0].spriteName.toUpperCase() : isMissing ? 'ELEMENTAIS QUE FALTAM' : 'COLEÇÃO DE ELEMENTAIS',
      'mosaic.subtitle': `${seasonLabel} · ${collector}`,
      'mosaic.user': collector,
      'mosaic.season': seasonLabel,
      'mosaic.progress': isMissing ? `Faltam ${variants.length}` : `${owned}/${variants.length} · ${variants.length ? Math.round((owned / variants.length) * 100) : 0}%`,
    },
    images: {},
    bands: groupByCategory(variants).map((items) => ({
      name: items[0].categoryName,
      cardColor: items[0].cardColor, panelColor: items[0].panelColor, borderColor: items[0].borderColor, progressColor: items[0].progressColor,
      items: items.map(({ imageUrl, isOwned, isDominated }) => ({ imageUrl, isOwned, isDominated })),
    })),
  };
}

async function publishedBackground(botId: string): Promise<string | null> {
  const result = await pool.query(
    `SELECT v.canvas_json AS canvas FROM bot_engine.tb_render_template t
     JOIN bot_engine.tb_render_template_version v ON v.id_version = t.fk_id_published_version
     WHERE t.fk_id_bot = $1 AND t.code = 'elemental_mosaic'`, [botId]);
  const objects = result.rows[0]?.canvas?.objects;
  if (!Array.isArray(objects)) return null;
  const background = objects.find((node: { customType?: string; src?: string }) =>
    node?.customType === 'background_layer' && typeof node.src === 'string' && node.src.startsWith('asset://'));
  return background?.src ?? null;
}
