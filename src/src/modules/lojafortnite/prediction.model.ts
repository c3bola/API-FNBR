/**
 * Previsão das skins que voltam à loja. Uma regressão logística sobre o ritmo de cada skin: há quanto tempo saiu, com que frequência costuma voltar,
 * se as companheiras do conjunto já estão na loja, dia da semana e época do ano. A cada noite os pesos são ajustados com o que voltou de verdade.
 * Os dias são contados desde 1970, em UTC.
 */
export interface Skin { id: number; set: string | null; series: string | null; /** Períodos na loja, do mais antigo ao mais novo: primeiro e último dia. */ stays: [first: number, last: number][] }
/** Peso de cada característica e o quanto ele já mudou, que diminui o passo das próximas correções. */
export type Weights = Record<string, [weight: number, moved: number]>;
export interface Candidate { index: number; features: string[] }
export interface Pick { index: number; probability: number }

/** Mudou o cálculo das características: o modelo guardado é descartado e aprende de novo com o histórico. */
export const MODEL_REVISION = 1;
export const newWeights = (): Weights => ({ base: [-4.5, 0.01] });

const RATE = 0.1;
const DAYS = [2, 4, 7, 11, 16, 22, 28, 32, 37, 45, 60, 80, 110, 150, 200, 270, 365, 500, 800, Infinity];
const RATIOS = [0.15, 0.3, 0.5, 0.7, 0.85, 1, 1.2, 1.5, 2, 3, 5, Infinity];
const bucket = (limits: number[], value: number) => limits.findIndex((limit) => value <= limit);
const share = (value: number) => value === 0 ? 0 : value < 0.3 ? 1 : value < 0.7 ? 2 : 3;
const monthOf = (day: number) => new Date(day * 86_400_000).getUTCMonth();

export class ShopHistory {
  private readonly present = new Map<number, Set<number>>();
  private readonly arrived = new Map<number, number[]>();
  private readonly sets = new Map<string, number[]>();

  constructor(readonly skins: Skin[]) {
    const add = <K>(map: Map<K, number[]>, key: K, index: number) => { const list = map.get(key); if (list) list.push(index); else map.set(key, [index]); };
    skins.forEach(({ set, stays }, index) => {
      if (set) add(this.sets, set, index);
      for (const [first, last] of stays) {
        add(this.arrived, first, index);
        for (let day = first; day <= last; day++) {
          const today = this.present.get(day);
          if (today) today.add(index); else this.present.set(day, new Set([index]));
        }
      }
    });
  }

  /** Skins fora da loja na véspera, com o que se sabia até ela. As que nunca vieram ficam de fora: não há ritmo para seguir. */
  candidates(day: number): Candidate[] {
    return this.skins.flatMap((_skin, index) => {
      const features = this.features(index, day);
      return features ? [{ index, features }] : [];
    });
  }

  /** Primeiro dia da próxima volta, a partir de `day`. */
  returnOf(index: number, day: number): number | null {
    return this.skins[index].stays.find(([first]) => first >= day)?.[0] ?? null;
  }

  daysAway(index: number, day: number): number {
    return day - this.skins[index].stays.filter(([first]) => first < day).at(-1)![1];
  }

  private features(index: number, day: number): string[] | null {
    const { set, series, stays: all } = this.skins[index];
    const stays = all.filter(([first]) => first < day);
    const last = stays.at(-1);
    if (!last || last[1] >= day - 1) return null;
    const gap = day - last[1];
    const inYear = stays.filter(([first]) => first > day - 365).length;
    const features = ['base', `gap${bucket(DAYS, gap)}`, `year${Math.min(inYear, 8)}`, `rhythm${bucket(DAYS, gap)}_${inYear > 5 ? 3 : inYear > 2 ? 2 : inYear > 0 ? 1 : 0}`];

    const gaps = stays.slice(1).map(([first], position) => first - stays[position][1]).slice(-4);
    if (gaps.length) {
      const median = [...gaps].sort((a, b) => a - b)[gaps.length >> 1];
      features.push(`usual${bucket(DAYS, median)}`, `ratio${bucket(RATIOS, gap / median)}`, `ratioLast${bucket(RATIOS, gap / gaps.at(-1)!)}`);
    } else features.push('onlyOnce');

    if (stays.some(([first]) => Math.abs(day - first - 364) <= 3 || Math.abs(day - first - 728) <= 3)) features.push('anniversary');
    features.push(`weekday${new Date(day * 86_400_000).getUTCDay()}`, `month${share(stays.filter(([first]) => monthOf(first) === monthOf(day)).length / stays.length)}`);

    const yesterday = this.present.get(day - 1) ?? new Set<number>();
    const mates = (this.arrived.get(last[0]) ?? []).filter((other) => other !== index
      && ((set !== null && this.skins[other].set === set) || (series !== null && this.skins[other].series === series)));
    if (mates.length) features.push(`mates${share(mates.filter((other) => yesterday.has(other)).length / mates.length)}`);
    const family = set ? this.sets.get(set)! : [];
    if (family.length > 1) features.push(`set${Math.min(3, family.filter((other) => other !== index && yesterday.has(other)).length)}`);
    if (series) features.push(`series:${series}`);
    features.push(`stay${Math.min(6, (last[1] - last[0]) >> 1)}`, `age${bucket(DAYS, day - stays[0][0])}`);
    return features;
  }
}

export function probabilityOf(weights: Weights, features: string[]): number {
  return 1 / (1 + Math.exp(-features.reduce((sum, name) => sum + (weights[name]?.[0] ?? 0), 0)));
}

/** Os mais prováveis, com no máximo dois do mesmo conjunto: quando um conjunto volta, ele ocuparia a lista inteira. */
export function choose(history: ShopHistory, weights: Weights, candidates: Candidate[], size: number, perSet = 2): Pick[] {
  const used = new Map<string, number>();
  const picks: Pick[] = [];
  for (const pick of candidates.map(({ index, features }) => ({ index, probability: probabilityOf(weights, features) })).sort((a, b) => b.probability - a.probability)) {
    const { set } = history.skins[pick.index];
    if (set) {
      if ((used.get(set) ?? 0) >= perSet) continue;
      used.set(set, (used.get(set) ?? 0) + 1);
    }
    if (picks.push(pick) === size) break;
  }
  return picks;
}

/** Corrige os pesos com o que aconteceu na noite: cada característica sobe ou desce conforme errou para menos ou para mais. */
export function learn(weights: Weights, night: { features: string[]; returned: boolean }[]): void {
  const errors = new Map<string, number>();
  for (const { features, returned } of night) {
    const error = probabilityOf(weights, features) - Number(returned);
    for (const name of features) errors.set(name, (errors.get(name) ?? 0) + error);
  }
  const scale = Math.sqrt(night.length || 1);
  for (const [name, total] of errors) {
    const gradient = total / scale;
    const [weight, moved] = weights[name] ?? [0, 0.01];
    const next = moved + gradient * gradient;
    weights[name] = [weight - (RATE * gradient) / Math.sqrt(next), next];
  }
}
