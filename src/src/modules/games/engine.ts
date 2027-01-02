/**
 * Motor da corrida infinita. Este arquivo existe igual na API (`modules/games/engine.ts`) e no Elementário (`src/games/engine.ts`): o site joga
 * com ele, e a API refaz a partida com os mesmos toques para saber a pontuação de verdade. Uma mudança em um precisa ser copiada para o outro,
 * com `ENGINE_REVISION` maior, e os testes dos dois conferem isso.
 *
 * Só usa soma, subtração, multiplicação, divisão e raiz: são as contas que dão o mesmo resultado em qualquer navegador. Nada de seno, potência,
 * relógio ou Math.random aqui.
 */
export const ENGINE_REVISION = 10;
/** A mais antiga cujas partidas este motor ainda refaz igual: o painel passa as gravações a partir dela. Sobe quando uma regra muda o que já foi jogado. */
export const OLDEST_REPLAY = 8;
/** Muda só quando a mesma semente passa a dar outra pista: é o que aposenta as gravações dos rivais. */
export const TRACK_REVISION = 7;
export const TICKS_PER_SECOND = 60;
/** Uma partida acaba aqui, mesmo sem erro: 30 minutos. */
export const MAX_TICKS = 30 * 60 * TICKS_PER_SECOND;
/** Pixels do mundo em um metro do placar. */
export const METRE = 50;

/** Em ordem de raridade e de força. A posição é a mesma em `rules.elementals` e em `captured`. */
export const ELEMENTAL_KEYS = ['seta', 'galaxia', 'pimentao', 'doutor', 'banana', 'rocha'] as const;
export type ElementalKey = (typeof ELEMENTAL_KEYS)[number];
const [SETA, GALAXIA, PIMENTAO, DOUTOR, BANANA, ROCHA] = [0, 1, 2, 3, 4, 5];

export interface ElementalRule { key: ElementalKey; /** Chance em relação aos outros. Zero tira do jogo. */ weight: number; /** Pontos por captura. */ points: number; /** Duração do poder. */ seconds: number }
export interface GameRules {
  /** Pixels por segundo. */
  startSpeed: number; maxSpeed: number;
  /** Tempo aproximado até a velocidade máxima. */
  secondsToMax: number;
  /** Altura do primeiro pulo, em pixels. */
  jumpHeight: number;
  /** Tamanho dos buracos, em % do original. Nunca passam do que um pulo simples alcança. */
  gapSize: number;
  /** Chance, em %, de cada espaço livre receber um obstáculo. */
  hazardRate: number;
  /** Chance, em %, de cada plataforma receber moedas. */
  coinRate: number;
  coinPoints: number;
  pointsPerMetre: number;
  /** Segundos, em média, entre um elemental e o próximo. */
  elementalEvery: number;
  elementals: ElementalRule[];
  /** Tamanho de cada fase, em metros. Cada uma tem um cenário, e a mecânica dele. */
  stageMetres: number;
  /** Quanto a pista aperta de uma fase para a outra, em % do original. Zero deixa tudo como na primeira. */
  difficulty: number;
  /** Depois da velocidade máxima, quanto ela ainda cresce por fase, em %. */
  speedGrowth: number;
  /** Pontos por atravessar o portal de uma fase nova. */
  stageBonus: number;
  /** Chance, em % por fase, de cada prêmio de `PRIZE_KEYS` aparecer. No máximo um de cada por corrida. */
  prizes: number[];
  // Os de baixo chegaram nas revisões 4 e 5: uma partida gravada antes não tem, e vale o que desliga cada um.
  /** Até quanto a sequência multiplica o que é coletado. Em 1, não há sequência. */
  comboMax?: number;
  /** Segundos sem coletar nada até a sequência cair um nível. */
  comboSeconds?: number;
  /** Placar por passar raspando em um perigo. */
  closeCall?: number;
  /** Metros entre uma letra de `WORD` e a próxima. Zero tira as letras da pista. */
  letterEvery?: number;
  /** Placar por letra. */
  letterPoints?: number;
  /** Quanto a distância entre as letras cresce a cada palavra completa, em %. Para de crescer na quarta. */
  letterGrowth?: number;
  /** Placar por completar a palavra. Nada o multiplica. */
  wordBonus?: number;
  /** Até quanto a sequência e os elementais, juntos, multiplicam o que é coletado. */
  multiplierMax?: number;
  /** Quantos segundos o rival ainda corre depois do encontro. Zero desliga as invasões, e a palavra só dá o placar. */
  rivalSeconds?: number;
  /** Placar por passar o rival, uma vez por invasão. */
  overtakeBonus?: number;
  /** Placar por continuar de pé quando o rival cai. */
  invasionBonus?: number;
  /** Quem cai mais à frente recebe esta parte dos metros pulados, em %, até `entryMax` por invasão e `entryTotal` por corrida. */
  entryRate?: number;
  entryMax?: number;
  entryTotal?: number;
  /** Metros entre um item de velocidade e o próximo: um acelera, o outro atrasa. Zero tira os dois da pista. */
  gearEvery?: number;
  /** Quanto cada um muda a velocidade, em %, e por quantos segundos. */
  gearPower?: number;
  gearSeconds?: number;
  /** O quanto a pista do rival pode estar à frente ou atrás, em metros. */
  entryReach?: number;
  /** Segundos de cada número da contagem do encontro, e a velocidade dos dois enquanto ela corre, em % da normal. */
  countSeconds?: number;
  arenaSpeed?: number;
  /** Quantas corridas de treino completam a lista de rivais. Só a API usa. */
  trainingRivals?: number;
  // Chegaram na revisão 6.
  /** Tamanho dos obstáculos, em % do original. Um nunca fica maior do que um pulo simples passa. */
  hazardSize?: number;
  /** Espaço livre embaixo do que fica no alto, em pixels: em pé, passa-se por baixo sem encostar. */
  airHeight?: number;
  /** Quantos segundos dura o deslize. Zero tira o botão e as barras da pista. */
  dashSeconds?: number;
  /** Quanto ele acelera, em %, e quantos segundos até poder deslizar de novo. */
  dashPower?: number;
  dashWait?: number;
  /** Quanto as barras, que pedem o deslize, aparecem, em % do original. */
  barRate?: number;
  /** Segundos do voo no card, entre completar a palavra e cair em outra corrida. */
  rideSeconds?: number;
  // Chegou na revisão 7.
  /** Tamanho do personagem, em % do original: o desenho e o corpo que bate e pega as coisas. Entre 75 e 130: fora disso as barras deixam de funcionar. */
  playerSize?: number;
  // Chegaram na revisão 8: a subida do segredo.
  /** Quantos portais seguidos, no ar e deslizando, abrem a subida. Zero a desliga. */
  climbGates?: number;
  /** Metros por segundo para cima, e quanto isso aumenta, em %, até o dono do segredo aparecer. */
  climbSpeed?: number;
  climbRush?: number;
  /** Em que altura, em metros, ele aparece, começa a jogar coisas e foge, e onde a subida acaba. */
  climbMeet?: number;
  climbThrow?: number;
  climbLeave?: number;
  climbMetres?: number;
  /** Segundos entre uma coisa e outra, e os metros por segundo com que caem na tela. */
  climbEvery?: number;
  climbFall?: number;
  /** Metros por segundo para os lados. */
  climbSide?: number;
  // Chegou na revisão 9: antes eram sempre 25.
  /** Placar por atravessar um obstáculo com um elemental de proteção. */
  burnPoints?: number;
  // Chegaram na revisão 10: antes eram fixos, e uma partida gravada sem eles continua valendo o mesmo.
  /** Até quanto os elementais multiplicam os metros e os portais. */
  distanceMax?: number;
  /** Quanto o Embananado e a Rocha do Vazio multiplicam, cada um. */
  bananaPower?: number;
  rochaPower?: number;
  /** Quantas coisas seguidas sobem um nível da sequência. */
  comboStep?: number;
  /** Por quantas coisas contam, na sequência, uma letra, um elemental e um perigo passado raspando. Uma moeda é sempre uma. */
  chainLetter?: number;
  chainElemental?: number;
  chainClose?: number;
  /** Quanto cada portal vale a mais que o anterior, e até quanto um chega a valer. */
  stageBonusStep?: number;
  stageBonusMax?: number;
  /** Quem já tem o segredo pode subir de novo, mas não volta. Só a API diz. */
  isSecretKnown?: boolean;
}

/** Um trecho gravado da corrida de outra pessoa: a pista dela e por onde ela passou, a cada `GHOST_STEP` instantes, em pares de x e y. `isDead` diz que ela caiu no fim dele. */
export interface Rival { seed: number; path: number[]; isDead: boolean }
export const GHOST_STEP = 6;
/** Um trecho corrido numa pista só, em instantes: é o que serve de rival para os outros. */
export interface Stretch { seed: number; from: number; to: number; /** Só vale a partir daqui, onde a pista volta a ser a da semente. */ join: number }
/** O rival da invasão de agora. `index` é o lugar dele na lista da partida. */
export interface Chase { index: number; x: number; y: number; vy: number; tick: number; /** A chegada até o ponto em que a gravação continua: onde ele está em cada instante. */ lead: number[]; at: number;
  /** A gravação acabou: `won` quando ele caiu ali. */ isOver: boolean; isPassed: boolean; isWon: boolean }

/** A subida do segredo. `x` é a distância do meio, e o `y` de tudo é medido dos pés de quem sobe: negativo fica acima. O `homeY` do que cai é onde estava no instante anterior. */
export interface Climb { height: number; x: number; vx: number; host: { x: number; y: number; /** Já está no alto, comemorando. */ isHome: boolean }; drops: Hazard[]; /** Instantes desde a chegada ao alto. */ top: number; wait: number; to: number; draws: number; /** Um instante antes, para o desenho não tremer. */ past: { height: number; x: number; hostX: number; hostY: number } }

/** As letras aparecem uma de cada vez, na ordem. A que passou volta mais à frente: ninguém perde a palavra por um pulo. */
export const WORD = 'FORTCARDS';

/** O que dá para achar na pista e levar para o FortCards. A posição é a mesma em `rules.prizes` e em `prizes` do resultado. */
export const PRIZE_KEYS = ['coupon', 'star', 'card'] as const;

