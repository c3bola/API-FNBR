/** Aparência dos mosaicos, ajustada pelo /configmosaico e guardada em tb_bot.config_data.mosaic. */
export interface MosaicTheme {
  backgroundDarken: number; gradientIntensity: number; missingDarken: number; missingOpacity: number; finalScale: number; spriteScale: number;
  margin: number; itemGap: number; categoryGap: number; rowGap: number; paddingLeft: number; paddingRight: number; maxColumns: number;
}

interface ThemeProperty { value: number; step: number; min: number; max: number; label: string; description: string }

export const MOSAIC_PROPERTIES: Record<keyof MosaicTheme, ThemeProperty> = {
  backgroundDarken: { value: 5, step: 1, min: 0, max: 100, label: 'Fundo', description: 'Escurecimento da imagem de fundo.' },
  gradientIntensity: { value: 90, step: 5, min: 0, max: 100, label: 'Gradiente', description: 'Intensidade da cor no painel de cada categoria.' },
  missingDarken: { value: 20, step: 5, min: 0, max: 100, label: 'Escurece faltantes', description: 'O quanto escurecem os elementais que faltam.' },
  missingOpacity: { value: 0.4, step: 0.1, min: 0.1, max: 1, label: 'Opacidade faltantes', description: 'Transparência dos elementais que faltam.' },
  finalScale: { value: 1, step: 0.05, min: 0.1, max: 2, label: 'Escala', description: 'Tamanho total da imagem.' },
  spriteScale: { value: 0.85, step: 0.05, min: 0.1, max: 2, label: 'Elemental', description: 'Tamanho do elemental dentro da carta.' },
  margin: { value: 50, step: 5, min: 0, max: 500, label: 'Margem', description: 'Espaço em volta da imagem.' },
  itemGap: { value: 15, step: 2, min: 0, max: 100, label: 'Entre cartas', description: 'Distância horizontal entre as cartas.' },
  categoryGap: { value: 35, step: 5, min: 0, max: 500, label: 'Entre categorias', description: 'Distância vertical entre as categorias.' },
  rowGap: { value: 15, step: 5, min: 0, max: 200, label: 'Entre fileiras', description: 'Distância entre as fileiras da mesma categoria.' },
  paddingLeft: { value: 15, step: 5, min: 0, max: 200, label: 'Recuo esquerdo', description: 'Espaço antes da primeira carta.' },
  paddingRight: { value: 20, step: 5, min: 0, max: 200, label: 'Recuo direito', description: 'Espaço depois da última carta.' },
  maxColumns: { value: 12, step: 1, min: 1, max: 24, label: 'Colunas', description: 'Máximo de cartas por fileira.' },
};

/** Borda em volta do conteúdo quando o fundo do modelo o acompanha (`fitBackground`). Só existe no modelo. */
export const MOSAIC_BORDER = { min: 0, max: 500, label: 'Borda' };

export const MOSAIC_KEYS = Object.keys(MOSAIC_PROPERTIES) as (keyof MosaicTheme)[];

/** Completa o que falta e prende cada valor aos seus limites. */
export function mosaicTheme(stored: unknown): MosaicTheme {
  const values = (typeof stored === 'object' && stored !== null ? stored : {}) as Record<string, unknown>;
  return Object.fromEntries(MOSAIC_KEYS.map((key) => {
    const { value, min, max } = MOSAIC_PROPERTIES[key];
    const current = values[key];
    const number = typeof current === 'number' && Number.isFinite(current) ? current : value;
    return [key, Math.round(Math.min(max, Math.max(min, number)) * 100) / 100];
  })) as unknown as MosaicTheme;
}
