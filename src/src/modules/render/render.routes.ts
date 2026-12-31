import { Router } from 'express';
import { route } from '../../shared/http';
import { currentUserId } from '../../shared/middlewares/admin.middleware';
import { imageUpload } from '../../shared/middlewares/image-upload.middleware';
import { storeImage } from '../../shared/storage/image-store';
import { renderAssetsService } from './render-assets.service';
import { renderPreviewService } from './render-preview.service';
import { renderService } from './render.service';

const renderRoutes = Router();

renderRoutes.get('/render-templates', route((request) => renderService.list(request.query.botId as string | undefined)));
renderRoutes.post('/render-templates', route((request) => renderService.create(request.body), 201));
renderRoutes.get('/render-templates/:templateId', route((request) => renderService.get(request.params.templateId)));
renderRoutes.get('/render-templates/:templateId/versions/:version', route((request) => renderService.version(
  request.params.templateId, Number(request.params.version))));
renderRoutes.post('/render-templates/:templateId/versions', route((request) => renderService.createVersion(
  request.params.templateId, request.body, currentUserId(request)), 201));
renderRoutes.post('/render-templates/:templateId/publish', route((request) => renderService.publish(request.params.templateId, request.body.version)));
renderRoutes.post('/render-templates/:templateId/reset-default', route((request) => renderService.resetDefault(
  request.params.templateId, currentUserId(request)), 201));
renderRoutes.post('/render-templates/:templateId/copy', route((request) => renderService.copy(
  request.params.templateId, request.body, currentUserId(request)), 201));
renderRoutes.delete('/render-templates/:templateId', route((request) => renderService.remove(request.params.templateId)));
renderRoutes.post('/render-templates/:templateId/preview', route((request) => renderPreviewService.render(request.params.templateId, request.body)));
renderRoutes.get('/render-assets', route((request) => renderAssetsService.list(request.query)));
renderRoutes.post('/render-assets/from-cosmetic', route((request) => renderAssetsService.fromCosmetic(
  request.body.cosmeticId, request.body.role, currentUserId(request)), 201));
renderRoutes.post('/render-assets/from-knowledge', route((request) => renderAssetsService.fromKnowledge(
  request.body.source, Number(request.body.id), currentUserId(request)), 201));
renderRoutes.post('/render-assets', imageUpload, route((request) => storeImage(
  request.file!.buffer, request.file!.originalname, currentUserId(request)), 201));
renderRoutes.get('/render-assets/:assetId/usage', route((request) => renderAssetsService.usage(request.params.assetId)));
renderRoutes.put('/render-assets/:assetId/file', imageUpload, route((request) => renderAssetsService.replace(request.params.assetId, request.file!.buffer, currentUserId(request))));
renderRoutes.patch('/render-assets/:assetId', route((request) => renderAssetsService.rename(request.params.assetId, request.body.fileName)));
renderRoutes.delete('/render-assets/:assetId', route((request) => renderAssetsService.remove(request.params.assetId, String(request.query.force) === 'true')));

export { renderRoutes };
