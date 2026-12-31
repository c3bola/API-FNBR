import { Router } from 'express';
import { route } from '../../shared/http';
import { currentUserId } from '../../shared/middlewares/admin.middleware';
import { moderationService } from '../moderation/moderation.service';
import { MemberFilters, membersService } from './members.service';

const membersRoutes = Router();

membersRoutes.get('/members', route((request) => membersService.list(request.query as MemberFilters)));
membersRoutes.get('/members/roles', route(() => membersService.roles()));
membersRoutes.get('/members/:memberId', route((request) => membersService.get(request.params.memberId)));
membersRoutes.patch('/members/:memberId', route((request) => membersService.update(request.params.memberId, request.body, currentUserId(request))));
membersRoutes.get('/members/:memberId/access', route((request) => membersService.access(request.params.memberId)));
membersRoutes.put('/members/:memberId/access', route((request) => membersService.saveAccess(request.params.memberId, request.body)));
membersRoutes.get('/members/:memberId/timeline', route((request) => membersService.timeline(request.params.memberId)));

membersRoutes.get('/members/:memberId/actions', route((request) => moderationService.history(request.params.memberId)));
membersRoutes.post('/members/:memberId/actions', route((request) => moderationService.applyFromPanel({
  userId: request.params.memberId,
  communityId: request.body.groupId ?? null,
  moderatorId: currentUserId(request),
  type: request.body.actionType,
  reason: request.body.reason,
  durationHours: request.body.durationHours ?? null,
}), 201));
membersRoutes.patch('/members/:memberId/actions/:actionId', route((request) => moderationService.updateReasonFromPanel(
  request.params.memberId, request.params.actionId, request.body.reason)));
membersRoutes.delete('/members/:memberId/actions/:actionId', route((request) => moderationService.revokeFromPanel(
  request.params.memberId, request.params.actionId, currentUserId(request))));

membersRoutes.post('/members/:memberId/release-ban', route((request) => moderationService.releaseBan(request.params.memberId, currentUserId(request))));

membersRoutes.get('/members/:memberId/notes', route((request) => membersService.notes(request.params.memberId)));
membersRoutes.post('/members/:memberId/notes', route((request) => membersService.addNote(
  request.params.memberId, request.body.text, currentUserId(request)), 201));
membersRoutes.delete('/members/:memberId/notes/:noteId', route((request) => membersService.deleteNote(
  request.params.memberId, Number(request.params.noteId))));

export { membersRoutes };
