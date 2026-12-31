/**
 * Motor da corrida infinita. Este arquivo existe igual na API (`modules/games/engine.ts`) e no Elementário (`src/games/engine.ts`): o site joga
 * com ele, e a API refaz a partida com os mesmos toques para saber a pontuação de verdade. Uma mudança em um precisa ser copiada para o outro,
 * com `ENGINE_REVISION` maior, e os testes dos dois conferem isso.
 *
 * Só usa soma, subtração, multiplicação, divisão e raiz: são as contas que dão o mesmo resultado em qualquer navegador. Nada de seno, potência,
 * relógio ou Math.random aqui.
 */
export const ENGINE_REVISION = 1;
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
  /** Altura do primeiro pulo, em pixels. O personagem tem 88. */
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
}

export type PieceSize = 's' | 'm' | 'l';
export const PIECE_WIDTH: Record<PieceSize, number> = { s: 130, m: 168, l: 301 };
export const BIOMES = 5;
export interface Platform { x: number; y: number; width: number; pieces: PieceSize[]; biome: number; decor: { x: number; kind: 1 | 2 }[] }
export interface Hazard { x: number; y: number; width: number; height: number; isTall: boolean; biome: number; isGone: boolean }
export interface Coin { x: number; y: number; isGone: boolean }
export interface Elemental { x: number; y: number; kind: number; isGone: boolean }
/** O que aconteceu neste instante, para o site tocar sons e efeitos. */
export type GameEvent = { type: 'jump' | 'doubleJump' | 'land' | 'coin' | 'burn' | 'hurt' | 'rescue' | 'dead'; x: number; y: number } | { type: 'elemental'; x: number; y: number; kind: number };
export interface RunResult { ticks: number; score: number; metres: number; coins: number; captured: number[]; isDead: boolean; cause: 'fall' | 'hazard' | null }

