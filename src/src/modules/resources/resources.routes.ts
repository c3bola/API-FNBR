import { Router } from 'express';
import { route } from '../../shared/http';
import { commandPreviewService } from './command-preview.service';
import { resourcesService } from './resources.service';

const resourcesRoutes = Router();

resourcesRoutes.get('/modules', route((request) => resourcesService.modules(request.query.botId as string | undefined)));
resourcesRoutes.post('/modules', route(({ body }) => resourcesService.createModule(body.botId, body.module, body.command), 201));
resourcesRoutes.delete('/modules/:moduleId', route((request) => resourcesService.deleteModule(Number(request.params.moduleId))));
resourcesRoutes.patch('/modules/:moduleId/status', route((request) => resourcesService.setModuleStatus(Number(request.params.moduleId), request.body.status)));
resourcesRoutes.get('/modules/:moduleId/commands', route((request) => resourcesService.commands(Number(request.params.moduleId))));
resourcesRoutes.post('/modules/:moduleId/commands', route((request) => resourcesService.addCommand(Number(request.params.moduleId), request.body), 201));
resourcesRoutes.get('/commands/:commandId', route((request) => resourcesService.command(Number(request.params.commandId))));
resourcesRoutes.put('/commands/:commandId', route((request) => resourcesService.updateCommand(Number(request.params.commandId), request.body)));
resourcesRoutes.delete('/commands/:commandId', route((request) => resourcesService.deleteCommand(Number(request.params.commandId))));
resourcesRoutes.put('/commands/:commandId/permissions', route((request) => resourcesService.setPermissions(
  Number(request.params.commandId), request.body.accessLevel, request.body.authorizedGroupIds)));
resourcesRoutes.get('/commands/:commandId/capabilities', route((request) => commandPreviewService.capabilities(Number(request.params.commandId))));
resourcesRoutes.post('/commands/:commandId/preview', route((request) => commandPreviewService.preview(Number(request.params.commandId), request.body)));
resourcesRoutes.get('/dynamic-variables', route((request) => resourcesService.variables(request.query.scope as string | undefined)));

export { resourcesRoutes };
