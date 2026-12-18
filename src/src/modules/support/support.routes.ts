import { Router } from 'express';
import { pool } from '../../infra/database/postgres.config';
import { route } from '../../shared/http';
import { currentUserId } from '../../shared/middlewares/admin.middleware';
import { ensureTelegramUser } from '../../shared/telegram/telegram-identity';
import { supportService } from './support.service';

const supportRoutes = Router();

supportRoutes.get('/tickets', route((request) => supportService.tickets(request.query.status as string | undefined)));
supportRoutes.get('/tickets/:ticketId', route((request) => supportService.ticketDetail(request.params.ticketId)));
supportRoutes.post('/tickets/:ticketId/close', route((request) => supportService.closeFromPanel(
  request.params.ticketId, currentUserId(request))));
supportRoutes.post('/tickets/:ticketId/messages', route((request) => supportService.replyFromPanel(
  request.params.ticketId, currentUserId(request), request.body.text), 201));
supportRoutes.get('/partners', route(() => supportService.partners()));
supportRoutes.post('/partners', route(async (request) => {
  const { telegramId, name, description, inviteLink } = request.body;
  const { userId } = await ensureTelegramUser(pool, { id: telegramId, firstName: name });
  return supportService.savePartner(userId, { name, description, inviteLink });
}, 201));
supportRoutes.get('/partners/:partnerId/posts', route((request) => supportService.partnerPosts(Number(request.params.partnerId))));
supportRoutes.delete('/partners/:partnerId', route((request) => supportService.removePartner({ id: Number(request.params.partnerId) })));
supportRoutes.get('/extras', route(() => supportService.extras()));
supportRoutes.put('/extras/:keyword', route((request) => supportService.saveExtra(request.params.keyword, request.body, currentUserId(request))));
supportRoutes.delete('/extras/:keyword', route((request) => supportService.deleteExtra(request.params.keyword)));

export { supportRoutes };
