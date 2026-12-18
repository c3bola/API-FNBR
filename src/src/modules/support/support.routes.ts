import { Router } from 'express';
import { route } from '../../shared/http';
import { currentUserId } from '../../shared/middlewares/admin.middleware';
import { supportService } from './support.service';

const supportRoutes = Router();

supportRoutes.get('/tickets', route((request) => supportService.tickets(request.query.status as string | undefined)));
supportRoutes.get('/tickets/:ticketId', route((request) => supportService.ticketDetail(request.params.ticketId)));
supportRoutes.post('/tickets/:ticketId/close', route((request) => supportService.updateTicket(
  request.params.ticketId, { status: 'closed', attendantUserId: currentUserId(request) })));
supportRoutes.get('/partners', route(() => supportService.partners()));
supportRoutes.delete('/partners/:partnerId', route((request) => supportService.removePartner({ id: Number(request.params.partnerId) })));
supportRoutes.get('/extras', route(() => supportService.extras()));
supportRoutes.put('/extras/:keyword', route((request) => supportService.saveExtra(request.params.keyword, request.body, currentUserId(request))));
supportRoutes.delete('/extras/:keyword', route((request) => supportService.deleteExtra(request.params.keyword)));

export { supportRoutes };
