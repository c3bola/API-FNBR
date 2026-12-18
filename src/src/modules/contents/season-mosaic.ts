/**
 * Formato visual do mosaico da coleção para uma temporada do Elementário.
 * Salvo em `gamification.tb_elemental_season.mosaic_config`.
 */
export interface SeasonMosaicConfig {
  layout: 'grid' | 'categories';
  columns: number | null;
  tileSize: number;
  gap: number;
  backgroundColor: string;
  backgroundEndColor: string;
  backgroundImageUrl: string | null;
  showNames: boolean;
  showCategorySubtitle: boolean;
  showProgressBar: boolean;
  missingOpacity: number;
  missingGrayscale: boolean;
  spriteScale: number;
}

export const DEFAULT_SEASON_MOSAIC: SeasonMosaicConfig = {
  layout: 'grid',
  columns: null,
  tileSize: 132,
  gap: 12,
  backgroundColor: '#2a1369',
  backgroundEndColor: '#110d36',
  backgroundImageUrl: null,
  showNames: true,
  showCategorySubtitle: true,
  showProgressBar: true,
  missingOpacity: 35,
  missingGrayscale: true,
  spriteScale: 1,
};

const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;

function clampNumber(value: unknown, min: number, max: number, fallback: number, decimals = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const clamped = Math.min(max, Math.max(min, value));
  if (decimals <= 0) return Math.round(clamped);
  const factor = 10 ** decimals;
  return Math.round(clamped * factor) / factor;
}

function hexOr(value: unknown, fallback: string): string {
  return typeof value === 'string' && HEX_COLOR.test(value.trim()) ? value.trim() : fallback;
}

function boolOr(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

export function normalizeSeasonMosaic(raw: unknown): SeasonMosaicConfig {
  const input = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const layout = input.layout === 'categories' ? 'categories' : 'grid';
  const columns = typeof input.columns === 'number' && Number.isFinite(input.columns)
    ? Math.round(Math.min(16, Math.max(3, input.columns)))
    : null;
  const backgroundImageUrl = typeof input.backgroundImageUrl === 'string' && input.backgroundImageUrl.trim()
    ? input.backgroundImageUrl.trim()
    : null;

  return {
    layout,
    columns,
    tileSize: clampNumber(input.tileSize, 80, 220, DEFAULT_SEASON_MOSAIC.tileSize),
    gap: clampNumber(input.gap, 4, 32, DEFAULT_SEASON_MOSAIC.gap),
    backgroundColor: hexOr(input.backgroundColor, DEFAULT_SEASON_MOSAIC.backgroundColor),
    backgroundEndColor: hexOr(input.backgroundEndColor, DEFAULT_SEASON_MOSAIC.backgroundEndColor),
    backgroundImageUrl,
    showNames: boolOr(input.showNames, DEFAULT_SEASON_MOSAIC.showNames),
    showCategorySubtitle: boolOr(input.showCategorySubtitle, DEFAULT_SEASON_MOSAIC.showCategorySubtitle),
    showProgressBar: boolOr(input.showProgressBar, DEFAULT_SEASON_MOSAIC.showProgressBar),
    missingOpacity: clampNumber(input.missingOpacity, 10, 100, DEFAULT_SEASON_MOSAIC.missingOpacity),
    missingGrayscale: boolOr(input.missingGrayscale, DEFAULT_SEASON_MOSAIC.missingGrayscale),
    spriteScale: clampNumber(input.spriteScale, 0.5, 1.5, DEFAULT_SEASON_MOSAIC.spriteScale, 2),
  };
}
