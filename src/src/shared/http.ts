import { NextFunction, Request, RequestHandler, Response } from 'express';

const REASONS: Record<number, string> = {
  400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found',
  409: 'Conflict', 413: 'Payload Too Large', 415: 'Unsupported Media Type', 502: 'Bad Gateway', 503: 'Service Unavailable',
};

/** Erro com mensagem segura para o cliente. Qualquer outro erro vira 500 genérico. */
export class HttpError extends Error {
  constructor(readonly statusCode: number, message: string) {
    super(message);
    this.name = 'HttpError';
  }

  toJSON() {
    return { statusCode: this.statusCode, message: this.message, error: REASONS[this.statusCode] ?? 'Error' };
  }
}

/**
 * Requisição das rotas da API. No Express 5 só um parâmetro curinga (`*nome`) chega como lista;
 * as rotas daqui só usam `:nome`, que é sempre texto. Não registre curingas com `route()`.
 */
export type ApiRequest = Request<Record<string, string>>;

/** Encaminha rejeições ao tratador de erros e responde com o valor devolvido (204 se não houver). */
export function route(handler: (request: ApiRequest, response: Response) => Promise<unknown>, status = 200): RequestHandler {
  return (request: Request, response: Response, next: NextFunction): void => {
    handler(request as ApiRequest, response)
      .then((body) => {
        if (response.headersSent) return;
        if (body === undefined) response.status(204).end();
        else response.status(status).json(body);
      })
      .catch(next);
  };
}
