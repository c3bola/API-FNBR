import { Router } from 'express';
import { route } from '../../shared/http';
import { currentUserId } from '../../shared/middlewares/admin.middleware';
import { combosService } from '../combos/combos.service';
import { supportersService } from '../supporters/supporters.service';
import { contentsService } from './contents.service';
import { editorialService } from './editorial.service';
import { seasonThemeService } from './season-theme.service';

const contentsRoutes = Router();

contentsRoutes.get('/contents', route((request) => contentsService.list(request.query.type as string | undefined)));
contentsRoutes.post('/contents/elementals', route((request) => contentsService.saveElemental(null, request.body, currentUserId(request)), 201));
contentsRoutes.get('/contents/elementals/:elementalId', route((request) => contentsService.elemental(Number(request.params.elementalId))));
contentsRoutes.put('/contents/elementals/:elementalId', route((request) => contentsService.saveElemental(
  Number(request.params.elementalId), request.body, currentUserId(request))));
contentsRoutes.delete('/contents/elementals/:elementalId', route((request) => contentsService.deactivateElemental(Number(request.params.elementalId))));
contentsRoutes.post('/contents/elementals/:elementalId/activate', route((request) => contentsService.reactivateElemental(Number(request.params.elementalId))));
contentsRoutes.delete('/contents/elementals/:elementalId/image', route((request) => contentsService.deleteElementalImage(
  Number(request.params.elementalId), request.query.variantId === undefined ? null : Number(request.query.variantId))));
contentsRoutes.post('/contents/skins', route((request) => contentsService.saveSkin(null, request.body, currentUserId(request)), 201));
contentsRoutes.get('/contents/skins/:skinId', route((request) => contentsService.skin(request.params.skinId)));
contentsRoutes.put('/contents/skins/:skinId', route((request) => contentsService.saveSkin(request.params.skinId, request.body, currentUserId(request))));
contentsRoutes.delete('/contents/skins/:skinId', route((request) => contentsService.deleteSkin(request.params.skinId)));
contentsRoutes.get('/contents/covers', route(() => contentsService.covers()));
contentsRoutes.post('/contents/covers', route((request) => contentsService.createCover(request.body, currentUserId(request)), 201));
contentsRoutes.post('/contents/covers/:coverId/default', route((request) => contentsService.setDefaultCover(request.params.coverId)));
contentsRoutes.delete('/contents/covers/:coverId', route((request) => contentsService.deleteCover(request.params.coverId)));

contentsRoutes.get('/elemental-categories', route(() => contentsService.categories()));
contentsRoutes.post('/elemental-categories', route((request) => contentsService.saveCategory(null, request.body, currentUserId(request)), 201));
contentsRoutes.put('/elemental-categories/:categoryId', route((request) => contentsService.saveCategory(
  Number(request.params.categoryId), request.body, currentUserId(request))));

contentsRoutes.get('/elemental-seasons', route(() => contentsService.seasons()));
contentsRoutes.post('/elemental-seasons', route((request) => contentsService.createSeason(request.body, currentUserId(request)), 201));
contentsRoutes.put('/elemental-seasons/:seasonId', route((request) => contentsService.updateSeason(
  Number(request.params.seasonId), request.body, currentUserId(request))));
contentsRoutes.post('/elemental-seasons/:seasonId/activate', route((request) => contentsService.activateSeason(Number(request.params.seasonId))));
contentsRoutes.get('/elemental-seasons/:seasonId/themes', route((request) => seasonThemeService.history(Number(request.params.seasonId))));
contentsRoutes.post('/elemental-seasons/:seasonId/themes', route((request) => seasonThemeService.save(
  Number(request.params.seasonId), request.body, currentUserId(request)), 201));
contentsRoutes.put('/elemental-seasons/:seasonId/themes/published', route((request) => seasonThemeService.publish(Number(request.params.seasonId), request.body.version)));
contentsRoutes.get('/elemental-seasons/:seasonId/variants', route((request) => contentsService.seasonVariants(Number(request.params.seasonId))));
contentsRoutes.put('/elemental-seasons/:seasonId/variants/:variantId', route((request) => contentsService.setSeasonVariant(
  Number(request.params.seasonId), Number(request.params.variantId), request.body.isAvailable)));

contentsRoutes.get('/elemental-variants', route(() => contentsService.listAllVariants()));
contentsRoutes.post('/elemental-variants/bulk-seasons', route((request) => contentsService.bulkSetSeasonVariants(request.body)));

contentsRoutes.get('/elemental-schedules', route(() => contentsService.listSchedules()));
contentsRoutes.post('/elemental-schedules', route((request) => contentsService.createSchedule(request.body, currentUserId(request)), 201));
contentsRoutes.post('/elemental-schedules/:scheduleId/execute', route((request) => contentsService.executeScheduleNow(request.params.scheduleId)));
contentsRoutes.delete('/elemental-schedules/:scheduleId', route((request) => contentsService.cancelSchedule(request.params.scheduleId)));

// Notícias e calendário do Elementário
contentsRoutes.get('/elemental-news', route(() => editorialService.news()));
contentsRoutes.post('/elemental-news', route((request) => editorialService.saveNews(null, request.body, currentUserId(request)), 201));
contentsRoutes.put('/elemental-news/:newsId', route((request) => editorialService.saveNews(request.params.newsId, request.body, currentUserId(request))));
contentsRoutes.delete('/elemental-news/:newsId', route((request) => editorialService.deleteNews(request.params.newsId)));
contentsRoutes.get('/elemental-events', route(() => editorialService.events()));
contentsRoutes.post('/elemental-events', route((request) => editorialService.saveEvent(null, request.body), 201));
contentsRoutes.put('/elemental-events/:eventId', route((request) => editorialService.saveEvent(request.params.eventId, request.body)));
contentsRoutes.delete('/elemental-events/:eventId', route((request) => editorialService.deleteEvent(request.params.eventId)));

// Apoiadores e combos do Elementário
contentsRoutes.get('/contents/supporter-codes', route(() => supportersService.codes()));
contentsRoutes.post('/contents/supporter-codes', route((request) => supportersService.saveCode(null, request.body, currentUserId(request)), 201));
contentsRoutes.put('/contents/supporter-codes/:codeId', route((request) => supportersService.saveCode(Number(request.params.codeId), request.body, currentUserId(request))));
contentsRoutes.delete('/contents/supporter-codes/:codeId', route((request) => supportersService.deleteCode(Number(request.params.codeId))));
contentsRoutes.get('/contents/supporter-bots', route(() => supportersService.bots()));
contentsRoutes.put('/contents/supporter-bots/:botId', route((request) => supportersService.saveBot(request.params.botId, request.body, currentUserId(request))));
contentsRoutes.get('/contents/supporter-placements', route(() => supportersService.rules()));
contentsRoutes.put('/contents/supporter-placements/:placement', route((request) => supportersService.saveRule(request.params.placement, request.body, currentUserId(request))));
contentsRoutes.get('/contents/combos', route((request) => combosService.history({
  status: request.query.status as string | undefined, search: request.query.search as string | undefined,
  page: Number(request.query.page ?? 1), pageSize: Number(request.query.pageSize ?? 24) })));
contentsRoutes.put('/contents/combos/:comboId', route((request) => combosService.setHidden(request.params.comboId, request.body.isHidden, currentUserId(request))));

export { contentsRoutes };
