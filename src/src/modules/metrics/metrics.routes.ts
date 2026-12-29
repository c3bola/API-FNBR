import { Router } from 'express';
import { route } from '../../shared/http';
import { metricsService } from './metrics.service';

const metricsRoutes = Router();

metricsRoutes.get('/metrics/groups', route(({ query }) => metricsService.overview(Number(query.days ?? 30), query.groupId as string | undefined)));
// Do gateway, com o token de serviço.
metricsRoutes.post('/bot-runtime/:botId/metrics', route(({ body }) => metricsService.add(body)));

export { metricsRoutes };
