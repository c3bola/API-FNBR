import { ItemShopItem, itemTypeLabel } from './itemshop.client';

/** A itemshop.gg manda tudo em inglês. O que não estiver aqui aparece como veio. */
const TYPES: Record<string, string> = {
  'animated decal': 'Adesivo animado', decal: 'Adesivo', 'goal explosion': 'Explosão de gol', wheels: 'Rodas', topper: 'Topo', antenna: 'Antena', body: 'Carroceria',
  trail: 'Rastro', boost: 'Impulso', 'rocket boost': 'Impulso', 'paint finish': 'Acabamento', 'engine audio': 'Som do motor', 'avatar border': 'Borda de avatar',
  'player banner': 'Banner', 'player title': 'Título', 'player anthem': 'Hino', crate: 'Caixa', bundle: 'Pacote',
};
const RARITIES: Record<string, string> = {
  common: 'Comum', uncommon: 'Incomum', rare: 'Raro', 'very rare': 'Muito raro', import: 'Importado', exotic: 'Exótico', 'black market': 'Mercado Negro',
  premium: 'Premium', limited: 'Limitado', legacy: 'Legado',
};
const PAINTS: Record<string, string> = {
  black: 'Preto', 'titanium white': 'Branco-titânio', grey: 'Cinza', crimson: 'Carmesim', pink: 'Rosa', cobalt: 'Cobalto', 'sky blue': 'Azul-celeste',
  'burnt sienna': 'Terra de Siena', saffron: 'Açafrão', lime: 'Verde-limão', 'forest green': 'Verde-floresta', orange: 'Laranja', purple: 'Roxo', gold: 'Dourado',
};
const SECTIONS: Record<string, string> = {
  'featured shop': 'Destaques', featured: 'Destaques', 'daily shop': 'Itens do dia', daily: 'Itens do dia', shop: 'Loja', bundles: 'Pacotes', 'item shop': 'Loja', 'esports shop': 'Loja Esports',
};
const PREFIX = new RegExp(`^(${Object.keys(RARITIES).sort((a, b) => b.length - a.length).join('|')})\\s+`, 'i');
const translate = (texts: Record<string, string>, value: string) => texts[value.trim().toLowerCase()] ?? value;

export const rarityLabel = (name: string): string => translate(RARITIES, name);
export const paintLabel = (name: string): string => translate(PAINTS, name);
export const sectionLabel = (title: string): string => translate(SECTIONS, title);

/** "Limited Animated Decal" vira "Adesivo animado": a raridade já aparece separada. */
export function typeLabel(item: ItemShopItem): string | null {
  const type = itemTypeLabel(item);
  if (!type) return null;
  const total = /^(\d+) items?$/i.exec(type)?.[1];
  if (total) return total === '1' ? 'Pacote com 1 item' : `Pacote com ${total} itens`;
  return translate(TYPES, type.replace(PREFIX, ''));
}

/** Nomes dos arquivos em `public/lojarl/cores/`: o brilho do card e a bolinha da pintura. */
const COLORS = new Set([...Object.keys(PAINTS), ...Object.keys(RARITIES).filter((name) => name !== 'premium' && name !== 'legacy')]);
export const colorArt = (name: string | null | undefined, suffix = ''): string | null => {
  const key = name?.trim().toLowerCase() ?? '';
  return COLORS.has(key) ? `/uploads/lojarl/cores/${key.replaceAll(' ', '-')}${suffix}.webp` : null;
};

/** O que a busca e os alertas comparam: "rodas" e "wheels" encontram o mesmo item. */
export const searchText = (item: ItemShopItem, section?: string): string => [
  item.name, item.type, typeLabel(item), item.rarity?.name, item.rarity && rarityLabel(item.rarity.name), item.paint?.name, item.paint && paintLabel(item.paint.name),
  section, section && sectionLabel(section),
].filter(Boolean).join(' ');
