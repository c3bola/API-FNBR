import { NextFunction, Request, Response } from 'express';
import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../http';
import { authMiddleware } from './auth.middleware';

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
    const result = await pool.query(
      `SELECT r.is_admin FROM iam.tb_user u JOIN iam.tb_role r ON r.id_role = u.fk_id_role
       WHERE u.id_user = $1 AND u.status = 'active'`,
      [currentUserId(request)],
    );
    if (adminOnly && !result.rows[0]?.is_admin) throw new HttpError(403, 'Acesso restrito a administradores.');
    if (!result.rows.length) throw new HttpError(403, 'Esta conta foi suspensa ou removida.');
    next();
  } catch (error) {
    next(error);
  }
};

export const adminAuth = [authMiddleware, requireAccount(true)];
/** Qualquer conta ativa, para o que a pessoa faz com os próprios dados. */
export const memberAuth = [authMiddleware, requireAccount(false)];
