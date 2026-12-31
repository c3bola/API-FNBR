import { randomInt } from 'crypto';
import { Queryable } from '../../infra/database/transaction';

export type ChanceMode = 'random' | 'balanced' | 'rotation';
export interface GiveawayChances {
  mode: ChanceMode;
  /** Equilibrado: quanto a chance cresce a cada participação sem ganhar, e até onde. */
  growthPercent: number; maxWeight: number;
  /** Equilibrado: a chance de quem ainda não ganhou, nas primeiras participações. */
  newcomerWeight: number; newcomerDraws: number;
  /** Equilibrado: por quantas apurações quem ganhou fica com a chance reduzida. Zero por cento o tira da vez. */
  restDraws: number; restPercent: number;
  /** Rodízio: as vitórias destes últimos meses é que contam. */
  rotationMonths: number;
}

export const DEFAULT_CHANCES: GiveawayChances = {
  mode: 'balanced', growthPercent: 25, maxWeight: 3, newcomerWeight: 1.5, newcomerDraws: 3, restDraws: 2, restPercent: 25, rotationMonths: 12,
};

/** O que a pessoa já viveu nos sorteios que contam. */
export interface LuckHistory { id: string; joined: number; wins: number; roundWins: number; waiting: number; drawsSinceWin: number | null; lastWinAt: string | null }
export type LuckReason = 'equal' | 'base' | 'newcomer' | 'waiting' | 'resting' | 'first' | 'later';
/** Quem está num `tier` maior só é sorteado depois que acabam os dos menores. */
export interface Luck { weight: number; tier: number; reason: LuckReason }

const round = (value: number): number => Math.round(value * 100) / 100;

function balanced({ joined, wins, waiting, drawsSinceWin }: LuckHistory, rules: GiveawayChances): Luck {
  if (drawsSinceWin !== null && drawsSinceWin < rules.restDraws) {
    const weight = rules.restPercent / 100;
    return weight > 0 ? { weight, tier: 0, reason: 'resting' } : { weight: 1, tier: 1, reason: 'resting' };
  }
  const grown = Math.min(Math.max(1, rules.maxWeight), round(1 + waiting * rules.growthPercent / 100));
  // O bônus de estreia nunca diminui a chance: ao terminar, vale o que a espera já rendeu.
  if (!wins && joined < rules.newcomerDraws && rules.newcomerWeight > grown) return { weight: rules.newcomerWeight, tier: 0, reason: 'newcomer' };
  return { weight: grown, tier: 0, reason: grown > 1 ? 'waiting' : 'base' };
}

export function luckOf(people: LuckHistory[], rules: GiveawayChances): Map<string, Luck> {
  if (rules.mode === 'rotation') {
    const fewest = Math.min(...people.map((person) => person.roundWins));
    return new Map(people.map((person) => [person.id, { weight: 1, tier: person.roundWins, reason: person.roundWins === fewest ? 'first' as const : 'later' as const }]));
  }
  return new Map(people.map((person) => [person.id, rules.mode === 'random' ? { weight: 1, tier: 0, reason: 'equal' as const } : balanced(person, rules)]));
}

/** Grupos na ordem em que são sorteados. */
function tiersOf<T extends { tier: number }>(people: T[]): T[][] {
  return [...new Set(people.map((person) => person.tier))].sort((a, b) => a - b).map((tier) => people.filter((person) => person.tier === tier));
}

/**
 * Chance de cada pessoa estar entre os ganhadores, de 0 a 1. Com um ganhador é exata: a parte dela no total. Com mais, é uma aproximação
 * em que a soma das chances é a quantidade de ganhadores.
 */
export function winChances(people: { id: string; weight: number; tier: number }[], winners: number): Map<string, number> {
  const chances = new Map<string, number>();
  let left = winners;
  for (const tier of tiersOf(people)) {
    if (left >= tier.length) for (const { id } of tier) chances.set(id, 1);
    else if (left <= 0) for (const { id } of tier) chances.set(id, 0);
    else if (left === 1) {
      const total = tier.reduce((sum, { weight }) => sum + weight, 0);
      for (const { id, weight } of tier) chances.set(id, weight / total);
    } else {
      const included = (time: number) => tier.reduce((sum, { weight }) => sum + 1 - Math.exp(-weight * time), 0);
      let [low, high] = [0, 1];
      while (included(high) < left && high < 1e9) high *= 2;
      for (let step = 0; step < 60; step++) {
        const middle = (low + high) / 2;
        if (included(middle) < left) low = middle; else high = middle;
      }
      for (const { id, weight } of tier) chances.set(id, 1 - Math.exp(-weight * high));
    }
    left -= tier.length;
  }
  return chances;
}

const RANDOM_RANGE = 2 ** 47;

