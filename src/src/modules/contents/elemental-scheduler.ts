import { contentsService } from './contents.service';

const POLL_MS = 30_000;
let timer: NodeJS.Timeout | null = null;
let running = false;
let warnedMissingTable = false;

async function tick() {
  if (running) return;
  running = true;
  try {
    const executed = await contentsService.processDueSchedules();
    if (executed > 0) {
      console.log(`[Elementario] ${executed} agendamento(s) de ativação de elementais executado(s).`);
    }
  } catch (err: unknown) {
    const pgCode = typeof err === 'object' && err !== null && 'code' in err ? String((err as { code?: unknown }).code) : '';
    if (pgCode === '42P01') {
      if (!warnedMissingTable) {
        warnedMissingTable = true;
        console.warn('[Elementario] Tabela tb_elemental_activation_schedule ainda não existe; rode database/elementario-management.sql.');
      }
    } else {
      console.error('[Elementario] Erro ao processar agendamentos de elementais:', err);
    }
  } finally {
    running = false;
  }
}

export function startElementalScheduler(): void {
  if (timer) return;
  void tick();
  timer = setInterval(() => {
    void tick();
  }, POLL_MS);
  timer.unref();
}

export function stopElementalScheduler(): void {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
}
