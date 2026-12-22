import { todaysSlot } from './knowledge.mappers';
import { knowledgeService, schedulerEnabled } from './knowledge.service';

/**
 * Sincronização diária às 00:01 UTC. Confere a cada minuto se a de hoje já rodou, então também recupera um dia em que a
 * API estava fora do ar no horário. Se falhar por inteiro, tenta de novo a cada 30 minutos, no máximo 3 vezes por dia.
 */
const POLL_MS = 60_000;
const RETRY_AFTER_MS = 30 * 60_000;
const MAX_ATTEMPTS = 3;

let timer: NodeJS.Timeout | null = null;
let running = false;
let warnedMissingTable = false;

export function isDue(now: Date, runs: { status: string; started_at: Date }[]): boolean {
  if (now.getTime() < todaysSlot(now).getTime()) return false;
  if (!runs.length) return true;
  const [last] = runs;
  if (last.status !== 'failed' || runs.length >= MAX_ATTEMPTS) return false;
  return now.getTime() - new Date(last.started_at).getTime() >= RETRY_AFTER_MS;
}

async function tick() {
  if (running) return;
  running = true;
  try {
    const now = new Date();
    if (isDue(now, await knowledgeService.scheduledSince(todaysSlot(now)))) {
      console.log('[Base de conhecimento] Iniciando a sincronização diária com a Fortnite-API.');
      await knowledgeService.runScheduled();
    }
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === '42P01') {
      if (!warnedMissingTable) {
        warnedMissingTable = true;
        console.warn('[Base de conhecimento] Tabelas ainda não existem; aplique a migração 017_base_de_conhecimento.sql.');
      }
    } else if ((error as { statusCode?: number }).statusCode !== 409) {
      // 409: uma sincronização pedida no painel ainda está rodando; a próxima volta tenta de novo.
      console.error('[Base de conhecimento] Erro no agendamento:', error);
    }
  } finally {
    running = false;
  }
}

export function startKnowledgeScheduler(): void {
  if (timer || !schedulerEnabled()) return;
  void knowledgeService.abandonInterrupted().catch(() => undefined).then(tick);
  timer = setInterval(() => void tick(), POLL_MS);
  timer.unref();
}

export function stopKnowledgeScheduler(): void {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
}
