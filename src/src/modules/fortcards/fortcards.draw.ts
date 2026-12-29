import { pool } from '../../infra/database/postgres.config';
import { Queryable } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { RARITY_KEYS, RarityKey } from '../cosmetics/rarity-art';
import { Notice } from '../fortme/fortme.session';
import { canReceive, isReleasedTo, Receiver } from './fortcards.audiences';
import { Card, CARD_FROM, cardRarity, findCards, RARITY_CODE, SERIES_CODE } from './fortcards.cards';
import { COINS, CREW, FORTCARDS_BOT, Source } from './fortcards.config';

/** `equal`: todo card liberado tem a mesma chance. `rarity`: primeiro sai a raridade, pela chance dela, e depois um card qualquer dela. */
const MODES = ['equal', 'rarity'] as const;
export type DrawMode = (typeof MODES)[number];
export type Chances = Record<RarityKey, number>;
export interface DrawRules { mode: DrawMode; chances: Chances }
type DrawCard = Pick<Card, 'id' | 'rarity' | 'series'>;

export type PackCoin = 'coupon' | 'star';
/** Os pacotinhos do cupom e da estrela; de onde vêm os cards é escolhido na moeda. `source` é o nome antigo do pacotinho, para os sites e painéis já abertos. A skin do Clube não entra: ela vai primeiro para quem ainda não a tem. */
const PACKS: { coin: PackCoin; source: Source }[] = [{ coin: 'coupon', source: 'itemshop' }, { coin: 'star', source: 'battlepass' }];
/** Ponto de partida para quem ligar as chances. Somam 100. */
const SUGGESTED: Partial<Chances> = { Common: 25, Uncommon: 28, Rare: 22, Epic: 12, Legendary: 5 };
const SERIES_CHANCE = 0.8;
export const DEFAULT_DRAW: DrawRules = {
  mode: 'equal', chances: Object.fromEntries(RARITY_KEYS.map((key) => [key, SUGGESTED[key] ?? SERIES_CHANCE])) as Chances };

/** O que estiver faltando ou fora dos limites volta ao padrão: o pacotinho nunca para por um ajuste ruim. */
export function normalizeDraw(value: unknown): DrawRules {
  const input = (typeof value === 'object' && value !== null ? value : {}) as { mode?: unknown; chances?: Record<string, unknown> };
  const chance = (key: RarityKey) => {
    const saved = input.chances?.[key];
    return typeof saved === 'number' && saved >= 0 && saved <= 100 ? saved : DEFAULT_DRAW.chances[key];
  };
  return { mode: MODES.find((mode) => mode === input.mode) ?? DEFAULT_DRAW.mode, chances: Object.fromEntries(RARITY_KEYS.map((key) => [key, chance(key)])) as Chances };
}

async function readDraw(db: Queryable = pool): Promise<DrawRules> {
  return normalizeDraw((await db.query(`SELECT config_data->'draw' AS draw FROM bot_engine.tb_bot WHERE id_bot = $1`, [FORTCARDS_BOT])).rows[0]?.draw);
}

const byRarity = <T extends DrawCard>(cards: T[]): Map<RarityKey, T[]> => {
  const groups = new Map<RarityKey, T[]>();
  for (const card of cards) groups.set(cardRarity(card), [...groups.get(cardRarity(card)) ?? [], card]);
  return groups;
};

/** Sorteia entre os cards que a pessoa pode receber. Uma raridade sem cards não gasta a vez: a parte dela fica com as outras. */
export function pickCard<T extends DrawCard>(cards: T[], { mode, chances }: DrawRules, random = Math.random): T | undefined {
  const any = (list: T[]) => list[Math.floor(random() * list.length)];
  if (mode === 'equal') return any(cards);
  const groups = [...byRarity(cards)].filter(([key]) => chances[key] > 0);
  let point = random() * groups.reduce((sum, [key]) => sum + chances[key], 0);
  for (const [key, list] of groups) {
    point -= chances[key];
    if (point < 0) return any(list);
  }
  // Só chega aqui por arredondamento, ou com a lista vazia.
  return groups.length ? any(groups.at(-1)![1]) : undefined;
}

