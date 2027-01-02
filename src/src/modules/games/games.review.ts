import type { GameDevice, GameOrientation } from './games.device';
import { GameRules, MAX_TICKS, Rival, simulate, RunResult, tickOf, TICKS_PER_SECOND } from './engine';
import { SecretProgress, trackSecret } from './games.secret-progress';

/** O site manda os toques enquanto a pessoa joga: `count` é quantos já tinham chegado e `at`, a hora da API. */
export interface Checkpoint { tick: number; count: number; at: string }
export interface FinishedRun { device?: GameDevice; orientation?: GameOrientation; ticks: number; score: number; inputs: number[]; pausedMs: number; pauses: number }
/** O que se mede dos pulos de uma partida. `leads` vem do motor: a quantos instantes do perigo foi cada pulo do chão. */
export interface Touches { leads: number[]; inputs: number[] }
/** Quanto os toques se repetem, em %, somando as partidas recentes da pessoa. É só um sinal para a equipe: uma pessoa varia, e um robô simples, quase nada. */
export interface Reading { runs: number; jumps: number; sameLead: number | null; touches: number; sameHold: number | null }
export interface RunEvidence { /** As partidas recentes da mesma pessoa: uma só tem poucos pulos do chão para dizer alguma coisa. */ history?: Touches[]; /** Os trechos de outras pessoas que foram com a partida. */ rivals?: Rival[]; rules: GameRules; seed: number; startedAt: Date; checkpoints: Checkpoint[]; /** Toques que já tinham chegado. */ received: number[] }

/**
 * Provas: a partida não pode ter acontecido assim, e nada é pago.
 * - `score`: o navegador disse um placar que a partida refeita não dá.
 * - `desync`: refeita, a partida acaba antes do que foi dito, ou os toques são impossíveis.
 * - `speed`: durou menos tempo de relógio do que o jogo leva.
 * - `history`: os toques mudaram depois de enviados, como quem volta no tempo.
 * Suspeitas: pode ter explicação, e os pontos esperam a equipe.
 * - `robotic`: pulos regulares demais para uma pessoa.
 * - `slow`: muito mais tempo de relógio do que de jogo, sem pausa que explique.
 * - `pauses`: pausas demais. - `gaps`: a partida não foi acompanhada enquanto acontecia. - `high`: placar acima do que o painel deixa passar sozinho.
 */
export const PROOFS = ['score', 'desync', 'speed', 'history'] as const;
export const SUSPICIONS = ['robotic', 'slow', 'pauses', 'gaps', 'high'] as const;
export type ReviewReason = (typeof PROOFS)[number] | (typeof SUSPICIONS)[number];
export interface ReviewItem { reason: ReviewReason; detail: string }
export interface Review { status: 'approved' | 'review' | 'rejected'; result: RunResult; reasons: ReviewItem[]; leads: number[]; reading: Reading; /** Até onde a corrida chegou no caminho do segredo. */ near: SecretProgress }

export const CHECKPOINT_TICKS = 10 * TICKS_PER_SECOND;
/** Folga do relógio: a rede atrasa a resposta que começa a partida. */
const CLOCK_SLACK = 2;
const MIN_JUMPS = 40;
/** Parte dos pulos a até tantos instantes de 1/60 s do pulo do meio. Uma pessoa atenta fica perto da metade; um ou outro pulo diferente não esconde um robô. */
const ROBOTIC_SHARE = 0.8;
const ROBOTIC_LEAD = 1.5;
const ROBOTIC_HOLD = 0.6;

const isOrdered = (inputs: number[], ticks: number) => inputs.every((input, index) => Number.isInteger(input) && tickOf(input) <= ticks && (index === 0 || tickOf(input) >= tickOf(inputs[index - 1])));

