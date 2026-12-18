import { Router } from 'express';
import { route } from '../../shared/http';
import { currentUserId } from '../../shared/middlewares/admin.middleware';
import { resolveImageField } from '../../shared/storage/image-store';
import { giveawaysService } from './giveaways.service';

const giveawaysRoutes = Router();

giveawaysRoutes.get('/giveaways', route(() => giveawaysService.list()));
giveawaysRoutes.post('/giveaways', route(async (request) => {
  const { groupId, ...input } = request.body;
  const userId = currentUserId(request);
  return giveawaysService.createFromPanel({ ...input, communityId: groupId, imageUrl: await resolveImageField(input.imageUrl, userId) }, userId);
}, 201));
giveawaysRoutes.patch('/giveaways/:id', route((request) => giveawaysService.update(request.params.id, request.body)));
giveawaysRoutes.delete('/giveaways/:id', route((request) => giveawaysService.cancelFromPanel(request.params.id)));
giveawaysRoutes.post('/giveaways/:id/draw', route((request) => giveawaysService.drawFromPanel(request.params.id, request.body.winnersCount)));

export { giveawaysRoutes };
