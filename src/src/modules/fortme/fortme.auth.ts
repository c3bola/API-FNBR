import { createHash, timingSafeEqual } from 'crypto';
import { NextFunction, Request, Response } from 'express';

export function fortmeServiceAuth(req: Request, res: Response, next: NextFunction): void {
  const expected = process.env.FNBR_API_TOKEN;
  const token = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
  if (!expected) {
    console.error('[FortMe] FNBR_API_TOKEN is not configured.');
  }
  if (!expected || !token || !timingSafeEqual(
    createHash('sha256').update(expected).digest(),
    createHash('sha256').update(token).digest(),
  )) {
    res.status(401).json({ status: 'error', error: 'Unauthorized' });
    return;
  }
  next();
}