/** Sorteio ponderado sem reposição, com números aleatórios criptográficos. */
export function pickWinners(people: { id: string; weight: number }[], count: number): string[] {
  const remaining = [...people];
  const winners: string[] = [];
  while (winners.length < count && remaining.length) {
    let ticket = (randomInt(RANDOM_RANGE) / RANDOM_RANGE) * remaining.reduce((total, person) => total + person.weight, 0);
    let index = remaining.findIndex((person) => (ticket -= person.weight) < 0);
    if (index < 0) index = remaining.length - 1;
    winners.push(remaining.splice(index, 1)[0].id);
  }
  return winners;
}

export function drawByTier(people: { id: string; weight: number; tier: number }[], count: number): string[] {
  const winners: string[] = [];
  for (const tier of tiersOf(people)) winners.push(...pickWinners(tier, count - winners.length));
  return winners;
}

/** Sorteios cujo resultado muda a chance dos próximos: os do mesmo grupo e, para os do Clubinho, todos os do Clubinho. */
export interface HistoryScope { communityId: string | null; isClub: boolean }

export async function historyOf(db: Queryable, userIds: string[], { communityId, isClub }: HistoryScope, rotationMonths: number): Promise<LuckHistory[]> {
  return (await db.query(
    `WITH draws AS (
       SELECT id_giveaway, drawn_at, ROW_NUMBER() OVER (ORDER BY drawn_at DESC, number DESC)::int AS age FROM economy.tb_giveaway
       WHERE status = 'drawn' AND counts_in_history AND (fk_id_comunidade = $2 OR ($3 AND requires_subscription))
     ), entries AS (
       SELECT gp.fk_id_user AS id, d.age, d.drawn_at, gp.win_position IS NOT NULL AS won
       FROM economy.tb_giveaway_participant gp JOIN draws d ON d.id_giveaway = gp.fk_id_giveaway WHERE gp.fk_id_user = ANY($1::uuid[])
     ), last_win AS (SELECT id, MIN(age) AS age FROM entries WHERE won GROUP BY id)
     SELECT u.id, COUNT(e.age)::int AS joined, COUNT(*) FILTER (WHERE e.won)::int AS wins,
            COUNT(*) FILTER (WHERE e.won AND e.drawn_at >= NOW() - MAKE_INTERVAL(months => $4))::int AS "roundWins",
            COUNT(*) FILTER (WHERE e.age < COALESCE(w.age, 2147483647))::int AS waiting, w.age - 1 AS "drawsSinceWin", MAX(e.drawn_at) FILTER (WHERE e.won) AS "lastWinAt"
     FROM UNNEST($1::uuid[]) u(id) LEFT JOIN entries e ON e.id = u.id LEFT JOIN last_win w ON w.id = u.id GROUP BY u.id, w.age ORDER BY u.id`,
    [userIds, communityId, isClub, rotationMonths])).rows;
}

const number = (value: number): string => value.toLocaleString('pt-BR', { maximumFractionDigits: 2 });
const times = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/** A regra em uma frase, na mensagem do grupo. */
export function chanceSummary({ mode, growthPercent, maxWeight, newcomerWeight, newcomerDraws, rotationMonths }: GiveawayChances): string {
  if (mode === 'random') return '🎯 Todos têm a mesma chance.';
  if (mode === 'rotation') return `🔄 Quem ganhou menos vezes nos últimos ${times(rotationMonths, 'mês', 'meses')} vem primeiro.`;
  const parts = [...(growthPercent > 0 && maxWeight > 1 ? ['quem participa e não ganha tem mais chance na próxima'] : []), ...(newcomerDraws > 0 && newcomerWeight > 1 ? ['quem está chegando já começa com um bônus'] : [])];
  const text = parts.join(', e ') || 'quem ganhou há pouco espera a vez dos outros';
  return `🍀 ${text[0].toUpperCase()}${text.slice(1)}.`;
}

/** A situação da pessoa, para ela mesma. */
export function luckText({ weight, reason }: Luck, { waiting }: LuckHistory): string {
  switch (reason) {
    case 'equal': return '🎯 Todos têm a mesma chance.';
    case 'first': return '🔄 Você está entre os primeiros da vez.';
    case 'later': return '🔄 Primeiro vem quem ganhou menos vezes que você.';
    case 'newcomer': return `🌱 Bônus de estreia: a sua chance vale ${number(weight)}×.`;
    case 'waiting': return `🍀 ${times(waiting, 'participação', 'participações')} sem ganhar: a sua chance vale ${number(weight)}×.`;
    case 'resting': return '🏆 Você ganhou há pouco: a sua chance está menor e volta a crescer em breve.';
    default: return '🍀 A sua chance cresce a cada participação sem ganhar.';
  }
}
