import { Router } from 'express';
import { route } from '../../shared/http';
import { currentUserId } from '../../shared/middlewares/admin.middleware';
import { overlayFeed, testOverlay } from './twitch.overlay';
import { listRedemptions } from './twitch.redemptions';
import { settingsView } from './twitch.settings';
import { twitchStreamers as streamers } from './twitch.streamers';
import { handleWebhook } from './twitch.webhook';

const page = (query: Record<string, unknown>) => ({ page: Number(query.page ?? 1), pageSize: Number(query.pageSize ?? 20), search: query.search as string | undefined });

/** Público: quem prova a origem é a assinatura de cada mensagem. */
export const twitchWebhookRoutes = Router();
twitchWebhookRoutes.post('/twitch', route(handleWebhook));

export const twitchRoutes = Router();
// Painel
twitchRoutes.get('/streamers', route((request) => streamers.list(page(request.query))));
twitchRoutes.get('/streamers/settings', route(() => settingsView()));
twitchRoutes.put('/streamers/settings', route((request) => streamers.saveSettings(request.body)));
twitchRoutes.get('/streamers/redemptions', route((request) => listRedemptions({ ...page(request.query), status: request.query.status as string | undefined })));
twitchRoutes.patch('/streamers/:streamerId', route((request) => streamers.setBlocked(request.params.streamerId, request.body.isBlocked)));
// Site e overlay
const base = '/fortcards-site';
twitchRoutes.get(`${base}/overlay`, route((request) => overlayFeed(String(request.query.token), request.query.after === undefined ? undefined : Number(request.query.after))));
twitchRoutes.get(`${base}/me/streamer`, route((request) => streamers.mine(currentUserId(request))));
twitchRoutes.put(`${base}/me/streamer`, route((request) => streamers.update(currentUserId(request), request.body)));
twitchRoutes.delete(`${base}/me/streamer`, route((request) => streamers.disconnect(currentUserId(request))));
twitchRoutes.patch(`${base}/me/streamer/profile`, route((request) => streamers.showOnProfile(currentUserId(request), request.body.isStreamer)));
twitchRoutes.post(`${base}/me/streamer/connection`, route((request) => streamers.connect(currentUserId(request), request.body)));
twitchRoutes.post(`${base}/me/streamer/overlay-token`, route((request) => streamers.renewOverlay(currentUserId(request))));
twitchRoutes.post(`${base}/me/streamer/overlay-test`, route((request) => testOverlay(currentUserId(request), request.body.coin)));
