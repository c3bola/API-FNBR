import { mercadoPagoService } from './mercado-pago.service';

const POLL_MS = 60_000;
let timer: NodeJS.Timeout | null = null;
let running = false;

async function tick(): Promise<void> {
  // Sem o token a integração está desligada.
  if (running || !process.env.MERCADO_PAGO_ACCESS_TOKEN?.trim()) return;
  running = true;
  try {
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
}

export function stopMercadoPagoRetries(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
