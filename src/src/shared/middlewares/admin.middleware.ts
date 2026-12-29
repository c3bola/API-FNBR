import { NextFunction, Request, Response } from 'express';
import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../http';
import { authMiddleware, siteAuthMiddleware } from './auth.middleware';
import { panelGrants } from './panel-access';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function currentUserId(request: Request): string {
  const subject = Reflect.get(request, 'user')?.sub;
  if (typeof subject !== 'string' || !UUID.test(subject)) throw new HttpError(401, 'Sessão inválida. Entre novamente.');
  return subject;
}

/**
 * Confere a conta no banco a cada requisição, e não no token: rebaixar ou suspender
 * alguém tem efeito imediato.
 */
const requireAccount = (adminOnly: boolean) => async (request: Request, _response: Response, next: NextFunction): Promise<void> => {
  try {
    if (adminOnly) {
      const grants = await panelGrants(currentUserId(request));
      if (!grants) throw new HttpError(403, 'Acesso restrito a administradores.');
      Reflect.set(request, 'panelGrants', grants);
      return next();
    }
    const result = await pool.query(`SELECT 1 FROM iam.tb_user WHERE id_user = $1 AND status = 'active'`, [currentUserId(request)]);
    if (!result.rows.length) throw new HttpError(403, 'Esta conta foi suspensa ou removida.');
    next();
  } catch (error) {
    next(error);
  }
};

export const adminAuth = [authMiddleware, requireAccount(true)];
/** Qualquer conta ativa, para o que a pessoa faz com os próprios dados. */
export const memberAuth = [siteAuthMiddleware, requireAccount(false)];
