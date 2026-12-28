import { Router } from 'express';
import { ApiRequest, route } from '../../shared/http';
import { lojarlBot } from './lojarl.bot';
import { LOJARL_BOT_ID, lojarlPanel } from './lojarl.panel';

const lojarlRoutes = Router();

const botIdOf = (request: ApiRequest) => String(request.query.botId ?? LOJARL_BOT_ID);

// Rotas do bot_gateway (SERVICE_PREFIXES — token de serviço)
lojarlRoutes.post('/lojarl-bot/commands/:command', route((request) => lojarlBot.command(request.params.command, request.body)));
lojarlRoutes.post('/lojarl-bot/callbacks', route((request) => lojarlBot.callback(request.body)));
lojarlRoutes.post('/lojarl-bot/rotation-check', route((request) => lojarlPanel.checkRotation(request.body.botId)));
lojarlRoutes.post('/lojarl-bot/rotation-results', route((request) => lojarlPanel.recordResults(request.body)));

// Rotas do painel administrativo (PANEL_PREFIXES — adminAuth e acesso ao bot pedido)
lojarlRoutes.get('/lojarl/summary', route((request) => lojarlPanel.summary(botIdOf(request))));
lojarlRoutes.get('/lojarl/preview', route((request) => lojarlPanel.preview(botIdOf(request), Number(request.query.page ?? 1))));
lojarlRoutes.put('/lojarl/settings', route((request) => lojarlPanel.updateSettings(botIdOf(request), request.body)));
lojarlRoutes.post('/lojarl/post-now', route((request) => lojarlPanel.postNow(botIdOf(request), request.body ?? {})));

export { lojarlRoutes };
