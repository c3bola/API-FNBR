import { Request, Router } from 'express';
import { ApiRequest, route } from '../../shared/http';
import { currentUserId } from '../../shared/middlewares/admin.middleware';
import { linkGoogle, linkTelegram } from '../elementario/member-identity';
import { authService } from '../auth/auth.routes';
import { fortcardsDraw } from './fortcards.draw';
import { fortcardsGuide } from './fortcards.guide';
import { fortcardsGroups } from './fortcards.groups';
import { fortcardsNotices } from './fortcards.notices';
import { fortcardsRarities } from './fortcards.rarities-panel';
import { tradeQuota } from './fortcards.quota';
import { fortcardsShop } from './fortcards.shop';
import { CardQuery, CollectorQuery, fortcardsSite as site } from './fortcards.site';
import { fortcardsSiteStory as stories } from './fortcards.site-story';

/** Site fortcards.me: a leitura é pública; `/me` age sempre sobre quem está no token. */
const fortcardsSiteRoutes = Router();
const text = (request: Request, name: string) => request.query[name] as string | undefined;
const page = (request: Request) => ({ page: Number(request.query.page ?? 1), pageSize: Number(request.query.pageSize ?? 24) });
const flag = (request: Request, name: string) => String(request.query[name]) === 'true';
const filter = (request: Request): CardQuery => ({
  search: text(request, 'search'), rarity: text(request, 'rarity'), source: text(request, 'source'),
  groupId: request.query.event === undefined ? undefined : Number(request.query.event), order: text(request, 'order'),
  repeated: flag(request, 'repeated'), favorite: flag(request, 'favorite'), forTrade: flag(request, 'forTrade'), missing: flag(request, 'missing'), ...page(request) });
const albums = (request: Request): CollectorQuery => ({ search: text(request, 'search'), order: text(request, 'order'), notLiked: flag(request, 'notLiked'), ...page(request) });
const base = '/fortcards-site';

fortcardsSiteRoutes.get(`${base}/settings`, route(() => site.settings()));
fortcardsSiteRoutes.get(`${base}/home-cards`, route(() => site.homeCards()));
fortcardsSiteRoutes.get(`${base}/overview`, route(() => site.overview()));
fortcardsSiteRoutes.get(`${base}/cards`, route((request) => site.cards(filter(request))));
fortcardsSiteRoutes.get(`${base}/cards/:cardId`, route((request) => site.card(Number(request.params.cardId))));
fortcardsSiteRoutes.get(`${base}/card-guide`, route(() => site.guide()));
fortcardsSiteRoutes.get(`${base}/guide`, route(() => fortcardsGuide.forSite()));
fortcardsSiteRoutes.get(`${base}/draw-chances`, route(() => fortcardsDraw.forSite()));
fortcardsSiteRoutes.get(`${base}/rarities`, route(async () => fortcardsRarities.forSite()));
fortcardsSiteRoutes.get(`${base}/events`, route(() => fortcardsGroups.publicEvents()));
fortcardsSiteRoutes.get(`${base}/shop`, route(() => site.shop()));
fortcardsSiteRoutes.get(`${base}/covers`, route(() => site.covers()));
fortcardsSiteRoutes.get(`${base}/offers`, route((request) => site.offers({ id: text(request, 'id'), search: text(request, 'search'), ...page(request) })));
fortcardsSiteRoutes.get(`${base}/ranking`, route((request) => site.ranking(Number(request.query.limit ?? 50))));
fortcardsSiteRoutes.get(`${base}/collectors`, route((request) => site.collectors(albums(request))));
fortcardsSiteRoutes.get(`${base}/collectors/:handle`, route((request) => site.collector(request.params.handle, filter(request))));
fortcardsSiteRoutes.get(`${base}/collectors/:handle/stories/:code`, route((request) => stories.collector(request.params.handle, request.params.code)));
fortcardsSiteRoutes.get(`${base}/stories`, route(() => stories.list()));
fortcardsSiteRoutes.get(`${base}/stories/:code`, route((request) => stories.get(request.params.code)));

