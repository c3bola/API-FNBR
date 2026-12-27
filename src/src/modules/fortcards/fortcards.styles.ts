import { PoolClient } from 'pg';

/** Um grupo de estilos da skin, como a Fortnite-API o descreve. */
export interface Variant { channel?: string; type?: string | null; options?: { tag?: string; name?: string | null; image?: string | null }[] }
export interface Style { stage: number; code: string; name: string; imageUrl: string }

/** Mais do que isto nunca seria alcançado: cada estágio custa um múltiplo do anterior. */
const MAX_STAGE = 10;
/** Grupos que mudam a skin inteira. Os outros são peças: colete, óculos, tatuagem. */
const STYLE_TYPES = ['estilo', 'estilos', 'style', 'cor', 'color', 'roupa', 'traje'];
const CHANNELS = ['Progressive', 'Material', 'Parts', 'ClothingColor'];
/** Liga e desliga de uma peça não é um estilo. */
const SWITCH = /^(com|sem|ligad[oa]|desligad[oa]|on|off|nenhum[a]?|sim|não)$/i;

const clean = (value?: string | null) => value?.trim() ?? '';

/**
 * Os estágios da evolução de uma skin, a partir do segundo: o primeiro é o próprio card. Só um grupo de estilos vira evolução, o que
 * muda a skin inteira; uma skin que só tem peças de ligar e desligar não evolui.
 */
export function evolutionStyles(variants: Variant[] | null | undefined): Style[] {
  const groups = (variants ?? []).map(({ channel = '', type, options = [] }) => ({
    channel, isStyle: STYLE_TYPES.includes(clean(type).toLowerCase()), options: options.filter((option) => clean(option.image) && clean(option.tag)),
  })).filter(({ channel, isStyle, options }) => options.length > 1 && !options.some((option) => SWITCH.test(clean(option.name))) && (isStyle || channel === 'Progressive'));
  const order = (channel: string) => { const index = CHANNELS.indexOf(channel); return index < 0 ? CHANNELS.length : index; };
  const [chosen] = groups.sort((a, b) => Number(b.isStyle) - Number(a.isStyle) || order(a.channel) - order(b.channel));
  if (!chosen) return [];
  return chosen.options.slice(1, MAX_STAGE).map((option, index) => ({
    stage: index + 2, code: `${chosen.channel}:${option.tag}`.slice(0, 80), name: (clean(option.name) || `Estilo ${index + 2}`).slice(0, 150), imageUrl: clean(option.image) }));
}

/** Grava os estilos do catálogo. Um estágio que já existe só troca de nome e de arte: alguém pode já tê-lo liberado. */
export async function syncStyles(client: PoolClient): Promise<number> {
  const cards = await client.query<{ id: number; variants: Variant[] }>(
    `SELECT k.id_card AS id, c.attributes->'variants' AS variants FROM gamification.tb_fortcards_card k JOIN cosmetics.tb_cosmetic c ON c.id_cosmetic = k.fk_id_cosmetic
     WHERE JSONB_TYPEOF(c.attributes->'variants') = 'array'`);
  const styles = cards.rows.flatMap(({ id, variants }) => evolutionStyles(variants).map((style) => ({ id, ...style })));
  const saved = await client.query(
    `INSERT INTO gamification.tb_fortcards_style AS s (fk_id_card, stage, code, name, image_url)
     SELECT id, stage, code, name, "imageUrl" FROM JSONB_TO_RECORDSET($1::jsonb) AS x(id int, stage int, code text, name text, "imageUrl" text)
     ON CONFLICT (fk_id_card, stage) DO UPDATE SET code = EXCLUDED.code, name = EXCLUDED.name, image_url = EXCLUDED.image_url
     WHERE (s.code, s.name, s.image_url) IS DISTINCT FROM (EXCLUDED.code, EXCLUDED.name, EXCLUDED.image_url)`, [JSON.stringify(styles)]);
  return saved.rowCount ?? 0;
}
