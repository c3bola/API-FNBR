import { Router } from 'express';
import { route } from '../../shared/http';
import { currentUserId } from '../../shared/middlewares/admin.middleware';
import { resolveImageField } from '../../shared/storage/image-store';
import { giveawayRulesService } from './giveaways.rules';
import { giveawaysService } from './giveaways.service';

const giveawaysRoutes = Router();

giveawaysRoutes.get('/giveaways', route(() => giveawaysService.list()));
giveawaysRoutes.post('/giveaways', route(async (request) => {
  const { groupId, ...input } = request.body;
  const userId = currentUserId(request);
  return giveawaysService.createFromPanel({ ...input, communityId: groupId, imageUrl: await resolveImageField(input.imageUrl, userId) }, userId);
}, 201));
giveawaysRoutes.get('/giveaways/rules', route(() => giveawayRulesService.list()));
giveawaysRoutes.post('/giveaways/rules', route((request) => giveawayRulesService.publish(request.body, currentUserId(request)), 201));
giveawaysRoutes.get('/giveaways/chances', route(() => giveawaysService.chances()));
giveawaysRoutes.put('/giveaways/chances', route((request) => giveawaysService.saveChances(request.body)));
giveawaysRoutes.post('/giveaways/chances/preview', route((request) => giveawaysService.previewChances(request.body)));
giveawaysRoutes.patch('/giveaways/:id', route((request) => giveawaysService.edit(request.params.id, request.body)));
giveawaysRoutes.delete('/giveaways/:id', route((request) => giveawaysService.cancelFromPanel(request.params.id)));
giveawaysRoutes.post('/giveaways/:id/draw', route((request) => giveawaysService.drawFromPanel(request.params.id, request.body.winnersCount)));

export { giveawaysRoutes };
