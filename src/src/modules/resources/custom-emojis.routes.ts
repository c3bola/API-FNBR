import { Router } from 'express';
import { route } from '../../shared/http';
import { imageUpload } from '../../shared/middlewares/image-upload.middleware';
import { customEmojisService as emojis } from './custom-emojis.service';

const customEmojisRoutes = Router();

customEmojisRoutes.get('/custom-emojis', route(() => emojis.list()));
customEmojisRoutes.patch('/custom-emojis/:emojiId', route(({ params, body }) => emojis.rename(params.emojiId, body.title)));
customEmojisRoutes.delete('/custom-emojis/:emojiId', route(({ params }) => emojis.remove('id_emoji', params.emojiId)));
customEmojisRoutes.delete('/custom-emojis/packs/:setName', route(({ params }) => emojis.remove('set_name', params.setName)));

// O /registraemoji do GuardaOi, com o token de serviço
customEmojisRoutes.post('/bot-runtime/:botId/custom-emojis', route(({ body }) => emojis.savePack(body)));
customEmojisRoutes.put('/bot-runtime/:botId/custom-emojis/:emojiId/image', imageUpload, route(({ params, file }) => emojis.saveImage(params.emojiId, file!.buffer)));

export { customEmojisRoutes };
