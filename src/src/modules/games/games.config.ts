import { ELEMENTAL_KEYS, ElementalKey, ElementalRule, GameRules, PRIZE_KEYS } from './engine';
import { changedLayout } from './games.layout';
import type { Coin } from '../fortcards/fortcards.config';

export const CHARACTER_KEYS = ['jonesy', 'heroina', 'embananado', 'abraco', 'acorde', 'demi', 'embananado-sol'] as const;
/** Um dos que vêm com o jogo ou um criado no painel. */
export type CharacterKey = string;
/** Cada movimento da vitrine é uma linha da folha do personagem ou da folha de movimentos extras (`moves/<chave>`). Sem esta, ele corre. */
export const ANIMATIONS = ['run', 'jump', 'idle', 'spin', 'celebrate', 'dash'] as const;
export type CharacterAnimation = (typeof ANIMATIONS)[number];
export const MAX_CHARACTERS = 60;
export const MAX_TRACKS = 40;
export const MAX_GLIDERS = 100;
/** Cada fase traz um sorteio por prêmio. */
export type PrizeKey = (typeof PRIZE_KEYS)[number];
export const KEY = /^[a-z0-9-]{1,30}$/;

export interface GameElemental extends ElementalRule { name: string }
/** `total`: quem já ganhou `amount` pontos no jogo, mesmo que os tenha gastado. `price`: comprado por `amount` pontos. `secret`: só de um personagem, e quem chega ao alto da subida (`climb` no motor) ganha. */
export type CharacterUnlock = 'free' | 'total' | 'price' | 'secret';
interface Unlockable { key: string; name: string; isEnabled: boolean; unlock: CharacterUnlock; amount: number }
/** A ordem da lista é a do jogo. */
export interface GameCharacter extends Unlockable { animation: CharacterAnimation; /** A pista que o jogo mostra enquanto ele é segredo. */ hint: string }
/** Uma música da corrida. O arquivo fica em `assets`, na vaga `music/<chave>`. */
export type GameTrack = Unlockable;
/** Um paraquedas ou asa-delta da chegada. A imagem fica em `assets`, na vaga `gliders/<chave>`; o original do jogo é sempre grátis e não está na lista. */
export type GameGlider = Unlockable;
/** Um prêmio na pista. `chance` em % por fase, com no máximo um de cada por corrida e `perDay` por dia. O card é sempre um só. */
export interface GamePrize { key: PrizeKey; isEnabled: boolean; chance: number; amount: number; perDay: number }
/** O que o jogo mostra a mais. Os números são % do original. */
export interface GameEffects { particles: number; shake: number; flash: number; bursts: boolean; trails: boolean; speedLines: boolean; confetti: boolean; motion: number; vibration: boolean; /** O personagem chega de paraquedas na contagem do começo. */ parachute: boolean }
/** Como a imagem de uma vaga é desenhada: um quadro é uma imagem fixa, e mais de um, uma tira animada. `size` em % do tamanho original. */
export interface GameSprite { frames: number; fps: number; size: number }
export const FIXED: GameSprite = { frames: 1, fps: 10, size: 100 };
/** Os cenários, na ordem do motor. */
export const BIOME_KEYS = ['floresta', 'deserto', 'gelo', 'vazio', 'tecnologia'] as const;
/** Como uma camada do fundo se move e onde fica. As medidas estão no contrato (`GameLayerMotion`). */
export interface LayerMotion { speed: number; drift: number; rise: number; sway: number; height: number; bottom: number; gap: number; opacity: number }
export interface GameLayer extends LayerMotion { key: string; name: string; imageUrl: string; isEnabled: boolean }
export const MAX_LAYERS = 8;
/** Os códigos de apoiador no jogo: no rodapé dos menus e numa tela em que um personagem fala de cada um. A ordem da lista é a da tela. */
export interface GameSupporter { codeId: number; isEnabled: boolean; character: CharacterKey; animation: CharacterAnimation; /** Em branco, vale a fala dos textos do jogo. */ message: string }
/** No rodapé, um código por vez: `rotate` troca a cada `rotateMinutes`, e `fixed` mostra sempre `fixedCodeId` (zero: o primeiro). */
export interface GameSupporters { inFooter: boolean; hasScreen: boolean; footerMode: 'rotate' | 'fixed'; rotateMinutes: number; fixedCodeId: number; items: GameSupporter[] }
export interface GameRewards {
  /** Quantos pontos do placar valem um ponto da loja. */
  scorePerPoint: number; maxPointsPerRun: number; maxPointsPerDay: number;
  /** Placar a partir do qual a partida espera a conferência da equipe. Zero desliga. */
  reviewAbove: number;
  /** Por quanto se multiplicam o placar e os pontos de quem a equipe marcou com pontos reduzidos. A pessoa não é avisada. */
  reducedRate: number;
  /** Por quanto se multiplica, para essas pessoas, a chance de cada prêmio aparecer na pista. */
  reducedPrizes: number;
  /** As corridas dessas pessoas contam nas missões do jogo. */
  reducedQuests: boolean;
}
/** Os números da corrida que o modo fácil tem à parte. Os outros são os do modo normal. */
export const EASY_KEYS = ['startSpeed', 'maxSpeed', 'secondsToMax', 'speedGrowth', 'difficulty', 'jumpHeight', 'gapSize', 'hazardRate', 'hazardSize', 'barRate', 'coinRate', 'elementalEvery', 'letterEvery', 'gearEvery'] as const;
export type EasyRules = Required<Pick<GameRules, (typeof EASY_KEYS)[number]>>;
/** O modo de quem a equipe escolheu (`games.easy.ts`). Desligado, `hasRewards` tira pontos, prêmios, missões e o segredo, e `inRanking` deixa as corridas fora dos rankings e do Telegram. */
export interface GameEasy { hasRewards: boolean; inRanking: boolean; rules: EasyRules }
/** Quem entra no placar dos grupos do Telegram: no computador, a tela maior e o teclado dão vantagem. O site tem um placar só dele, com todos. */
export interface GameRanking { groupDevice: 'mobile' | 'all'; /** No celular, só se corre com a tela em pé: deitada, ela mostra mais da pista. */ portraitOnly: boolean }
/** `amount` moedas do FortCards por `price` pontos, até `perDay` vezes por dia. */
export interface GameShopItem { coin: Coin; isEnabled: boolean; amount: number; price: number; perDay: number }
export interface GameOffset { x: number; y: number }
const CENTRED: GameOffset = { x: 0, y: 0 };