export type PieceSize = 's' | 'm' | 'l';
export const PIECE_WIDTH: Record<PieceSize, number> = { s: 130, m: 168, l: 301 };
export const BIOMES = 5;
/** `moving` sobe e desce; `crumble` cai pouco depois de ser pisada. */
export type PlatformKind = 'solid' | 'moving' | 'crumble';
export interface Platform {
  x: number; y: number; width: number; pieces: PieceSize[]; biome: number; decor: { x: number; kind: 1 | 2 }[]; kind: PlatformKind;
  /** Altura no instante anterior, altura de descanso e ponto do vaivém. */
  before: number; home: number; phase: number;
  /** Instantes desde que alguém pisou, numa `crumble`. */
  age: number; fall: number;
}
/** `air` fica no alto, e quem pula bate; `drone` sobe e desce; `roller` vem rolando ao encontro de quem corre; `bar` fica na altura do peito, e pede o deslize ou o pulo duplo. */
export type HazardKind = 'low' | 'tall' | 'air' | 'drone' | 'roller' | 'bar';
export interface Hazard { x: number; y: number; width: number; height: number; kind: HazardKind; biome: number; isGone: boolean; homeX: number; homeY: number; phase: number; /** A menor folga com que a pessoa passou por ele, no ar. */ gap?: number }
export interface Coin { x: number; y: number; isGone: boolean }
/** Qual letra ela é depende de quantas a pessoa já tem: ver `letter`. */
export interface Letter { x: number; y: number; isGone: boolean }
export interface Elemental { x: number; y: number; kind: number; isGone: boolean }
export interface Prize { x: number; y: number; kind: number; isGone: boolean }
/** Trampolins e esteiras de turbo: basta passar correndo por cima. */
export interface Prop { x: number; y: number; kind: 'spring' | 'pad'; biome: number; isGone: boolean }
/** Item de velocidade: o 0 acelera e o 1 atrasa quem pega. */
export interface Gear { x: number; y: number; kind: 0 | 1; isGone: boolean }
/** O portal que abre uma fase. */
export interface Gate { x: number; y: number; stage: number; isGone: boolean }
/** O que aconteceu neste instante, para o site tocar sons e efeitos. */
export type GameEvent = { type: 'jump' | 'doubleJump' | 'land' | 'coin' | 'burn' | 'hurt' | 'rescue' | 'dead' | 'spring' | 'boost' | 'crumble' | 'word' | 'landing' | 'invasion' | 'go' | 'overtake' | 'victory' | 'escape' | 'fast' | 'slow' | 'dash' | 'climb' | 'meet' | 'throw' | 'secret' | 'trap'; x: number; y: number }
  | { type: 'elemental' | 'prize'; x: number; y: number; kind: number } | { type: 'stage'; x: number; y: number; stage: number }
  | { type: 'entry'; x: number; y: number; points: number; metres: number } | { type: 'count'; x: number; y: number; left: number }
  | { type: 'letter'; x: number; y: number; letter: number } | { type: 'close'; x: number; y: number; points: number } | { type: 'combo'; x: number; y: number; level: number };
export interface RunResult { ticks: number; score: number; metres: number; coins: number; captured: number[]; stage: number; prizes: number[]; isDead: boolean; cause: 'fall' | 'hazard' | null;
  /** Do que o placar é feito: o caminho e os portais, o que foi coletado e os perigos passados raspando. Somam o placar. */
  distance: number; haul: number; style: number; /** O maior nível da sequência. */ combo: number; /** Letras pegas e palavras completas. */ letters: number; words: number; /** De cada rival, a soma de `INVADED`: zero não foi invadido. */ invaded: number[]; /** A subida do segredo: um dos valores de `SECRET`. */ secret: number }
/** Não entrou, entrou ou chegou ao alto. */
export const SECRET = { none: 0, found: 1, done: 2 } as const;

/** O que aconteceu com um rival. */
export const INVADED = { met: 1, passed: 2, won: 4 } as const;

/** O corpo que bate nos perigos, em pé e deslizando: o desenho é um pouco maior, e raspar não machuca. Para pegar coisas vale o desenho todo, dos pés ao alto da cabeça (`head`, e `lowHead` no deslize). */
export const PLAYER = { width: 40, height: 130, low: 70, head: 163, lowHead: 88 };
/** Quanto cada coisa alcança além do corpo, para os lados, para cima da cabeça e para baixo dos pés. */
const GRAB = { coin: [40, 16, 16], elemental: [48, 30, 28], prize: [46, 28, 26], gear: [46, 24, 24], letter: [50, 24, 30] } as const;
/** Altura do chão da fenda, que segura quem cairia. */
export const BRIDGE_Y = 560;
const DEATH_Y = 700;
const GRAVITY = 0.75;
/** No Vazio tudo cai devagar. */
const VOID_GRAVITY = 0.56;
const [FOREST, DESERT, ICE, VOID, TECH] = [0, 1, 2, 3, 4];
/** O gelo escorrega. */
const ICE_SPEED = 1.08;
/** O quanto a velocidade ainda passa da máxima, no fim. */
const MAX_GROWTH = 0.35;
const TOP_Y = 330;
const BOTTOM_Y = 510;
const FIRST_PLATFORM = 1600;
const AHEAD = 2600;
const BEHIND = 700;
const SPRING_HEIGHT = 1.9;
const BOOST_TICKS = 50;
const BOOST_SPEED = 0.45;
const CRUMBLE_TICKS = 16;
const MOVE = { height: 40, period: 900 };
/** Quanto o `drone` sobe além do `airHeight`: quem passa embaixo dele no alto tem folga. */
const DRONE = { extra: 30, period: 1300 };
/** Os tamanhos originais, largura e altura. */
const SIZES: Record<HazardKind, readonly [number, number]> = { low: [54, 38], tall: [42, 66], air: [50, 46], drone: [50, 40], roller: [50, 50], bar: [64, 54] };
/** Espaço embaixo de uma barra: só quem desliza cabe. */
export const BAR_Y = 92;
const BAR_HEIGHT = 70;
/** Instantes de folga para pular um obstáculo com um pulo simples. */
const JUMP_SLACK = 8;
const ROLL = { from: 900, speed: 0.35 };
/** Em qual fase a pista já está no máximo da dificuldade, com 100%. */
const HARDEST_STAGE = 9;
/** Prêmios só depois da primeira fase: recomeçar até achar um não compensa. */
const FIRST_PRIZE_STAGE = 1;
const COYOTE = 6;
const BUFFER = 8;
const MAGNET = 230;
const MAX_SHIELDS = 2;
/** Sem o ajuste, o que vale atravessar um obstáculo. */
const BURN_POINTS = 25;
/** Sem o ajuste, o teto do multiplicador. */
const MULTIPLIER_MAX = 6;
const SAFE_TICKS = 100;
/** Sem o ajuste, quantas coisas seguidas sobem um nível da sequência. */
const COMBO_STEP = 10;
/** Folga, em pixels, que ainda é raspar. */
const CLOSE_GAP = 26;
/** O voo no card. Segurar sobe e soltar desce, dentro de `range` para cada lado. A corrida espera: nada é percorrido nem coletado, e o caminho não muda nada. */
export const RIDE = { range: 150, force: 0.4, speed: 7, /** Instantes até o card obedecer: primeiro ele sai do chão. */ lead: 30 };
/** Quem volta para a mesma pista não cai no primeiro buraco. */
const LANDING_TICKS = 150;
/**
 * O encontro: o infinito se abre (`open`), quem invade cai de `drop` pixels ao lado do rival e a contagem começa. Os dois correm devagar
 * numa reta sem perigos, aceleram juntos por `ramp` e ainda têm `flat` antes de a pista dele continuar.
 */
export const ARENA = { open: 40, drop: 420, ramp: 30, flat: 40, beside: 80 };
/** Quando os pés tocam o chão. */
export const ARENA_LAND = ARENA.open + 33;
/** A subida: até onde se vai para os lados, a força, os instantes do clarão, de onde o dono do segredo vem e onde fica, e em quanto espaço a subida freia. */
export const CLIMB = { range: 170, force: 0.5, lead: 40, below: 420, up: 430, ease: 600, /** Onde cada um fica no alto. */ stand: -70, home: 85, /** Instantes no alto: até a armadilha, e até voltar para a pista. */ trap: 70, cheer: 220, out: 26 };
/** O que cai: tudo o que elimina na pista, menos as barras. */
const DROPS: readonly HazardKind[] = ['low', 'tall', 'air', 'drone', 'roller'];
/** Quantas palavras ainda afastam as letras. */
const GROWING_WORDS = 3;

