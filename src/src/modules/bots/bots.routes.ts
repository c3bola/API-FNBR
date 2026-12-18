import { Router } from 'express';
import { route } from '../../shared/http';
import { currentUserId } from '../../shared/middlewares/admin.middleware';
import { botsService } from './bots.service';

const botsRoutes = Router();

botsRoutes.get('/dashboard', route(() => botsService.globalDashboard()));
botsRoutes.get('/bots', route(() => botsService.list()));
botsRoutes.get('/bots/moderation', route(() => botsService.list('Moderação')));
botsRoutes.get('/bots/:botId', route((request) => botsService.get(request.params.botId)));
botsRoutes.patch('/bots/:botId', route((request) => botsService.update(request.params.botId, request.body)));
botsRoutes.get('/bots/:botId/dashboard', route((request) => botsService.dashboard(request.params.botId)));
botsRoutes.get('/bots/:botId/admins', route((request) => botsService.admins(request.params.botId)));
botsRoutes.post('/bots/:botId/admins', route((request) => botsService.addAdminFromPanel(
  request.params.botId, { id: request.body.telegramId }, request.body.role, request.body.groupId ?? null, currentUserId(request),
), 201));
botsRoutes.delete('/bots/:botId/admins/:adminId', route((request) => botsService.removeAdminFromPanel(
  request.params.botId, Number(request.params.adminId), currentUserId(request),
)));
botsRoutes.get('/bots/:botId/channels', route((request) => botsService.channels(request.params.botId)));
botsRoutes.put('/bots/:botId/channels/:purpose', route((request) => botsService.saveChannel(
  request.params.botId, request.params.purpose, request.body,
)));
botsRoutes.delete('/bots/:botId/channels/:purpose', route((request) => botsService.deleteChannel(
  request.params.botId, request.params.purpose,
)));

export { botsRoutes };