export interface GameConfig {
  rules: Omit<GameRules, 'elementals' | 'prizes' | 'isSecretKnown'> & { elementals: GameElemental[] };
  characters: GameCharacter[];
  rewards: GameRewards;
  easy: GameEasy;
  ranking: GameRanking;
  tracks: GameTrack[];
  gliders: GameGlider[];
  prizes: { isEnabled: boolean; items: GamePrize[] };
  effects: GameEffects;
  supporters: GameSupporters;
  shop: { isEnabled: boolean; items: GameShopItem[] };
  /** Só o que o painel trocou: vaga (`games.assets.ts`) e endereço. */
  assets: Record<string, string>;
  /** Só o que o painel trocou, pela vaga de `assets`. */
  sprites: Record<string, GameSprite>;
  /** Tamanho de cada imagem e volume de cada som, em % do original e só o que difere de 100, pela vaga de `assets`. */
  sizes: Record<string, number>;
  /** Proporções do jogo, pela chave de `LAYOUT_SLOTS`. Só as que diferem do original. */
  layout: Record<string, number>;
  /** A distância entre a animação de captura e o elemental, em % do tamanho dela e só o que não está centralizado, pela vaga de `assets`. */
  offsets: Record<string, GameOffset>;
  /** As camadas do fundo de cada cenário, da mais longe para a mais perto. Sem nenhuma, o jogo desenha o dele. */
  scenes: Record<string, GameLayer[]>;
  /** Só os textos trocados (`games.texts.ts`). */
  texts: Record<string, string>;
}

