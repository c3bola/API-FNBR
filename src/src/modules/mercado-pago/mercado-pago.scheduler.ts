import { vipsService } from '../vips/vips.service';
import { mercadoPagoService } from './mercado-pago.service';

const POLL_MS = 60_000;
let timer: NodeJS.Timeout | null = null;
let running = false;

async function tick(): Promise<void> {
  await vipsService.advancePlans().catch((error) => console.error('[Vips] Erro ao passar para o plano seguinte:', error instanceof Error ? error.message : error));
  // Sem o token a integração está desligada.
  if (running || !process.env.MERCADO_PAGO_ACCESS_TOKEN?.trim()) return;
  running = true;
  try {
    // Desligue com MERCADO_PAGO_POLL=0 numa máquina de desenvolvimento que use o token de produção.
    if (process.env.MERCADO_PAGO_POLL !== '0') {
      await mercadoPagoService.syncRecentPayments().catch((error) => {
        console.error('[MercadoPago] Erro ao conferir os recebimentos da conta:', error instanceof Error ? error.message : error);
      });
    }
    await mercadoPagoService.retryNotifications();
  } catch (error) {
    console.error('[MercadoPago] Erro ao repetir avisos de pagamento:', error instanceof Error ? error.message : error);
  } finally {
    running = false;
  }
}

export function startMercadoPagoRetries(): void {
  if (timer) return;
  timer = setInterval(() => void tick(), POLL_MS);
  timer.unref();
  void tick();
}

export function stopMercadoPagoRetries(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