const round = (value: number) => Math.round(value * 100) / 100;
/** A chance real de cada raridade que tem cards, na ordem do jogo. */
export function realChances(cards: DrawCard[], { mode, chances }: DrawRules): { rarity: RarityKey; cards: number; chance: number }[] {
  const groups = byRarity(cards);
  const weight = (key: RarityKey) => mode === 'equal' ? groups.get(key)!.length : chances[key];
  const present = RARITY_KEYS.filter((key) => groups.has(key));
  const total = present.reduce((sum, key) => sum + weight(key), 0);
  return present.map((rarity) => ({ rarity, cards: groups.get(rarity)!.length, chance: total ? round((weight(rarity) / total) * 100) : 0 }));
}

/** Os cards de um pacotinho para a pessoa. Os do Clube só entram no cupom quando alguém os liberou para ela no painel. */
async function packCards(coin: PackCoin, { userId, isClub, plans }: Omit<Receiver, 'userId'> & { userId: string | null }, db: Queryable): Promise<DrawCard[]> {
  return (await db.query<DrawCard>(
    `SELECT k.id_card AS id, ${RARITY_CODE} AS rarity, ${SERIES_CODE} AS series ${CARD_FROM}
     WHERE k.status = 'available' AND ((k.source = ANY($1::text[]) AND ${canReceive('$2::uuid', '$3::boolean', '$4::int[]')})${coin === 'coupon' ? ` OR (k.source = '${CREW}' AND ${isReleasedTo('$2::uuid')})` : ''})`,
    [COINS[coin].sources, userId, isClub, plans])).rows;
}

export async function drawCard(coin: PackCoin, receiver: Receiver, db: Queryable): Promise<Card> {
  const chosen = pickCard(await packCards(coin, receiver, db), await readDraw(db));
  if (!chosen) throw new Notice('😕 Ainda não há cards liberados neste pacotinho. Nada foi gasto; tente mais tarde!');
  return (await findCards([chosen.id], db)).get(chosen.id)!;
}

class FortcardsDraw {
  /** As chances de quem não assina o Clubinho nem está em algum grupo: é o que vale para quase todos. */
  private async packs(rules: DrawRules) {
    return Promise.all(PACKS.map(async ({ coin, source }) => {
      const cards = await packCards(coin, { userId: null, isClub: false, plans: [] }, pool);
      return { source, coin, sources: [...COINS[coin].sources], cards: cards.length, rarities: realChances(cards, rules) };
    }));
  }

  async forSite() {
    const rules = await readDraw();
    return { mode: rules.mode, packs: await this.packs(rules) };
  }

  async get() {
    const rules = await readDraw();
    return { mode: rules.mode, chances: RARITY_KEYS.map((rarity) => ({ rarity, chance: rules.chances[rarity] })), packs: await this.packs(rules) };
  }

  async save({ mode, chances }: { mode: DrawMode; chances: { rarity: RarityKey; chance: number }[] }) {
    const given = new Map(chances.map(({ rarity, chance }) => [rarity, round(chance)]));
    if (given.size !== chances.length) throw new HttpError(400, 'A mesma raridade apareceu duas vezes.');
    const rules: DrawRules = { mode, chances: Object.fromEntries(RARITY_KEYS.map((key) => [key, given.get(key) ?? 0])) as Chances };
    if (mode === 'rarity') {
      for (const { cards, rarities, coin } of await this.packs(rules)) {
        if (cards && !rarities.some(({ chance }) => chance > 0)) {
          throw new HttpError(400, `Nenhum card sairia no pacotinho de ${COINS[coin].label}. Dê chance a pelo menos uma raridade que ele tem.`);
        }
      }
    }
    const saved = await pool.query(
      `UPDATE bot_engine.tb_bot SET config_data = config_data || jsonb_build_object('draw', $2::jsonb), updated_at = NOW() WHERE id_bot = $1`, [FORTCARDS_BOT, JSON.stringify(rules)]);
    if (!saved.rowCount) throw new HttpError(404, 'O FortCards não está cadastrado.');
    return this.get();
  }
}

export const fortcardsDraw = new FortcardsDraw();
