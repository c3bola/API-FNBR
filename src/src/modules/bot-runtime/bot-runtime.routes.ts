import { RequestHandler, Router } from 'express';
import { pool } from '../../infra/database/postgres.config';
import { ApiRequest, HttpError, route } from '../../shared/http';
import { imageUpload } from '../../shared/middlewares/image-upload.middleware';
import { storeImage } from '../../shared/storage/image-store';
import { ensureTelegramUser } from '../../shared/telegram/telegram-identity';
import { announcementsService } from '../announcements/announcements.service';
import { botEventsService } from '../bots/bot-events.service';
import { botGroupsService } from '../bots/bot-groups.service';
import { botsService } from '../bots/bots.service';
import { topicsService } from '../bots/topics.service';
import { giveawaysService } from '../giveaways/giveaways.service';
import { blockedChatsService } from '../groups/blocked-chats.service';
import { groupsService } from '../groups/groups.service';
import { banVotesService } from '../moderation/ban-votes.service';
import { moderationService } from '../moderation/moderation.service';
import { commandPreviewService } from '../resources/command-preview.service';
import { resourcesService } from '../resources/resources.service';
import { supportService } from '../support/support.service';
import { clubBenefitsService } from '../vips/club-benefits.service';
import { clubPlansService } from '../vips/club-plans.service';
import { clubRightsService } from '../vips/club-rights.service';
import { clubUpgradeOrders } from '../vips/club-upgrade-orders';
import { promotionsService } from '../vips/promotions.service';
import { vipsService } from '../vips/vips.service';
import { mercadoPagoService } from '../mercado-pago/mercado-pago.service';
import { botContextService } from './bot-context.service';
import { botRuntimeService as runtime } from './bot-runtime.service';

/** Operações usadas pelo bot_gateway. O token de serviço e o contrato são conferidos antes de chegar aqui. */
const botRuntimeRoutes = Router();

type BotHandler = (botId: string, request: ApiRequest) => Promise<unknown>;
const bot = (handler: BotHandler, status = 200): RequestHandler => route((request) => handler(request.params.botId, request), status);
const base = '/bot-runtime/:botId';
const telegramUser = async (user: { id: number }) => (await ensureTelegramUser(pool, user)).userId;

botRuntimeRoutes.post('/bot-deliveries/claim', route(() => announcementsService.claimDeliveries()));
botRuntimeRoutes.post('/bot-deliveries/:announcementId/:communityId', route((request) => announcementsService.recordDelivery(
  request.params.announcementId, request.params.communityId, request.body)));

botRuntimeRoutes.post(`${base}/context`, bot((botId, { body }) => botContextService.resolve(botId, body.user, body.chat, body.command, 'all', body.isAddressed)));

botRuntimeRoutes.post(`${base}/authorize`, bot(async (botId, { body }) => botContextService.authorize(
  botId, await runtime.userId(body.userId), await runtime.optionalCommunityId(body.chatId), body.command)));
botRuntimeRoutes.post(`${base}/events`, bot((botId, { body }) => botEventsService.record(botId, body)));

// Presença do bot e vínculo das pessoas, conferidos no Telegram
botRuntimeRoutes.get(`${base}/blocked-chats`, bot(() => blockedChatsService.ids()));
botRuntimeRoutes.get(`${base}/presence`, bot((botId) => botGroupsService.knownChats(botId)));
botRuntimeRoutes.put(`${base}/communities/:chatId/presence`, bot(async (botId, { params, body }) => botGroupsService.reportPresence(
  botId, await runtime.communityId(Number(params.chatId)), body)));
botRuntimeRoutes.get(`${base}/memberships/pending`, bot((botId, { query }) => botGroupsService.membershipsToVerify(botId, Number(query.limit ?? 50))));
botRuntimeRoutes.post(`${base}/memberships/report`, bot((_botId, { body }) => botGroupsService.reportMemberships(body.items)));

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
botRuntimeRoutes.get(`${base}/commands`, bot(async (botId, { query }) => resourcesService.botCommands(
  botId, query.chatId ? await runtime.communityId(Number(query.chatId)) : null)));
