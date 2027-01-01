import { Request, Router } from 'express';
import { route } from '../../shared/http';
import { currentUserId } from '../../shared/middlewares/admin.middleware';
import { audioUpload } from '../../shared/middlewares/image-upload.middleware';
import { storeAudio } from '../fortcards/fortcards.story';
import { gamesEasy as easy } from './games.easy';
import { deviceOf } from './games.device';
import { gamesGroups as groups } from './games.groups';
import { gamesPanel as panel } from './games.panel';
import { gamesSeasons as seasons } from './games.seasons';
import { tryScore } from './games.score-trial';
import { gamesSecretStats as secretStats } from './games.secret-stats';
import { gamesSite as site } from './games.site';
import { gamesTelegram as telegram } from './games.telegram';

const text = (request: Request, name: string) => request.query[name] as string | undefined;

/** Só existe em quem abriu o jogo pelo Telegram. */
const launchOf = (request: Request): string | undefined => Reflect.get(request, 'user')?.launch;

const placeOf = ({ params }: Request<{ code: string; botId: string; chatInstance: string }>) => ({ code: params.code, botId: params.botId, chatInstance: params.chatInstance });

export const gamesRoutes = Router();
// Painel
gamesRoutes.get('/games', route(() => panel.list()));
gamesRoutes.get('/games/:code', route((request) => panel.get(request.params.code)));
gamesRoutes.put('/games/:code', route((request) => panel.save(request.params.code, request.body)));
gamesRoutes.post('/games/:code/release', route((request) => panel.release(request.params.code)));
gamesRoutes.get('/games/:code/groups', route((request) => groups.list(request.params.code)));
gamesRoutes.get('/games/:code/groups/:botId/:chatInstance', route((request) => groups.ranking(placeOf(request as never), text(request, 'period'))));
gamesRoutes.post('/games/:code/groups/:botId/:chatInstance/reset', route((request) => groups.reset(placeOf(request as never), currentUserId(request))));
gamesRoutes.put('/games/:code/groups/:botId/:chatInstance/schedule', route((request) => groups.saveSchedule(placeOf(request as never), request.body)));
gamesRoutes.delete('/games/:code/groups/:botId/:chatInstance/schedule', route((request) => groups.saveSchedule(placeOf(request as never), null)));
gamesRoutes.get('/games/:code/groups/:botId/:chatInstance/history', route((request) => groups.history(placeOf(request as never))));
gamesRoutes.get('/games/:code/groups/:botId/:chatInstance/history/:seasonId', route((request) => groups.season(placeOf(request as never), request.params.seasonId)));
gamesRoutes.post('/games/:code/groups/:botId/:chatInstance/history/:seasonId/restore', route((request) => groups.restore(placeOf(request as never), request.params.seasonId, request.body.updatesTelegram)));
gamesRoutes.get('/games/:code/group-schedule', route((request) => groups.defaultSchedule(request.params.code)));
gamesRoutes.put('/games/:code/group-schedule', route((request) => groups.saveDefaultSchedule(request.params.code, request.body)));
gamesRoutes.post('/games/:code/score-trial', route((request) => tryScore(request.params.code, request.body)));
gamesRoutes.get('/games/:code/seasons', route((request) => seasons.list(request.params.code)));
gamesRoutes.post('/games/:code/seasons', route((request) => seasons.start(request.params.code, request.body.clearsPoints, currentUserId(request)), 201));
gamesRoutes.post('/games/:code/seasons/:seasonId/restore', route((request) => seasons.restore(request.params.code, request.params.seasonId)));
gamesRoutes.get('/games/:code/secret', route((request) => secretStats.get(request.params.code, text(request, 'view'), Number(request.query.page ?? 1), Number(request.query.pageSize ?? 20))));
gamesRoutes.get('/games/:code/easy-players', route((request) => easy.list(request.params.code)));
gamesRoutes.post('/games/:code/easy-players', route((request) => easy.add(request.params.code, request.body.people, currentUserId(request))));
gamesRoutes.delete('/games/:code/easy-players/:userId', route((request) => easy.remove(request.params.code, request.params.userId)));
gamesRoutes.post('/game-audio', audioUpload, route((request) => storeAudio(request.file!.buffer), 201));
gamesRoutes.get('/game-runs', route((request) => panel.runs({
  status: text(request, 'status'), search: text(request, 'search'), game: text(request, 'game'), origin: text(request, 'origin'), device: text(request, 'device'), botId: text(request, 'botId'), chatInstance: text(request, 'chatInstance'), sort: text(request, 'sort'), page: Number(request.query.page ?? 1), pageSize: Number(request.query.pageSize ?? 20) })));
gamesRoutes.get('/game-runs/:runId/replay', route((request) => panel.replay(request.params.runId)));
gamesRoutes.post('/game-runs/:runId/decision', route((request) => panel.decide(request.params.runId, request.body, currentUserId(request))));
gamesRoutes.patch('/game-players/:userId', route((request) => panel.updatePlayer(request.params.userId, request.body)));
// Gateway
gamesRoutes.post('/bot-games/launch', route((request) => telegram.launch(request.body)));
gamesRoutes.get('/bot-games/:botId', route((request) => telegram.list(request.params.botId)));
// Site
const base = '/elementario';
gamesRoutes.get(`${base}/games`, route(() => site.list()));
gamesRoutes.get(`${base}/games/:code`, route((request) => site.detail(request.params.code)));
gamesRoutes.get(`${base}/games/:code/version`, route((request) => site.version(request.params.code)));
gamesRoutes.get(`${base}/games/:code/ranking`, route((request) => site.ranking(request.params.code, text(request, 'period'), text(request, 'place'))));
gamesRoutes.get(`${base}/me/games/:code`, route((request) => site.mine(currentUserId(request), request.params.code, launchOf(request))));
gamesRoutes.post(`${base}/me/games/:code/runs`, route((request) => site.start(currentUserId(request), request.params.code, request.body.engineRevision, launchOf(request), request.body.character, deviceOf(request.body.device, request.get('user-agent'))), 201));
gamesRoutes.get(`${base}/me/games/:code/chat-ranking`, route((request) => telegram.chatRanking(currentUserId(request), request.params.code, launchOf(request), text(request, 'period'))));
gamesRoutes.put(`${base}/me/games/:code/visibility`, route((request) => telegram.setVisibility(currentUserId(request), request.params.code, request.body.isVisible, launchOf(request))));
gamesRoutes.post(`${base}/me/games/:code/characters`, route((request) => site.unlock(currentUserId(request), request.params.code, 'characters', request.body.character, launchOf(request))));
gamesRoutes.post(`${base}/me/games/:code/tracks`, route((request) => site.unlock(currentUserId(request), request.params.code, 'tracks', request.body.track, launchOf(request))));
gamesRoutes.post(`${base}/me/games/:code/gliders`, route((request) => site.unlock(currentUserId(request), request.params.code, 'gliders', request.body.glider, launchOf(request))));
gamesRoutes.post(`${base}/me/games/:code/purchases`, route((request) => site.buy(currentUserId(request), request.params.code, request.body.coin, launchOf(request))));
gamesRoutes.post(`${base}/me/game-runs/:runId/checkpoints`, route((request) => site.checkpoint(currentUserId(request), request.params.runId, request.body)));
gamesRoutes.post(`${base}/me/game-runs/:runId/finish`, route((request) => site.finish(currentUserId(request), request.params.runId, request.body)));
