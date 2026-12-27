import { Router } from 'express';
import { route } from '../../shared/http';
import { currentUserId } from '../../shared/middlewares/admin.middleware';
import { blockedChatsService } from './blocked-chats.service';
import { groupsService } from './groups.service';

const groupsRoutes = Router();

// Os caminhos fixos precisam vir antes de /groups/:groupId.
groupsRoutes.get('/groups', route(() => groupsService.list()));
groupsRoutes.post('/groups', route((request) => groupsService.create(request.body, currentUserId(request)), 201));
groupsRoutes.get('/groups/blocked', route(() => blockedChatsService.list()));
groupsRoutes.post('/groups/blocked', route((request) => blockedChatsService.block(request.body.chatId, request.body.reason ?? null, currentUserId(request)), 201));
groupsRoutes.delete('/groups/blocked/:chatId', route((request) => blockedChatsService.unblock(request.params.chatId)));
groupsRoutes.get('/groups/modes', route(() => groupsService.modes()));
groupsRoutes.get('/groups/channels/available', route((request) => groupsService.availableChannels(request.query.currentGroupId as string | undefined)));
groupsRoutes.get('/groups/available-groups', route((request) => groupsService.availableGroups(request.query.currentChannelId as string | undefined)));

groupsRoutes.get('/groups/:groupId', route((request) => groupsService.get(request.params.groupId)));
groupsRoutes.put('/groups/:groupId', route((request) => groupsService.update(request.params.groupId, request.body, currentUserId(request))));
groupsRoutes.delete('/groups/:groupId', route((request) => groupsService.deactivate(request.params.groupId)));

groupsRoutes.get('/groups/:groupId/blacklist', route((request) => groupsService.blacklist(request.params.groupId)));
groupsRoutes.post('/groups/:groupId/blacklist', route((request) => groupsService.addToBlacklist(
  request.body.allGroups ? null : request.params.groupId, request.body, currentUserId(request)), 201));
groupsRoutes.delete('/groups/:groupId/blacklist/:itemId', route((request) => groupsService.removeFromBlacklist(
  request.params.groupId, Number(request.params.itemId))));

groupsRoutes.get('/groups/:groupId/moderation-bots', route((request) => groupsService.moderationBots(request.params.groupId)));
groupsRoutes.put('/groups/:groupId/moderation-bots/:botId/status', route((request) => groupsService.setModerationBot(
  request.params.groupId, request.params.botId, request.body.isEnabled)));
groupsRoutes.get('/groups/:groupId/moderation-bots/:botId/config', route((request) => groupsService.moderationConfig(
  request.params.groupId, request.params.botId)));
groupsRoutes.put('/groups/:groupId/moderation-bots/:botId/config', route((request) => groupsService.saveModerationConfig(
  request.params.groupId, request.params.botId, request.body)));
groupsRoutes.post('/groups/:groupId/open-close', route((request) => groupsService.openClose(
  request.params.groupId, request.body)));

export { groupsRoutes };
