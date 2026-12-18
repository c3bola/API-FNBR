import { Router } from 'express';
import { pool } from '../../infra/database/postgres.config';
import { route } from '../../shared/http';
import { currentUserId } from '../../shared/middlewares/admin.middleware';
import { ensureTelegramUser } from '../../shared/telegram/telegram-identity';
import { vipsService } from './vips.service';

const vipsRoutes = Router();

vipsRoutes.get('/vips', route(() => vipsService.overview()));
vipsRoutes.post('/vips/payments', route(async (request) => {
  const { telegramId, ...payment } = request.body;
  const { userId } = await ensureTelegramUser(pool, { id: telegramId });
  return vipsService.registerPaymentFromPanel({ ...payment, userId, registeredBy: currentUserId(request) });
}, 201));
vipsRoutes.post('/vips/sync-telegram', route(() => vipsService.syncTelegram()));
vipsRoutes.get('/vips/cash', route((request) => vipsService.cash(request.query.month as string | undefined)));
vipsRoutes.get('/vips/cash/config', route(() => vipsService.cashConfig()));
vipsRoutes.put('/vips/cash/config', route((request) => vipsService.saveCashConfig(request.body)));
vipsRoutes.get('/vips/:memberId/payments', route((request) => vipsService.payments(request.params.memberId)));
vipsRoutes.put('/vips/:memberId', route((request) => vipsService.updateFromPanel(request.params.memberId, request.body)));
vipsRoutes.post('/vips/:memberId/cancel', route((request) => vipsService.cancelFromPanel(request.params.memberId, request.body.reason)));
vipsRoutes.patch('/vips/:memberId/benefits', route((request) => vipsService.setBenefit(
  request.params.memberId, request.body.benefitKey, request.body.isActive)));

export { vipsRoutes };
