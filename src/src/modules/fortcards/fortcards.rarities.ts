import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../../shared/http';
import { isRarityKey, rarityArt, RARITY_KEYS, RARITY_LABELS, RarityKey } from '../cosmetics/rarity-art';
import { CARD_COLORS } from '../render/fortcards-medal.template';
import { RARITY_DETAILS } from '../render/skin-combo.template';

/** Como uma raridade aparece no bot e no site. */
export interface RarityStyle {
  name: string; seal: string; icon: string; glow: string; base: string; deep: string; line: string; backgroundUrl: string; frameUrl: string; gradientUrl: string;
}
export const COLOR_FIELDS = ['glow', 'base', 'deep', 'line'] as const;

/** `seal` vai no selo do card, que é pequeno. */
const TEXTS: Record<RarityKey, [seal: string, icon: string, name?: string]> = {
  Common: ['COMUM', '⚪️'], Uncommon: ['INCOMUM', '🟢'], Rare: ['RARO', '🔵'], Epic: ['ÉPICO', '🟣'], Legendary: ['LENDÁRIO', '🟠'], CreatorCollabSeries: ['ÍCONES', '✨'],
  MarvelSeries: ['MARVEL', '♦️'], DCUSeries: ['DC', '🔷'], PlatformSeries: ['LENDAS', '👾', 'Lendas dos Jogos'], ColumbusSeries: ['STAR WARS', '🚀', 'Star Wars'],
  FrozenSeries: ['GELO', '❄️'], LavaSeries: ['LAVA', '🔥'], ShadowSeries: ['SOMBRA', '⚫️'], SlurpSeries: ['GLUP', '💧'], CUBESeries: ['OBSCURA', '🔮'],
};

/** Os valores originais. O banco guarda só o que o painel mudou. */
export const RARITY_DEFAULTS = Object.fromEntries(RARITY_KEYS.map((key) => {
  const { background, frame, gradient } = rarityArt(key);
  const [seal, icon, name = RARITY_LABELS[key]] = TEXTS[key];
  return [key, { name, seal, icon, ...CARD_COLORS[key], backgroundUrl: background, frameUrl: frame, gradientUrl: gradient }];
})) as Record<RarityKey, RarityStyle>;

/** Lida ao iniciar a API e a cada mudança: todo card desenhado ou listado passa por aqui. */
let styles: Record<RarityKey, RarityStyle> = RARITY_DEFAULTS;

export const rarityStyle = (key: RarityKey): RarityStyle => styles[key];
export const isCustomized = (key: RarityKey): boolean => (Object.keys(RARITY_DEFAULTS[key]) as (keyof RarityStyle)[]).some((field) => styles[key][field] !== RARITY_DEFAULTS[key][field]);

export async function loadRarities(): Promise<void> {
  const { rows } = await pool.query<{ key: string } & { [field in keyof RarityStyle]: string | null }>(
    `SELECT rarity_key AS key, name, seal, icon, glow, base, deep, line, background_url AS "backgroundUrl", frame_url AS "frameUrl", gradient_url AS "gradientUrl"
     FROM gamification.tb_fortcards_rarity`);
  const changes = new Map(rows.map(({ key, ...changed }) => [key, Object.fromEntries(Object.entries(changed).filter(([, value]) => value !== null))]));
  styles = Object.fromEntries(RARITY_KEYS.map((key) => [key, { ...RARITY_DEFAULTS[key], ...changes.get(key) }])) as Record<RarityKey, RarityStyle>;
}

/**
 * Os modelos do Fabric trazem as cores originais escritas nas camadas de cada raridade. O image-worker troca cada uma pela do painel;
 * uma cor mudada à mão no Fabric não está na lista e fica como está. Sem mudança, nada vai no desenho e as imagens prontas continuam valendo.
 */
export function rarityColors(key: RarityKey): Record<string, string> | undefined {
  const [original, current] = [RARITY_DEFAULTS[key], styles[key]];
  const changed = COLOR_FIELDS.filter((field) => original[field] !== current[field]);
  if (!changed.length) return undefined;
  return {
    // Os traços do modelo Órbita têm um tom próprio.
    ...(changed.includes('line') ? { [RARITY_DETAILS[key].color.toLowerCase()]: current.line } : {}),
    ...Object.fromEntries(changed.map((field) => [original[field], current[field]])),
  };
}

/** Nulo é a raridade do catálogo. */
export function checkRarity(rarity: string | null | undefined): RarityKey | null {
  if (!rarity) return null;
  if (!isRarityKey(rarity)) throw new HttpError(400, 'Esta raridade não existe.');
  return rarity;
}
