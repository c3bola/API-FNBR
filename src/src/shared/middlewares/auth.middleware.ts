import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { getJwtSecret } from '../jwt-secret';

/** Escopo das sessões longas dos sites, que só servem para o que a pessoa faz com os próprios dados. */
export const SITE_SCOPE = 'site';
/** Escopo do jogo aberto no Telegram. O acesso vai no endereço da página, que alguém pode copiar: só abre as rotas dos jogos. */
export const GAME_SCOPE = 'game';
const GAME_PATHS = /^\/api\/v1\/elementario\/me\/(games|game-runs)\//;

const authenticate = (acceptsSite: boolean) => (req: Request, res: Response, next: NextFunction): void => {
  const authHeader = req.headers.authorization;
  const bearerToken = authHeader && /^Bearer\s+(\S+)$/i.exec(authHeader)?.[1];
  if (!bearerToken) {
    res.status(401).json({
      statusCode: 401,
      message: 'A Bearer token is required.',
      error: 'Unauthorized',
    });
    return;
  }

  try {
    const decoded = jwt.verify(bearerToken, getJwtSecret());
    if (!acceptsSite && typeof decoded === 'object' && decoded.scope === SITE_SCOPE) throw new Error('Site session outside the site.');
    if (typeof decoded === 'object' && decoded.scope === GAME_SCOPE && !(acceptsSite && GAME_PATHS.test(req.originalUrl))) throw new Error('Game session outside the games.');
    Reflect.set(req, 'user', decoded);
    next();
  } catch {
    res.status(401).json({
      statusCode: 401,
      message: 'The Bearer token is invalid or expired.',
      error: 'Unauthorized',
    });
  }
};

export const authMiddleware = authenticate(false);
/** Aceita também a sessão longa dos sites. */
export const siteAuthMiddleware = authenticate(true);
