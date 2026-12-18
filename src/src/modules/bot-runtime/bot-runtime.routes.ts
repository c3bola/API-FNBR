import { Request, RequestHandler, Router } from 'express';
import { pool } from '../../infra/database/postgres.config';
import { HttpError, route } from '../../shared/http';
import { imageUpload } from '../../shared/middlewares/image-upload.middleware';
import { storeImage } from '../../shared/storage/image-store';
import { ensureTelegramUser } from '../../shared/telegram/telegram-identity';
import { announcementsService } from '../announcements/announcements.service';
import { botsService } from '../bots/bots.service';
import { giveawaysService } from '../giveaways/giveaways.service';
import { groupsService } from '../groups/groups.service';
import { moderationService } from '../moderation/moderation.service';
import { resourcesService } from '../resources/resources.service';
import { supportService } from '../support/support.service';
import { vipsService } from '../vips/vips.service';
import { botContextService } from './bot-context.service';
import { botRuntimeService as runtime } from './bot-runtime.service';

/** Operações usadas pelo bot_gateway. O token de serviço e o contrato são conferidos antes de chegar aqui. */
const botRuntimeRoutes = Router();

type BotHandler = (botId: string, request: Request) => Promise<unknown>;
const bot = (handler: BotHandler, status = 200): RequestHandler => route((request) => handler(request.params.botId, request), status);
const base = '/bot-runtime/:botId';
const telegramUser = async (user: { id: number }) => (await ensureTelegramUser(pool, user)).userId;

botRuntimeRoutes.post('/bot-deliveries/claim', route(() => announcementsService.claimDeliveries()));
botRuntimeRoutes.post('/bot-deliveries/:announcementId/:communityId', route((request) => announcementsService.recordDelivery(
  request.params.announcementId, request.params.communityId, request.body)));

botRuntimeRoutes.post(`${base}/context`, bot((botId, { body }) => botContextService.resolve(botId, body.user, body.chat, body.command)));

// Comunidades, administradores, comandos e canais
botRuntimeRoutes.get(`${base}/communities`, bot((botId) => runtime.communities(botId)));
botRuntimeRoutes.put(`${base}/communities/:chatId`, bot((botId, { params, body }) => {
  if (Number(params.chatId) !== body.id) throw new HttpError(400, 'O chat do corpo não é o mesmo do caminho.');
  return runtime.registerCommunity(botId, body);
}));
botRuntimeRoutes.patch(`${base}/communities/:chatId`, bot((botId, { params, body }) => runtime.updateCommunity(botId, Number(params.chatId), body)));
botRuntimeRoutes.get(`${base}/admins`, bot((botId) => botsService.effectiveAdmins(botId)));
botRuntimeRoutes.post(`${base}/admins`, bot(async (botId, { body }) => {
  const addedBy = await runtime.requireRole(botId, body.requestedBy, body.role === 'owner' ? ['owner'] : ['owner', 'admin']);
  return botsService.addAdmin(botId, body.user, body.role, await runtime.optionalCommunityId(body.chatId), addedBy);
}, 201));
botRuntimeRoutes.delete(`${base}/admins/:telegramUserId`, bot((botId, { params, query }) => runtime.removeAdmin(
  botId, Number(params.telegramUserId), Number(query.requestedBy))));
botRuntimeRoutes.get(`${base}/commands`, bot((botId) => resourcesService.botCommands(botId)));
botRuntimeRoutes.patch(`${base}/commands/:commandId`, bot((botId, { params, body }) => resourcesService.updateCommand(Number(params.commandId), body, botId)));
botRuntimeRoutes.get(`${base}/channels`, bot((botId) => runtime.channels(botId)));
botRuntimeRoutes.put(`${base}/channels/:purpose`, bot((botId, { params, body }) => runtime.saveChannel(botId, params.purpose, body)));