/** Que parte dos valores fica a até `range` do que está no meio. */
export function sameness(values: number[], range: number): number {
  const middle = [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  return values.filter((value) => Math.abs(value - middle) <= range).length / values.length;
}
const percent = (value: number) => `${Math.round(value * 100)}%`;
/** Quanto durou cada toque. Os deslizes ficam no meio dos toques, e não contam como um. */
function holdsOf(inputs: number[]): number[] {
  const touches = inputs.filter((input) => input >= 0);
  return touches.flatMap((tick, index) => index % 2 ? [tick - touches[index - 1]] : []);
}

/**
 * Relógio gasto por tempo de jogo, no acompanhamento do meio. Uma pausa ou uma queda da rede atrasa um ou dois; quem deixa o jogo em câmera lenta
 * para ter mais tempo de reagir atrasa todos, também quando diz que foram pausas. Com poucos acompanhamentos não dá para saber: devolve 1.
 */
export function pace(checkpoints: Checkpoint[]): number {
  const steps = checkpoints.slice(1).map(({ tick, at }, index) => (new Date(at).getTime() - new Date(checkpoints[index].at).getTime()) / 1000 / ((tick - checkpoints[index].tick) / TICKS_PER_SECOND));
  return steps.length < 4 ? 1 : steps.sort((a, b) => a - b)[Math.floor((steps.length - 1) / 2)];
}

/** Refaz a partida e compara com o que o navegador disse e com o relógio da API. */
export function review({ rules, seed, startedAt, checkpoints, received, rivals = [], history = [] }: RunEvidence, run: FinishedRun, reviewAbove: number, now = new Date()): Review {
  const reasons: ReviewItem[] = [];
  const add = (reason: ReviewReason, detail: string) => reasons.push({ reason, detail });
  const seconds = (value: number) => `${value.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} s`;
  const isPossible = run.ticks <= MAX_TICKS && isOrdered(run.inputs, run.ticks);
  const progress = trackSecret();
  const game = simulate(rules, seed, isPossible ? run.inputs : [], isPossible ? run.ticks : 0, rivals, progress.each);
  const result = game.result();
  if (!isPossible) add('desync', 'A lista de toques está fora de ordem ou passa do fim da partida.');
  else if (result.ticks < run.ticks) add('desync', `Refeita, a partida acaba em ${seconds(result.ticks / TICKS_PER_SECOND)}, e o navegador disse ${seconds(run.ticks / TICKS_PER_SECOND)}.`);
  if (isPossible && result.score !== run.score) add('score', `O navegador disse ${run.score.toLocaleString('pt-BR')}, e a partida refeita dá ${result.score.toLocaleString('pt-BR')}.`);

  const elapsed = (at: Date | string) => (new Date(at).getTime() - startedAt.getTime()) / 1000;
  const [clock, played] = [elapsed(now), run.ticks / TICKS_PER_SECOND];
  const early = [...checkpoints.map(({ tick, at }) => ({ tick, clock: elapsed(at) })), { tick: run.ticks, clock }].find((item) => item.clock + CLOCK_SLACK < item.tick / TICKS_PER_SECOND);
  if (early) add('speed', `${seconds(early.tick / TICKS_PER_SECOND)} de jogo em ${seconds(early.clock)} de relógio.`);

  const last = checkpoints[checkpoints.length - 1];
  const isSame = received.every((tick, index) => run.inputs[index] === tick) && (!last || (run.ticks >= last.tick && run.inputs.filter((input) => tickOf(input) < last.tick).length <= last.count));
  if (!isSame) add('history', 'Os toques do fim não são os mesmos que foram enviados durante a partida.');

  const own: Touches = { leads: [...game.leads], inputs: isPossible ? run.inputs : [] };
  const all = [own, ...history];
  const [leads, holds] = [all.flatMap((item) => item.leads), all.flatMap(({ inputs }) => holdsOf(inputs))];
  const [sameLead, sameHold] = [leads.length ? sameness(leads, ROBOTIC_LEAD) : null, holds.length ? sameness(holds, ROBOTIC_HOLD) : null];
  const whole = (value: number | null) => value === null ? null : Math.round(value * 100);
  const reading: Reading = { runs: all.length, jumps: leads.length, sameLead: whole(sameLead), touches: holds.length, sameHold: whole(sameHold) };
  if (!reasons.length) {
    const where = all.length > 1 ? `, nas últimas ${all.length} partidas` : '';
    if (sameLead !== null && leads.length >= MIN_JUMPS && sameLead >= ROBOTIC_SHARE) add('robotic', `${percent(sameLead)} dos ${leads.length} pulos à mesma distância do perigo${where}.`);
    else if (sameHold !== null && holds.length >= MIN_JUMPS && sameHold >= ROBOTIC_SHARE + 0.1) add('robotic', `${percent(sameHold)} dos ${holds.length} toques com a mesma duração${where}.`);
    const paused = Math.min(run.pausedMs / 1000, Math.max(0, clock - played));
    const rhythm = pace(checkpoints);
    if (rhythm > 1.3) add('slow', `Cada 10 s de jogo levaram cerca de ${seconds(rhythm * 10)} de relógio, do começo ao fim.`);
    else if (clock - paused > played * 1.35 + 15) add('slow', `${seconds(played)} de jogo em ${seconds(clock - paused)} de relógio, sem contar as pausas.`);
    if (run.pauses > 6 && run.pauses > played / 15) add('pauses', `${run.pauses} pausas em ${seconds(played)} de jogo.`);
    const expected = Math.floor(run.ticks / CHECKPOINT_TICKS);
    if (expected >= 3 && checkpoints.length < expected / 2) add('gaps', `Chegaram ${checkpoints.length} de ${expected} acompanhamentos durante a partida.`);
    if (reviewAbove && result.score > reviewAbove) add('high', `Placar acima de ${reviewAbove.toLocaleString('pt-BR')}.`);
  }
  const isProven = reasons.some(({ reason }) => (PROOFS as readonly string[]).includes(reason));
  return { status: isProven ? 'rejected' : reasons.length ? 'review' : 'approved', result, reasons, leads: own.leads, reading, near: progress.read() };
}