botRuntimeRoutes.patch(`${base}/commands/:commandId`, bot((botId, { params, body }) => resourcesService.updateCommand(Number(params.commandId), body, botId)));
botRuntimeRoutes.post(`${base}/commands/:trigger/response`, bot(async (botId, { params, body }) => commandPreviewService.compose(
  botId, params.trigger, await runtime.optionalCommunityId(body.chatId), body)));
botRuntimeRoutes.get(`${base}/channels`, bot((botId) => runtime.channels(botId)));
botRuntimeRoutes.put(`${base}/topics`, bot((_botId, { body }) => topicsService.seen(body), 204));
botRuntimeRoutes.put(`${base}/channels/:purpose`, bot((botId, { params, body }) => runtime.saveChannel(botId, params.purpose, body)));

// Moderação
botRuntimeRoutes.post(`${base}/moderation`, bot(async (botId, { body }) => {
  const communityId = await runtime.optionalCommunityId(body.chatId);
  const userId = await telegramUser(body.user);
  // O nível do comando é editável no painel; o papel de quem pune é conferido aqui, sempre no grupo da punição.
  const moderatorId = body.source !== 'manual' && !body.moderatorId ? null
    : body.type === 'ban' ? await runtime.requireSuperAdmin(body.moderatorId) : await runtime.requireModerator(botId, body.moderatorId, communityId);
  if (moderatorId) await runtime.assertPunishable(botId, userId, communityId);
  return moderationService.record({
    botId, userId, communityId, moderatorId, type: body.type, source: body.source, reason: body.reason ?? null, durationHours: body.durationHours ?? null });
}, 201));
botRuntimeRoutes.post(`${base}/moderation/revoke`, bot(async (botId, { body }) => {
  const communityId = await runtime.optionalCommunityId(body.chatId);
  const userId = await telegramUser({ id: body.userId });
  // Sem moderador, é o aceite das regras: só desfaz o silenciamento que o próprio canal de regras causou.
  if (!body.moderatorId) return { revoked: body.type === 'mute' ? await moderationService.revoke(userId, 'mute', communityId, null, 'rules') : 0 };
  return { revoked: await moderationService.revoke(userId, body.type, communityId, await runtime.requireModerator(botId, body.moderatorId, communityId)) };
}));
botRuntimeRoutes.post(`${base}/moderation/expired`, bot((botId) => moderationService.expire(botId)));
botRuntimeRoutes.get(`${base}/moderation/members/:telegramUserId`, bot((botId, { params }) => runtime.moderationStatus(botId, Number(params.telegramUserId))));
botRuntimeRoutes.get(`${base}/moderation/logs/:messageId`, bot((botId, { params }) => moderationService.findByLog(botId, Number(params.messageId))));
botRuntimeRoutes.patch(`${base}/moderation/:actionId`, bot((botId, { params, body }) => moderationService.update(botId, params.actionId, body)));
botRuntimeRoutes.patch(`${base}/members/:telegramUserId`, bot((botId, { params, body }) => runtime.updateMember(botId, Number(params.telegramUserId), body)));
botRuntimeRoutes.get(`${base}/blacklist`, bot(() => groupsService.blacklist(null)));
botRuntimeRoutes.post(`${base}/blacklist`, bot(async (_botId, { body }) => groupsService.addToBlacklist(null, body, await runtime.userId(body.requestedBy)), 201));
botRuntimeRoutes.delete(`${base}/blacklist`, bot((_botId, { query }) => groupsService.removePattern(String(query.pattern))));
botRuntimeRoutes.post(`${base}/cleanup`, bot((botId, { body }) => runtime.scheduleCleanup(botId, body)));
botRuntimeRoutes.post(`${base}/cleanup/due`, bot((botId) => runtime.dueCleanup(botId)));

