import { Values } from '../resources/command-response';
import { pool } from '../../infra/database/postgres.config';
import { Queryable } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { KNOWN_RARITY_CODES, rarityArt, rarityCodes, rarityKey, RarityKey } from '../cosmetics/rarity-art';
import { html, Notice } from '../fortme/fortme.session';
import { canReceive, inAudience, isReleasedTo, Receiver } from './fortcards.audiences';
import { CREW, Source, sourceIcon, SOURCES } from './fortcards.config';
import { Filter } from './fortcards.filter';

export const CARD_TEMPLATE = 'fortcards_card';
export const TRADE_TEMPLATE = 'fortcards_trade';
/** Artes fixas da oferta e o logo, em `public/fortcards/`. */
export const TRADE_ART = { background: '/uploads/fortcards/troca-fundo.webp', jonesy: '/uploads/fortcards/troca-jonesy.webp', title: '/uploads/fortcards/troca-titulo.webp' };
export const FORTCARDS_LOGO = '/uploads/fortcards/fc-logo-branco.webp';

export interface Card {
  id: number; name: string; description: string | null; rarity: string | null; series: string | null; chapter: number | null; season: string | null;
  source: Source; status: string; price: number | null; imageUrl: string | null;
  /** Modelo do Fabric só deste card, no lugar do escolhido para o comando. */
  templateCode: string | null;
  /** Quem pode receber, quando não são todos: só o Clubinho ou um grupo montado no painel (`fortcards.audiences.ts`). */
  exclusiveTo: 'club' | 'group' | null;
  /** Card desenhado com o modelo escolhido para o site (`fortcards.site-images.ts`). */
  siteImageUrl: string | null;
}

export const CARD_FROM = `
  FROM gamification.tb_fortcards_card k JOIN cosmetics.tb_cosmetic c ON c.id_cosmetic = k.fk_id_cosmetic
  LEFT JOIN cosmetics.tb_cosmetic_rarity r ON r.id_rarity = c.fk_id_rarity LEFT JOIN cosmetics.tb_cosmetic_series s ON s.id_series = c.fk_id_series`;
export const CARD_COLUMNS = `
  k.id_card AS id, c.name, c.description, r.code AS rarity, s.code AS series, c.intro_chapter AS chapter, c.intro_season AS season,
  k.source, k.status, k.price, COALESCE(k.image_url, c.featured_url, c.icon_url) AS "imageUrl", k.template_code AS "templateCode",
  k.site_image_url AS "siteImageUrl",
  (SELECT CASE WHEN COUNT(*) = 0 THEN CASE WHEN k.source = '${CREW}' THEN 'club' END WHEN BOOL_OR(g.code IS NOT DISTINCT FROM 'all') THEN NULL
               WHEN BOOL_OR(g.code IS NULL) THEN 'group' ELSE 'club' END
   FROM gamification.tb_fortcards_card_audience x JOIN gamification.tb_fortcards_audience g ON g.id_audience = x.fk_id_audience WHERE x.fk_id_card = k.id_card) AS "exclusiveTo"`;

export interface CardFilter {
  search?: string; rarity?: string; source?: string; status?: string; season?: string; groupId?: number; audienceId?: number; needsReview?: boolean;
  /** Zero: os que o catálogo não diz quando saíram. */
  chapter?: number;
}

/** Os mesmos filtros no painel, no site e nas ações em lote. */
export function cardFilter({ search, rarity, source, status, chapter, season, groupId, audienceId, needsReview }: CardFilter): Filter {
  const filter = new Filter()
    .add(search?.trim(), (value) => `(POSITION(LOWER(${value}) IN LOWER(c.name)) > 0 OR k.id_card::text = LTRIM(${value}, '#') OR LOWER(c.game_id) = LOWER(${value}))`)
    .add(source, (value) => `k.source = ${value}`).add(status, (value) => `k.status = ${value}`)
    .add(chapter, (value) => `COALESCE(c.intro_chapter, 0) = ${value}`).add(season, (value) => `c.intro_season = ${value}`)
    .add(needsReview, (value) => `k.needs_review = ${value}`)
    .add(audienceId, inAudience)
    .add(groupId, (value) => `EXISTS (SELECT 1 FROM gamification.tb_fortcards_group_card m WHERE m.fk_id_card = k.id_card AND m.fk_id_group = ${value} AND m.is_member)`);
  if (!rarity) return filter;
  // A série vale mais que a raridade, como em `rarityKey`.
  return filter.add(rarityCodes(rarity), (codes) => `(LOWER(s.code) = ANY(${codes}::text[]) OR (LOWER(r.code) = ANY(${codes}::text[])
    AND NOT COALESCE(LOWER(s.code) = ANY('{${KNOWN_RARITY_CODES.join(',')}}'::text[]), FALSE)))`);
}

/** Os cards de uma ação em lote: os marcados um a um ou todos os de um filtro. */
export interface CardScope { cardIds?: number[]; filter?: CardFilter }

/** Consulta que devolve `id_card`, com os parâmetros dela. */
export function cardScope({ cardIds, filter }: CardScope): { ids: string; values: unknown[] } {
  if (Boolean(cardIds) === Boolean(filter)) throw new HttpError(400, 'Escolha os cards ou um filtro.');
  if (cardIds) return { ids: 'SELECT id_card FROM gamification.tb_fortcards_card WHERE id_card = ANY($1::int[])', values: [cardIds] };
  const chosen = cardFilter(filter!);
  return { ids: `SELECT k.id_card ${CARD_FROM} ${chosen.where}`, values: chosen.values };
}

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

