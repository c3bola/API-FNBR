import { Router } from 'express';
import { route } from '../../shared/http';
import { currentUserId } from '../../shared/middlewares/admin.middleware';
import { supportService } from './support.service';

const supportRoutes = Router();

supportRoutes.get('/tickets', route((request) => supportService.tickets(request.query.status as string | undefined)));
supportRoutes.get('/tickets/invites/active', route(() => supportService.activeInvites()));
supportRoutes.post('/tickets/invites/revoke', route(() => supportService.revokeInvites()));
supportRoutes.get('/tickets/:ticketId', route((request) => supportService.ticketDetail(request.params.ticketId)));
supportRoutes.post('/tickets/:ticketId/close', route((request) => supportService.closeFromPanel(
  request.params.ticketId, currentUserId(request))));
supportRoutes.post('/tickets/:ticketId/messages', route((request) => supportService.replyFromPanel(
  request.params.ticketId, currentUserId(request), request.body.text), 201));
supportRoutes.get('/extras', route(() => supportService.extras()));
supportRoutes.put('/extras/:keyword', route((request) => supportService.saveExtra(request.params.keyword, request.body, currentUserId(request))));
supportRoutes.delete('/extras/:keyword', route((request) => supportService.deleteExtra(request.params.keyword)));

export { supportRoutes };