const me = (run: (userId: string, request: ApiRequest) => Promise<unknown>, status = 200) => route((request) => run(currentUserId(request), request), status);
fortcardsSiteRoutes.get(`${base}/me`, me((userId) => site.me(userId)));
fortcardsSiteRoutes.post(`${base}/me/session`, route(async (request) => ({ token: authService.siteToken(currentUserId(request), Reflect.get(request, 'user').provider) })));
fortcardsSiteRoutes.patch(`${base}/me`, me((userId, { body }) => site.update(userId, body)));
fortcardsSiteRoutes.delete(`${base}/me/collection`, me((userId) => site.reset(userId)));
fortcardsSiteRoutes.get(`${base}/me/album`, me((userId, request) => site.album(userId, filter(request))));
fortcardsSiteRoutes.get(`${base}/me/cards`, me((userId, request) => site.pickCards(userId, filter(request))));
fortcardsSiteRoutes.get(`${base}/me/album-seasons`, me((userId) => site.seasonLevels(userId)));
fortcardsSiteRoutes.get(`${base}/me/stories/:code`, me((userId, { params }) => stories.owned(params.code, userId)));
fortcardsSiteRoutes.get(`${base}/me/stories/:code/book`, me((userId, { params }) => stories.get(params.code, userId)));
fortcardsSiteRoutes.get(`${base}/me/locked-cards`, me((userId) => site.lockedCards(userId)));
fortcardsSiteRoutes.get(`${base}/me/collectors`, me((userId, request) => site.collectors(albums(request), userId)));
fortcardsSiteRoutes.get(`${base}/me/likes/:handle`, me((userId, { params }) => site.like(userId, params.handle)));
fortcardsSiteRoutes.put(`${base}/me/likes/:handle`, me((userId, { params, body }) => site.like(userId, params.handle, body.isLiked)));
fortcardsSiteRoutes.put(`${base}/me/cover`, me((userId, { body }) => site.chooseCover(userId, body.coverId)));
fortcardsSiteRoutes.post(`${base}/me/packs`, me((userId, { body }) => site.openPack(userId, body.coin), 201));
fortcardsSiteRoutes.get(`${base}/me/cards/:cardId`, me((userId, { params }) => site.myCard(userId, Number(params.cardId))));
fortcardsSiteRoutes.put(`${base}/me/cards/:cardId/trade`, me((userId, { params, body }) => site.markForTrade(userId, Number(params.cardId), body.isForTrade, body.amount)));
fortcardsSiteRoutes.put(`${base}/me/cards/:cardId/favorite`, me((userId, { params, body }) => site.markFavorite(userId, Number(params.cardId), body.isFavorite)));
fortcardsSiteRoutes.put(`${base}/me/cards/:cardId/wish`, me((userId, { params, body }) => site.markWish(userId, Number(params.cardId), body.isWished)));
fortcardsSiteRoutes.get(`${base}/me/wishes`, me((userId, request) => site.wishes(userId, page(request))));
fortcardsSiteRoutes.get(`${base}/me/shop`, me((userId) => fortcardsShop.owned(userId)));
fortcardsSiteRoutes.get(`${base}/me/notices`, me((userId, request) => fortcardsNotices.mine(userId, { page: Number(request.query.page ?? 1), pageSize: Number(request.query.pageSize ?? 20) })));
fortcardsSiteRoutes.post(`${base}/me/notices/read`, me((userId, { body }) => fortcardsNotices.read(userId, body.ids)));
fortcardsSiteRoutes.post(`${base}/me/shop/:cardId`, me((userId, { params }) => site.buy(userId, Number(params.cardId)), 201));
fortcardsSiteRoutes.post(`${base}/me/crew-card`, me((userId) => site.claimCrew(userId), 201));
fortcardsSiteRoutes.get(`${base}/me/evolutions`, me((userId, request) => site.evolutions(userId, { ...filter(request), ready: String(request.query.ready) === 'true' })));
fortcardsSiteRoutes.post(`${base}/me/evolutions/:cardId`, me((userId, { params, body }) => site.evolve(userId, Number(params.cardId), body.stage), 201));
fortcardsSiteRoutes.post(`${base}/me/quests/review`, me((userId) => site.quests(userId)));
fortcardsSiteRoutes.get(`${base}/me/trades`, me((userId, request) => site.myTrades(userId, { open: flag(request, 'open'), ...page(request) })));
fortcardsSiteRoutes.get(`${base}/me/trades/:tradeId/choices`, me((userId, request) => site.choices(userId, request.params.tradeId, filter(request))));
fortcardsSiteRoutes.get(`${base}/me/trades/:tradeId/cards`, me((userId, request) => site.requestable(userId, request.params.tradeId, filter(request))));
fortcardsSiteRoutes.post(`${base}/me/trades/:tradeId/proposals`, me((userId, { params, body }) => site.propose(userId, params.tradeId, body), 201));
fortcardsSiteRoutes.get(`${base}/me/trade-quota`, me((userId) => tradeQuota(userId)));
fortcardsSiteRoutes.get(`${base}/me/offers`, me((userId, request) => site.offers({ id: text(request, 'id'), search: text(request, 'search'), gives: request.query.gives === undefined ? undefined : Number(request.query.gives), possible: flag(request, 'possible'), ...page(request) }, userId)));
fortcardsSiteRoutes.post(`${base}/me/offers`, me((userId, { body }) => site.createOffer(userId, body), 201));
fortcardsSiteRoutes.post(`${base}/me/trades/:tradeId/accept`, me((userId, { params, body }) => site.accept(userId, params.tradeId, body?.cardIds ?? (body?.cardId ? [body.cardId] : undefined))));
fortcardsSiteRoutes.post(`${base}/me/trades/:tradeId/cancel`, me((userId, { params }) => site.cancel(userId, params.tradeId)));
fortcardsSiteRoutes.post(`${base}/me/identities/telegram`, me((userId, { body }) => linkTelegram(userId, body)));
fortcardsSiteRoutes.post(`${base}/me/identities/google`, me((userId, { body }) => linkGoogle(userId, body.credential)));

export { fortcardsSiteRoutes };