/** Uma skin qualquer entre as liberadas daquela origem para a pessoa. As do Clube só entram no cupom quando alguém as liberou para ela no painel. */
export async function drawCard(source: Source, { userId, isClub, plans }: Receiver, db: Queryable): Promise<Card> {
  const result = await db.query<Card>(
    `SELECT ${CARD_COLUMNS} ${CARD_FROM}
     WHERE k.status = 'available' AND ((k.source = $1 AND ${canReceive('$2::uuid', '$3::boolean', '$4::int[]')})${source === 'itemshop' ? ` OR (k.source = '${CREW}' AND ${isReleasedTo('$2::uuid')})` : ''})
     ORDER BY RANDOM() LIMIT 1`, [source, userId, isClub, plans]);
  if (!result.rows[0]) throw new Notice('😕 Ainda não há cards liberados neste pacotinho. Nada foi gasto; tente mais tarde!');
  return result.rows[0];
}

/** Uma skin do Clube liberada para o plano de quem assina; as repetidas só saem para quem já tem todas. */
export async function drawCrewCard({ userId, plans }: Receiver, db: Queryable): Promise<Card> {
  const result = await db.query<Card>(
    `SELECT ${CARD_COLUMNS} ${CARD_FROM} LEFT JOIN gamification.tb_fortcards_album a ON a.fk_id_card = k.id_card AND a.fk_id_user = $2
     WHERE k.status = 'available' AND k.source = $1 AND ${canReceive('$2::uuid', 'TRUE', '$3::int[]')} ORDER BY a.fk_id_card IS NOT NULL, RANDOM() LIMIT 1`, [CREW, userId, plans]);
  if (!result.rows[0]) throw new Notice('😕 Ainda não há skins do Clube liberadas para o seu plano. Tente mais tarde!');
  return result.rows[0];
}

/** Escrito no selo do card, que é pequeno. */
const SEALS: Record<RarityKey, string> = {
  Common: 'COMUM', Uncommon: 'INCOMUM', Rare: 'RARO', Epic: 'ÉPICO', Legendary: 'LENDÁRIO', CreatorCollabSeries: 'ÍCONES', MarvelSeries: 'MARVEL', DCUSeries: 'DC',
  PlatformSeries: 'LENDAS', ColumbusSeries: 'STAR WARS', FrozenSeries: 'GELO', LavaSeries: 'LAVA', ShadowSeries: 'SOMBRA', SlurpSeries: 'GLUP', CUBESeries: 'OBSCURA',
};
export const cardSeal = (card: Pick<Card, 'rarity' | 'series' | 'source'>): string => card.source === CREW ? 'CLUBE' : SEALS[cardRarity(card)];

/** Temporada com nome (Remix, OG) não leva o "T". */
const seasonText = ({ chapter, season }: Card): string => chapter && season ? `C${chapter}\n${/^(\d+|X)$/.test(season) ? 'T' : ''}${season}` : '';

/** O desenho não leva nada da pessoa: a mesma imagem serve para todos que ganharem o card. */
export function cardPayload(card: Card, signature: string) {
  const key = cardRarity(card);
  const { background, frame, gradient } = rarityArt(key);
  return {
    fields: {
      'card.name': card.name, 'card.description': card.description ?? '', 'card.season': seasonText(card), 'card.number': `#${card.id}`, 'card.source': SOURCES[card.source],
      'card.seal': cardSeal(card), 'card.release': card.chapter && card.season ? `Capítulo ${card.chapter}, Temp. ${card.season}` : '',
      // Só as skins da loja têm preço no jogo; sem ele, a moeda sai do desenho.
      'card.price': card.source === 'itemshop' && card.price ? card.price.toLocaleString('pt-BR') : '',
      'card.signature': signature,
    },
    images: { 'card.image': card.imageUrl, 'card.background': background, 'card.frame': frame, 'card.gradient': gradient, 'card.type': sourceIcon(card.source), 'card.logo': FORTCARDS_LOGO },
    variant: key,
  };
}

/** Os dois cards da oferta, lado a lado. */
export function tradePayload(give: Card, take: Card) {
  const side = (name: 'give' | 'take', card: Card) => {
    const { background, frame, gradient } = rarityArt(cardRarity(card));
    return {
      fields: { [`trade.${name}.name`]: card.name, [`trade.${name}.season`]: seasonText(card) },
      images: { [`trade.${name}.image`]: card.imageUrl, [`trade.${name}.background`]: background, [`trade.${name}.frame`]: frame, [`trade.${name}.gradient`]: gradient,
        [`trade.${name}.type`]: sourceIcon(card.source) },
    };
  };
  const [left, right] = [side('give', give), side('take', take)];
  return {
    fields: { ...left.fields, ...right.fields },
    images: { ...left.images, ...right.images, 'trade.background': TRADE_ART.background, 'trade.jonesy': TRADE_ART.jonesy, 'trade.title': TRADE_ART.title, 'trade.logo': FORTCARDS_LOGO },
  };
}

/** Ficha do card para o texto que acompanha a imagem. */
export function cardValues(card: Card, amount: number): Values {
  return {
    card: cardLine(card), card_id: card.id, card_name: html(card.name), description: card.description ? `<i>${html(card.description)}</i>` : '',
    season: card.chapter && card.season ? `🗓 Capítulo ${card.chapter}: Temporada ${html(card.season)}` : '',
    origin: card.source === 'itemshop' && card.price ? `💰 Custo: ${card.price.toLocaleString('pt-BR')} V-Bucks no jogo` : `${card.source === 'battlepass' ? '⭐️' : '🎁'} ${SOURCES[card.source]}`,
    total: amount,
  };
}