/** mulberry32: a mesma sequência para a mesma semente. */
function randomizer(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value = (value + Math.imul(value ^ (value >>> 7), value | 61)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** Vaivém de -1 a 1, em linha reta: o motor não usa seno. */
function sway(value: number): number {
  const part = value - Math.floor(value);
  return part < 0.5 ? 4 * part - 1 : 3 - 4 * part;
}

/** Os trechos da pista. `from` é a fase em que passam a aparecer; no cenário `home` aparecem desde sempre, e mais. */
export const SECTIONS = [
  { name: 'plain', from: 0, weight: 3, home: -1 }, { name: 'stairs', from: 0, weight: 2, home: FOREST }, { name: 'routes', from: 0, weight: 2, home: FOREST }, { name: 'spring', from: 0, weight: 2, home: FOREST },
  { name: 'stones', from: 1, weight: 2, home: VOID }, { name: 'rollers', from: 2, weight: 1.5, home: DESERT }, { name: 'crumble', from: 2, weight: 1.5, home: DESERT }, { name: 'boostway', from: 1, weight: 1.2, home: TECH },
  { name: 'movers', from: 3, weight: 1.5, home: ICE }, { name: 'gauntlet', from: 3, weight: 1.5, home: ICE }, { name: 'mines', from: 4, weight: 1.5, home: VOID }, { name: 'bars', from: 1, weight: 1.6, home: TECH }, { name: 'drones', from: 5, weight: 1.5, home: TECH },
] as const;
export type SectionName = (typeof SECTIONS)[number]['name'];

const isNear = (at: number, range: number) => (item: { x: number }) => item.x > at - range && item.x < at + range;

export class GameRun {
  tick = 0;
  /** Meio do personagem e linha dos pés. */
  x = 200;
  y = TOP_Y + 90;
  vy = 0;
  isGrounded = true;
  shields = 0;
  /** Instantes que restam do poder de cada elemental. */
  readonly power: number[] = ELEMENTAL_KEYS.map(() => 0);
  /** Sem dano logo depois de um resgate. */
  safe = 0;
  isDead = false;
  cause: RunResult['cause'] = null;
  coinCount = 0;
  readonly captured: number[] = ELEMENTAL_KEYS.map(() => 0);
  platforms: Platform[] = [];
  hazards: Hazard[] = [];
  coins: Coin[] = [];
  elementals: Elemental[] = [];
  prizes: Prize[] = [];
  props: Prop[] = [];
  gates: Gate[] = [];
  gears: Gear[] = [];
  /** A fase em que a pessoa está. A primeira é a zero. */
  stage = 0;
  /** Instantes que restam do turbo. */
  boost = 0;
  readonly found: number[] = PRIZE_KEYS.map(() => 0);
  letters: Letter[] = [];
  /** Letras pegas e palavras completas na partida inteira. */
  letterCount = 0;
  words = 0;
  /** A subida no card e o encontro com o rival: fora de `null`, a corrida espera. `phaseTick` conta os instantes dela. */
  phase: 'rise' | 'arena' | 'climb' | null = null;
  phaseTick = 0;
  /** Quanto quem voa está acima ou abaixo do caminho do card. */
  ride = { y: 0, vy: 0 };
  /** Instantes que restam do deslize, e até poder deslizar de novo. */
  dash = 0;
  dashWait = 0;
  /** O item de velocidade em uso e quanto falta para acabar. */
  gear = { kind: 0 as Gear['kind'], ticks: 0 };
  chase: Chase | null = null;
  readonly invaded: number[];
  readonly stretches: Stretch[] = [];
  private stretch: Stretch | null;
  /** Coisas coletadas em sequência, e quanto falta para ela cair. */
  chain = 0;
  chainTicks = 0;
  bestCombo = 1;
  events: GameEvent[] = [];
  /** Em quantos instantes a pessoa chegaria ao próximo perigo quando pulou do chão. Quem joga varia; um robô, quase nada. */
  readonly leads: number[] = [];

  climb: Climb | null = null;
  secret: number = SECRET.none;
  /** Portais seguidos atravessados no ar e deslizando. */
  private streak = 0;

  private points = 0;
  private haul = 0;
  private style = 0;
  private landing = 0;
  /** A aceleração depois do encontro. */
  private warm = 0;
  /** O quanto a pista andou sem a pessoa correr. Pode ser negativo. */
  private skipped = 0;
  private entry = 0;
  private portals = 0;
  /** A contagem do encontro, em instantes, e a velocidade durante ela. */
  private readonly count: number;
  private readonly slow: number;
  private readonly farthest: number;
  /** Quanto cada tipo de obstáculo cresce. */
  private readonly sizes: Record<HazardKind, number>;
  private readonly airY: number;
  private readonly body: { size: number; width: number; height: number; low: number; head: number; lowHead: number };
  private nextGear: number;
  private gearCount = 0;
  private nextLetter: number;
  private isHigh = false;
  private jumps = 0;
  private airTicks = 0;
  private buffered = 0;
  private isHolding = false;
  private random: () => number;
  private readonly jumpSpeed: number;
  private readonly start: number;
  private readonly top: number;
  private readonly rampLength: number;
  private readonly stageLength: number;
  private nextElemental: number;
  /** Só um pulo da pessoa é encurtado ao soltar: o do trampolim e o do escudo, não. */
  private canCut = false;
  private floor: Platform | null = null;
  // O que já foi construído da pista: onde ela acaba, em que altura e de onde se pula para o próximo pedaço.
  private edge = 0;
  private level: number;
  private leap = { x: 0, y: 0 };
  private lastStage = 0;
  private lastSection: SectionName = 'plain';
  private effort = 0;
  /** Os prêmios têm um sorteio à parte: mudar as chances não muda a pista. */
  private readonly luck: () => number;
  private readonly drawn: boolean[] = PRIZE_KEYS.map(() => false);
  private due: number[] = [];

  /** Com `only`, a pista tem só um tipo de trecho: é o que o guia mostra e o que os testes conferem um a um. */
  constructor(readonly rules: GameRules, private seed: number, private readonly only?: SectionName, private readonly rivals: readonly Rival[] = []) {
    this.invaded = rivals.map(() => 0);
    this.stretch = { seed, from: 0, to: 0, join: 0 };
    this.random = randomizer(seed);
    this.luck = randomizer(seed ^ 0x5bd1e995);
    this.stageLength = Math.max(20, rules.stageMetres) * METRE;
    this.level = this.y;
    this.count = Math.max(1, Math.round((rules.countSeconds ?? 0.75) * TICKS_PER_SECOND));
    this.slow = Math.max(0.05, Math.min(1, (rules.arenaSpeed ?? 35) / 100));
    this.farthest = (rules.entryReach ?? 500) * METRE;
    this.start = rules.startSpeed / TICKS_PER_SECOND;
    this.top = Math.max(rules.startSpeed, rules.maxSpeed) / TICKS_PER_SECOND;
    this.rampLength = Math.max(1, (rules.startSpeed + Math.max(rules.startSpeed, rules.maxSpeed)) / 2 * rules.secondsToMax);
    this.jumpSpeed = Math.sqrt(2 * GRAVITY * rules.jumpHeight);
    const size = Math.max(75, Math.min(130, rules.playerSize ?? 100)) / 100;
    this.body = { size, width: PLAYER.width * size, height: PLAYER.height * size, low: PLAYER.low * size, head: PLAYER.head * size, lowHead: PLAYER.lowHead * size };
    this.airY = Math.max(this.body.height + 5, rules.airHeight ?? 175);
    this.sizes = { low: this.fit('low'), tall: this.fit('tall'), air: this.wanted, drone: this.fit('drone'), roller: this.fit('roller'), bar: Math.min(1.6, this.wanted) };
    this.nextElemental = FIRST_PLATFORM * 0.75;
    this.nextLetter = rules.letterEvery ? FIRST_PLATFORM * 0.75 : Infinity;
    this.nextGear = rules.gearEvery ? FIRST_PLATFORM * 1.5 : Infinity;
    this.append(this.platform(0, this.y, only ? FIRST_PLATFORM / 2 : FIRST_PLATFORM));
    this.fill();
  }

  get score(): number { return Math.floor(this.points + this.haul + this.style); }
  /** O que a pessoa correu. A pista pode estar em outro ponto depois de uma invasão. */
  get metres(): number { return Math.floor((this.x - 200 - this.skipped) / METRE); }
  stageAt(x: number): number { return Math.floor(Math.max(0, x) / this.stageLength); }
  biomeAt(x: number): number { return this.stageAt(x) % BIOMES; }
  gravityAt(x: number): number { return this.biomeAt(x) === VOID ? VOID_GRAVITY : GRAVITY; }
  /**
   * Pixels por instante, sem o turbo. Depende só da distância: o caminho é o mesmo para a mesma semente, jogue como jogar.
   * Cada fase começa com um respiro e acelera até o portal seguinte, e o conjunto continua subindo depois da velocidade máxima.
   */
  speedAt(x: number): number {
    const at = Math.max(0, x);
    const base = this.start + (this.top - this.start) * Math.min(1, at / this.rampLength);
    const growth = 1 + Math.min(MAX_GROWTH, Math.max(0, at - this.rampLength) / this.stageLength * this.rules.speedGrowth / 100);
    const stage = this.stageAt(at);
    const part = at / this.stageLength - stage;
    const breath = stage > 0 && part < 0.1 ? 1.05 - part : 0.95 + part * 0.1;
    return base * growth * breath * (stage % BIOMES === ICE ? ICE_SPEED : 1);
  }
  get multiplier(): number { return (this.power[BANANA] ? this.rules.bananaPower ?? 2 : 1) * (this.power[ROCHA] ? this.rules.rochaPower ?? 3 : 1); }
  /** O que os elementais multiplicam no caminho, com o teto dele. */
  get distanceWorth(): number { return Math.min(this.rules.distanceMax ?? Infinity, this.multiplier); }
  /** Quanto vale o portal de número `count` da corrida. */
  gateBonus(count: number): number {
    const { stageBonus, stageBonusStep = 0, stageBonusMax = Infinity } = this.rules;
    return Math.max(stageBonus, Math.min(stageBonusMax, stageBonus + stageBonusStep * (count - 1)));
  }
  private get comboStep(): number { return Math.max(1, this.rules.comboStep ?? COMBO_STEP); }
  /** O nível da sequência multiplica só o que é coletado, e não o caminho. */
  get combo(): number { return Math.min(Math.max(1, this.rules.comboMax ?? 1), 1 + Math.floor(this.chain / this.comboStep)); }
  /** Quantas letras da palavra atual a pessoa já tem. A próxima é `WORD[letter]`. */
  get letter(): number { return this.letterCount % WORD.length; }
  /** O que a sequência e os elementais multiplicam, juntos, com o teto. */
  get worth(): number { return Math.min(this.rules.multiplierMax ?? MULTIPLIER_MAX, this.multiplier * this.combo); }
  has(kind: number): boolean { return this.power[kind] > 0; }

  press(): void {
    this.isHolding = true;
    if (this.phase) return;
    if (!this.jump()) this.buffered = BUFFER;
  }

  release(): void {
    this.isHolding = false;
    // Soltar cedo encurta o pulo.
    if (this.canCut && this.vy < -this.jumpSpeed * 0.45) this.vy = -this.jumpSpeed * 0.45;
  }

  toggle(): void { if (this.isHolding) this.release(); else this.press(); }

  /** O deslize: abaixa e dá um impulso. No ar, também segura a queda por um instante. */
  slide(): boolean {
    if (this.isDead || this.phase || this.dash > 0 || this.dashWait > 0 || !this.rules.dashSeconds) return false;
    this.dash = Math.max(1, Math.round(this.rules.dashSeconds * TICKS_PER_SECOND));
    this.dashWait = this.dash + Math.round((this.rules.dashWait ?? 0) * TICKS_PER_SECOND);
    if (this.vy > 0) this.vy = 0;
    this.events.push({ type: 'dash', x: this.x, y: this.y });
    return true;
  }
  /** A altura do corpo agora. */
  get bodyHeight(): number { return this.dash > 0 ? this.body.low : this.body.height; }
  /** O tamanho do personagem, em relação ao original. */
  get bodySize(): number { return this.body.size; }
  /** Ele só levanta depois que a barra passou. */
  private slip(): void {
    if (this.dashWait > 0) this.dashWait -= 1;
    if (!this.dash) return;
    if (this.dash > 1 || !this.hazards.some(({ x, y, width, kind, isGone }) => kind === 'bar' && !isGone && x < this.x + this.body.width && x + width > this.x - this.body.width && y < this.y && y > this.y - this.body.height)) this.dash -= 1;
  }

  private jump(): boolean {
    if (this.isDead) return true;
    const boost = this.power[SETA] ? 1.18 : 1;
    if (this.isGrounded || (this.jumps === 0 && this.airTicks <= COYOTE)) {
      this.leads.push(this.lead());
      this.vy = -this.jumpSpeed * boost;
      this.jumps = 1;
      this.events.push({ type: 'jump', x: this.x, y: this.y });
    } else {
      // Quem caiu sem pular só tem o pulo do ar.
      if (this.jumps === 0) this.jumps = 1;
      if (this.jumps >= (this.power[SETA] ? 3 : 2)) return false;
      this.vy = -this.jumpSpeed * 0.92 * boost;
      this.jumps += 1;
      this.events.push({ type: 'doubleJump', x: this.x, y: this.y });
    }
    this.isGrounded = false;
    this.dash = 0;
    this.canCut = true;
    this.buffered = 0;
    return true;
  }

  private lead(): number {
    let near = this.x + 100000;
    for (const { x, width } of this.platforms) if (x <= this.x && x + width > this.x) near = x + width;
    for (const { x, isGone } of this.hazards) if (!isGone && x > this.x && x < near) near = x;
    return (near - this.x) / this.speedAt(this.x);
  }

  step(): void {
    if (this.isDead) return;
    this.tick += 1;
    if (this.phase) { this.travel(); return; }
    const gear = this.gear.ticks > 0 ? (this.gear.kind ? -1 : 1) * (this.rules.gearPower ?? 0) / 100 : 0;
    const speed = this.speedAt(this.x) * (1 + BOOST_SPEED * Math.min(1, this.boost / 15)) * (1 + gear) * (this.dash > 0 ? 1 + (this.rules.dashPower ?? 0) / 100 : 1) * (this.warm > 0 ? this.warmth(ARENA.ramp - this.warm) : 1);
    this.slip();
    if (this.boost > 0) this.boost -= 1;
    if (this.gear.ticks > 0) this.gear.ticks -= 1;
    if (this.warm > 0) this.warm -= 1;
    this.x += speed;
    this.move();
    const before = this.y;
    this.points += speed / METRE * this.rules.pointsPerMetre * this.distanceWorth;
    this.vy += this.gravityAt(this.x);
    this.y += this.vy;
    this.land(before);
    if (this.buffered > 0) {
      this.buffered -= 1;
      if (this.isGrounded) {
        this.jump();
        if (!this.isHolding) this.release();
      }
    }
    if (this.y > DEATH_Y) this.fall();
    if (this.isDead) return;
    this.pass();
    if (this.phase) return;
    this.touch();
    if (this.isDead || this.phase) return;
    this.expire();
    if (this.safe > 0) this.safe -= 1;
    if (this.landing > 0) this.landing -= 1;
    if (this.stretch && this.stretch.from < 0 && this.x >= this.stretch.join) this.stretch.from = this.tick;
    this.pursue();
    this.cool();
    this.fill();
  }

  /** Soma ao que foi coletado, com a sequência, e a faz andar `steps`. */
  private collect(points: number, steps = 1): void {
    this.haul += points * this.worth;
    this.extend(steps);
  }
  private extend(steps: number): void {
    if ((this.rules.comboMax ?? 1) <= 1) return;
    const before = this.combo;
    this.chain = Math.min(this.chain + steps, this.comboStep * this.rules.comboMax!);
    this.chainTicks = Math.round((this.rules.comboSeconds ?? 5) * TICKS_PER_SECOND);
    if (this.combo <= before) return;
    if (this.combo > this.bestCombo) this.bestCombo = this.combo;
    this.events.push({ type: 'combo', x: this.x, y: this.y, level: this.combo });
  }
  /** Sem coletar, a sequência cai um nível de cada vez. */
  private cool(): void {
    if (!this.chain) return;
    this.chainTicks -= 1;
    if (this.chainTicks > 0) return;
    this.chain = Math.max(0, (this.combo - 2) * this.comboStep);
    this.chainTicks = Math.round((this.rules.comboSeconds ?? 5) * TICKS_PER_SECOND);
  }

  // Invasão ----------------------------------------------------------------------------------------------------

  /** A palavra completa: quem corre sobe em um card, some no clarão e cai na corrida de outra pessoa. */
  private takeOff(): void {
    this.words += 1;
    this.haul += this.rules.wordBonus ?? 0;
    this.events.push({ type: 'word', x: this.x, y: this.y });
    this.ride = { y: 0, vy: 0 };
    this.suspend('rise');
  }

  /** A corrida espera: o que estava em andamento na pista acaba aqui. */
  private suspend(phase: 'rise' | 'climb'): void {
    this.closeStretch();
    this.phase = phase;
    this.phaseTick = 0;
    this.dash = 0;
    this.chase = null;
    this.isGrounded = false;
    this.floor = null;
    this.canCut = false;
    this.vy = 0;
    this.buffered = 0;
    this.boost = 0;
    this.gear.ticks = 0;
  }

  /** Um instante da subida ou do encontro: sem controle, sem metros, sem coleta e com os poderes parados. */
  private travel(): void {
    this.phaseTick += 1;
    if (this.phase === 'climb') { this.ascend(); return; }
    if (this.phase === 'rise') {
      const vy = Math.max(-RIDE.speed, Math.min(RIDE.speed, this.ride.vy + (this.phaseTick <= RIDE.lead ? 0 : this.isHolding ? -RIDE.force : RIDE.force)));
      const y = Math.max(-RIDE.range, Math.min(RIDE.range, this.ride.y + vy));
      this.ride = { y, vy: y === this.ride.y + vy ? vy : 0 };
      if (this.phaseTick >= this.rideTicks) this.arrive();
      return;
    }
    const chase = this.chase!;
    const from = this.x;
    this.haunt(chase);
    this.x = chase.x - ARENA.beside;
    this.skipped += this.x - from;
    this.move();
    if (this.phaseTick > ARENA.open && !this.isGrounded) {
      this.vy += GRAVITY;
      this.y += this.vy;
      if (this.y >= chase.y) { this.y = chase.y; this.vy = 0; this.isGrounded = true; this.events.push({ type: 'land', x: this.x, y: this.y }); }
    }
    const counted = this.phaseTick - ARENA_LAND;
    if (counted >= 0 && counted < 3 * this.count && counted % this.count === 0) this.events.push({ type: 'count', x: this.x, y: this.y, left: 3 - counted / this.count });
    if (this.phaseTick >= this.arenaTicks) this.go();
  }

  /** Depois do clarão: o encontro com um rival ou, sem nenhum que sirva, a mesma pista. */
  private arrive(): void {
    const from = this.x;
    if (this.meet()) {
      this.phase = 'arena';
      this.phaseTick = 0;
      this.jumps = 0;
      this.airTicks = COYOTE + 1;
      const chase = this.chase!;
      this.x = chase.x - ARENA.beside;
      this.y = chase.y - ARENA.drop;
      this.skipped += this.x - from;
      const [ahead, left] = [Math.floor(Math.max(0, this.x - from) / METRE), Math.max(0, (this.rules.entryTotal ?? 0) - this.entry)];
      const points = Math.min(Math.floor(ahead * (this.rules.entryRate ?? 0) / 100), this.rules.entryMax ?? 0, left);
      this.entry += points;
      this.style += points;
      this.events.push({ type: 'invasion', x: this.x, y: this.y });
      if (points) this.events.push({ type: 'entry', x: this.x, y: this.y, points, metres: ahead });
      return;
    }
    this.back();
    this.respell(this.x + 400);
  }

  /** De volta à mesma pista, no ponto em que ela parou. */
  private back(): void {
    this.phase = null;
    this.launch(110);
    this.landing = LANDING_TICKS;
    this.stretch = { seed: this.seed, from: -1, to: 0, join: this.x + 60 * this.speedAt(this.x) };
    this.events.push({ type: 'landing', x: this.x, y: this.y });
  }

  // Segredo ----------------------------------------------------------------------------------------------------

  /** A tela clareia e quem corre passa a subir. Uma vez por corrida. Nada daqui vale placar nem metros. */
  startClimb(): void {
    this.secret = SECRET.found;
    this.suspend('climb');
    this.climb = { height: 0, x: 0, vx: 0, host: { x: 0, y: CLIMB.below, isHome: false }, drops: [], top: 0, wait: 0, to: 0, draws: 0, past: { height: 0, x: 0, hostX: 0, hostY: CLIMB.below } };
    this.events.push({ type: 'climb', x: this.x, y: this.y });
  }

  /** Um sorteio à parte, sem estado fora da subida: ela não muda a pista que vem depois. */
  private draw(climb: Climb): number { climb.draws += 1; return randomizer((this.seed ^ 0x2545f491) + climb.draws * 7919)(); }

  private ascend(): void {
    const climb = this.climb!;
    const { climbSpeed = 8, climbRush = 200, climbMeet = 100, climbThrow = 110, climbLeave = 180, climbMetres = 200, climbSide = 7 } = this.rules;
    climb.past = { height: climb.height, x: climb.x, hostX: climb.host.x, hostY: climb.host.y };
    if (climb.top) { this.summit(climb); return; }
    const [meet, start, leave, total] = [climbMeet * METRE, climbThrow * METRE, climbLeave * METRE, climbMetres * METRE];
    const before = climb.height;
    const rush = 1 + (climbRush / 100 - 1) * Math.min(1, Math.max(0, (meet - before) / CLIMB.ease));
    climb.height = Math.min(total, before + climbSpeed * METRE / TICKS_PER_SECOND * rush * Math.min(1, this.phaseTick / CLIMB.lead) * Math.max(0.12, Math.min(1, (total - before) / CLIMB.ease)));
    const left = total - climb.height;
    if (before < meet && climb.height >= meet) this.events.push({ type: 'meet', x: this.x + climb.x, y: this.y });

    // Perto do alto, e sem mais nada caindo, a pessoa vai sozinha para o lugar dela.
    if (climb.height > leave && !climb.drops.length && left < CLIMB.ease) { climb.x += (CLIMB.stand - climb.x) * 0.06; climb.vx = 0; }
    else if (this.phaseTick > CLIMB.lead) {
      const fastest = climbSide * METRE / TICKS_PER_SECOND;
      const vx = Math.max(-fastest, Math.min(fastest, climb.vx + (this.isHolding ? CLIMB.force : -CLIMB.force)));
      const x = Math.max(-CLIMB.range, Math.min(CLIMB.range, climb.x + vx));
      climb.vx = x === climb.x + vx ? vx : 0;
      climb.x = x;
    }

    const { host } = climb;
    if (climb.height < start) {
      const part = Math.max(0, climb.height - meet) / Math.max(1, start - meet);
      host.y = CLIMB.below - part * part * (3 - 2 * part) * (CLIMB.below + CLIMB.up);
      climb.wait = this.throwTicks;
    } else if (climb.height < leave) { host.y = -CLIMB.up; this.hurl(climb); } else {
      const gone = (climb.height - leave) * (climb.height - leave) / 250;
      host.y = -CLIMB.up - gone;
      if (gone > 600) host.isHome = true;
    }
    this.drop(climb, 1);
    if (this.isDead || left > 0) {
      if (host.isHome) { host.x = CLIMB.home; host.y = -left; }
      return;
    }
    climb.top = 1;
    climb.drops = [];
    climb.x = CLIMB.stand;
    climb.vx = 0;
    climb.host = { x: CLIMB.home, y: 0, isHome: true };
    this.secret = SECRET.done;
    this.events.push({ type: 'secret', x: this.x + climb.x, y: this.y });
  }

  /** Entre uma coisa e outra, sempre dá tempo de a primeira passar inteira e de sair do caminho da segunda: nenhum ajuste deixa a subida impossível. */
  private get throwTicks(): number {
    const sizes = DROPS.map((kind) => this.boxOf(kind));
    const [wide, tall] = [Math.max(...sizes.map(({ width }) => width)), Math.max(...sizes.map(({ height }) => height))];
    const least = ((this.body.height + tall) / (this.rules.climbFall ?? 7) + (this.body.width + wide) / (this.rules.climbSide ?? 7)) * TICKS_PER_SECOND / METRE + 10;
    return Math.ceil(Math.max(least, (this.rules.climbEvery ?? 1) * TICKS_PER_SECOND));
  }

  /** Anda até o ponto sorteado e solta. Metade das vezes o ponto é onde a pessoa está: ficar parado não serve. */
  private hurl(climb: Climb): void {
    const { host } = climb;
    host.x += (climb.to - host.x) / Math.max(1, climb.wait);
    climb.wait -= 1;
    if (climb.wait > 0) return;
    climb.drops.push(this.dropAt(climb, DROPS[Math.floor(this.draw(climb) * DROPS.length)], host.x, host.y));
    this.events.push({ type: 'throw', x: this.x + host.x, y: this.y + host.y });
    climb.wait = this.throwTicks;
    climb.to = this.draw(climb) < 0.5 ? climb.x : (this.draw(climb) * 2 - 1) * CLIMB.range;
  }
  private dropAt(climb: Climb, kind: HazardKind, centre: number, y: number): Hazard {
    const { width, height } = this.boxOf(kind);
    return { x: centre - width / 2, y, width, height, kind, biome: Math.floor(this.draw(climb) * BIOMES), isGone: false, homeX: centre - width / 2, homeY: y, phase: 0 };
  }
  /** Tudo cai um instante. Aqui nenhum poder nem escudo protege. */
  private drop(climb: Climb, times: number): void {
    const fall = (this.rules.climbFall ?? 7) * METRE / TICKS_PER_SECOND * times;
    for (const item of climb.drops) { item.homeY = item.y; item.y += fall; }
    climb.drops = climb.drops.filter(({ y, height }) => y - height < CLIMB.below);
    const reach = this.body.width / 2;
    if (climb.drops.some(({ x, y, width, height }) => x < climb.x + reach && x + width > climb.x - reach && y - height < 0 && y > -this.body.height)) this.die('hazard');
  }

  /** No alto. Quem descobre agora volta para a pista; quem já sabia é eliminado por uma chuva que cobre a largura toda. */
  private summit(climb: Climb): void {
    climb.top += 1;
    if (!this.rules.isSecretKnown) {
      if (climb.top >= CLIMB.cheer) { this.climb = null; this.back(); }
      return;
    }
    if (climb.top === CLIMB.trap) {
      const { width } = this.boxOf('roller');
      for (let row = 0; row < 3; row += 1) for (let x = -CLIMB.range - 2 * width; x <= CLIMB.range + 2 * width; x += width) climb.drops.push(this.dropAt(climb, 'roller', x, -760 - row * 170 - this.draw(climb) * 130));
      this.events.push({ type: 'trap', x: this.x + climb.x, y: this.y });
    }
    this.drop(climb, 2);
  }

  /** Já! Os dois aceleram juntos. */
  private go(): void {
    this.phase = null;
    this.warm = ARENA.ramp;
    this.safe = SAFE_TICKS;
    this.floor = this.platforms[0];
    this.events.push({ type: 'go', x: this.x, y: this.y });
    this.fill();
  }

  /** O número da contagem do encontro, ou zero. */
  get countLeft(): number { return this.phase === 'arena' && this.phaseTick >= ARENA_LAND ? Math.ceil((this.arenaTicks - this.phaseTick) / this.count) : 0; }
  /** Quanto dura o voo. */
  get rideTicks(): number { return Math.max(30, Math.round((this.rules.rideSeconds ?? 4) * TICKS_PER_SECOND)); }
  /** Quando a corrida é liberada. */
  private get arenaTicks(): number { return ARENA_LAND + 3 * this.count; }
  /** Quanto da velocidade já voltou, `tick` instantes depois do "já". */
  private warmth(tick: number): number { return this.slow + (1 - this.slow) * (tick + 1) / ARENA.ramp; }

  private closeStretch(): void {
    if (this.stretch && this.stretch.from >= 0) this.stretches.push({ ...this.stretch, to: this.tick });
    this.stretch = null;
  }

  /**
   * Procura o encontro: um instante em que um rival corria no chão firme, `rivalSeconds` antes do fim dele e a no máximo `this.farthest` daqui. Quem corre
   * perto ou à frente vem antes; os outros só entram quando não há nenhum.
   */
  private meet(): boolean {
    if (!this.rules.rivalSeconds || this.only) return false;
    const left = Math.ceil(this.rules.rivalSeconds * TICKS_PER_SECOND / GHOST_STEP);
    const options = this.rivals.map(({ path }, index) => {
      let at = path.length / 2 - 1 - left;
      while (at >= 0 && path[at * 2] > this.x + this.farthest) at -= 1;
      return { index, at };
    }).filter(({ index, at }) => !this.invaded[index] && at > 0 && this.rivals[index].path[at * 2] > this.x - this.farthest);
    const isAhead = ({ index, at }: { index: number; at: number }) => this.rivals[index].path[at * 2] > this.x - this.farthest * 0.3;
    for (const { index, at } of [...options.filter(isAhead), ...options.filter((item) => !isAhead(item))]) if (this.adopt(index, at)) return true;
    return false;
  }

  /** Passa para a pista do rival, com a reta do encontro no lugar do que ele já tinha corrido. Falso quando ele não pisou em nenhum chão que sirva. */
  private adopt(index: number, latest: number): boolean {
    const { seed, path } = this.rivals[index];
    const other = new GameRun({ ...this.rules, letterEvery: 0 }, seed);
    while (other.edge < path[latest * 2] + AHEAD) other.section();
    let floor: Platform | undefined;
    let at = latest;
    for (; at > 0; at -= 1) {
      const [x, y] = [path[at * 2], path[at * 2 + 1]];
      const under = other.platforms.filter((item) => item.x < x + this.body.width && item.x + item.width > x - this.body.width);
      if (under.length !== 1 || under[0].kind !== 'solid' || Math.abs(under[0].y - y) > 1 || under[0].x + under[0].width < x + this.body.width) continue;
      floor = under[0];
      break;
    }
    if (!floor || path[at * 2] < this.x - this.farthest) return false;
    // De trás para a frente, para ele chegar ao ponto da gravação exatamente na hora.
    const join = path[at * 2];
    const lead = [join];
    for (let tick = this.arenaTicks + ARENA.ramp + ARENA.flat - 1; tick >= 0; tick -= 1) {
      const factor = tick < this.arenaTicks ? this.slow : tick < this.arenaTicks + ARENA.ramp ? this.warmth(tick - this.arenaTicks) : 1;
      lead.push(lead[lead.length - 1] - this.speedAt(lead[lead.length - 1]) * factor);
    }
    lead.reverse();
    const pieces: PieceSize[] = [];
    let x = floor.x;
    while (x > lead[0] - BEHIND * 2) { pieces.push('l'); x -= PIECE_WIDTH.l; }
    const isAfter = (item: { x: number }) => item.x >= join;
    this.stage = other.gates.reduce((stage, gate) => (gate.x < join ? Math.max(stage, gate.stage) : stage), 0);
    this.platforms = [...(pieces.length ? [{ ...floor, x, width: floor.x - x, pieces, decor: [] }] : []), ...other.platforms.filter((item) => item.x >= floor.x)];
    this.hazards = other.hazards.filter(isAfter); this.coins = other.coins.filter(isAfter); this.elementals = other.elementals.filter(isAfter);
    this.props = other.props.filter(isAfter); this.gates = other.gates.filter(isAfter); this.gears = other.gears.filter(isAfter);
    this.prizes = [];
    this.random = other.random;
    this.edge = other.edge; this.level = other.level; this.leap = other.leap; this.effort = other.effort;
    this.lastStage = other.lastStage; this.lastSection = other.lastSection;
    this.nextElemental = other.nextElemental; this.nextGear = other.nextGear; this.gearCount = other.gearCount;
    this.seed = seed;
    this.stretch = { seed, from: -1, to: 0, join };
    this.respell(join + 200);
    this.invaded[index] = INVADED.met;
    this.chase = { index, x: lead[0], y: floor.y, vy: 0, tick: at * GHOST_STEP, lead, at: 0, isOver: false, isPassed: false, isWon: false };
    return true;
  }

  /** Refaz as letras do que já está construído: a distância entre elas muda com cada palavra. */
  private respell(from: number): void {
    if (!this.rules.letterEvery) return;
    this.letters = [];
    this.nextLetter = from;
    this.spell(0);
  }

  /** O rival repete o que correu. O que está na pista é dos dois: ele não tira nada de quem invade. */
  private pursue(): void {
    const { chase } = this;
    if (!chase || chase.isOver) return;
    this.haunt(chase);
    if (chase.isOver) {
      if (this.rivals[chase.index].isDead) {
        chase.isWon = true;
        this.invaded[chase.index] += INVADED.won;
        this.style += this.rules.invasionBonus ?? 0;
      }
      this.events.push({ type: chase.isWon ? 'victory' : 'escape', x: chase.x, y: chase.y });
      return;
    }
    if (chase.isPassed || this.x <= chase.x + 30) return;
    chase.isPassed = true;
    this.invaded[chase.index] += INVADED.passed;
    this.style += this.rules.overtakeBonus ?? 0;
    this.events.push({ type: 'overtake', x: this.x, y: this.y });
  }
  private haunt(chase: Chase): void {
    if (chase.at < chase.lead.length - 1) { chase.at += 1; chase.x = chase.lead[chase.at]; return; }
    const { path } = this.rivals[chase.index];
    chase.tick += 1;
    const at = Math.floor(chase.tick / GHOST_STEP) * 2;
    if (at + 3 >= path.length) { chase.isOver = true; return; }
    const part = chase.tick % GHOST_STEP / GHOST_STEP;
    chase.x = path[at] + (path[at + 2] - path[at]) * part;
    chase.y = path[at + 1] + (path[at + 3] - path[at + 1]) * part;
    chase.vy = (path[at + 3] - path[at + 1]) / GHOST_STEP;
  }

  /** O que se mexe segue a posição de quem corre, e não o relógio: a pista continua a mesma para todos. */
  private move(): void {
    for (const item of this.platforms) {
      item.before = item.y;
      if (item.kind === 'moving') {
        item.y = item.home + MOVE.height * sway((this.x - item.x) / MOVE.period + item.phase);
        // Quem está em cima vai junto.
        if (this.isGrounded && this.floor === item) this.y += item.y - item.before;
      } else if (item.age > 0) {
        item.age += 1;
        if (item.age > CRUMBLE_TICKS) { item.fall += 0.7; item.y += item.fall; }
      }
    }
    for (const item of this.hazards) {
      if (item.kind === 'drone') item.y = item.homeY - (this.airY + DRONE.extra) * (sway((this.x - item.homeX) / DRONE.period + item.phase) + 1) / 2;
      else if (item.kind === 'roller') item.x = item.homeX - ROLL.speed * Math.max(0, this.x - item.homeX + ROLL.from);
    }
  }

  /** Portais, trampolins e esteiras: agem em quem passa. */
  private pass(): void {
    for (const gate of this.gates) {
      if (gate.isGone || gate.x > this.x) continue;
      this.enter(gate);
    }
    if (!this.isGrounded) return;
    for (const prop of this.props) {
      if (prop.isGone || prop.x < this.x - 40 || prop.x > this.x + 34 || prop.y < this.y - 2 || prop.y > this.y + 2) continue;
      prop.isGone = true;
      if (prop.kind === 'pad') this.boost = BOOST_TICKS;
      else {
        this.vy = -Math.sqrt(2 * this.gravityAt(this.x) * this.springHeight(this.x));
        this.isGrounded = false;
        this.jumps = 1;
        this.canCut = false;
        this.buffered = 0;
      }
      this.events.push({ type: prop.kind === 'pad' ? 'boost' : 'spring', x: prop.x, y: prop.y });
    }
  }

  private enter(gate: Gate): void {
    gate.isGone = true;
    this.stage = gate.stage;
    this.portals += 1;
    this.points += this.gateBonus(this.portals) * this.distanceWorth;
    this.events.push({ type: 'stage', x: gate.x, y: gate.y, stage: gate.stage });
    this.streak = !this.isGrounded && this.dash > 0 ? this.streak + 1 : 0;
    if (this.rules.climbGates && this.streak >= this.rules.climbGates && this.secret === SECRET.none) this.startClimb();
  }

  /** Quanto o trampolim sobe. No Vazio o mesmo impulso já levaria longe demais. */
  private springHeight(x: number): number { return this.rules.jumpHeight * SPRING_HEIGHT * GRAVITY / this.gravityAt(x); }

  private land(before: number): void {
    const wasGrounded = this.isGrounded;
    this.isGrounded = false;
    this.floor = null;
    if (this.vy >= 0) {
      const reach = this.body.width / 2;
      let floor = this.power[ROCHA] && before <= BRIDGE_Y + 0.01 ? BRIDGE_Y : Infinity;
      let under: Platform | null = null;
      for (const item of this.platforms) {
        if (item.x < this.x + reach && item.x + item.width > this.x - reach && before <= Math.max(item.before, item.y) + 0.01 && item.y < floor) { floor = item.y; under = item; }
      }
      if (this.y >= floor) {
        this.y = floor;
        this.vy = 0;
        this.isGrounded = true;
        this.floor = under;
        this.jumps = 0;
        this.airTicks = 0;
        if (under?.kind === 'crumble' && !under.age) { under.age = 1; this.events.push({ type: 'crumble', x: under.x + under.width / 2, y: under.y }); }
        if (!wasGrounded) this.events.push({ type: 'land', x: this.x, y: this.y });
      }
    }
    if (!this.isGrounded) this.airTicks += 1;
  }

  private fall(): void {
    if (this.landing > 0) this.launch(DEATH_Y - TOP_Y + 130);
    else if (this.shields > 0) this.rescue();
    else this.die('fall');
  }

  /** Gasta um escudo e joga a pessoa de volta para cima. */
  private rescue(): void {
    this.shields -= 1;
    this.chain = 0;
    this.launch(DEATH_Y - TOP_Y + 130);
    this.events.push({ type: 'rescue', x: this.x, y: this.y });
  }

  private launch(height: number): void {
    this.vy = -Math.sqrt(2 * this.gravityAt(this.x) * height);
    this.canCut = false;
    this.jumps = 0;
    this.airTicks = COYOTE + 1;
    this.isGrounded = false;
    this.safe = SAFE_TICKS;
  }

  private die(cause: 'fall' | 'hazard'): void {
    this.closeStretch();
    this.isDead = true;
    this.cause = cause;
    this.events.push({ type: 'dead', x: this.x + (this.climb?.x ?? 0), y: this.y });
  }

  private touch(): void {
    const [left, right, top] = [this.x - this.body.width / 2, this.x + this.body.width / 2, this.y - this.bodyHeight];
    const isProtected = this.safe > 0 || this.power[PIMENTAO] > 0 || this.power[ROCHA] > 0;
    for (const hazard of this.hazards) {
      if (!hazard.isGone && !isProtected) this.brush(hazard, left, right, top);
      if (hazard.isGone || hazard.x >= right || hazard.x + hazard.width <= left || hazard.y - hazard.height >= this.y || hazard.y <= top) continue;
      if (this.power[PIMENTAO] || this.power[ROCHA]) {
        hazard.isGone = true;
        this.collect(this.rules.burnPoints ?? BURN_POINTS);
        this.events.push({ type: 'burn', x: hazard.x + hazard.width / 2, y: hazard.y });
      } else if (!isProtected && this.shields > 0) {
        this.shields -= 1;
        this.chain = 0;
        this.safe = SAFE_TICKS;
        hazard.isGone = true;
        this.events.push({ type: 'hurt', x: this.x, y: this.y });
      } else if (!isProtected) {
        this.die('hazard');
        return;
      }
    }
    const pull = this.power[GALAXIA] || this.power[ROCHA] ? MAGNET : 0;
    for (const coin of this.coins) {
      if (coin.isGone || !this.canGrab(coin, GRAB.coin, pull)) continue;
      coin.isGone = true;
      this.coinCount += 1;
      this.collect(this.rules.coinPoints);
      this.events.push({ type: 'coin', x: coin.x, y: coin.y });
    }
    for (const elemental of this.elementals) {
      if (elemental.isGone || !this.canGrab(elemental, GRAB.elemental)) continue;
      elemental.isGone = true;
      this.capture(elemental);
    }
    for (const prize of this.prizes) {
      if (prize.isGone || !this.canGrab(prize, GRAB.prize)) continue;
      prize.isGone = true;
      this.found[prize.kind] += 1;
      this.events.push({ type: 'prize', x: prize.x, y: prize.y, kind: prize.kind });
    }
    for (const gear of this.gears) {
      if (gear.isGone || !this.canGrab(gear, GRAB.gear)) continue;
      gear.isGone = true;
      this.gear = { kind: gear.kind, ticks: Math.round((this.rules.gearSeconds ?? 0) * TICKS_PER_SECOND) };
      this.events.push({ type: gear.kind ? 'slow' : 'fast', x: gear.x, y: gear.y });
    }
    for (const letter of this.letters) {
      if (letter.isGone || !this.canGrab(letter, GRAB.letter)) continue;
      letter.isGone = true;
      this.events.push({ type: 'letter', x: letter.x, y: letter.y, letter: this.letter });
      this.collect(this.rules.letterPoints ?? 0, this.rules.chainLetter ?? 3);
      this.letterCount += 1;
      // A palavra seguinte espera o encontro: uma não começa em cima da outra.
      if (!this.letter) { this.takeOff(); return; }
    }
  }

  /** Mede a folga enquanto a pessoa passa pelo perigo, e paga quando ele fica para trás. Correr embaixo de uma mina não conta: é preciso estar no ar. */
  private brush(hazard: Hazard, left: number, right: number, top: number): void {
    if (hazard.x >= right || !this.rules.closeCall) return;
    if (hazard.x + hazard.width > left) {
      if (this.isGrounded) return;
      const gap = hazard.y - hazard.height >= this.y ? hazard.y - hazard.height - this.y : top - hazard.y;
      if (gap >= 0 && gap < (hazard.gap ?? Infinity)) hazard.gap = gap;
    } else if (hazard.gap !== undefined) {
      const points = this.rules.closeCall * this.combo;
      if (hazard.gap <= CLOSE_GAP) {
        this.style += points;
        this.events.push({ type: 'close', x: this.x, y: this.y, points });
        this.extend(this.rules.chainClose ?? 2);
      }
      hazard.gap = undefined;
    }
  }

  /** O corpo inteiro pega, da cabeça aos pés. `pull` é a distância de onde as moedas vêm sozinhas. */
  private canGrab({ x, y }: { x: number; y: number }, [side, up, down]: readonly [number, number, number], pull = 0): boolean {
    const wide = Math.max(side * this.body.size, pull);
    const head = this.dash > 0 ? this.body.lowHead : this.body.head;
    return x > this.x - wide && x < this.x + wide && y > this.y - head - Math.max(up, pull) && y < this.y + Math.max(down, pull);
  }
  /** Altura, acima do chão, do que só se pega pulando: passa da cabeça, e `part` é quanto do pulo ela pede. */
  private over(part: number): number { return this.body.head + 30 + this.rules.jumpHeight * part; }

  private capture({ x, y, kind }: Elemental): void {
    const rule = this.rules.elementals[kind];
    this.captured[kind] += 1;
    this.collect(rule.points, this.rules.chainElemental ?? 5);
    if (kind === DOUTOR) this.shields = Math.min(MAX_SHIELDS, this.shields + 1);
    else this.power[kind] = Math.max(this.power[kind], Math.round(rule.seconds * TICKS_PER_SECOND));
    this.events.push({ type: 'elemental', x, y, kind });
  }

  private expire(): void {
    for (let kind = 0; kind < this.power.length; kind += 1) {
      if (!this.power[kind]) continue;
      this.power[kind] -= 1;
      // A fenda se fecha: quem estava no chão dela, ou no buraco, volta para o alto.
      if (kind === ROCHA && !this.power[kind] && this.y > BOTTOM_Y) this.launch(BRIDGE_Y - TOP_Y + 110);
      else if (kind === ROCHA && !this.power[kind]) this.safe = SAFE_TICKS;
    }
  }

  // Caminho ----------------------------------------------------------------------------------------------------

  /** O cenário só muda no portal: o trecho que passa da divisa antes dele ainda é da fase que está acabando. */
  private platform(x: number, y: number, length: number, kind: PlatformKind = 'solid', phase = 0): Platform {
    const pieces: PieceSize[] = [];
    let width = 0;
    while (width < length) {
      const left = length - width;
      const size: PieceSize = left > PIECE_WIDTH.l * 0.8 ? 'l' : left > PIECE_WIDTH.m * 0.8 ? 'm' : 's';
      pieces.push(size);
      width += PIECE_WIDTH[size];
    }
    const decor: Platform['decor'] = [];
    if (width > 400 && this.random() < 0.6) decor.push({ x: x + width * (0.2 + this.random() * 0.6), kind: this.random() < 0.6 ? 1 : 2 });
    return { x, y, width, pieces, biome: this.only ? this.biomeAt(x) : this.lastStage % BIOMES, decor, kind, before: y, home: y, phase, age: 0, fall: 0 };
  }

  private append(platform: Platform): Platform {
    this.platforms.push(platform);
    this.edge = platform.x + platform.width;
    // Numa que se mexe, o pulo seguinte é medido do ponto mais baixo.
    this.level = platform.home + (platform.kind === 'moving' ? MOVE.height : 0);
    return platform;
  }

  private fill(): void {
    while (this.edge < this.x + AHEAD) this.section();
    this.trim();
  }
  private trim(): void {
    const gone = this.x - BEHIND;
    if (this.platforms[0].x + this.platforms[0].width >= gone) return;
    this.platforms = this.platforms.filter(({ x, width, y }) => x + width >= gone && y < DEATH_Y + 900);
    this.hazards = this.hazards.filter(({ x }) => x >= gone);
    this.coins = this.coins.filter(({ x }) => x >= gone);
    this.elementals = this.elementals.filter(({ x }) => x >= gone);
    this.prizes = this.prizes.filter(({ x }) => x >= gone);
    this.letters = this.letters.filter(({ x }) => x >= gone);
    this.props = this.props.filter(({ x }) => x >= gone);
    this.gates = this.gates.filter(({ x }) => x >= gone);
    this.gears = this.gears.filter(({ x }) => x >= gone);
  }

  // Medidas. Perto de uma fase nova a velocidade e a gravidade mudam no meio do pulo: vale sempre o pior dos dois lados.

  /** De zero, na primeira fase, a um. */
  private hardness(x: number): number { return Math.min(1, this.stageAt(x) / HARDEST_STAGE * this.rules.difficulty / 100); }
  private slowest(x: number): number { return Math.min(this.speedAt(x), this.speedAt(x + 700)); }
  private fastest(x: number): number { return Math.max(this.speedAt(x), this.speedAt(x + 700)); }
  /** Quantos instantes dura um pulo inteiro no plano. */
  private airTime(x: number): number { return 2 * this.jumpSpeed / Math.min(this.gravityAt(x), this.gravityAt(x + 700)); }
  /** Até onde vai um pulo simples que termina `rise` pixels acima. O pulo duplo é a folga de quem joga. */
  private reach(rise: number, height = this.rules.jumpHeight): number {
    const gravity = Math.max(this.gravityAt(this.edge), this.gravityAt(this.edge + 700));
    const speed = Math.sqrt(2 * GRAVITY * height);
    return this.slowest(this.edge) * (speed + Math.sqrt(Math.max(0, speed * speed - 2 * gravity * rise))) / gravity;
  }

  /** Um pedaço novo depois de um buraco. `part` é o tamanho do buraco, em relação ao que um pulo simples alcança. */
  private hop(y: number, ticks: number, part: number, kind: PlatformKind = 'solid', phase = 0): Platform {
    const swing = kind === 'moving' ? MOVE.height : 0;
    const wanted = Math.min(BOTTOM_Y, Math.max(TOP_Y, y));
    const target = Math.max(wanted, this.level - this.rules.jumpHeight * 0.6 + swing);
    const reach = this.reach(this.level - target + swing);
    const gap = Math.min(reach * 0.84, reach * part * this.rules.gapSize / 100);
    this.leap = { x: this.edge, y: this.level };
    return this.append(this.platform(this.edge + gap, target, this.fastest(this.edge) * ticks, kind, phase));
  }

  private gapPart(hard: number): number { return 0.44 + 0.14 * hard + 0.22 * this.random(); }
  private near(y: number, range: number): number { return y + Math.round((this.random() * 2 - 1) * range); }

  // Trechos ----------------------------------------------------------------------------------------------------

  private section(): void {
    const from = this.platforms.length;
    this.lay();
    this.equip(from);
    this.spell(from);
  }

  private lay(): void {
    const stage = this.stageAt(this.edge);
    const hard = this.hardness(this.edge);
    if (stage > this.lastStage && !this.only) { this.lastStage = stage; this.gate(stage); return; }
    // Depois de três trechos puxados, um respiro.
    if (this.effort >= (this.only ? 1 : 3)) { this.effort = 0; this.lastSection = 'plain'; this.rest(); return; }
    const name = this.only ?? this.choose(stage, hard);
    this.lastSection = name;
    this.effort += name === 'plain' ? 0 : 1;
    this[name](hard);
  }

  private choose(stage: number, hard: number): SectionName {
    const biome = stage % BIOMES;
    const weights = SECTIONS.map(({ name, from, weight, home }) => {
      if (name === this.lastSection || (stage < from && home !== biome)) return 0;
      const rate = name !== 'bars' ? 1 : this.rules.dashSeconds ? (this.rules.barRate ?? 0) / 100 : 0;
      return rate * weight * (home === biome ? 3 : 1) * (name === 'plain' ? 1.2 - hard * 0.8 : 1);
    });
    let total = 0;
    for (const weight of weights) total += weight;
    let drawn = this.random() * total;
    for (let index = 0; index < SECTIONS.length; index += 1) {
      drawn -= weights[index];
      if (weights[index] && drawn < 0) return SECTIONS[index].name;
    }
    return 'plain';
  }

  private gate(stage: number): void {
    const platform = this.hop(this.near(this.level, 60), 80, 0.45);
    this.gates.push({ x: platform.x + this.speedAt(platform.x) * 22, y: platform.y, stage, isGone: false });
    this.line(platform, 0.45, 6, 50);
    this.effort = 0;
    this.rules.prizes.forEach((chance, kind) => {
      const isLucky = this.luck() * 100 < chance;
      if (isLucky && !this.drawn[kind] && stage >= FIRST_PRIZE_STAGE) { this.drawn[kind] = true; this.due.push(kind); }
    });
  }

  private rest(): void {
    const platform = this.hop(this.near(this.level, 90), 46 + this.random() * 18, 0.45);
    this.treasures(platform);
  }

  private plain(hard: number): void {
    const platform = this.hop(this.near(this.level, 110), (62 + this.random() * 46) * (1.1 - 0.25 * hard), this.gapPart(hard));
    this.obstacles(platform, hard);
    this.treasures(platform);
  }

  /** Obstáculos colados: um pulo atrás do outro. */
  private gauntlet(hard: number): void {
    const platform = this.hop(this.near(this.level, 80), (this.airTime(this.edge) + 12) * (3 + Math.floor(hard * 2)) + 40, this.gapPart(hard));
    this.obstacles(platform, hard, 12, 1.9);
    this.treasures(platform);
  }

  /** Uma escada de ilhas pequenas, para cima ou para baixo. */
  private stairs(hard: number): void {
    const count = 3 + Math.floor(this.random() * 3);
    const isUp = this.level > (TOP_Y + BOTTOM_Y) / 2;
    for (let index = 0; index < count; index += 1) {
      const platform = this.hop(this.level + (isUp ? -1 : 1) * (42 + this.random() * 16), this.islet(hard), 0.5 + 0.12 * hard);
      if (this.isCoinTime()) this.arc();
      if (index === count - 1) this.treasures(platform, false);
    }
  }

  /** Pedras soltas: quase não há onde correr. */
  private stones(hard: number): void {
    const count = 4 + Math.floor(this.random() * (2 + hard * 2));
    const hasCoins = this.isCoinTime();
    for (let index = 0; index < count; index += 1) {
      const platform = this.hop(this.near(this.level, 50), this.islet(hard), 0.48 + 0.16 * hard + 0.1 * this.random());
      if (hasCoins && index % 2 === 0) this.arc();
      if (index === count - 1) this.treasures(platform, false);
    }
  }

  /** Instantes de corrida numa ilha pequena. Quem pula da beirada precisa conseguir cair na próxima. */
  private islet(hard: number): number { return this.airTime(this.edge) * (0.62 - 0.14 * hard); }

  /** Dois caminhos: embaixo, os perigos; em cima, as moedas e o que mais houver, para quem subir. */
  private routes(hard: number): void {
    const low = this.hop(BOTTOM_Y, 128 + this.random() * 30, this.gapPart(hard) * 0.9);
    this.obstacles(low, hard, 20, 1.5);
    const speed = this.speedAt(low.x);
    const count = 2 + Math.floor(this.random() * 2);
    const hole = speed * 15;
    const start = low.x + speed * 30;
    const size = (low.x + low.width - speed * 12 - start - hole * (count - 1)) / count;
    const y = BOTTOM_Y - Math.min(185, this.rules.jumpHeight * 1.2);
    for (let index = 0; index < count; index += 1) {
      const high = this.platform(start + index * (size + hole), y, size - PIECE_WIDTH.s);
      this.platforms.push(high);
      if (this.rules.coinRate > 0) this.line(high, 0.12, Math.max(3, Math.floor(high.width / 80)), 50);
      if (index === count - 1) this.treasures(high, false);
    }
  }

  /** O trampolim passa de um buraco largo, que o pulo duplo também alcança. */
  private spring(hard: number): void {
    const run = this.hop(this.near(this.level, 70), 44, this.gapPart(hard));
    const from = this.edge - 46;
    this.props.push({ x: from, y: run.y, kind: 'spring', biome: run.biome, isGone: false });
    const target = Math.max(TOP_Y, this.level - 60);
    const rise = this.level - target;
    const flight = this.reach(rise, this.rules.jumpHeight * SPRING_HEIGHT);
    const gap = Math.min(this.reach(rise) * 1.18, flight * (0.66 + 0.1 * hard));
    this.leap = { x: from, y: run.y };
    const height = this.springHeight(from);
    const landing = this.append(this.platform(this.edge + gap, target, this.fastest(this.edge) * 72));
    if (this.rules.coinRate > 0) {
      // As moedas marcam a curva do salto.
      const count = 8;
      for (let index = 1; index < count; index += 1) {
        const part = index / count;
        this.coins.push({ x: from + flight * part, y: run.y - rise * part - 4 * part * (1 - part) * height * 0.86 - 44, isGone: false });
      }
    }
    this.treasures(landing, false);
  }

  /** Vêm rolando: o encontro é antes do que parece. */
  private rollers(hard: number): void {
    const step = this.airTime(this.edge) + 26 - 8 * hard;
    const count = 2 + Math.floor(hard * 2 + this.random());
    const platform = this.hop(this.near(this.level, 80), 60 + step * count, this.gapPart(hard));
    const speed = this.speedAt(platform.x);
    // Onde quem corre encontra o que partiu de `home`: `ROLL` contado dos dois lados.
    const early = ROLL.from * ROLL.speed / (1 + ROLL.speed);
    for (let index = 0; index < count; index += 1) if (this.isDanger(2.2)) this.danger(platform.x + speed * (44 + step * index) + early, platform, 'roller');
    this.treasures(platform);
  }

  /** Uma ponte que se desfaz atrás de quem passa, com pedaços faltando. */
  private crumble(hard: number): void {
    const count = 6 + Math.floor(this.random() * 4);
    const y = this.near(this.level, 60);
    let since = 0;
    for (let index = 0; index < count; index += 1) {
      const isHole = since >= 2 && index < count - 1 && this.random() < 0.3 + 0.3 * hard;
      since = isHole ? 0 : since + 1;
      if (index === 0 || isHole) this.hop(y, 1, 0.5 + 0.15 * hard, 'crumble');
      else this.append(this.platform(this.edge, this.level, 1, 'crumble'));
      if (isHole && this.isCoinTime()) this.arc();
    }
    this.treasures(this.hop(this.level, 40, 0.45), false);
  }

  /** Ilhas que sobem e descem. */
  private movers(hard: number): void {
    const count = 3 + Math.floor(this.random() * (2 + hard));
    for (let index = 0; index < count; index += 1) {
      this.hop(this.near(420, 40), this.islet(hard) + 6, 0.5 + 0.1 * hard, 'moving', this.random());
      if (this.isCoinTime()) this.arc();
    }
    this.treasures(this.hop(this.level, 40, 0.42), false);
  }

  /** Barras na altura do peito: desliza-se por baixo, ou passa-se por cima com o pulo duplo. */
  private bars(hard: number): void {
    const wait = Math.round(((this.rules.dashSeconds ?? 0) + (this.rules.dashWait ?? 0)) * TICKS_PER_SECOND);
    const step = Math.max(this.airTime(this.edge) * 1.7, wait) + 34 - 10 * hard;
    const count = 2 + Math.floor(hard * 1.5 + this.random());
    const platform = this.hop(this.near(this.level, 70), 60 + step * count, this.gapPart(hard));
    const speed = this.speedAt(platform.x);
    for (let index = 0; index < count; index += 1) if (this.isDanger(2.4)) this.danger(platform.x + speed * (50 + step * index), platform, 'bar');
    this.treasures(platform);
  }

  /** O perigo está no alto: o certo é não pular. */
  private mines(hard: number): void {
    const step = this.airTime(this.edge) + 22;
    const count = 3 + Math.floor(hard * 2);
    const platform = this.hop(this.near(this.level, 80), 50 + step * count, this.gapPart(hard));
    const speed = this.speedAt(platform.x);
    for (let index = 0; index < count; index += 1) {
      if (!this.isDanger(2.2)) continue;
      const isLow = index > 0 && this.random() < 0.3 + 0.2 * hard;
      this.danger(platform.x + speed * (44 + step * index), platform, isLow ? 'low' : 'air');
    }
    if (this.isCoinTime()) this.line(platform, 0.15, 7, 40);
  }

  /** Sobem e descem: é preciso ver se dá para passar por baixo ou se é hora de pular. */
  private drones(hard: number): void {
    const step = this.airTime(this.edge) + 26 - 6 * hard;
    const count = 2 + Math.floor(hard * 2 + this.random());
    const platform = this.hop(this.near(this.level, 80), 50 + step * count, this.gapPart(hard));
    const speed = this.speedAt(platform.x);
    for (let index = 0; index < count; index += 1) if (this.isDanger(2.2)) this.danger(platform.x + speed * (46 + step * index), platform, 'drone', this.random() < 0.55 ? 0 : 0.5);
    this.treasures(platform);
  }

  /** Esteiras de turbo numa reta cheia de moedas, com um obstáculo no fim. */
  private boostway(hard: number): void {
    const platform = this.hop(this.near(this.level, 80), 190, this.gapPart(hard));
    const speed = this.speedAt(platform.x);
    this.props.push({ x: platform.x + speed * 26, y: platform.y, kind: 'pad', biome: platform.biome, isGone: false });
    if (this.rules.coinRate > 0) this.line(platform, 0.24, 10, 50, 62);
    if (this.isDanger(1.8)) this.danger(platform.x + speed * 150, platform, 'low');
  }

  // Peças ------------------------------------------------------------------------------------------------------

  private get wanted(): number { return Math.max(0.5, (this.rules.hazardSize ?? 100) / 100); }
  /** O tamanho pedido no painel, ou o maior que um pulo simples ainda passa com folga na velocidade do começo. */
  private fit(kind: HazardKind): number {
    const [width, height] = SIZES[kind];
    const isLow = (scale: number) => {
      const left = this.rules.jumpHeight - height * scale;
      return left > 0 && 2 * Math.sqrt(2 * left / GRAVITY) * this.start * 0.95 >= width * scale + this.body.width + JUMP_SLACK * this.start;
    };
    let scale = this.wanted;
    while (scale > 1 && !isLow(scale)) scale -= 0.05;
    return scale;
  }

  private isCoinTime(): boolean { return this.random() * 100 < this.rules.coinRate; }
  /** `times` é o quanto o trecho é mais perigoso do que a chance do painel. */
  private isDanger(times: number): boolean { return this.random() * 100 < this.rules.hazardRate * times; }

  /** Largura, altura e distância do chão de um obstáculo, com o que o painel escolheu. */
  boxOf(kind: HazardKind): { width: number; height: number; up: number } {
    const [width, height] = SIZES[kind].map((value) => Math.round(value * this.sizes[kind]));
    return { width, height: kind === 'bar' ? Math.min(BAR_HEIGHT, height) : height, up: kind === 'air' ? this.airY : kind === 'bar' ? BAR_Y : 0 };
  }

  private danger(centre: number, { y, biome }: Platform, kind: HazardKind, phase = 0): void {
    const { width, height, up } = this.boxOf(kind);
    const [x, base] = [centre - width / 2, y - up];
    // No ponto do encontro o vaivém está embaixo, com fase 0, ou no alto, com 0,5.
    this.hazards.push({ x, y: base, width, height, kind, biome, isGone: false, homeX: x, homeY: base, phase });
  }

  private obstacles(platform: Platform, hard: number, slack = 20 - 6 * hard, times = 1 + 0.6 * hard): void {
    const speed = this.fastest(platform.x);
    const end = platform.x + platform.width - speed * 26;
    const step = this.airTime(platform.x) + slack;
    let at = platform.x + speed * 34;
    while (at < end) {
      if (this.isDanger(times)) {
        this.danger(at, platform, this.random() < 0.35 ? 'tall' : 'low');
        at += speed * step;
      } else at += speed * 26;
    }
  }

  /** Moedas em linha, a partir de `part` do comprimento. */
  private line({ x, y, width }: Platform, part: number, count: number, height: number, step = 46): void {
    for (let index = 0; index < count; index += 1) {
      const at = x + width * part + index * step;
      if (at < x + width - 20) this.coins.push({ x: at, y: y - height, isGone: false });
    }
  }

  /** Moedas em arco sobre o último buraco, no caminho de um pulo. */
  private arc(): void {
    const [from, to] = [this.leap.x - 30, this.platforms[this.platforms.length - 1].x + 30];
    const end = this.platforms[this.platforms.length - 1].y;
    for (let index = 0; index < 5; index += 1) {
      const part = index / 4;
      const height = 4 * part * (1 - part) * this.rules.jumpHeight * 0.8;
      this.coins.push({ x: from + (to - from) * part, y: this.leap.y + (end - this.leap.y) * part - 55 - height, isGone: false });
    }
  }

  private treasures(platform: Platform, hasCoins = true): void {
    const { random, rules } = this;
    if (hasCoins && this.isCoinTime()) {
      if (random() < 0.4) this.arc();
      else {
        const count = 4 + Math.floor(random() * 5);
        this.line(platform, random() * Math.max(0, 1 - (120 + count * 46) / platform.width), count, random() < 0.5 ? 50 : this.over(0.2));
      }
    }
    // Os prêmios ficam no alto: só o pulo duplo alcança.
    if (this.due.length && platform.width > 200) this.prizes.push({ x: platform.x + platform.width * 0.55, y: platform.y - this.over(0.95), kind: this.due.shift()!, isGone: false });
    if (platform.x < this.nextElemental) return;
    const kind = this.pick();
    this.nextElemental = platform.x + this.speedAt(platform.x) * TICKS_PER_SECOND * rules.elementalEvery * (0.7 + 0.6 * random());
    if (kind < 0) return;
    // Os mais raros ficam mais altos: os últimos só saem com o pulo duplo.
    this.elementals.push({ x: platform.x + platform.width * (0.25 + random() * 0.5), y: platform.y - (kind ? this.over(0.05 + kind * 0.13) : 60 + rules.jumpHeight * 0.35), kind, isGone: false });
  }

  /** As letras do trecho que acabou de ser feito: uma no caminho de quem corre, a outra ao alcance de um pulo simples. Não usa sorteio: ligar as letras não muda a pista. */
  private spell(from: number): void {
    const every = this.spacing();
    for (const { x, home, width, kind } of this.platforms.slice(from)) {
      if (kind === 'moving') continue;
      // Longe das pontas, onde a pessoa está pulando. Num chão comprido cabe mais de uma.
      for (let at = Math.max(this.nextLetter, x + width * 0.4); at <= x + width * 0.8; at += every) {
        if (this.elementals.some(isNear(at, 170)) || this.prizes.some(isNear(at, 170)) || this.gates.some(isNear(at, 170)) || this.gears.some(isNear(at, 140))) continue;
        // Em cima de um perigo ela só serviria a quem se machuca.
        const isHigh = this.isHigh || this.hazards.some(isNear(at, 130));
        this.letters.push({ x: at, y: home - (isHigh ? this.over(0.35) : 60), isGone: false });
        this.isHigh = !this.isHigh;
        this.nextLetter = at + every;
      }
    }
  }

  /** Pixels até a próxima letra: cada palavra completa afasta as seguintes. */
  private spacing(): number {
    let every = (this.rules.letterEvery ?? 0) * METRE;
    for (let word = 0; word < this.words && word < GROWING_WORDS; word += 1) every *= 1 + (this.rules.letterGrowth ?? 0) / 100;
    return every;
  }

  /**
   * Os itens de velocidade do trecho que acabou de ser feito, um de cada tipo por vez: o que acelera pede um pulo, e o que atrasa fica no caminho.
   * Também não usam sorteio, e não olham as letras nem os prêmios, que mudam de pessoa para pessoa: quem grava e quem invade acham os mesmos.
   */
  private equip(from: number): void {
    const every = (this.rules.gearEvery ?? 0) * METRE;
    for (const { x, home, width, kind } of this.platforms.slice(from)) {
      const at = x + width * 0.6;
      if (kind !== 'solid' || width < 300 || at < this.nextGear) continue;
      if (this.elementals.some(isNear(at, 170)) || this.gates.some(isNear(at, 170)) || this.hazards.some(isNear(at, 160)) || this.props.some(isNear(at, 160))) continue;
      const slows = this.gearCount % 2 === 1;
      this.gears.push({ x: at, y: home - (slows ? 50 : this.over(0.35)), kind: slows ? 1 : 0, isGone: false });
      this.gearCount += 1;
      this.nextGear = at + every;
    }
  }

  private pick(): number {
    let total = 0;
    for (const { weight } of this.rules.elementals) total += weight;
    let drawn = this.random() * total;
    for (let kind = 0; kind < this.rules.elementals.length; kind += 1) {
      drawn -= this.rules.elementals[kind].weight;
      if (drawn < 0) return kind;
    }
    return -1;
  }

  get openStretch(): Stretch[] { return this.stretch && this.stretch.from >= 0 ? [{ ...this.stretch, to: this.tick }] : []; }

  result(): RunResult {
    const { score } = this;
    const [haul, style] = [Math.floor(this.haul), Math.floor(this.style)];
    return { distance: score - haul - style, haul, style, combo: this.bestCombo, letters: this.letterCount, words: this.words, invaded: [...this.invaded], secret: this.secret, ticks: this.tick, score, metres: this.metres, coins: this.coinCount, captured: [...this.captured], stage: this.portals, prizes: [...this.found], isDead: this.isDead, cause: this.cause };
  }
}

/** Um toque gravado: aperta, solta, aperta... ou um deslize. */
export function apply(run: GameRun, input: number): void { if (input < 0) run.slide(); else run.toggle(); }
/** O instante de um toque. O deslize do instante `t` é gravado como `-t - 1`. */
export const tickOf = (input: number): number => (input < 0 ? -input - 1 : input);

/**
 * Refaz uma partida. `inputs` são os instantes em que o toque mudou: aperta, solta, aperta... O toque do instante 10 vale antes do décimo
 * primeiro passo. Para no fim da partida ou em `ticks`, o que vier antes.
 */
export function simulate(rules: GameRules, seed: number, inputs: readonly number[], ticks: number, rivals: readonly Rival[] = [], each?: (run: GameRun) => void): GameRun {
  const run = new GameRun(rules, seed, undefined, rivals);
  const end = Math.min(ticks, MAX_TICKS);
  let next = 0;
  while (run.tick < end && !run.isDead) {
    while (next < inputs.length && tickOf(inputs[next]) <= run.tick) { apply(run, inputs[next]); next += 1; }
    run.step();
    run.events.length = 0;
    each?.(run);
  }
  return run;
}

/**
 * O trecho que os outros invadem: o fim da corrida, com a queda, quando ele tem pelo menos `least` pixels numa pista só; senão, o maior dos outros. Só os
 * últimos `longest` instantes ficam. Nulo quando nenhum serve.
 */
export function ghostOf(rules: GameRules, seed: number, inputs: readonly number[], ticks: number, rivals: readonly Rival[], least: number, longest: number): Rival | null {
  const path: number[] = [];
  const run = simulate(rules, seed, inputs, ticks, rivals, ({ x, y }) => { path.push(Math.round(x), Math.round(y)); });
  const stretches = run.isDead ? run.stretches : [...run.stretches, ...run.openStretch];
  const long = ({ from, to }: Stretch) => (to > from ? path[(to - 1) * 2] - path[from * 2] : 0);
  const last = stretches[stretches.length - 1];
  const isLast = Boolean(last) && last.to === run.tick && long(last) >= least;
  const best = isLast ? last : [...stretches].sort((a, b) => long(b) - long(a))[0];
  if (!best || long(best) < least) return null;
  const kept: number[] = [];
  // Contado do fim, para o último ponto ser o da queda.
  for (let tick = best.to - 1; tick >= Math.max(best.from, best.to - longest); tick -= GHOST_STEP) kept.unshift(path[tick * 2], path[tick * 2 + 1]);
  return { seed: best.seed, path: kept, isDead: isLast && run.isDead };
}
