import { createHash } from 'crypto';
import { pool } from '../../infra/database/postgres.config';
import { GameRules, GameRun, GHOST_STEP } from './engine';
import { engineRules } from './games.config';
import { LONGEST, trackOf } from './games.rivals';
import { listGames } from './games.store';

/**
 * As corridas de treino: o sistema corre, grava e cai de propósito. Elas são os rivais enquanto uma pista nova ainda não tem corridas de pessoas, e
 * aparecem no jogo como treino.
 */
const POLL_MS = 60_000;
/** Até onde cada uma vai, em metros: juntas, cobrem de quem completa a primeira palavra a quem vai longe. */
const TARGETS = [450, 700, 1000, 1500, 2200];
const STEP = 5;
const LOOK = 130;
/** Quantas tentativas cada decisão pode gastar. */
const BUDGET = 2500;

type Option = 'none' | 'press' | 'hold' | 'release' | 'slide';
type Inside = { floor: unknown; jumps: number; fill: () => void };
const inside = (run: GameRun) => run as unknown as Inside;

/** Cópia para experimentar. Ela não constrói pista nova: o sorteio é do original. */
function copy(run: GameRun): GameRun {
  const other = Object.assign(Object.create(GameRun.prototype) as GameRun, run);
  for (const key of ['platforms', 'hazards', 'coins', 'elementals', 'prizes', 'letters', 'props', 'gates', 'gears'] as const) Object.assign(other, { [key]: run[key].map((item) => ({ ...item })) });
  inside(other).floor = other.platforms[run.platforms.indexOf(inside(run).floor as never)] ?? null;
  Object.assign(other, { power: [...run.power], captured: [...run.captured], found: [...run.found], leads: [], events: [], stretches: [], gear: { ...run.gear } });
  inside(other).fill = () => undefined;
  return other;
}
const advance = (run: GameRun, ticks: number) => { for (let index = 0; index < ticks && !run.isDead; index += 1) { run.step(); run.events.length = 0; } };

/** Só no chão e com uma barra à frente: fora disso, deslizar não resolve nada, e cada opção a mais custa. */
const canSlide = (run: GameRun) => run.isGrounded && !run.dash && !run.dashWait && run.hazards.some(({ kind, x }) => kind === 'bar' && x > run.x && x < run.x + 260);

/** Uma sequência de toques que chegue viva a `depth` instantes, ou nulo. */
function plan(run: GameRun, depth: number, isHeld: boolean, budget: { left: number }): Option[] | null {
  if (run.isDead || budget.left <= 0) return null;
  if (depth <= 0) return [];
  budget.left -= 1;
  const options: Option[] = isHeld ? ['hold', 'release'] : run.isGrounded || inside(run).jumps < 2 ? ['none', 'press'] : ['none'];
  // Assim que a barra chega perto, e não no último instante: quem olha vê o corpo já embaixo dela.
  if (canSlide(run)) options.unshift('slide');
  for (const option of options) {
    const next = copy(run);
    if (option === 'press') next.press();
    else if (option === 'release') next.release();
    else if (option === 'slide') next.slide();
    advance(next, STEP);
    const rest = plan(next, depth - STEP, option === 'press' || option === 'hold' || (option === 'slide' && isHeld), budget);
    if (rest) return [option, ...rest];
  }
  return null;
}

/** Corre até `metres` e então para de pular. Cede a vez a cada decisão: a API continua respondendo. */
export async function train(rules: GameRules, seed: number, metres: number): Promise<{ path: number[]; metres: number; isDead: boolean }> {
  // Sem letras nem a subida do segredo: a corrida inteira fica na própria pista.
  const run = new GameRun({ ...rules, letterEvery: 0, climbGates: 0, prizes: rules.prizes.map(() => 0) }, seed);
  const seen: number[] = [];
  const keep = (ticks: number) => { for (let index = 0; index < ticks && !run.isDead; index += 1) { run.step(); run.events.length = 0; seen.push(Math.round(run.x), Math.round(run.y)); } };
  let isHeld = false;
  let steps: Option[] = [];
  while (!run.isDead && run.metres < metres) {
    if (steps.length < LOOK / STEP - 6) steps = plan(run, LOOK, isHeld, { left: BUDGET }) ?? steps;
    const option = steps.shift() ?? 'none';
    if (option === 'press') { run.press(); isHeld = true; } else if (option === 'release') { run.release(); isHeld = false; } else if (option === 'slide') run.slide();
    keep(STEP);
    await new Promise((resolve) => setImmediate(resolve));
  }
  if (isHeld) run.release();
  keep(LONGEST);
  const path: number[] = [];
  for (let tick = run.tick - 1; tick >= Math.max(0, run.tick - LONGEST); tick -= GHOST_STEP) path.unshift(seen[tick * 2], seen[tick * 2 + 1]);
  return { path, metres: run.metres, isDead: run.isDead };
}

/** A mesma pista tem sempre as mesmas: repetir, ou duas API ao mesmo tempo, não cria outras. */
const digest = (track: string, target: number) => createHash('sha256').update(`${track}:${target}`).digest('hex');
const idOf = (hash: string) => `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;

/** Grava as que faltam na pista de agora de cada jogo. Devolve quantas criou. */
export async function trainRivals(targets: readonly number[] = TARGETS): Promise<number> {
  let made = 0;
  for (const { code, config } of await listGames()) {
    const rules = engineRules(config);
    if (!rules.rivalSeconds || !rules.letterEvery || !rules.trainingRivals) continue;
    const track = trackOf(rules);
    for (const target of targets) {
      const hash = digest(track, target);
      if ((await pool.query('SELECT 1 FROM gamification.tb_game_ghost WHERE id_run = $1', [idOf(hash)])).rowCount) continue;
      // Uma pista em que o sistema cai cedo demais dá lugar a outra; a melhor delas fica.
      let best: { seed: number; path: number[]; metres: number; isDead: boolean } | null = null;
      for (let attempt = 0; attempt < 3 && (best?.metres ?? 0) < target; attempt += 1) {
        const seed = parseInt(hash.slice(32 + attempt * 8, 40 + attempt * 8), 16);
        const run = { seed, ...await train(rules, seed, target) };
        if (run.metres > (best?.metres ?? 0)) best = run;
      }
      await pool.query('INSERT INTO gamification.tb_game_ghost (id_run, fk_game, track, seed, path, is_dead, is_training) VALUES ($1, $2, $3, $4, $5, $6, TRUE) ON CONFLICT DO NOTHING', [idOf(hash), code, track, best!.seed, best!.path, best!.isDead]);
      made += 1;
    }
  }
  return made;
}

let timer: NodeJS.Timeout | null = null;
let isRunning = false;
async function tick(): Promise<void> {
  if (isRunning) return;
  isRunning = true;
  try { await trainRivals(); } catch (error) { console.warn('[Jogos] Corridas de treino não gravadas:', error instanceof Error ? error.message : error); } finally { isRunning = false; }
}
export function startGameTraining(): void {
  if (timer) return;
  void tick();
  timer = setInterval(() => void tick(), POLL_MS);
  timer.unref();
}
export function stopGameTraining(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
