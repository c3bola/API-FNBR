import { Router } from 'express';
import { route } from '../../shared/http';
import { currentUserId } from '../../shared/middlewares/admin.middleware';
import { knowledgeService } from './knowledge.service';

const knowledgeRoutes = Router();

// Tela Ferramentas → Base de conhecimento (tools.knowledge).
knowledgeRoutes.get('/knowledge/sync', route(() => knowledgeService.status()));
knowledgeRoutes.post('/knowledge/sync', route((request) => knowledgeService.startManual(currentUserId(request), request.body?.sources), 202));
knowledgeRoutes.get('/knowledge/sync/runs/:runId', route((request) => knowledgeService.getRun(Number(request.params.runId))));

// Seletor de mídias, aberto a qualquer tela do painel (como o catálogo de cosméticos).
knowledgeRoutes.get('/knowledge/images', route((request) => knowledgeService.images(request.query as Record<string, string>)));
knowledgeRoutes.get('/knowledge/seasons', route(() => knowledgeService.seasons()));

export { knowledgeRoutes };