// Moderação
botRuntimeRoutes.post(`${base}/moderation`, bot(async (botId, { body }) => moderationService.record({
  botId, userId: await telegramUser(body.user), communityId: await runtime.optionalCommunityId(body.chatId),
  moderatorId: body.moderatorId ? await runtime.userId(body.moderatorId) : null,
  type: body.type, source: body.source, reason: body.reason ?? null, durationHours: body.durationHours ?? null,
}), 201));
botRuntimeRoutes.post(`${base}/moderation/revoke`, bot(async (_botId, { body }) => ({
  revoked: await moderationService.revoke(await telegramUser({ id: body.userId }), body.type, await runtime.optionalCommunityId(body.chatId),
    body.moderatorId ? await runtime.userId(body.moderatorId) : null),
})));
botRuntimeRoutes.post(`${base}/moderation/expired`, bot((botId) => moderationService.expire(botId)));
botRuntimeRoutes.get(`${base}/moderation/members/:telegramUserId`, bot((_botId, { params }) => runtime.moderationStatus(Number(params.telegramUserId))));
botRuntimeRoutes.get(`${base}/moderation/logs/:messageId`, bot((botId, { params }) => moderationService.findByLog(botId, Number(params.messageId))));
botRuntimeRoutes.patch(`${base}/moderation/:actionId`, bot((botId, { params, body }) => moderationService.update(botId, params.actionId, body)));
botRuntimeRoutes.patch(`${base}/members/:telegramUserId`, bot((botId, { params, body }) => runtime.updateMember(botId, Number(params.telegramUserId), body)));
botRuntimeRoutes.get(`${base}/blacklist`, bot(() => groupsService.blacklist(null)));
botRuntimeRoutes.post(`${base}/blacklist`, bot(async (_botId, { body }) => groupsService.addToBlacklist(null, body, await runtime.userId(body.requestedBy)), 201));
botRuntimeRoutes.delete(`${base}/blacklist`, bot((_botId, { query }) => groupsService.removePattern(String(query.pattern))));
botRuntimeRoutes.post(`${base}/cleanup`, bot((botId, { body }) => runtime.scheduleCleanup(botId, body)));
botRuntimeRoutes.post(`${base}/cleanup/due`, bot((botId) => runtime.dueCleanup(botId)));

// Respostas rápidas, parceiros e atendimento
botRuntimeRoutes.get(`${base}/extras`, bot(() => supportService.extras()));
botRuntimeRoutes.put(`${base}/extras/:keyword`, bot((_botId, { params, body }) => supportService.saveExtra(params.keyword, body, null)));
botRuntimeRoutes.delete(`${base}/extras/:keyword`, bot((_botId, { params }) => supportService.deleteExtra(params.keyword)));
botRuntimeRoutes.get(`${base}/partners`, bot(() => supportService.partners()));
botRuntimeRoutes.post(`${base}/partners`, bot(async (_botId, { body }) => supportService.savePartner(await telegramUser(body.user), body)));
botRuntimeRoutes.delete(`${base}/partners/:telegramUserId`, bot(async (_botId, { params }) => supportService.removePartner({
  userId: await runtime.userId(Number(params.telegramUserId)) })));
botRuntimeRoutes.post(`${base}/partner-posts`, bot(async (_botId, { body }) => supportService.recordPartnerPost(
  await runtime.userId(body.userId), await runtime.communityId(body.chatId), body.messageId), 201));
botRuntimeRoutes.post(`${base}/tickets`, bot(async (botId, { body }) => {
  const userId = await telegramUser(body.user);
  const { created, ticket } = await supportService.openTicket(userId, body.type);
  if (created && body.message) await supportService.addTicketMessage(ticket.id, userId, { fromStaff: false, text: body.message });
  const channel = (await runtime.channels(botId)).find((item) => item.purpose === `ticket:${ticket.type}`) ?? null;
  return { created, ticket, channel };
}));
botRuntimeRoutes.get(`${base}/tickets/open`, bot(async (_botId, { query }) => {
  const ticket = await supportService.findOpenTicket({
    userId: query.userId ? await runtime.userId(Number(query.userId)) : undefined,
    serviceMessageId: query.serviceMessageId ? Number(query.serviceMessageId) : undefined,
    ticketId: query.ticketId as string | undefined,
  });
  if (!ticket) throw new HttpError(404, 'Nenhum atendimento aberto.');
  return ticket;
}));
botRuntimeRoutes.patch(`${base}/tickets/:ticketId`, bot(async (_botId, { params, body: { attendantId, ...changes } }) => supportService.updateTicket(
  params.ticketId, { ...changes, attendantUserId: attendantId ? await runtime.userId(attendantId) : undefined })));
botRuntimeRoutes.post(`${base}/tickets/:ticketId/messages`, bot(async (_botId, { params, body }) => supportService.addTicketMessage(
  params.ticketId, await runtime.userId(body.authorId), body)));

