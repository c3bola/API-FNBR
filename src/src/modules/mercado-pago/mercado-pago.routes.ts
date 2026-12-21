import { Router } from 'express';
import { route } from '../../shared/http';
import { mercadoPagoService } from './mercado-pago.service';

const mercadoPagoWebhookRoutes = Router();

/**
 * Webhook público do Mercado Pago (monitora exclusivamente recebimentos PIX).
 * A autenticidade é validada via assinatura HMAC-SHA256 (`x-signature`); sem `MERCADO_PAGO_WEBHOOK_SECRET`, tudo é recusado.
 */
mercadoPagoWebhookRoutes.post('/mercado-pago', route((request) => mercadoPagoService.handleWebhook({
  query: request.query as Record<string, unknown>,
  body: (request.body ?? {}) as Record<string, unknown>,
  headers: request.headers as Record<string, string | string[] | undefined>,
})));

export { mercadoPagoWebhookRoutes };
