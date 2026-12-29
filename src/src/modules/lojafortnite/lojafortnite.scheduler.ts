import { schedulerEnabled } from '../knowledge/knowledge.service';
import { botSettings, LOJAFORTNITE_BOT_ID } from './lojafortnite.settings';
import { predictionService } from './prediction.service';
import { shopMirror } from './shop.mirror';
import { dayOf } from './shop.offers';

const POLL_MS = 60_000;
/** Brasília está sempre três horas atrás do UTC. */
const BRASILIA_OFFSET = 3;
/** Uma origem fora do ar não é consultada a cada minuto. O histórico tem 30 MB. */
const HISTORY_RETRY_MS = 30 * 60_000;

let timer: NodeJS.Timeout | null = null;
let isRunning = false;
let historyTriedAt = 0;
let warnedMissingTable = false;

/** Copia a loja, completa o histórico e faz a previsão: por volta das 17h os palpites, depois das 21h a conferência e o ajuste. */
export async function advanceShop(now = new Date()): Promise<void> {
  const last = await shopMirror.current();
  // Uma loja que não respondeu não impede a conferência da previsão.
  if (shopMirror.isDue(now, last)) await shopMirror.sync().catch((error: Error) => console.error('[Loja Fortnite] A loja não foi atualizada:', error.message));
  if (now.getTime() - historyTriedAt > HISTORY_RETRY_MS && await shopMirror.needsHistory(now)) {
    historyTriedAt = now.getTime();
    console.log(`[Loja Fortnite] Histórico importado: ${await shopMirror.importHistory()} períodos.`);
  }
  const shop = await shopMirror.current();
  if (!shop || !shopMirror.isSettled(now, shop) || await shopMirror.needsHistory(now)) return;
  const { settings } = await botSettings(LOJAFORTNITE_BOT_ID);
  const isToday = dayOf(shop.shopDate) === dayOf(now);
  await predictionService.advance({ shopDay: dayOf(shop.shopDate), predict: isToday && now.getUTCHours() >= settings.predictionHour + BRASILIA_OFFSET, size: settings.predictionSize });
}

async function tick(): Promise<void> {
  if (isRunning) return;
  isRunning = true;
  try {
    await advanceShop();
  } catch (error) {
    if ((error as { code?: string }).code === '42P01') {
      if (!warnedMissingTable) console.warn('[Loja Fortnite] Tabelas ainda não existem; aplique a migração 041_lojafortnite.sql.');
      warnedMissingTable = true;
    } else console.error('[Loja Fortnite] Falha na rotina da loja:', (error as Error).message);
  } finally {
    isRunning = false;
  }
}

/** Segue a mesma chave da base de conhecimento (`KNOWLEDGE_SYNC_SCHEDULE`), porque a origem é a mesma. */
export function startLojafortnite(): void {
  if (timer || !schedulerEnabled()) return;
  void tick();
  timer = setInterval(() => void tick(), POLL_MS);
  timer.unref();
}

export function stopLojafortnite(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
