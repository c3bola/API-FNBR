import { Router } from 'express';
import { route } from '../../shared/http';
import { currentUserId } from '../../shared/middlewares/admin.middleware';
import { ClubSite, clubSiteService } from './club-site.service';

/** Página do Clubinho no Elementário e no FortCards: a leitura é pública e `/me` exige login, de qualquer conta ativa. */
const clubSiteRoutes = Router();

clubSiteRoutes.get('/clubinho', route((request) => clubSiteService.page(request.query.site as ClubSite)));
clubSiteRoutes.get('/clubinho/me', route((request) => clubSiteService.account(currentUserId(request))));
clubSiteRoutes.put('/clubinho/me/payer', route((request) => clubSiteService.savePayer(currentUserId(request), request.body)));
clubSiteRoutes.delete('/clubinho/me/payer', route((request) => clubSiteService.deletePayer(currentUserId(request))));
clubSiteRoutes.post('/clubinho/me/upgrade', route((request) => clubSiteService.orderUpgrade(currentUserId(request), request.body)));
clubSiteRoutes.delete('/clubinho/me/upgrade', route((request) => clubSiteService.cancelUpgrade(currentUserId(request))));
clubSiteRoutes.post('/clubinho/me/payments/claim', route((request) => clubSiteService.claim(currentUserId(request), request.body.pixId)));
clubSiteRoutes.post('/clubinho/me/payments/:paymentId/choose', route((request) => clubSiteService.choose(
  currentUserId(request), request.params.paymentId, request.body)));

export { clubSiteRoutes };
