import { HttpError } from '../../shared/http';
import { MercadoPagoPaymentPayload } from './mercado-pago.utils';

const DEFAULT_API_BASE = 'https://api.mercadopago.com';
const TIMEOUT_MS = 15_000;

/** A Public Key tem o mesmo prefixo do Access Token, mas é só `APP_USR-` e um UUID: não consulta pagamentos. */
export const looksLikePublicKey = (token: string): boolean => /^(APP_USR|TEST)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(token);

export interface MercadoPagoClient {
  getPayment(paymentId: string): Promise<MercadoPagoPaymentPayload>;
}

class HttpMercadoPagoClient implements MercadoPagoClient {
  async getPayment(paymentId: string): Promise<MercadoPagoPaymentPayload> {
    const token = process.env.MERCADO_PAGO_ACCESS_TOKEN?.trim();
    if (!token) throw new HttpError(503, 'MERCADO_PAGO_ACCESS_TOKEN não configurado.');
    if (looksLikePublicKey(token)) {
      throw new HttpError(503, 'MERCADO_PAGO_ACCESS_TOKEN contém a Public Key. Use o Access Token de produção (Suas integrações > Credenciais de produção).');
    }
    const baseUrl = (process.env.MERCADO_PAGO_API_BASE_URL || DEFAULT_API_BASE).replace(/\/+$/, '');
    let response: Response;
    try {
      response = await fetch(`${baseUrl}/v1/payments/${encodeURIComponent(paymentId)}`, {
        method: 'GET',
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/json',
        },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new HttpError(502, `Falha ao consultar pagamento ${paymentId} no Mercado Pago: ${error instanceof Error ? error.message : 'erro de rede'}`);
    }
    if (response.status === 404) {
      throw new HttpError(404, `Pagamento ${paymentId} não encontrado no Mercado Pago.`);
    }
    if (response.status === 401 || response.status === 403) {
      throw new HttpError(503, `O Mercado Pago recusou o MERCADO_PAGO_ACCESS_TOKEN (status ${response.status}). Confira se é o Access Token de produção da conta que recebe o Pix.`);
    }
    if (!response.ok) {
      throw new HttpError(502, `Mercado Pago retornou status ${response.status} ao consultar o pagamento ${paymentId}.`);
    }
    return (await response.json()) as MercadoPagoPaymentPayload;
  }
}

export const mercadoPagoClient: MercadoPagoClient = new HttpMercadoPagoClient();
