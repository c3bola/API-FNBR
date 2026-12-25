import { HttpError } from '../../shared/http';
import { MercadoPagoPaymentPayload } from './mercado-pago.utils';

const DEFAULT_API_BASE = 'https://api.mercadopago.com';
const TIMEOUT_MS = 15_000;
const PAGE_SIZE = 50;
const MAX_PAGES = 20;

/** A Public Key tem o mesmo prefixo do Access Token, mas é só `APP_USR-` e um UUID: não consulta pagamentos. */
export const looksLikePublicKey = (token: string): boolean => /^(APP_USR|TEST)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(token);

export interface MercadoPagoClient {
  getPayment(paymentId: string): Promise<MercadoPagoPaymentPayload>;
  /** Pagamentos criados ou alterados nos últimos dias, dos mais recentes para os mais antigos. */
  recentPayments(days: number): Promise<MercadoPagoPaymentPayload[]>;
}

class HttpMercadoPagoClient implements MercadoPagoClient {
  async getPayment(paymentId: string): Promise<MercadoPagoPaymentPayload> {
    return this.request<MercadoPagoPaymentPayload>(`/v1/payments/${encodeURIComponent(paymentId)}`, `o pagamento ${paymentId}`);
  }

  async recentPayments(days: number): Promise<MercadoPagoPaymentPayload[]> {
    const found: MercadoPagoPaymentPayload[] = [];
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const query = new URLSearchParams({
        range: 'date_last_updated', begin_date: `NOW-${days}DAYS`, end_date: 'NOW', sort: 'date_last_updated', criteria: 'desc',
        limit: String(PAGE_SIZE), offset: String(page * PAGE_SIZE),
      });
      const { results = [] } = await this.request<{ results?: MercadoPagoPaymentPayload[] }>(`/v1/payments/search?${query}`, 'os pagamentos recentes');
      found.push(...results);
      if (results.length < PAGE_SIZE) break;
    }
    return found;
  }

  private async request<T>(path: string, subject: string): Promise<T> {
    const token = process.env.MERCADO_PAGO_ACCESS_TOKEN?.trim();
    if (!token) throw new HttpError(503, 'MERCADO_PAGO_ACCESS_TOKEN não configurado.');
    if (looksLikePublicKey(token)) {
      throw new HttpError(503, 'MERCADO_PAGO_ACCESS_TOKEN contém a Public Key. Use o Access Token de produção (Suas integrações > Credenciais de produção).');
    }
    const baseUrl = (process.env.MERCADO_PAGO_API_BASE_URL || DEFAULT_API_BASE).replace(/\/+$/, '');
    let response: Response;
    try {
      response = await fetch(`${baseUrl}${path}`, {
        method: 'GET',
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/json',
        },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new HttpError(502, `Falha ao consultar ${subject} no Mercado Pago: ${error instanceof Error ? error.message : 'erro de rede'}`);
    }
    if (response.status === 404) {
      throw new HttpError(404, `O Mercado Pago não encontrou ${subject}.`);
    }
    if (response.status === 401 || response.status === 403) {
      throw new HttpError(503, `O Mercado Pago recusou o MERCADO_PAGO_ACCESS_TOKEN (status ${response.status}). Confira se é o Access Token de produção da conta que recebe o Pix.`);
    }
    if (!response.ok) {
      throw new HttpError(502, `Mercado Pago retornou status ${response.status} ao consultar ${subject}.`);
    }
    return (await response.json()) as T;
  }
}

export const mercadoPagoClient: MercadoPagoClient = new HttpMercadoPagoClient();
