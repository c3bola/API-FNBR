import { pool } from '../../infra/database/postgres.config';
import { RARITY_KEYS, RarityKey } from '../cosmetics/rarity-art';
import { PublishedTemplate, siteTemplate } from '../render/site-templates';
import { Card, CARD_COLUMNS, CARD_FROM, cardPayload, cardRarity, findCards, RARITY_CODE, SERIES_CODE } from './fortcards.cards';
import { CREW, readSettings } from './fortcards.config';
import { cardStyles } from './fortcards.evolution';

type Part = 'seal' | 'number' | 'name' | 'description' | 'source' | 'season' | 'price' | 'signature';
interface Layer {
  bindField?: string | null; visible?: boolean; opacity?: number; showFor?: string[]; showIf?: string | null; textAlign?: string;
  left?: number; top?: number; width?: number; height?: number; scaleX?: number; scaleY?: number; originX?: string; originY?: string;
}

/** Campos do modelo que a página explica. A origem e a temporada podem estar escritas de duas formas; vale a primeira que o modelo usar. */
const FIELDS: Record<Part, string[]> = {
  seal: ['card.seal'], number: ['card.number'], name: ['card.name'], description: ['card.description'], source: ['card.source', 'card.type'],
  season: ['card.release', 'card.season'], price: ['card.price'], signature: ['card.signature'],
};
/** Em porcentagem: quanto o número fica para fora do texto que explica, e o mínimo até a borda do card. */
const GAP = 4;
const inside = (value: number, margin: number) => Math.round(Math.min(100 - margin, Math.max(margin, value)) * 10) / 10;
const start = (position = 0, size = 0, origin?: string) => position - (origin === 'center' ? size / 2 : origin === 'right' || origin === 'bottom' ? size : 0);

/** Onde cada parte ficou no modelo: a borda em que o texto começa, para o número não cobrir o que explica. */
export function templateParts({ canvas, width, height }: Pick<PublishedTemplate, 'canvas' | 'width' | 'height'>, payload: ReturnType<typeof cardPayload>) {
  const values: Record<string, string | null | undefined> = { ...payload.fields, ...payload.images };
  const layers = (canvas.objects ?? []) as Layer[];
  const isDrawn = (layer: Layer) => layer.visible !== false && layer.opacity !== 0 && (!layer.showFor?.length || layer.showFor.includes(payload.variant)) && (!layer.showIf || Boolean(values[layer.showIf]));
  return (Object.entries(FIELDS) as [Part, string[]][]).flatMap(([part, fields]) => {
    const layer = fields.filter((field) => values[field]).map((field) => layers.find((item) => item.bindField === field && isDrawn(item))).find(Boolean);
    if (!layer) return [];
    const [wide, tall] = [(layer.width ?? 0) * (layer.scaleX ?? 1), (layer.height ?? 0) * (layer.scaleY ?? 1)];
    const left = start(layer.left, wide, layer.originX);
    return [{
      part, x: inside(layer.textAlign === 'right' ? ((left + wide) / width) * 100 + GAP : (left / width) * 100 - GAP, 1),
      y: inside(((start(layer.top, tall, layer.originY) + tall / 2) / height) * 100, 4),
    }];
  }).sort((a, b) => a.y - b.y || a.x - b.x);
}

const LISTED = `k.status = 'available' AND k.template_code IS NULL AND k.source <> '${CREW}' AND COALESCE(k.image_url, c.featured_url, c.icon_url) IS NOT NULL`;

/** O card que ensina a evolução: até quatro estágios, todos com foto e com nome próprio. O mais novo entre os que têm mais estilos. */
async function evolutionSample() {
  const id = (await pool.query<{ id: number }>(
    `SELECT k.id_card AS id ${CARD_FROM} JOIN LATERAL (SELECT COUNT(*) AS styles, BOOL_AND(s.image_url IS NOT NULL) AS drawn FROM gamification.tb_fortcards_style s WHERE s.fk_id_card = k.id_card) own ON own.styles > 0
     WHERE ${LISTED} ORDER BY NOT own.drawn, LEAST(own.styles, 3) DESC, own.styles, k.site_image_url IS NULL, k.id_card DESC LIMIT 1`)).rows[0]?.id;
  if (!id) return undefined;
  const [cards, styles] = await Promise.all([findCards([id]), cardStyles(id)]);
  return styles.length > 1 ? { card: cards.get(id)!, styles: styles.slice(0, 4) } : undefined;
}

/** O card de exemplo, com o maior número de partes preenchidas, e um card de cada raridade. O desenho é o que está no ar agora. */
export async function cardGuide() {
  const [template, { signature }, evolution, samples, groups] = await Promise.all([
    siteTemplate('fortcards_card'), readSettings(), evolutionSample(),
    pool.query<Card>(
      `SELECT ${CARD_COLUMNS} ${CARD_FROM} WHERE ${LISTED}
       ORDER BY k.site_image_url IS NULL, k.source <> 'itemshop', k.price IS NULL, c.intro_season IS NULL, LENGTH(COALESCE(c.description, '')) NOT BETWEEN 12 AND 60, k.id_card DESC LIMIT 1`),
    pool.query<{ rarity: string | null; series: string | null; total: number; id: number }>(
      `SELECT ${RARITY_CODE} AS rarity, ${SERIES_CODE} AS series, COUNT(*)::int AS total,
              (ARRAY_AGG(k.id_card ORDER BY k.site_image_url IS NULL, c.added_at DESC NULLS LAST, k.id_card DESC) FILTER (WHERE ${LISTED}))[1] AS id
       ${CARD_FROM} WHERE k.status = 'available' GROUP BY 1, 2 ORDER BY total DESC`)]);
  const byRarity = new Map<RarityKey, { total: number; id: number | null }>();
  for (const row of groups.rows) {
    const known = byRarity.get(cardRarity(row));
    byRarity.set(cardRarity(row), { total: (known?.total ?? 0) + row.total, id: known?.id ?? row.id });
  }
  const cards = await findCards([...byRarity.values()].flatMap(({ id }) => id ?? []));
  const sample = samples.rows[0];
  return {
    sample, evolution, parts: template && sample?.siteImageUrl ? templateParts(template, cardPayload(sample, signature)) : [],
    rarities: RARITY_KEYS.flatMap((rarity) => {
      const { total, id } = byRarity.get(rarity) ?? { total: 0, id: null };
      const card = id ? cards.get(id) : undefined;
      return card ? [{ rarity, total, card }] : [];
    }),
  };
}
