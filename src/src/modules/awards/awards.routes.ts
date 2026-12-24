import { Request, Router } from 'express';
import { route } from '../../shared/http';
import { currentUserId } from '../../shared/middlewares/admin.middleware';
import { awardsCosmeticCard } from './awards.card';
import { awardsService } from './awards.service';

const awardsRoutes = Router();

const text = (request: Request, name: string) => request.query[name] as string | undefined;
const number = (request: Request, name: string) => request.query[name] === undefined ? undefined : Number(request.query[name]);

// Painel administrativo (/awards/* — adminAuth + awards.manage) ------------------------------------------------
awardsRoutes.get('/awards/events', route(() => awardsService.listEvents()));
awardsRoutes.post('/awards/events', route((request) => awardsService.createEvent(request.body, currentUserId(request)), 201));
awardsRoutes.get('/awards/events/:eventId', route((request) => awardsService.getEvent(Number(request.params.eventId))));
awardsRoutes.patch('/awards/events/:eventId', route((request) => awardsService.updateEvent(Number(request.params.eventId), request.body)));
awardsRoutes.delete('/awards/events/:eventId', route((request) => awardsService.deleteEvent(Number(request.params.eventId))));
awardsRoutes.get('/awards/events/:eventId/participants', route((request) => awardsService.listParticipants(
  Number(request.params.eventId),
  { search: text(request, 'search'), page: number(request, 'page'), pageSize: number(request, 'pageSize') },
)));

awardsRoutes.post('/awards/events/:eventId/categories', route((request) => awardsService.createCategory(
  Number(request.params.eventId),
  request.body,
), 201));
awardsRoutes.patch('/awards/categories/:categoryId', route((request) => awardsService.updateCategory(
  Number(request.params.categoryId),
  request.body,
)));
awardsRoutes.delete('/awards/categories/:categoryId', route((request) => awardsService.deleteCategory(
  Number(request.params.categoryId),
)));

awardsRoutes.post('/awards/categories/:categoryId/sync-skins', route((request) => awardsService.syncCategorySkins(
  Number(request.params.categoryId),
)));

awardsRoutes.post('/awards/categories/:categoryId/nominees', route((request) => awardsService.createNominee(
  Number(request.params.categoryId),
  request.body,
), 201));
awardsRoutes.patch('/awards/nominees/:nomineeId', route((request) => awardsService.updateNominee(
  Number(request.params.nomineeId),
  request.body,
)));
awardsRoutes.delete('/awards/nominees/:nomineeId', route((request) => awardsService.deleteNominee(
  Number(request.params.nomineeId),
)));

awardsRoutes.post('/awards/cards/cosmetic', route((request) => awardsCosmeticCard(Number(request.body.cosmeticId), currentUserId(request)), 201));

// Site público FNBR Awards (/fnbrawards/* — leitura pública, /me/* com memberAuth) -----------------------------
awardsRoutes.get('/fnbrawards/settings', route(async () => awardsService.siteSettings()));
awardsRoutes.get('/fnbrawards/active', route(() => awardsService.getActiveEvent()));
awardsRoutes.get('/fnbrawards/events', route(() => awardsService.listArchiveEvents()));
awardsRoutes.get('/fnbrawards/events/:slug', route((request) => awardsService.getPublicEventBySlug(request.params.slug)));

awardsRoutes.get('/fnbrawards/me', route((request) => awardsService.getVoterProfile(currentUserId(request))));
awardsRoutes.get('/fnbrawards/me/events/:eventId/ballot', route((request) => awardsService.getMyBallot(
  Number(request.params.eventId),
  currentUserId(request),
)));
awardsRoutes.post('/fnbrawards/me/events/:eventId/ballot', route((request) => awardsService.submitBallot(
  Number(request.params.eventId),
  currentUserId(request),
  request.body,
)));

export { awardsRoutes };
