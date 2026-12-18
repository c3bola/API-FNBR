import { Router } from 'express';
import { route } from '../../shared/http';
import { currentUserId } from '../../shared/middlewares/admin.middleware';
import { announcementsService } from './announcements.service';

const announcementsRoutes = Router();

announcementsRoutes.get('/announcements', route(() => announcementsService.list()));
announcementsRoutes.post('/announcements', route((request) => announcementsService.create(request.body, currentUserId(request)), 201));
announcementsRoutes.put('/announcements/:id', route((request) => announcementsService.update(request.params.id, request.body)));
announcementsRoutes.delete('/announcements/:id', route((request) => announcementsService.delete(request.params.id)));

export { announcementsRoutes };
