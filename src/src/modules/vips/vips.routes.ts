import { Router } from 'express';
import { pool } from '../../infra/database/postgres.config';
import { route } from '../../shared/http';
import { currentUserId } from '../../shared/middlewares/admin.middleware';
import { ensureTelegramUser } from '../../shared/telegram/telegram-identity';
import { clubPlansService } from './club-plans.service';
import { promotionsService } from './promotions.service';
import { vipsService } from './vips.service';
import { mercadoPagoService } from '../mercado-pago/mercado-pago.service';

const vipsRoutes = Router();

vipsRoutes.get('/vips', route(() => vipsService.overview()));
vipsRoutes.post('/vips/payments', route(async (request) => {
  const { telegramId, mpPaymentRecordId, ...payment } = request.body;
  const { userId } = await ensureTelegramUser(pool, { id: telegramId });
  if (mpPaymentRecordId) return mercadoPagoService.registerByStaff(mpPaymentRecordId, { ...payment, userId, registeredBy: currentUserId(request) });
  return vipsService.registerPaymentFromPanel({ ...payment, userId, registeredBy: currentUserId(request) });
}, 201));
vipsRoutes.post('/vips/sync-telegram', route(() => vipsService.syncTelegram()));
vipsRoutes.get('/vips/cash', route((request) => vipsService.cash(request.query.month as string | undefined)));
vipsRoutes.get('/vips/cash/config', route(() => vipsService.cashConfig()));
vipsRoutes.put('/vips/cash/config', route((request) => vipsService.saveCashConfig(request.body)));
vipsRoutes.get('/club-plans', route(() => clubPlansService.list()));
vipsRoutes.post('/club-plans', route((request) => clubPlansService.create(request.body, currentUserId(request)), 201));
vipsRoutes.put('/club-plans/:planId', route((request) => clubPlansService.update(Number(request.params.planId), request.body, currentUserId(request))));
vipsRoutes.get('/vips/promotions', route((request) => promotionsService.list({ status: request.query.status as string | undefined })));
vipsRoutes.get('/vips/mp-payments', route((request) => mercadoPagoService.listPayments(request.query.status as string | undefined)));
vipsRoutes.post('/vips/mp-payments/:paymentId/dismiss', route((request) => mercadoPagoService.dismiss(request.params.paymentId)));
vipsRoutes.get('/vips/:memberId/usage', route((request) => vipsService.usage(request.params.memberId)));
vipsRoutes.get('/vips/:memberId/payments', route((request) => vipsService.payments(request.params.memberId)));
vipsRoutes.put('/vips/:memberId', route((request) => vipsService.updateFromPanel(
  request.params.memberId, request.body, currentUserId(request))));
vipsRoutes.post('/vips/:memberId/cancel', route((request) => vipsService.cancelFromPanel(request.params.memberId, request.body.reason)));
vipsRoutes.patch('/vips/:memberId/benefits', route((request) => vipsService.setBenefit(
  request.params.memberId, request.body.benefitKey, request.body.isActive, currentUserId(request), request.body.reason)));

export { vipsRoutes };
