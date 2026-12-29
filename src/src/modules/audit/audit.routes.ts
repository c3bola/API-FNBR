import { Router } from 'express';
import { route } from '../../shared/http';
import { auditService } from './audit.service';

const auditRoutes = Router();

auditRoutes.get('/audit/events', route(({ query }) => auditService.list({ ...query, before: query.before ? Number(query.before) : undefined })));
auditRoutes.get('/audit/options', route(() => auditService.options()));
auditRoutes.put('/audit/settings', route(({ body }) => auditService.saveSettings(body.telegramAreas)));

export { auditRoutes };
