import { Router } from 'express';
import { route } from '../../shared/http';
import { currentUserId } from '../../shared/middlewares/admin.middleware';
import { PanelGrants } from '../../shared/middlewares/panel-access';
import { botCopyService } from './bot-copy.service';
import { botEventsService } from './bot-events.service';
import { botGroupsService } from './bot-groups.service';
import { topicsService } from './topics.service';
import { botsService } from './bots.service';

const botsRoutes = Router();

botsRoutes.get('/dashboard', route(() => botsService.globalDashboard()));
botsRoutes.get('/bots', route(async (request) => {
  const grants = Reflect.get(request, 'panelGrants') as PanelGrants;
  return (await botsService.list()).filter((bot) => grants.isOwner || grants.bots.some((item) => item.id === bot.id));
}));
botsRoutes.get('/bots/moderation', route(() => botsService.list('Moderação')));
botsRoutes.post('/bots', route((request) => botCopyService.create(request.body, currentUserId(request)), 201));
botsRoutes.get('/bots/:botId/copy-preview', route((request) => botCopyService.preview(request.params.botId)));
botsRoutes.post('/bots/:botId/activate', route((request) => botCopyService.activate(request.params.botId, currentUserId(request))));
botsRoutes.get('/bots/:botId', route((request) => botsService.get(request.params.botId)));
botsRoutes.patch('/bots/:botId', route((request) => botsService.update(request.params.botId, request.body)));
botsRoutes.get('/bots/:botId/dashboard', route((request) => botsService.dashboard(request.params.botId)));
botsRoutes.get('/bots/:botId/admins', route((request) => botsService.admins(request.params.botId)));
botsRoutes.post('/bots/:botId/admins', route((request) => botsService.addAdminFromPanel(
  request.params.botId, request.body, request.body.role, request.body.groupId ?? null, currentUserId(request),
), 201));
botsRoutes.delete('/bots/:botId/admins/:adminId', route((request) => botsService.removeAdminFromPanel(
  request.params.botId, Number(request.params.adminId), currentUserId(request),
)));
botsRoutes.get('/bots/:botId/channels', route((request) => botsService.channels(request.params.botId)));
botsRoutes.put('/bots/:botId/channels/:purpose', route((request) => botsService.saveChannel(
  request.params.botId, request.params.purpose, request.body,
)));
botsRoutes.get('/bots/:botId/topics', route((request) => topicsService.list(Number(request.query.chatId))));
botsRoutes.post('/bots/:botId/topics', route((request) => topicsService.create(request.params.botId, request.body.chatId, request.body.name), 201));
botsRoutes.delete('/bots/:botId/channels/:purpose', route((request) => botsService.deleteChannel(
  request.params.botId, request.params.purpose,
)));

// Presença e permissões por grupo
botsRoutes.get('/bots/:botId/groups/presence', route((request) => botGroupsService.presence(request.params.botId)));
botsRoutes.post('/bots/:botId/groups/reconcile', route((request) => botGroupsService.reconcile(request.params.botId, request.body.groupId)));
botsRoutes.get('/bots/:botId/groups/:groupId/permissions', route((request) => botGroupsService.permissions(request.params.botId, request.params.groupId)));
botsRoutes.put('/bots/:botId/groups/:groupId/permissions', route((request) => botGroupsService.savePermissions(
  request.params.botId, request.params.groupId, request.body, currentUserId(request))));

// Logs e destinos
botsRoutes.get('/bots/:botId/events', route(({ params, query }) => botEventsService.list(params.botId, {
  kind: query.kind as string | undefined, delivery: query.delivery as string | undefined, before: query.before ? Number(query.before) : undefined })));
botsRoutes.post('/bots/:botId/events/test', route((request) => botEventsService.test(request.params.botId, request.body.purpose)));
botsRoutes.patch('/bots/:botId/events/:eventId', route((request) => botEventsService.edit(
  request.params.botId, Number(request.params.eventId), request.body.messageHtml, currentUserId(request))));

export { botsRoutes };
