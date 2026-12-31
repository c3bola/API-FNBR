import { ELEMENTAL_KEYS, ElementalKey, ElementalRule, GameRules } from './engine';
import type { Coin } from '../fortcards/fortcards.config';

export const CHARACTER_KEYS = ['jonesy', 'heroina', 'embananado', 'abraco', 'acorde', 'demi'] as const;
export type CharacterKey = (typeof CHARACTER_KEYS)[number];

export interface GameElemental extends ElementalRule { name: string }
/** `total`: quem já ganhou `amount` pontos no jogo, mesmo que os tenha gastado. `price`: comprado por `amount` pontos. */
export type CharacterUnlock = 'free' | 'total' | 'price';
export interface GameCharacter { key: CharacterKey; name: string; isEnabled: boolean; unlock: CharacterUnlock; amount: number }
export interface GameRewards {
  /** Quantos pontos do placar valem um ponto da loja. */
  scorePerPoint: number; maxPointsPerRun: number; maxPointsPerDay: number;
  /** Placar a partir do qual a partida espera a conferência da equipe. Zero desliga. */
  reviewAbove: number;
}
/** `amount` moedas do FortCards por `price` pontos, até `perDay` vezes por dia. */
export interface GameShopItem { coin: Coin; isEnabled: boolean; amount: number; price: number; perDay: number }
export interface GameConfig {
  rules: Omit<GameRules, 'elementals'> & { elementals: GameElemental[] };
  characters: GameCharacter[];
  rewards: GameRewards;
  shop: { isEnabled: boolean; items: GameShopItem[] };
  /** Só o que o painel trocou: vaga (`games.assets.ts`) e endereço. */
  assets: Record<string, string>;
  /** Só os textos trocados (`games.texts.ts`). */
  texts: Record<string, string>;
}

const elemental = (key: ElementalKey, name: string, weight: number, points: number, seconds: number): GameElemental => ({ key, name, weight, points, seconds });
const character = (key: CharacterKey, name: string): GameCharacter => ({ key, name, isEnabled: true, unlock: 'free', amount: 300 });

export const DEFAULT_CONFIG: GameConfig = {
  rules: {
    startSpeed: 330, maxSpeed: 660, secondsToMax: 180, jumpHeight: 150, gapSize: 100, hazardRate: 38, coinRate: 65, coinPoints: 5, pointsPerMetre: 1, elementalEvery: 7,
    elementals: [
      elemental('seta', 'Setinha', 40, 20, 8), elemental('galaxia', 'Galáxia', 26, 40, 9), elemental('pimentao', 'Pimentão', 16, 70, 7),
      elemental('doutor', 'Doutor', 10, 120, 0), elemental('banana', 'Embananado', 6, 200, 12), elemental('rocha', 'Rocha do Vazio', 2, 400, 9),
    ],
  },
  characters: [
    character('jonesy', 'Jonesy'), character('heroina', 'Heroína'), character('embananado', 'Embananado'), character('abraco', 'Abraço'), character('acorde', 'Acorde'), character('demi', 'Demi'),
  ],
  rewards: { scorePerPoint: 50, maxPointsPerRun: 150, maxPointsPerDay: 300, reviewAbove: 12000 },
  shop: {
    isEnabled: true,
    items: [
      { coin: 'coupon', isEnabled: true, amount: 1, price: 150, perDay: 1 }, { coin: 'star', isEnabled: true, amount: 1, price: 450, perDay: 1 },
      { coin: 'vbuck', isEnabled: true, amount: 100, price: 120, perDay: 2 },
    ],
  },
  assets: {},
  texts: {},
};

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** O salvo por cima do original, campo por campo e só com o mesmo tipo: um ajuste novo já tem valor nos jogos salvos antes dele. */
function over<T extends object>(usual: T, saved: unknown): T {
  const input = isObject(saved) ? saved : {};
  return Object.fromEntries(Object.entries(usual).map(([key, value]) => [key, typeof input[key] === typeof value && (typeof value !== 'number' || Number.isFinite(input[key])) ? input[key] : value])) as T;
}
const listed = <T extends object>(usual: T[], saved: unknown, id: keyof T): T[] => usual.map((item) => over(item, Array.isArray(saved) ? saved.find((other) => isObject(other) && other[id as string] === item[id]) : null));

const strings = (value: unknown): Record<string, string> => (isObject(value) ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) : {});

export function normalizeConfig(value: unknown): GameConfig {
  const saved = isObject(value) ? value : {};
  const rules = isObject(saved.rules) ? saved.rules : {};
  const shop = isObject(saved.shop) ? saved.shop : {};
  const { elementals, ...numbers } = DEFAULT_CONFIG.rules;
  return {
    rules: { ...over(numbers, rules), elementals: listed(elementals, rules.elementals, 'key') },
    characters: listed(DEFAULT_CONFIG.characters, saved.characters, 'key'),
    rewards: over(DEFAULT_CONFIG.rewards, saved.rewards),
    shop: { isEnabled: typeof shop.isEnabled === 'boolean' ? shop.isEnabled : DEFAULT_CONFIG.shop.isEnabled, items: listed(DEFAULT_CONFIG.shop.items, shop.items, 'coin') },
    assets: strings(saved.assets),
    texts: strings(saved.texts),
  };
}

/** Os personagens que a pessoa pode usar. */
export const openCharacters = ({ characters }: GameConfig, earned: number, bought: string[]): CharacterKey[] =>
  characters.filter(({ key, isEnabled, unlock, amount }) => isEnabled && (unlock === 'free' || bought.includes(key) || (unlock === 'total' && earned >= amount))).map(({ key }) => key);

/** Só o que o motor usa, sempre na mesma ordem: é o que fica guardado com a partida. */
export function engineRules({ rules }: GameConfig): GameRules {
  const { elementals, ...numbers } = rules;
  return { ...numbers, elementals: ELEMENTAL_KEYS.map((key) => { const { weight, points, seconds } = elementals.find((item) => item.key === key)!; return { key, weight, points, seconds }; }) };
}

/** Nulo quando dá para salvar. Os limites de cada número estão no contrato. */
export function configProblem({ rules, characters, shop, rewards }: GameConfig): string | null {
  if (rules.maxSpeed < rules.startSpeed) return 'A velocidade máxima precisa ser maior ou igual à inicial.';
  if (!rules.elementals.some(({ weight }) => weight > 0)) return 'Pelo menos um elemental precisa ter chance de aparecer.';
  if (!characters.some(({ isEnabled }) => isEnabled)) return 'Deixe pelo menos um personagem liberado.';
  // Sem um grátis, quem chega agora não teria com quem jogar.
  if (!characters.some(({ isEnabled, unlock }) => isEnabled && unlock === 'free')) return 'Deixe pelo menos um personagem ligado de graça.';
  if ([...characters, ...rules.elementals].some(({ name }) => !name.trim())) return 'Dê um nome a cada personagem e a cada elemental.';
  if (new Set(characters.map(({ key }) => key)).size !== CHARACTER_KEYS.length || new Set(rules.elementals.map(({ key }) => key)).size !== ELEMENTAL_KEYS.length || new Set(shop.items.map(({ coin }) => coin)).size !== 3) return 'Envie cada personagem, elemental e moeda uma vez.';
  if (rewards.maxPointsPerRun > rewards.maxPointsPerDay) return 'O limite de pontos por partida não pode passar do limite do dia.';
  return null;
}