const elemental = (key: ElementalKey, name: string, weight: number, points: number, seconds: number): GameElemental => ({ key, name, weight, points, seconds });
const character = (key: CharacterKey, name: string): GameCharacter => ({ key, name, isEnabled: true, unlock: 'free', amount: 300, animation: 'run', hint: '' });

export const DEFAULT_CONFIG: GameConfig = {
  rules: {
    startSpeed: 330, maxSpeed: 660, secondsToMax: 180, jumpHeight: 150, gapSize: 100, hazardRate: 38, coinRate: 65, coinPoints: 1, pointsPerMetre: 0.5, elementalEvery: 7,
    stageMetres: 200, difficulty: 100, speedGrowth: 3, stageBonus: 10,
    comboMax: 2, comboSeconds: 5, closeCall: 2, multiplierMax: 2, letterEvery: 18, letterPoints: 2, letterGrowth: 50, wordBonus: 20,
    rivalSeconds: 30, trainingRivals: 5, overtakeBonus: 10, invasionBonus: 25, entryReach: 500, entryRate: 10, entryMax: 20, entryTotal: 40, countSeconds: 0.75, arenaSpeed: 35,
    gearEvery: 70, gearPower: 15, gearSeconds: 3,
    hazardSize: 150, airHeight: 175, dashSeconds: 0.6, dashPower: 25, dashWait: 0.8, barRate: 100, rideSeconds: 4, playerSize: 100,
    climbGates: 3, climbSpeed: 8, climbRush: 200, climbMeet: 100, climbThrow: 110, climbLeave: 180, climbMetres: 200, climbEvery: 1, climbFall: 7, climbSide: 7, burnPoints: 1,
    distanceMax: 2, bananaPower: 2, rochaPower: 3, comboStep: 10, chainLetter: 3, chainElemental: 5, chainClose: 2, stageBonusStep: 2, stageBonusMax: 30,
    elementals: [
      elemental('seta', 'Setinha', 40, 2, 8), elemental('galaxia', 'Galáxia', 26, 2, 9), elemental('pimentao', 'Pimentão', 16, 2, 7),
      elemental('doutor', 'Doutor', 10, 2, 0), elemental('banana', 'Embananado', 6, 2, 12), elemental('rocha', 'Rocha do Vazio', 2, 2, 9),
    ],
  },
  characters: [
    character('jonesy', 'Jonesy'), character('heroina', 'Heroína'), character('embananado', 'Embananado'), character('abraco', 'Abraço'), character('acorde', 'Acorde'), character('demi', 'Demi'),
    { ...character('embananado-sol', 'Embananado de Óculos'), unlock: 'secret', animation: 'celebrate', hint: 'Dizem que alguém mora acima da pista, e que só aparece para quem atravessa os portais com estilo.' },
  ],
  rewards: { scorePerPoint: 10, maxPointsPerRun: 150, maxPointsPerDay: 300, reviewAbove: 2500, reducedRate: 0.1, reducedPrizes: 0.1, reducedQuests: false },
  easy: {
    hasRewards: false, inRanking: false,
    rules: { startSpeed: 220, maxSpeed: 320, secondsToMax: 400, speedGrowth: 0, difficulty: 0, jumpHeight: 170, gapSize: 45, hazardRate: 8, hazardSize: 80, barRate: 0, coinRate: 90, elementalEvery: 5, letterEvery: 12, gearEvery: 0 },
  },
  ranking: { groupDevice: 'mobile', portraitOnly: true },
  shop: {
    isEnabled: true,
    items: [
      { coin: 'coupon', isEnabled: true, amount: 1, price: 150, perDay: 1 }, { coin: 'star', isEnabled: true, amount: 1, price: 450, perDay: 1 },
      { coin: 'vbuck', isEnabled: true, amount: 100, price: 120, perDay: 2 },
    ],
  },
  tracks: [],
  gliders: [],
  prizes: {
    isEnabled: true,
    items: [{ key: 'coupon', isEnabled: true, chance: 10, amount: 1, perDay: 1 }, { key: 'star', isEnabled: true, chance: 4, amount: 1, perDay: 1 }, { key: 'card', isEnabled: true, chance: 2, amount: 1, perDay: 1 }],
  },
  effects: { particles: 100, shake: 100, flash: 100, bursts: true, trails: true, speedLines: true, confetti: true, vibration: true, parachute: true, motion: 100 },
  supporters: { inFooter: true, hasScreen: true, footerMode: 'rotate', rotateMinutes: 1, fixedCodeId: 0, items: [] },
  assets: {},
  sprites: {},
  sizes: {},
  layout: {},
  offsets: {},
  scenes: {},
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

/** Listas que o painel aumenta e reordena: vale a ordem salva. O que veio com o jogo não some, e entra no fim quando é novo. */
function ordered<T extends Unlockable>(usual: T[], saved: unknown, blank: T, max: number): T[] {
  const list = (Array.isArray(saved) ? saved : []).filter((item): item is Record<string, unknown> & { key: string } => isObject(item) && typeof item.key === 'string' && KEY.test(item.key));
  const known = [...new Map(list.map((item) => [item.key, over(usual.find(({ key }) => key === item.key) ?? { ...blank, key: item.key, name: item.key }, item)])).values()].slice(0, max);
  return [...known, ...usual.filter(({ key }) => !known.some((item) => item.key === key))];
}
const isAnimation = (value: string): value is CharacterAnimation => (ANIMATIONS as readonly string[]).includes(value);
const BLANK_TRACK: GameTrack = { key: '', name: '', isEnabled: true, unlock: 'free', amount: 300 };

function supporters(value: unknown): GameSupporters {
  const saved = isObject(value) ? value : {};
  const items = (Array.isArray(saved.items) ? saved.items : []).filter((item): item is Record<string, unknown> => isObject(item) && Number.isInteger(item.codeId))
    .map((item) => over({ codeId: 0, isEnabled: true, character: '', animation: 'idle' as CharacterAnimation, message: '' }, item)).map((item) => ({ ...item, animation: isAnimation(item.animation) ? item.animation : 'idle' as const }));
  const { items: _none, ...usual } = DEFAULT_CONFIG.supporters;
  const options = over(usual, saved);
  return { ...options, footerMode: options.footerMode === 'fixed' ? 'fixed' : 'rotate', rotateMinutes: Math.max(1, options.rotateMinutes), items: [...new Map(items.map((item) => [item.codeId, item])).values()] };
}

const BLANK_LAYER: GameLayer = { key: '', name: '', imageUrl: '', isEnabled: true, speed: 25, drift: 0, rise: 0, sway: 0, height: 100, bottom: 0, gap: 0, opacity: 100 };
/** O fundo que antes era uma imagem só vira a primeira camada, com o movimento que tinha. */
function scenes(saved: unknown, assets: Record<string, string>): Record<string, GameLayer[]> {
  const input = isObject(saved) ? saved : {};
  return Object.fromEntries(BIOME_KEYS.flatMap((biome) => {
    const single = assets[`scenes/${biome}/background`];
    const list = Array.isArray(input[biome]) ? input[biome] : single ? [{ key: 'fundo', name: 'Fundo', imageUrl: single }] : [];
    const layers = list.filter((item): item is Record<string, unknown> & { key: string } => isObject(item) && typeof item.key === 'string' && KEY.test(item.key)).map((item) => over(BLANK_LAYER, item)).slice(0, MAX_LAYERS);
    return layers.length ? [[biome, layers]] : [];
  }));
}

export function normalizeConfig(value: unknown): GameConfig {
  const saved = isObject(value) ? value : {};
  const rules = isObject(saved.rules) ? saved.rules : {};
  const shop = isObject(saved.shop) ? saved.shop : {};
  const easy = isObject(saved.easy) ? saved.easy : {};
  const prizes = isObject(saved.prizes) ? saved.prizes : {};
  const { elementals, ...numbers } = DEFAULT_CONFIG.rules;
  const assets = strings(saved.assets);
  return {
    rules: { ...over(numbers, rules), elementals: listed(elementals, rules.elementals, 'key') },
    characters: ordered(DEFAULT_CONFIG.characters, saved.characters, character('', ''), MAX_CHARACTERS).map((item) => ({ ...item, animation: isAnimation(item.animation) ? item.animation : 'run' })),
    tracks: ordered([], saved.tracks, BLANK_TRACK, MAX_TRACKS),
    gliders: ordered([], saved.gliders, BLANK_TRACK, MAX_GLIDERS),
    prizes: { isEnabled: typeof prizes.isEnabled === 'boolean' ? prizes.isEnabled : DEFAULT_CONFIG.prizes.isEnabled, items: listed(DEFAULT_CONFIG.prizes.items, prizes.items, 'key') },
    effects: over(DEFAULT_CONFIG.effects, saved.effects),
    supporters: supporters(saved.supporters),
    rewards: over(DEFAULT_CONFIG.rewards, saved.rewards),
    easy: { ...over(DEFAULT_CONFIG.easy, { ...easy, rules: undefined }), rules: over(DEFAULT_CONFIG.easy.rules, easy.rules) },
    ranking: { groupDevice: isObject(saved.ranking) && saved.ranking.groupDevice === 'all' ? 'all' : 'mobile', portraitOnly: !isObject(saved.ranking) || saved.ranking.portraitOnly !== false },
    shop: { isEnabled: typeof shop.isEnabled === 'boolean' ? shop.isEnabled : DEFAULT_CONFIG.shop.isEnabled, items: listed(DEFAULT_CONFIG.shop.items, shop.items, 'coin') },
    assets: Object.fromEntries(Object.entries(assets).filter(([key]) => !/^scenes\/\w+\/background$/.test(key))),
    sprites: isObject(saved.sprites) ? Object.fromEntries(Object.entries(saved.sprites).filter(([, item]) => isObject(item)).map(([key, item]) => [key, over(FIXED, item)])) : {},
    layout: changedLayout(saved.layout),
    sizes: isObject(saved.sizes) ? Object.fromEntries(Object.entries(saved.sizes).filter((entry): entry is [string, number] => Number.isFinite(entry[1]) && entry[1] !== 100)) : {},
    offsets: isObject(saved.offsets) ? Object.fromEntries(Object.entries(saved.offsets).filter(([, item]) => isObject(item)).map(([key, item]) => [key, over(CENTRED, item)] as const).filter(([, { x, y }]) => x || y)) : {},
    scenes: scenes(saved.scenes, assets),
    texts: strings(saved.texts),
  };
}

/** O personagem da subida, quando há um no jogo. */
export const secretOf = ({ characters }: Pick<GameConfig, 'characters'>): GameCharacter | undefined => characters.find(({ isEnabled, unlock }) => isEnabled && unlock === 'secret');

/** Os personagens, ou as músicas, que a pessoa pode usar. O que já é dela (`owned`) continua valendo depois de sair do jogo ou de mudar de preço. */
export const openItems = (items: Unlockable[], earned: number, owned: string[]): string[] =>
  items.filter(({ key, isEnabled, unlock, amount }) => owned.includes(key) || (isEnabled && (unlock === 'free' || (unlock === 'total' && earned >= amount)))).map(({ key }) => key);

/** Só o que o motor usa, sempre na mesma ordem: é o que fica guardado com a partida. `prizes` diz quais prêmios a pessoa ainda pode achar hoje. */
export function engineRules({ rules, prizes }: GameConfig, available: readonly PrizeKey[] = []): GameRules {
  const { elementals, ...numbers } = rules;
  return { ...numbers, elementals: ELEMENTAL_KEYS.map((key) => { const { weight, points, seconds } = elementals.find((item) => item.key === key)!; return { key, weight, points, seconds }; }),
    prizes: PRIZE_KEYS.map((key) => { const { isEnabled, chance } = prizes.items.find((item) => item.key === key)!; return prizes.isEnabled && isEnabled && available.includes(key) ? chance : 0; }) };
}

/** As regras de uma corrida no modo fácil. Sem recompensas, não há prêmio na pista nem a subida do segredo. */
export const easyRules = (rules: GameRules, { rules: own, hasRewards }: GameEasy): GameRules => ({ ...rules, ...own, ...(hasRewards ? {} : { climbGates: 0, prizes: rules.prizes.map(() => 0) }) });

/** Nulo quando dá para salvar. Os limites de cada número estão no contrato. */
export function configProblem({ easy, rules, characters, shop, rewards, tracks, gliders, prizes, assets }: GameConfig): string | null {
  if (rules.maxSpeed < rules.startSpeed) return 'A velocidade máxima precisa ser maior ou igual à inicial.';
  if (easy.rules.maxSpeed < easy.rules.startSpeed) return 'No modo fácil, a velocidade máxima precisa ser maior ou igual à inicial.';
  if (!rules.elementals.some(({ weight }) => weight > 0)) return 'Pelo menos um elemental precisa ter chance de aparecer.';
  if (!characters.some(({ isEnabled }) => isEnabled)) return 'Deixe pelo menos um personagem liberado.';
  // Sem um grátis, quem chega agora não teria com quem jogar.
  if (!characters.some(({ isEnabled, unlock }) => isEnabled && unlock === 'free')) return 'Deixe pelo menos um personagem ligado de graça.';
  if (characters.filter(({ unlock }) => unlock === 'secret').length > 1) return 'Só um personagem pode ser o segredo.';
  if ([...tracks, ...gliders].some(({ unlock }) => unlock === 'secret')) return 'Só um personagem pode ser o segredo, e não uma música ou um paraquedas.';
  const { climbMeet = 100, climbThrow = 110, climbLeave = 180, climbMetres = 200 } = rules;
  if (!(climbMeet < climbThrow && climbThrow < climbLeave && climbLeave + 10 <= climbMetres)) return 'Na subida do segredo, ele aparece, começa a jogar, foge e a subida acaba, nesta ordem, com pelo menos 10 metros entre a fuga e o fim.';
  if ([...characters, ...tracks, ...gliders, ...rules.elementals].some(({ name }) => !name.trim())) return 'Dê um nome a cada personagem, música, paraquedas e elemental.';
  if ([characters, tracks, gliders].some((list) => !list.every(({ key }) => KEY.test(key)) || new Set(list.map(({ key }) => key)).size !== list.length)) return 'Há um personagem, uma música ou um paraquedas repetido na lista.';
  if (CHARACTER_KEYS.some((key) => !characters.some((item) => item.key === key))) return 'Os personagens que vieram com o jogo não podem ser excluídos: desligue os que não quiser.';
  const noSheet = characters.find(({ key }) => !(CHARACTER_KEYS as readonly string[]).includes(key) && !assets[`players/${key}`]);
  if (noSheet) return `Envie a folha de animação de ${noSheet.name}.`;
  const noFile = tracks.find(({ key }) => !assets[`music/${key}`]);
  if (noFile) return `Envie o arquivo da música ${noFile.name}.`;
  const noImage = gliders.find(({ key }) => !assets[`gliders/${key}`]);
  if (noImage) return `Envie a imagem do paraquedas ${noImage.name}.`;
  if (new Set(prizes.items.map(({ key }) => key)).size !== PRIZE_KEYS.length) return 'Envie cada prêmio da pista uma vez.';
  if (new Set(rules.elementals.map(({ key }) => key)).size !== ELEMENTAL_KEYS.length || new Set(shop.items.map(({ coin }) => coin)).size !== 3) return 'Envie cada elemental e cada moeda uma vez.';
  if (rewards.maxPointsPerRun > rewards.maxPointsPerDay) return 'O limite de pontos por partida não pode passar do limite do dia.';
  return null;
}
