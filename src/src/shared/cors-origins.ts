import cors from 'cors';
import { RequestHandler } from 'express';

/**
 * Sites que podem chamar a API pelo navegador. Um projeto novo em `*.fortcards.me` já entra sozinho;
 * só um site em outro domínio precisa ser acrescentado aqui.
 */
const ALLOWED_ORIGINS: (string | RegExp)[] = [
  'https://fortcards.me',
  /^https:\/\/(?:[a-z0-9-]+\.)+fortcards\.me$/,
  // Desenvolvimento: painel, sites e prévias, em qualquer porta.
  /^http:\/\/(?:localhost|127\.0\.0\.1):\d+$/,
];

/** `CORS_ORIGIN` no `.env` é opcional e só acrescenta origens (`*` libera todas). */
const extras = (process.env.CORS_ORIGIN ?? '').split(',').map((origin) => origin.trim()).filter(Boolean);

const forSites = cors({ origin: extras.includes('*') ? '*' : [...ALLOWED_ORIGINS, ...extras] });
/** Imagens públicas: a resposta é igual para todos, senão o cache do Cloudflare guardaria a liberação de um site só. */
const forEveryone = cors({ origin: '*' });

export const corsPolicy: RequestHandler = (request, response, next) =>
  (request.path.startsWith('/uploads/') ? forEveryone : forSites)(request, response, next);
