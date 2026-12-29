import { Router } from 'express';
import { ApiRequest, route } from '../../shared/http';
import { lojafortniteBot } from './lojafortnite.bot';
import { lojafortnitePanel } from './lojafortnite.panel';
import { LOJAFORTNITE_BOT_ID } from './lojafortnite.settings';

const lojafortniteRoutes = Router();
const botIdOf = (request: ApiRequest) => String(request.query.botId ?? LOJAFORTNITE_BOT_ID);

// Rotas do bot_gateway (SERVICE_PREFIXES — token de serviço)
lojafortniteRoutes.post('/lojafortnite-bot/commands/:command', route((request) => lojafortniteBot.command(request.params.command, request.body)));
lojafortniteRoutes.post('/lojafortnite-bot/callbacks', route((request) => lojafortniteBot.callback(request.body)));
lojafortniteRoutes.post('/lojafortnite-bot/check', route((request) => lojafortnitePanel.check(request.body.botId)));
lojafortniteRoutes.post('/lojafortnite-bot/results', route((request) => lojafortnitePanel.recordResults(request.body)));

// Rotas do painel administrativo (PANEL_PREFIXES — adminAuth e acesso ao bot pedido)
lojafortniteRoutes.get('/lojafortnite/summary', route((request) => lojafortnitePanel.summary(botIdOf(request))));
lojafortniteRoutes.get('/lojafortnite/preview', route((request) =>
  lojafortnitePanel.preview(botIdOf(request), request.query.kind === 'prediction' ? 'prediction' : 'shop', Number(request.query.page ?? 1))));
lojafortniteRoutes.put('/lojafortnite/settings', route((request) => lojafortnitePanel.updateSettings(botIdOf(request), request.body)));
lojafortniteRoutes.post('/lojafortnite/post-now', route((request) => lojafortnitePanel.postNow(botIdOf(request), request.body ?? {})));

export { lojafortniteRoutes };