// Envios e sorteios
botRuntimeRoutes.post(`${base}/broadcasts`, bot(async (botId, { body }) => announcementsService.broadcast(
  botId, await runtime.requireRole(botId, body.requestedBy, ['owner', 'admin']), body), 201));
botRuntimeRoutes.get(`${base}/giveaways`, bot((_botId, { query }) => giveawaysService.list(query.status as string | undefined, query.chatId as string | undefined)));
botRuntimeRoutes.post(`${base}/giveaways`, bot(async (botId, { body: { chatId, requestedBy, ...input } }) => {
  const communityId = await runtime.communityId(chatId);
  return giveawaysService.create({ ...input, communityId }, await runtime.requireRole(botId, requestedBy, ['owner', 'admin', 'moderator'], communityId));
}, 201));
botRuntimeRoutes.post(`${base}/giveaways/import`, bot(async (botId, { body: { chatId, requestedBy, ...input } }) => {
  const communityId = await runtime.communityId(chatId);
  return giveawaysService.importDrawn(communityId, await runtime.requireRole(botId, requestedBy, ['owner', 'admin'], communityId), input);
}, 201));
const giveaway = (handler: (id: string, request: Request) => Promise<unknown>) => bot(async (_botId, request) => handler(
  await giveawaysService.resolve(request.params.reference), request));
botRuntimeRoutes.get(`${base}/giveaways/:reference`, giveaway((id) => giveawaysService.get(id)));
botRuntimeRoutes.patch(`${base}/giveaways/:reference`, giveaway((id, { body }) => giveawaysService.update(id, body)));
botRuntimeRoutes.post(`${base}/giveaways/:reference/entries`, giveaway(async (id, { body }) => giveawaysService.join(id, await telegramUser(body.user))));
botRuntimeRoutes.post(`${base}/giveaways/:reference/draw`, giveaway((id, { body }) => giveawaysService.draw(id, body.winnersCount)));
botRuntimeRoutes.post(`${base}/giveaways/:reference/cancel`, giveaway((id) => giveawaysService.cancel(id)));

// Clubinho
botRuntimeRoutes.get(`${base}/subscribers`, bot((_botId, { query }) => vipsService.list(query.status as string | undefined)));
botRuntimeRoutes.get(`${base}/subscriptions/payments`, bot(async (_botId, { query }) => vipsService.payments(await runtime.userId(Number(query.userId)))));
botRuntimeRoutes.post(`${base}/subscriptions/payments`, bot(async (botId, { body: { user, requestedBy, ...payment } }) => {
  const registeredBy = await runtime.requireRole(botId, requestedBy, ['owner', 'admin']);
  return vipsService.registerPayment({ ...payment, registeredBy, userId: await telegramUser(user) });
}, 201));
botRuntimeRoutes.post(`${base}/subscriptions/cancel`, bot(async (_botId, { body }) => vipsService.cancel(await runtime.userId(body.userId), body.reason)));
botRuntimeRoutes.post(`${base}/subscriptions/daily`, bot(() => vipsService.daily()));
botRuntimeRoutes.post(`${base}/subscriptions/ack`, bot((_botId, { body }) => vipsService.acknowledge(body.subscriptionId, body.event)));
botRuntimeRoutes.put(`${base}/subscriptions/tag`, bot(async (_botId, { body }) => {
  const userId = await runtime.userId(body.userId);
  if (!await vipsService.isSubscriber(userId)) throw new HttpError(409, 'Só assinantes do Clubinho podem escolher o título.');
  if (!(await vipsService.get(userId)).benefits.tagCustomizada) throw new HttpError(409, 'O título personalizado está desligado para esta assinatura.');
  await vipsService.saveTag(userId, body.tag);
  return vipsService.get(userId);
}));
botRuntimeRoutes.get(`${base}/cash`, bot((_botId, { query }) => vipsService.cash(query.month as string | undefined)));
botRuntimeRoutes.get(`${base}/cash/config`, bot(() => vipsService.cashConfig()));
botRuntimeRoutes.patch(`${base}/cash/config`, bot((_botId, { body }) => vipsService.setCashValue(body.field, body.value)));

botRuntimeRoutes.post(`${base}/assets`, imageUpload, route((request) => storeImage(request.file!.buffer, request.file!.originalname, null), 201));

export { botRuntimeRoutes };