// Respostas rápidas e atendimento
botRuntimeRoutes.get(`${base}/extras`, bot(() => supportService.extras()));
botRuntimeRoutes.put(`${base}/extras/:keyword`, bot((_botId, { params, body }) => supportService.saveExtra(params.keyword, body, null)));
botRuntimeRoutes.delete(`${base}/extras/:keyword`, bot((_botId, { params }) => supportService.deleteExtra(params.keyword)));
botRuntimeRoutes.post(`${base}/tickets`, bot(async (botId, { body }) => {
  const userId = await telegramUser(body.user);
  const { created, ticket } = await supportService.openTicket(botId, userId, body.type);
  if (created && body.message) await supportService.addTicketMessage(ticket.id, userId, { fromStaff: false, text: body.message });
  const channel = (await runtime.channels(botId)).find((item) => item.purpose === `ticket:${ticket.type}`) ?? null;
  return { created, ticket, channel };
}));
botRuntimeRoutes.get(`${base}/tickets/open`, bot(async (botId, { query }) => {
  const ticket = await supportService.findOpenTicket({
    botId,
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
botRuntimeRoutes.post(`${base}/tickets/invites/revoked`, bot((_botId, { body }) => supportService.markRevoked(body.links)));
botRuntimeRoutes.post(`${base}/tickets/:ticketId/joined`, bot((_botId, { params, body }) => supportService.markJoined(params.ticketId, body.chatId, body.messageId)));
botRuntimeRoutes.post(`${base}/support-chat/left`, bot(async (_botId, { body }) => supportService.markLeft(body.chatId, await runtime.userId(body.userId))));
botRuntimeRoutes.post(`${base}/support-chat/messages`, bot(async (_botId, { body }) => supportService.recordChatMessage({
  chatId: body.chatId, messageId: body.messageId, threadId: body.threadId, text: body.text, mediaType: body.mediaType,
  authorId: await telegramUser(body.author), sentAt: new Date(body.date * 1000).toISOString() })));

// Envios e sorteios
botRuntimeRoutes.post(`${base}/broadcasts`, bot(async (botId, { body }) => announcementsService.broadcast(
  botId, await runtime.requireRole(botId, body.requestedBy, ['owner', 'admin']), body), 201));
botRuntimeRoutes.get(`${base}/giveaways`, bot((_botId, { query }) => giveawaysService.list(query.status as string | undefined, query.chatId as string | undefined)));
botRuntimeRoutes.post(`${base}/giveaways`, bot(async (botId, { body: { chatId, requestedBy, ...input } }) => {
  const communityId = await runtime.communityId(chatId);
  return giveawaysService.create({ ...input, communityId, botId }, await runtime.requireRole(botId, requestedBy, ['owner', 'admin', 'moderator'], communityId));
}, 201));
botRuntimeRoutes.post(`${base}/giveaways/import`, bot(async (botId, { body: { chatId, requestedBy, ...input } }) => {
  const communityId = await runtime.communityId(chatId);
  return giveawaysService.importDrawn(communityId, await runtime.requireRole(botId, requestedBy, ['owner', 'admin'], communityId), input);
}, 201));
const giveaway = (handler: (id: string, request: ApiRequest) => Promise<unknown>) => bot(async (_botId, request) => handler(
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
  const rights = await clubRightsService.of(userId);
  if (!rights) throw new HttpError(409, 'Só assinantes do Clubinho podem escolher o título.');
  if (rights.isSuspended) throw new HttpError(409, 'Seus benefícios do Clubinho estão suspensos. Use /atendimento para falar com a equipe.');
  if (!rights.benefits.tagCustomizada) throw new HttpError(409, 'O título personalizado está desligado para esta assinatura.');
  await vipsService.saveTag(userId, body.tag);
  return { customTag: body.tag.trim() || null };
}));
botRuntimeRoutes.get(`${base}/club/title-holders`, bot(() => vipsService.titleHolders()));
botRuntimeRoutes.get(`${base}/club/plans`, bot(async () => clubBenefitsService.quotas(await clubPlansService.list(true))));
botRuntimeRoutes.get(`${base}/club/rights/:telegramUserId`, bot(async (_botId, { params }) => {
  const rights = await clubRightsService.of(await runtime.userId(Number(params.telegramUserId)));
  return { rights: rights && { ...rights, perks: await clubBenefitsService.perksFor(rights) } };
}));
botRuntimeRoutes.get(`${base}/club/upgrades/:telegramUserId`, bot(async (_botId, { params }) => {
  const userId = await runtime.userId(Number(params.telegramUserId));
  const [upgrades, order] = await Promise.all([vipsService.upgrades(userId), clubUpgradeOrders.open(userId)]);
  return { upgrades, order };
}));
botRuntimeRoutes.post(`${base}/club/upgrades/:telegramUserId`, bot(async (_botId, { params, body }) => clubUpgradeOrders.create(
  await runtime.userId(Number(params.telegramUserId)), body.planId, body.months)));
botRuntimeRoutes.delete(`${base}/club/upgrades/:telegramUserId`, bot(async (_botId, { params }) => {
  await clubUpgradeOrders.cancel(await runtime.userId(Number(params.telegramUserId)));
  return { cancelled: true };
}));

// Divulgações. Aprovar e recusar é decisão de administrador, conferida aqui e não só no botão.
const reviewer = (botId: string, telegramId: number) => runtime.requireRole(botId, telegramId, ['owner', 'admin']);
botRuntimeRoutes.post(`${base}/promotions/group`, bot(async (botId, { body: { user, ...source } }) => promotionsService.reserveGroup(
  await runtime.communityId(source.chatId), { ...source, botId, userId: await telegramUser(user) })));
botRuntimeRoutes.post(`${base}/promotions/channel`, bot(async (botId, { body: { user, ...source } }) => promotionsService.reserveChannel(
  { ...source, botId, userId: await telegramUser(user) })));
botRuntimeRoutes.post(`${base}/promotions/due`, bot((botId) => promotionsService.due(botId)));
botRuntimeRoutes.put(`${base}/promotions/:promotionId/review`, bot((_botId, { params, body }) => promotionsService.sentToReview(params.promotionId, body)));
botRuntimeRoutes.post(`${base}/promotions/:promotionId/finish`, bot(async (botId, { params, body: { checkedBy, ...input } }) => {
  if (checkedBy) await reviewer(botId, checkedBy);
  return promotionsService.finish(params.promotionId, input);
}));
botRuntimeRoutes.post(`${base}/promotions/:promotionId/approve`, bot(async (botId, { params, body }) => promotionsService.approve(
  params.promotionId, await reviewer(botId, body.reviewerId))));
botRuntimeRoutes.post(`${base}/promotions/:promotionId/reject`, bot(async (botId, { params, body }) => promotionsService.reject(
  params.promotionId, await reviewer(botId, body.reviewerId), body.reason)));

// Votação de banimento do Clubinho
botRuntimeRoutes.post(`${base}/club-conflicts`, bot(async (botId, { body }) => moderationService.clubConflict(
  botId, await telegramUser(body.author), await telegramUser(body.target), await runtime.communityId(body.chatId))));
botRuntimeRoutes.post(`${base}/ban-votes`, bot(async (botId, { body }) => banVotesService.create(botId, await runtime.communityId(body.chatId), {
  authorId: await telegramUser(body.author), targetId: await telegramUser(body.target), messageId: body.messageId, text: body.text, kind: body.kind }), 201));
botRuntimeRoutes.post(`${base}/ban-votes/due`, bot((botId) => banVotesService.due(botId)));
botRuntimeRoutes.patch(`${base}/ban-votes/:voteId`, bot((botId, { params, body }) => banVotesService.update(botId, params.voteId, body)));
botRuntimeRoutes.post(`${base}/ban-votes/:voteId/ballots`, bot(async (botId, { params, body }) => banVotesService.ballot(
  botId, params.voteId, await telegramUser(body.user))));
botRuntimeRoutes.post(`${base}/ban-votes/:voteId/execute`, bot((botId, { params, body }) => banVotesService.execute(botId, params.voteId, body.presentIds)));
botRuntimeRoutes.post(`${base}/ban-votes/:voteId/close`, bot(async (botId, { params, body: { moderatorId, requesterId, ...input } }) => requesterId
  ? banVotesService.withdraw(botId, params.voteId, await runtime.userId(requesterId))
  : banVotesService.close(botId, params.voteId, input,
  input.status === 'vetoed' ? await runtime.requireModerator(botId, moderatorId, await banVotesService.communityOf(botId, params.voteId)) : null)));
botRuntimeRoutes.post(`${base}/ban-votes/:voteId/restored`, bot((botId, { params }) => banVotesService.restored(botId, params.voteId)));

botRuntimeRoutes.get(`${base}/cash`, bot(async (botId, { query }) => {
  // Sem papel na equipe, a resposta não contém a parte da comunidade nem o total: o gateway não tem o que vazar.
  const isStaff = query.requestedBy ? await botsService.role(pool, botId, await runtime.userId(Number(query.requestedBy)), null) !== null : false;
  return isStaff ? { audience: 'staff', ...await vipsService.cash(query.month as string | undefined) } : { audience: 'member', ...await vipsService.publicCash() };
}));
botRuntimeRoutes.get(`${base}/cash/config`, bot(() => vipsService.cashConfig()));
botRuntimeRoutes.patch(`${base}/cash/config`, bot((_botId, { body }) => vipsService.setCashValue(body.field, body.value)));

// Integração Mercado Pago (cadastro prévio e escolha de plano/atendimento via SorteioFnbrBot)
botRuntimeRoutes.get(`${base}/mercado-pago/profile/:telegramUserId`, bot(async (_botId, { params }) => {
  const userId = await runtime.userId(Number(params.telegramUserId));
  const [profile, remindersEnabled, accounts] = await Promise.all([mercadoPagoService.getProfile(userId), mercadoPagoService.remindersEnabled(userId), mercadoPagoService.linkedAccounts(userId)]);
  return { profile, remindersEnabled, accounts };
}));
botRuntimeRoutes.put(`${base}/mercado-pago/reminders`, bot(async (_botId, { body }) => mercadoPagoService.setReminders(await telegramUser(body.user), body.isEnabled)));
botRuntimeRoutes.put(`${base}/mercado-pago/profile`, bot(async (_botId, { body }) => {
  const userId = await telegramUser(body.user);
  return mercadoPagoService.upsertProfile(userId, { fullName: body.fullName, cpf: body.cpf, email: body.email ?? null });
}));
botRuntimeRoutes.delete(`${base}/mercado-pago/profile/:telegramUserId`, bot(async (_botId, { params }) => {
  const userId = await runtime.userId(Number(params.telegramUserId));
  return mercadoPagoService.deleteProfile(userId);
}));
botRuntimeRoutes.post(`${base}/mercado-pago/claim`, bot(async (_botId, { body }) =>
  mercadoPagoService.claimByPixId(await telegramUser(body.user), body.pixId)));
botRuntimeRoutes.post(`${base}/mercado-pago/payments/:paymentId/choose`, bot(async (_botId, { params, body }) => {
  const userId = await runtime.userId(Number(body.telegramUserId));
  return mercadoPagoService.choosePlan(params.paymentId, userId, Number(body.planId), Number(body.months));
}));
botRuntimeRoutes.post(`${base}/mercado-pago/payments/:paymentId/upgrade`, bot(async (_botId, { params, body }) =>
  mercadoPagoService.choosePlan(params.paymentId, await runtime.userId(Number(body.telegramUserId)), Number(body.planId), null, body.months)));
botRuntimeRoutes.post(`${base}/mercado-pago/payments/:paymentId/support`, bot(async (_botId, { params, body }) => {
  const userId = await runtime.userId(Number(body.telegramUserId));
  return mercadoPagoService.requestAdminSupport(params.paymentId, userId);
}));

botRuntimeRoutes.post(`${base}/assets`, imageUpload, route((request) => storeImage(request.file!.buffer, request.file!.originalname, null), 201));

export { botRuntimeRoutes };
