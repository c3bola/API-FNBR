import { Request, Router } from 'express';
import { route } from '../../shared/http';
import { currentUserId } from '../../shared/middlewares/admin.middleware';
import { combosService } from '../combos/combos.service';
import { supportersService } from '../supporters/supporters.service';
import { collectionImageService } from './collection-image';
import { elementarioCatalog as catalog } from './elementario.catalog';
import { elementarioMembers as members } from './elementario.members';
import { linkGoogle, linkTelegram, linkTwitch, loginSettings } from './member-identity';

const elementarioRoutes = Router();

const text = (request: Request, name: string) => request.query[name] as string | undefined;
/** Quem pede, atrás do proxy: o último endereço do X-Forwarded-For é o que o nginx viu. */
const clientAddress = (request: Request) => String(request.headers['x-forwarded-for'] ?? '').split(',').pop()?.trim() || request.ip || 'desconhecido';
const number = (request: Request, name: string) => request.query[name] === undefined ? undefined : Number(request.query[name]);

// Leitura pública ----------------------------------------------------------------------------------------------
elementarioRoutes.get('/elementario/settings', route(async () => loginSettings()));
elementarioRoutes.get('/elementario/seasons', route(() => catalog.seasons()));
elementarioRoutes.get('/elementario/seasons/:seasonId/elementals', route((request) => catalog.elementals(Number(request.params.seasonId))));
elementarioRoutes.get('/elementario/ranking', route((request) => catalog.ranking({
  order: text(request, 'order'), seasonId: number(request, 'seasonId'), limit: number(request, 'limit') })));
elementarioRoutes.get('/elementario/events', route((request) => catalog.events(text(request, 'from'), text(request, 'to'))));
elementarioRoutes.get('/elementario/news', route((request) => catalog.newsPage({
  category: text(request, 'category'), search: text(request, 'search'), page: number(request, 'page'), pageSize: number(request, 'pageSize') })));
elementarioRoutes.get('/elementario/news/:slug', route((request) => catalog.news(request.params.slug)));
elementarioRoutes.get('/elementario/collectors/:handle', route((request) => members.publicProfile(request.params.handle)));
elementarioRoutes.get('/elementario/collectors/:handle/collection', route((request) => members.publicCollection(
  request.params.handle, number(request, 'seasonId')!)));
elementarioRoutes.get('/elementario/collectors/:handle/collection/image', route(async (request) => collectionImageService.draw(
  (await members.publicMember(request.params.handle)).userId, number(request, 'seasonId')!, clientAddress(request))));
elementarioRoutes.get('/elementario/supporters', route(() => supportersService.members()));
elementarioRoutes.get('/elementario/supporter-codes', route((request) => supportersService.activeCodes(text(request, 'placement'))));
elementarioRoutes.get('/elementario/combos', route((request) => combosService.published({
  search: text(request, 'search'), page: number(request, 'page'), pageSize: number(request, 'pageSize'), order: text(request, 'order') })));
elementarioRoutes.get('/elementario/combo-preview', route((request) => combosService.preview(
  (text(request, 'itemIds') ?? '').split(',').map(Number), clientAddress(request))));
elementarioRoutes.get('/elementario/combo-items', route((request) => combosService.searchItems({
  slot: text(request, 'slot')!, search: text(request, 'search'), limit: number(request, 'limit') })));

// Quem entrou no site ------------------------------------------------------------------------------------------
elementarioRoutes.get('/elementario/me', route((request) => members.profile(currentUserId(request))));
elementarioRoutes.patch('/elementario/me', route((request) => members.update(currentUserId(request), request.body)));
elementarioRoutes.delete('/elementario/me', route((request) => members.remove(currentUserId(request), String(request.query.account) === 'true')));
elementarioRoutes.get('/elementario/me/collection', route((request) => members.collection(currentUserId(request), number(request, 'seasonId')!)));
elementarioRoutes.get('/elementario/me/collection/image', route((request) => collectionImageService.draw(
  currentUserId(request), number(request, 'seasonId')!, clientAddress(request))));
elementarioRoutes.put('/elementario/me/collection/:seasonId/:variantId', route((request) => members.mark(
  currentUserId(request), Number(request.params.seasonId), Number(request.params.variantId), request.body.isDominated)));
elementarioRoutes.delete('/elementario/me/collection/:seasonId/:variantId', route((request) => members.unmark(
  currentUserId(request), Number(request.params.seasonId), Number(request.params.variantId))));
elementarioRoutes.get('/elementario/me/notifications', route((request) => members.notifications(currentUserId(request))));
elementarioRoutes.post('/elementario/me/notifications/read', route((request) => members.readNotifications(currentUserId(request))));
elementarioRoutes.post('/elementario/me/combos', route((request) => combosService.createFromSite(
  currentUserId(request), request.body.itemIds, request.body.publish === true), 201));
elementarioRoutes.get('/elementario/me/combos/interactions', route((request) => combosService.mine(currentUserId(request))));
elementarioRoutes.put('/elementario/me/combos/:comboId/rating', route((request) => combosService.rate(
  request.params.comboId, currentUserId(request), request.body.stars)));
elementarioRoutes.delete('/elementario/me/combos/:comboId/rating', route((request) => combosService.unrate(request.params.comboId, currentUserId(request))));
elementarioRoutes.post('/elementario/me/identities/telegram', route((request) => linkTelegram(currentUserId(request), request.body)));
elementarioRoutes.post('/elementario/me/identities/google', route((request) => linkGoogle(currentUserId(request), request.body.credential)));
elementarioRoutes.post('/elementario/me/identities/twitch', route((request) => linkTwitch(currentUserId(request), request.body)));

export { elementarioRoutes };
