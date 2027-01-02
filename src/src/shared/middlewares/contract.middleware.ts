import path from 'path';
import { NextFunction, Request, RequestHandler, Response } from 'express';
import * as OpenApiValidator from 'express-openapi-validator';
import { HttpError } from '../http';

/** Cópia do contrato montado em /openapi-fnbr, feita por `npm run generate:api`: a API no ar não muda quando o contrato é montado de novo. */
const CONTRACT = path.resolve(__dirname, '../../../contract/openapi.yaml');
/** O conteúdo dos uploads é conferido por quem grava o arquivo. */
const UPLOAD = /\/(render-assets|render-assets\/[^/]+\/file|assets|story-audio|game-audio|custom-emojis\/[^/]+\/image)$/;

/** Valida contra o OpenAPI as requisições dos caminhos informados (relativos a /api/v1). */
export function contractValidation(prefixes: string[]): RequestHandler[] {
  const covered = new RegExp(`^/api/v1(${prefixes.join('|')})(/|$)`);
  return OpenApiValidator.middleware({
    apiSpec: CONTRACT,
    validateSecurity: false,
    fileUploader: false,
    validateResponses: process.env.OPENAPI_VALIDATE_RESPONSES === '1',
    ignoreUndocumented: true,
    ignorePaths: (url: string) => {
      const pathname = url.split('?')[0];
      return !covered.test(pathname) || UPLOAD.test(pathname);
    },
  });
}

interface ContractError { status?: unknown; errors?: Array<{ path?: string; message?: string }> }

/** Converte o erro do validador na resposta padrão, dizendo qual campo está errado. */
export function contractErrors(error: unknown, _request: Request, _response: Response, next: NextFunction): void {
  const details = error as ContractError | null;
  if (error instanceof HttpError || !details || !Array.isArray(details.errors) || typeof details.status !== 'number' || details.status >= 500) {
    next(error);
    return;
  }
  const first = details.errors[0];
  const field = first?.path?.replace(/^\/(body|query|params)\/?/, '').replace(/\//g, '.');
  next(new HttpError(details.status, field ? `Dado inválido em "${field}": ${first?.message}.` : `Requisição inválida: ${first?.message ?? 'formato não aceito'}.`));
}
