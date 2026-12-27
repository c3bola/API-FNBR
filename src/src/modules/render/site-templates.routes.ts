import { Router } from 'express';
import { route } from '../../shared/http';
import { currentUserId } from '../../shared/middlewares/admin.middleware';
import { fortcardsSiteImages } from '../fortcards/fortcards.site-images';
import { siteTemplatesService } from './site-templates';

async function list() {
  const [places, cards] = await Promise.all([siteTemplatesService.list(), fortcardsSiteImages.outdated()]);
  return places.map((place) => place.place === 'fortcards_card' ? { ...place, pending: cards } : place);
}

const siteTemplatesRoutes = Router();
siteTemplatesRoutes.get('/site-templates', route(() => list()));
siteTemplatesRoutes.put('/site-templates/:place', route(async (request) => {
  await siteTemplatesService.choose(request.params.place, request.body.templateCode, currentUserId(request));
  fortcardsSiteImages.wake();
  return list();
}));

export { siteTemplatesRoutes };