export const PLAYER = { width: 40, height: 88 };
/** Altura do chão da fenda, que segura quem cairia. */
export const BRIDGE_Y = 560;
const DEATH_Y = 700;
const GRAVITY = 0.75;
const TOP_Y = 330;
const BOTTOM_Y = 510;
const FIRST_PLATFORM = 1600;
const AHEAD = 2600;
const BEHIND = 700;
const BIOME_LENGTH = 15000;
const COYOTE = 6;
const BUFFER = 8;
const MAGNET = 230;
const MAX_SHIELDS = 2;
const BURN_POINTS = 25;
const SAFE_TICKS = 100;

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
  events: GameEvent[] = [];
  /** Em quantos instantes a pessoa chegaria ao próximo perigo quando pulou do chão. Quem joga varia; um robô, quase nada. */
  readonly leads: number[] = [];

  private points = 0;
  private jumps = 0;
  private airTicks = 0;
  private buffered = 0;
  private isHolding = false;
  private readonly random: () => number;
  private readonly jumpSpeed: number;
  private readonly start: number;
  private readonly top: number;
  private readonly rampLength: number;
  private nextElemental: number;

  constructor(readonly rules: GameRules, seed: number) {
    this.random = randomizer(seed);
    this.start = rules.startSpeed / TICKS_PER_SECOND;
    this.top = Math.max(rules.startSpeed, rules.maxSpeed) / TICKS_PER_SECOND;
    this.rampLength = Math.max(1, (rules.startSpeed + Math.max(rules.startSpeed, rules.maxSpeed)) / 2 * rules.secondsToMax);
    this.jumpSpeed = Math.sqrt(2 * GRAVITY * rules.jumpHeight);
    this.nextElemental = FIRST_PLATFORM * 0.75;
    this.platforms.push(this.platform(0, this.y, FIRST_PLATFORM));
    this.fill();
  }

  get score(): number { return Math.floor(this.points); }
  get metres(): number { return Math.floor((this.x - 200) / METRE); }
  /** Pixels por instante. Depende só da distância: o caminho é o mesmo para a mesma semente, jogue como jogar. */
  speedAt(x: number): number { return this.start + (this.top - this.start) * Math.min(1, Math.max(0, x) / this.rampLength); }
  get multiplier(): number { return (this.power[BANANA] ? 2 : 1) * (this.power[ROCHA] ? 3 : 1); }
  has(kind: number): boolean { return this.power[kind] > 0; }

  press(): void {
    this.isHolding = true;
    if (!this.jump()) this.buffered = BUFFER;
  }

  release(): void {
    this.isHolding = false;
    // Soltar cedo encurta o pulo.
    if (this.vy < -this.jumpSpeed * 0.45) this.vy = -this.jumpSpeed * 0.45;
  }

  toggle(): void { if (this.isHolding) this.release(); else this.press(); }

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
    const speed = this.speedAt(this.x);
    const before = this.y;
    this.x += speed;
    this.points += speed / METRE * this.rules.pointsPerMetre * this.multiplier;
    this.vy += GRAVITY;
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
    this.touch();
    if (this.isDead) return;
    this.expire();
    if (this.safe > 0) this.safe -= 1;
    this.fill();
  }

  private land(before: number): void {
    const wasGrounded = this.isGrounded;
    this.isGrounded = false;
    if (this.vy >= 0) {
      const reach = PLAYER.width / 2;
      let floor = this.power[ROCHA] && before <= BRIDGE_Y + 0.01 ? BRIDGE_Y : Infinity;
      for (const { x, y, width } of this.platforms) if (x < this.x + reach && x + width > this.x - reach && before <= y + 0.01 && y < floor) floor = y;
      if (this.y >= floor) {
        this.y = floor;
        this.vy = 0;
        this.isGrounded = true;
        this.jumps = 0;
        this.airTicks = 0;
        if (!wasGrounded) this.events.push({ type: 'land', x: this.x, y: this.y });
      }
    }
    if (!this.isGrounded) this.airTicks += 1;
  }

  private fall(): void {
    if (this.shields > 0) this.rescue();
    else this.die('fall');
  }

  /** Gasta um escudo e joga a pessoa de volta para cima. */
  private rescue(): void {
    this.shields -= 1;
    this.launch(DEATH_Y - TOP_Y + 130);
    this.events.push({ type: 'rescue', x: this.x, y: this.y });
  }

  private launch(height: number): void {
    this.vy = -Math.sqrt(2 * GRAVITY * height);
    this.jumps = 0;
    this.airTicks = COYOTE + 1;
    this.isGrounded = false;
    this.safe = SAFE_TICKS;
  }

  private die(cause: 'fall' | 'hazard'): void {
    this.isDead = true;
    this.cause = cause;
    this.events.push({ type: 'dead', x: this.x, y: this.y });
  }

  private touch(): void {
    const [left, right, top] = [this.x - PLAYER.width / 2, this.x + PLAYER.width / 2, this.y - PLAYER.height];
    const isProtected = this.safe > 0 || this.power[PIMENTAO] > 0 || this.power[ROCHA] > 0;
    for (const hazard of this.hazards) {
      if (hazard.isGone || hazard.x >= right || hazard.x + hazard.width <= left || hazard.y - hazard.height >= this.y || hazard.y <= top) continue;
      if (this.power[PIMENTAO] || this.power[ROCHA]) {
        hazard.isGone = true;
        this.points += BURN_POINTS * this.multiplier;
        this.events.push({ type: 'burn', x: hazard.x + hazard.width / 2, y: hazard.y });
      } else if (!isProtected && this.shields > 0) {
        this.shields -= 1;
        this.safe = SAFE_TICKS;
        hazard.isGone = true;
        this.events.push({ type: 'hurt', x: this.x, y: this.y });
      } else if (!isProtected) {
        this.die('hazard');
        return;
      }
    }
    const centre = this.y - PLAYER.height / 2;
    const reach = this.power[GALAXIA] || this.power[ROCHA] ? MAGNET : 0;
    for (const coin of this.coins) {
      if (coin.isGone || !this.isNear(coin.x, coin.y, centre, reach || 40, reach || 60)) continue;
      coin.isGone = true;
      this.coinCount += 1;
      this.points += this.rules.coinPoints * this.multiplier;
      this.events.push({ type: 'coin', x: coin.x, y: coin.y });
    }
    for (const elemental of this.elementals) {
      if (elemental.isGone || !this.isNear(elemental.x, elemental.y, centre, 48, 72)) continue;
      elemental.isGone = true;
      this.capture(elemental);
    }
  }

  private isNear(x: number, y: number, centre: number, width: number, height: number): boolean {
    return x > this.x - width && x < this.x + width && y > centre - height && y < centre + height;
  }

  private capture({ x, y, kind }: Elemental): void {
    const rule = this.rules.elementals[kind];
    this.captured[kind] += 1;
    this.points += rule.points * this.multiplier;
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

  private platform(x: number, y: number, length: number): Platform {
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
    return { x, y, width, pieces, biome: Math.floor(x / BIOME_LENGTH) % BIOMES, decor };
  }

  private fill(): void {
    let last = this.platforms[this.platforms.length - 1];
    while (last.x + last.width < this.x + AHEAD) {
      last = this.next(last);
      this.platforms.push(last);
    }
    const gone = this.x - BEHIND;
    if (this.platforms[0].x + this.platforms[0].width >= gone) return;
    this.platforms = this.platforms.filter(({ x, width }) => x + width >= gone);
    this.hazards = this.hazards.filter(({ x }) => x >= gone);
    this.coins = this.coins.filter(({ x }) => x >= gone);
    this.elementals = this.elementals.filter(({ x }) => x >= gone);
  }

  private next(last: Platform): Platform {
    const { random, rules } = this;
    const edge = last.x + last.width;
    const speed = this.speedAt(edge);
    const y = Math.min(BOTTOM_Y, Math.max(TOP_Y, last.y + Math.round((random() * 2 - 1) * 110)));
    const climb = Math.min(rules.jumpHeight * 0.6, last.y - y);
    const target = Math.max(y, last.y - climb);
    // Até onde vai um pulo simples que termina nesta altura. O pulo duplo é a folga de quem joga.
    const reach = speed * (this.jumpSpeed + Math.sqrt(this.jumpSpeed * this.jumpSpeed + 2 * GRAVITY * (target - last.y))) / GRAVITY;
    const gap = Math.min(reach * 0.82, reach * (0.32 + 0.36 * random()) * rules.gapSize / 100);
    const platform = this.platform(edge + gap, target, speed * (55 + random() * 75));
    this.obstacles(platform, speed);
    this.treasures(last, platform, gap);
    return platform;
  }

  private obstacles({ x, y, width, biome }: Platform, speed: number): void {
    const end = x + width - speed * 26;
    let at = x + speed * 34;
    while (at < end) {
      if (this.random() * 100 < this.rules.hazardRate) {
        const isTall = this.random() < 0.35;
        const size = isTall ? { width: 42, height: 66 } : { width: 54, height: 38 };
        this.hazards.push({ x: at - size.width / 2, y, ...size, isTall, biome, isGone: false });
        at += speed * 58;
      } else at += speed * 30;
    }
  }

  private treasures(last: Platform, platform: Platform, gap: number): void {
    const { random, rules } = this;
    if (random() * 100 < rules.coinRate) {
      if (random() < 0.4) {
        // Arco sobre o buraco, no caminho de um pulo.
        const [from, to] = [last.x + last.width - 30, platform.x + 30];
        for (let index = 0; index < 5; index += 1) {
          const part = index / 4;
          const height = 4 * part * (1 - part) * rules.jumpHeight * 0.8;
          this.coins.push({ x: from + (to - from) * part, y: last.y + (platform.y - last.y) * part - 55 - height, isGone: false });
        }
      } else {
        const count = 4 + Math.floor(random() * 5);
        const from = platform.x + 60 + random() * Math.max(0, platform.width - 120 - count * 46);
        const height = random() < 0.5 ? 50 : 50 + rules.jumpHeight * 0.75;
        for (let index = 0; index < count; index += 1) this.coins.push({ x: from + index * 46, y: platform.y - height, isGone: false });
      }
    }
    if (platform.x < this.nextElemental) return;
    const kind = this.pick();
    this.nextElemental = platform.x + gap + this.speedAt(platform.x) * TICKS_PER_SECOND * rules.elementalEvery * (0.7 + 0.6 * random());
    if (kind < 0) return;
    // Os mais raros ficam mais altos: os últimos só saem com o pulo duplo.
    this.elementals.push({ x: platform.x + platform.width * (0.25 + random() * 0.5), y: platform.y - 60 - rules.jumpHeight * (0.35 + kind * 0.2), kind, isGone: false });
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

  result(): RunResult {
    return { ticks: this.tick, score: this.score, metres: this.metres, coins: this.coinCount, captured: [...this.captured], isDead: this.isDead, cause: this.cause };
  }
}

/**
 * Refaz uma partida. `inputs` são os instantes em que o toque mudou: aperta, solta, aperta... O toque do instante 10 vale antes do décimo
 * primeiro passo. Para no fim da partida ou em `ticks`, o que vier antes.
 */
export function simulate(rules: GameRules, seed: number, inputs: readonly number[], ticks: number): GameRun {
  const run = new GameRun(rules, seed);
  const end = Math.min(ticks, MAX_TICKS);
  let next = 0;
  while (run.tick < end && !run.isDead) {
    while (next < inputs.length && inputs[next] <= run.tick) { run.toggle(); next += 1; }
    run.step();
    run.events.length = 0;
  }
  return run;
}
