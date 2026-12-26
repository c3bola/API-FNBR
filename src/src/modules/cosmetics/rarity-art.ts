/** Raridades e séries com fundo, moldura e detalhes próprios. O nome é o dos arquivos em `public/rarities`. */
export const RARITY_KEYS = [
  'Common', 'Uncommon', 'Rare', 'Epic', 'Legendary', 'CreatorCollabSeries', 'MarvelSeries', 'DCUSeries', 'PlatformSeries', 'ColumbusSeries',
  'FrozenSeries', 'LavaSeries', 'ShadowSeries', 'SlurpSeries', 'CUBESeries',
] as const;
export type RarityKey = typeof RARITY_KEYS[number];

export const RARITY_LABELS: Record<RarityKey, string> = {
  Common: 'Comum', Uncommon: 'Incomum', Rare: 'Raro', Epic: 'Épico', Legendary: 'Lendário', CreatorCollabSeries: 'Série Ícones',
  MarvelSeries: 'Série Marvel', DCUSeries: 'Série DC', PlatformSeries: 'Série Lendas dos Jogos', ColumbusSeries: 'Série Star Wars',
  FrozenSeries: 'Série Congelada', LavaSeries: 'Série Lava', ShadowSeries: 'Série Sombria', SlurpSeries: 'Série Slurp', CUBESeries: 'Série Obscura',
};

/** Séries sem arte própria que têm uma equivalente. As demais usam a raridade do item. */
const ALIASES: Record<string, RarityKey> = {
  goldenseries: 'Legendary', series_dc: 'DCUSeries', series_gaminglegends: 'PlatformSeries', mythic: 'Legendary',
  icon: 'CreatorCollabSeries', marvel: 'MarvelSeries', dc: 'DCUSeries', gaminglegends: 'PlatformSeries', starwars: 'ColumbusSeries',
  frozen: 'FrozenSeries', lava: 'LavaSeries', shadow: 'ShadowSeries', slurp: 'SlurpSeries', dark: 'CUBESeries',
};
const BY_CODE = new Map<string, RarityKey>([...RARITY_KEYS.map((key) => [key.toLowerCase(), key] as const), ...Object.entries(ALIASES)]);

export function rarityKey(series: string | null | undefined, rarity: string | null | undefined, fallback: RarityKey = 'Common'): RarityKey {
  return BY_CODE.get(series?.toLowerCase() ?? '') ?? BY_CODE.get(rarity?.toLowerCase() ?? '') ?? fallback;
}

/** Todos os códigos do catálogo que têm arte própria, em minúsculas. */
export const KNOWN_RARITY_CODES = [...BY_CODE.keys()];
/** Os códigos do catálogo que viram esta raridade, para filtrar no banco com a mesma regra de `rarityKey`. */
export const rarityCodes = (key: string): string[] => KNOWN_RARITY_CODES.filter((code) => BY_CODE.get(code) === key);

export const isRarityKey = (value: unknown): value is RarityKey => RARITY_KEYS.includes(value as RarityKey);

/** Servidas pela própria API: o image-worker e o painel usam o mesmo endereço. */
export const rarityArt = (key: RarityKey) => ({
  background: `/uploads/rarities/background/${key}.jpg`, frame: `/uploads/rarities/frame/${key}.webp`, gradient: `/uploads/rarities/gradient/${key}.webp`,
});
