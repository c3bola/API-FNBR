import { pool } from '../../infra/database/postgres.config';
import { Queryable } from '../../infra/database/transaction';
import { rarityArt, rarityKey, RarityKey } from '../cosmetics/rarity-art';
import { html, Notice } from '../fortme/fortme.session';
import { Source, sourceIcon, SOURCES } from './fortcards.config';

export const CARD_TEMPLATE = 'fortcards_card';
export const TRADE_TEMPLATE = 'fortcards_trade';
export const TRADE_BACKGROUND = '/uploads/fortcards/trade-background.webp';
export const TRADE_JONESY = '/uploads/fortcards/trade-jonesy.webp';

export interface Card {
  id: number; name: string; description: string | null; rarity: string | null; series: string | null; chapter: number | null; season: string | null;
  source: Source; status: string; price: number | null; imageUrl: string | null;
}

export const CARD_FROM = `
  FROM gamification.tb_fortcards_card k JOIN cosmetics.tb_cosmetic c ON c.id_cosmetic = k.fk_id_cosmetic
  LEFT JOIN cosmetics.tb_cosmetic_rarity r ON r.id_rarity = c.fk_id_rarity LEFT JOIN cosmetics.tb_cosmetic_series s ON s.id_series = c.fk_id_series`;
export const CARD_COLUMNS = `
  k.id_card AS id, c.name, c.description, r.code AS rarity, s.code AS series, c.intro_chapter AS chapter, c.intro_season AS season,
  k.source, k.status, k.price, COALESCE(k.image_url, c.featured_url, c.icon_url) AS "imageUrl"`;

const ICONS: Record<RarityKey, string> = {
  Common: '⚪️', Uncommon: '🟢', Rare: '🔵', Epic: '🟣', Legendary: '🟠', CreatorCollabSeries: '✨', MarvelSeries: '♦️', DCUSeries: '🔷', PlatformSeries: '👾',
  ColumbusSeries: '🚀', FrozenSeries: '❄️', LavaSeries: '🔥', ShadowSeries: '⚫️', SlurpSeries: '💧', CUBESeries: '🔮',
};

export const cardRarity = (card: Pick<Card, 'rarity' | 'series'>): RarityKey => rarityKey(card.series, card.rarity);
export const cardIcon = (card: Pick<Card, 'rarity' | 'series'>): string => ICONS[cardRarity(card)];
/** `🟣 123 | Nome`, como nas listas do bot. */
export const cardLine = (card: Pick<Card, 'id' | 'name' | 'rarity' | 'series'>): string => `${cardIcon(card)} <code>${card.id}</code> | <b>${html(card.name)}</b>`;

export async function findCards(ids: number[], db: Queryable = pool): Promise<Map<number, Card>> {
  const result = await db.query<Card>(`SELECT ${CARD_COLUMNS} ${CARD_FROM} WHERE k.id_card = ANY($1::int[])`, [ids]);
  return new Map(result.rows.map((card) => [card.id, card]));
}

/** Uma skin qualquer entre as liberadas daquela origem. */
export async function drawCard(source: Source, db: Queryable): Promise<Card> {
  const result = await db.query<Card>(`SELECT ${CARD_COLUMNS} ${CARD_FROM} WHERE k.status = 'available' AND k.source = $1 ORDER BY RANDOM() LIMIT 1`, [source]);
  if (!result.rows[0]) throw new Notice('😕 Ainda não há cards liberados neste pacotinho. Nada foi gasto; tente mais tarde!');
  return result.rows[0];
}

const seasonText = ({ chapter, season }: Card): string => chapter && season ? `C${chapter}\nT${season}` : '';

/** O desenho não leva nada da pessoa: a mesma imagem serve para todos que ganharem o card. */
export function cardPayload(card: Card) {
  const key = cardRarity(card);
  const { background, frame, gradient } = rarityArt(key);
  return {
    fields: {
      'card.name': card.name, 'card.description': card.description ?? '', 'card.season': seasonText(card), 'card.number': `#${card.id}`, 'card.source': SOURCES[card.source],
    },
    images: { 'card.image': card.imageUrl, 'card.background': background, 'card.frame': frame, 'card.gradient': gradient, 'card.type': sourceIcon(card.source) },
    variant: key,
  };
}

/** Os dois cards da oferta, lado a lado. */
export function tradePayload(give: Card, take: Card) {
  const side = (name: 'give' | 'take', card: Card) => {
    const { background, frame, gradient } = rarityArt(cardRarity(card));
    return {
      fields: { [`trade.${name}.name`]: card.name },
      images: { [`trade.${name}.image`]: card.imageUrl, [`trade.${name}.background`]: background, [`trade.${name}.frame`]: frame, [`trade.${name}.gradient`]: gradient },
    };
  };
  const [left, right] = [side('give', give), side('take', take)];
  return {
    fields: { ...left.fields, ...right.fields },
    images: { ...left.images, ...right.images, 'trade.background': TRADE_BACKGROUND, 'trade.jonesy': TRADE_JONESY },
  };
}

/** Ficha do card, no texto que acompanha a imagem. */
export function cardCaption(card: Card, title: string, amount: number): string {
  const origin = card.source === 'itemshop' && card.price ? `💰 Custo: ${card.price.toLocaleString('pt-BR')} V-Bucks no jogo`
    : `${card.source === 'battlepass' ? '⭐️' : '🎁'} ${SOURCES[card.source]}`;
  return [
    title, '', cardLine(card), card.description ? `<i>${html(card.description)}</i>` : '', '',
    card.chapter && card.season ? `🗓 Capítulo ${card.chapter}: Temporada ${html(card.season)}` : '', origin, '', `<b>Total:</b> ${amount}`,
  ].filter((line, index, lines) => line || lines[index - 1]).join('\n');
}
