import { Injectable } from '@nestjs/common';
import {
  FortmeApiResponse, FortmeDeliveryResult, FortmeExpiredDuels, FortmeExpiredDuelsRequest, FortmeTelegramContext, FortmeTemporaryMessage, FortmeTemporaryMessageResult,
} from '../../generated/fortme/models';
import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../../shared/http';
import { ensureTelegramUser } from '../../shared/telegram/telegram-identity';
import { BotContext, botContextService, CommandAccess } from '../bot-runtime/bot-context.service';
import { botsService } from '../bots/bots.service';
import { ElementalAdmin } from './elementals/elemental.admin';
import { UserConfig } from './elementals/elemental.catalog';
import { ElementalCovers } from './elementals/elemental.covers';
import { ElementalService } from './elementals/elemental.service';
import { ElementalSocial } from './elementals/elemental.social';
import { FortmeAdmin } from './fortme.admin';
import { FortmeError } from './fortme.errors';
import { FortmeJobs } from './fortme.jobs';
import { FortmeRankings } from './fortme.rankings';
import { answer, close, html, Notice, pick, Reply, Session, text } from './fortme.session';
import { SkinFeature, SkinService } from './skins/skin.service';
import { DuelMove, X1Service } from './x1/x1.service';

type CommandHandler = (session: Session) => Reply | Promise<Reply>;

interface CallbackRoute {
  pattern: RegExp;
  /** `owner`: o último grupo da expressão é o id de quem abriu o menu. */
  guard?: 'admin' | 'owner';
  run: (session: Session, values: string[]) => Reply | Promise<Reply>;
}

const UUID = '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})';
const ID = '(\\d{1,9})';
const OWNER = '_(\\d{1,16})';

const DISABLED = [
  '🚫 Esse comando foi dar uma volta no Battle Bus. Tente outro! 🚌',
  '😴 O comando tá descansando no lobby. Volte mais tarde! 🕹️',
  '❌ Ops! Esse comando tá desativado. Luigi disse que é culpa do véio C3bola. 😂',
  '🤔 Parece que esse comando tá perdido na tempestade. Bora tentar outro? 🌩️',
  '🛠️ Estamos ajustando esse comando. Luigi tá testando e o C3bola tá programando! 🛠️',
  '🎮 Esse comando foi buscar V-Bucks. Enquanto isso, bora um GG? 🏆',
  '🔥 O comando tá pegando fogo no modo criativo. Volte mais tarde! 🔥',
  '😂 Esse comando tá rindo das skins do Luigi. Tente outro! 🎭',
  '🌟 O comando tá treinando pra ser Try Hard. Enquanto isso, bora uma partida? 🌟',
  '🕹️ O comando foi jogar com o C3bola. Ele disse que volta logo... ou não. 😂',
];

/** Porta de entrada do FortMe: valida o contexto, confere o acesso e encaminha para o domínio certo. */
@Injectable()
export class FortmeService {
  private readonly commands: Record<string, CommandHandler>;
  /** Mudam o bot inteiro, então exigem administrador global mesmo que o painel afrouxe o acesso. */
  private readonly adminCommands: Record<string, CommandHandler>;
  private readonly callbacks: CallbackRoute[];

  constructor(
    private readonly elementals: ElementalService,
    private readonly social: ElementalSocial,
    private readonly covers: ElementalCovers,
    private readonly elementalAdmin: ElementalAdmin,
    private readonly skins: SkinService,
    private readonly x1: X1Service,
    private readonly rankings: FortmeRankings,
    private readonly admin: FortmeAdmin,
    private readonly jobs: FortmeJobs,
  ) {
    this.commands = {
      help: (session) => admin.help(session),
      ranking: (session) => rankings.show(session),
      elementais: (session) => elementals.modes(session),
      sprite: (session) => elementals.sprite(session),
      colecao: (session) => elementals.collection(session, false),
      faltam: (session) => elementals.collection(session, true),
      estatisticas: (session) => elementals.statistics(session, false),
      perfil: (session) => elementals.profile(session),
      configsprites: (session) => elementals.settings(session),
      comparar: async (session) => elementals.compare(session, await this.replied(session)),
      guardioes: (session) => social.guardians(session),
      diario: (session) => social.diary(session),
      agradecer: async (session) => social.startThanks(session, (await this.replied(session))?.userId ?? null),
      ajuda: (session) => social.help(session),
      jardim: (session) => covers.garden(session),
      addcapa: (session) => covers.choose(session),
      fortme: (session) => skins.skin(session, 'fortme'),
      fortgirl: (session) => skins.skin(session, 'fortgirl'),
      jonesyme: (session) => skins.skin(session, 'jonesyme'),
      tryhardme: (session) => skins.tryhard(session),
      x1: (session) => x1.challenge(session),
      x1stats: (session) => x1.stats(session),
    };
    this.adminCommands = {
      addcapaglobal: (session) => covers.addGlobal(session),
      addtemporada: (session) => elementalAdmin.addSeason(session),
      settemporada: (session) => elementalAdmin.setSeason(session),
      addelemental: (session) => elementalAdmin.addElemental(session),
      configelemental: () => elementalAdmin.seasonMenu(),
      buildcards: (session) => elementalAdmin.buildCards(session),
      configmosaico: (session) => elementalAdmin.mosaicSettings(session),
      registertryhardimage: (session) => skins.registerTryhardImage(session),
      sendrank: (session) => rankings.send(session),
      broadcast: (session) => admin.broadcast(session),
      config: (session) => admin.config(session),
      addadmin: (session) => admin.addAdmin(session),
      rmadmin: (session) => admin.removeAdmin(session),
    };
    const on = (pattern: string, run: CallbackRoute['run'], guard?: CallbackRoute['guard']): CallbackRoute =>
      ({ pattern: new RegExp(`^${pattern}$`), run, guard });
    this.callbacks = [
      on('noop', () => ({ status: 'ok', response: { type: 'none' } })),
      on('el_close', () => close()),
      // Coleção
      on('el_mode_select', (session) => elementals.modes(session)),
      on('el_mode_(list|gal)', (session, [mode]) => elementals.categories(session, mode === 'gal')),
      on('el_mode_spr', (session) => elementals.sprites(session)),
      on(`el_cat_${ID}`, (session, [category]) => elementals.category(session, Number(category))),
      on(`el_(chk|dom)_${ID}_${ID}`, (session, [kind, variant, category]) =>
        elementals.toggleInCategory(session, Number(variant), Number(category), kind === 'dom')),
      on(`el_gal_${ID}_${ID}`, (session, [category, index]) => elementals.gallery(session, Number(category), Number(index))),
      on(`el_gal(tog|dom)_${ID}_${ID}_${ID}`, (session, [kind, category, index, variant]) =>
        elementals.toggleInGallery(session, Number(category), Number(index), Number(variant), kind === 'dom')),
      on(`el_var_${ID}`, (session, [variant]) => elementals.card(session, Number(variant))),
      on(`el_toggle_${ID}`, (session, [variant]) => elementals.toggleInCard(session, Number(variant))),
      on(`el_sp_${ID}`, (session, [sprite]) => elementals.spriteVariants(session, Number(sprite))),
      on(`el_s(tog|dom)_${ID}_${ID}`, (session, [kind, variant, sprite]) =>
        elementals.toggleInSprite(session, Number(variant), Number(sprite), kind === 'dom')),
      on(`el_supd_${ID}`, (session, [sprite]) => elementals.spriteMosaic(session, Number(sprite))),
      on(`el_spvar_${ID}`, (session, [variant]) => elementals.spriteCard(session, Number(variant))),
      on('el_updatemosaic', (session) => elementals.collection(session, false)),
      on('el_ignoraremosaic', () => elementals.ignoreMosaic()),
      on('el_stats', (session) => elementals.statistics(session, true)),
      on('el_perfil', (session) => elementals.profile(session)),
      on('el_config', (session) => elementals.settings(session)),
      on('el_cfg_(help|dm|mentions|ranking)', (session, [setting]) => elementals.toggleSetting(session, setting as keyof UserConfig)),
      // Capas
      on(`el_cnav_${ID}`, (session, [index]) => covers.gallery(session, Number(index))),
      on(`el_cset_${UUID}`, (session, [cover]) => covers.select(session, cover)),
      on(`el_cdef_${UUID}`, (session, [cover]) => covers.setDefault(session, cover), 'admin'),
      // Ajuda e agradecimentos
      on(`el_hlpspr_${ID}${OWNER}`, (session, [sprite]) => social.chooseVariant(session, Number(sprite)), 'owner'),
      on(`el_hlpvar_${ID}${OWNER}`, (session, [variant]) => social.confirmVariant(session, Number(variant)), 'owner'),
      on(`el_hlp_yes_${ID}${OWNER}`, (session, [variant]) => social.showHelpers(session, Number(variant)), 'owner'),
      on(`el_hlp_cancel${OWNER}`, () => close('Busca cancelada.'), 'owner'),
      on(`el_agr_cat_${ID}${OWNER}`, (session, [category]) => social.thanksVariants(session, Number(category)), 'owner'),
      on(`el_agr_tog_${ID}_${ID}${OWNER}`, (session, [variant, category]) => social.toggleThanks(session, Number(variant), Number(category)), 'owner'),
      on(`el_agr_back${OWNER}`, (session) => social.thanksCategories(session), 'owner'),
      on(`el_agr_cancel${OWNER}`, (session) => social.cancelThanks(session), 'owner'),
      on(`el_agr_end${OWNER}`, (session) => social.finishThanks(session), 'owner'),
      // Skins e duelos
      on(`(fortme|fortgirl|jonesyme)_(heart|hat)_${UUID}`, (session, [feature, vote, usage]) =>
        skins.vote(session, feature as SkinFeature, vote as 'heart' | 'hat', usage)),
      on(`x1_(attack|defend|flee)_${UUID}`, (session, [move, duel]) => x1.play(session, move as DuelMove, duel)),
      // Administração
      on('cfg_seasons', () => elementalAdmin.seasonMenu(), 'admin'),
      on(`cfg_season:${ID}`, (_, [season]) => elementalAdmin.seasonSprites(Number(season)), 'admin'),
      on(`cfg_sprite:${ID}:${ID}`, (_, [season, sprite]) => elementalAdmin.vault(Number(season), Number(sprite)), 'admin'),
      on(`cfg_vault:${ID}:${ID}:${ID}:([01])`, (_, [season, sprite, variant, available]) =>
        elementalAdmin.setVault(Number(season), Number(sprite), Number(variant), available === '1'), 'admin'),
      on(`adm_el_logtog_${ID}`, (_, [variant]) => elementalAdmin.toggleVisibility(Number(variant)), 'admin'),
      on('ui_(inc|dec|info)_([a-zA-Z]+)', (session, [action, key]) =>
        elementalAdmin.adjustMosaic(session, key, action === 'info' ? 0 : action === 'inc' ? 1 : -1), 'admin'),
      on(`cmdt_${ID}`, (session, [command]) => admin.toggleCommand(session, Number(command)), 'admin'),
      on(`cmd_info_${ID}`, (session, [command]) => admin.commandInfo(session, Number(command)), 'admin'),
    ];
  }

  async command(command: string, context: FortmeTelegramContext): Promise<FortmeApiResponse> {
    validateContext(context);
    const access = await this.resolve(context, command);
    const entry = access.command!;
    const name = entry.trigger.slice(1);
    const isAdminCommand = name in this.adminCommands;
    const handler = this.commands[name] ?? this.adminCommands[name];
    // Comandos criados no painel são respondidos pelo gateway.
    if (entry.reason === 'unknown' || !handler) throw new FortmeError(404, 'Command not found.');
    if (!available(access)) return silent(context);
    const session = await this.session(access, context);
    const reply = !entry.allowed ? refusal(entry)
      : isAdminCommand && !session.isAdmin ? refusal({ ...entry, reason: 'admin_only' })
        : await this.run(() => handler(session), (message) => text(html(message)));
    // Nos grupos, a resposta fica presa ao comando, a não ser que o domínio aponte outra mensagem.
    const response = reply.response && session.communityId && context.telegramMessageId
      ? { replyToMessageId: context.telegramMessageId, ...reply.response } : reply.response;
    return { ...reply, response, correlationId: context.correlationId };
  }

  async callback(context: FortmeTelegramContext): Promise<FortmeApiResponse> {
    validateContext(context);
    const data = context.callbackData;
    if (!data || Buffer.byteLength(data, 'utf8') > 64) throw new FortmeError(400, 'Invalid callback data.');
    const route = this.callbacks.find(({ pattern }) => pattern.test(data));
    if (!route) throw new FortmeError(400, 'Callback operation is not supported.');
    const access = await this.resolve(context);
    if (!available(access)) return silent(context);
    const session = await this.session(access, context);
    const values = route.pattern.exec(data)!.slice(1);
    const reply = await this.run(() => {
      if (route.guard === 'admin' && !session.isAdmin) throw new Notice('🔒 Apenas administradores do bot podem usar este botão.');
      const owner = route.guard === 'owner' ? Number(values[values.length - 1]) : data.startsWith('el_') ? context.repliedUserId : undefined;
      if (owner && owner !== context.telegramUserId) throw new Notice('⚠️ Este menu é de outra pessoa. Envie o comando para abrir o seu!');
      return route.run(session, values);
    }, (message) => answer(message, true));
    return { ...reply, correlationId: context.correlationId };
  }

  async expiredDuels(input: FortmeExpiredDuelsRequest): Promise<FortmeExpiredDuels> {
    if (!isObject(input) || !isBotId(input.botId)) throw new FortmeError(400, 'Invalid bot.');
    return { duels: await this.x1.expire(input.botId) };
  }

  async temporaryMessage(jobId: string, input: FortmeTemporaryMessage): Promise<FortmeTemporaryMessageResult> {
    if (!sameJob(jobId, input) || !isChatId(input.chatId) || !isPositive(input.userId) || !isPositive(input.temporaryMessageId)
      || (input.commandMessageId !== undefined && !isPositive(input.commandMessageId))) {
      throw new FortmeError(400, 'Invalid job correlation.');
    }
    return this.jobs.recordTemporaryMessage(input);
  }

  async deliveryResult(jobId: string, input: FortmeDeliveryResult): Promise<void> {
    if (!sameJob(jobId, input) || !['delivered', 'failed'].includes(input.status)
      || (input.telegramFileId !== undefined && (typeof input.telegramFileId !== 'string' || !input.telegramFileId || input.telegramFileId.length > 1024))
      || (input.telegramMessageId !== undefined && !isPositive(input.telegramMessageId))) {
      throw new FortmeError(400, 'Invalid delivery result.');
    }
    await this.jobs.recordDeliveryResult(input);
  }

  private resolve(context: FortmeTelegramContext, command?: string): Promise<BotContext> {
    const chat = context.chatType === 'private' ? null : {
      id: context.telegramChatId, type: context.chatType, title: context.chatTitle, username: context.chatUsername, isForum: context.chatIsForum };
    return botContextService.resolve(
      context.botId, { id: context.telegramUserId, firstName: context.displayName, username: context.username }, chat, command, false);
  }

  private async session(access: BotContext, context: FortmeTelegramContext): Promise<Session> {
    // Administrar um grupo não basta: no FortMe, a administração vale para o bot inteiro.
    const isAdmin = access.role !== null && await botsService.role(pool, context.botId, access.userId, null) !== null;
    return {
      context, userId: access.userId, communityId: access.communityId, isAdmin, isVip: isAdmin || access.isSubscriber,
      name: html(context.displayName || context.username || 'Colecionador'), argument: context.arguments?.trim() ?? '',
    };
  }

  private async replied({ context }: Session): Promise<{ userId: string; name: string } | null> {
    if (!context.repliedUserId || context.repliedUserIsBot) return null;
    const { userId } = await ensureTelegramUser(pool, {
      id: context.repliedUserId, firstName: context.repliedDisplayName, username: context.repliedUsername });
    return { userId, name: context.repliedDisplayName || context.repliedUsername || 'Colecionador' };
  }

  /** Recados e recusas do domínio viram resposta no Telegram; falhas de verdade seguem para o adaptador. */
  private async run(operation: () => Reply | Promise<Reply>, explain: (message: string) => Reply): Promise<Reply> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof Notice) return explain(error.message);
      if (error instanceof HttpError && error.statusCode < 500) return explain(`❌ ${error.message}`);
      throw error;
    }
  }
}

function available(access: BotContext): boolean {
  return access.userStatus === 'active' && access.isEnabled;
}

function silent(context: FortmeTelegramContext): FortmeApiResponse {
  return { status: 'ok', correlationId: context.correlationId, response: { type: 'none' } };
}

function refusal({ reason }: CommandAccess): Reply {
  if (reason === 'admin_only') return text('❌ Este comando é apenas para administradores!');
  if (reason === 'club_only') return text('💎 Este comando é exclusivo para membros do <b>Clubinho Fortnite Brasil</b>.');
  if (reason === 'group_not_authorized') return text('🚫 Este comando não está liberado neste grupo.');
  return text(pick(DISABLED));
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isChatId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value !== 0;
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && new RegExp(`^${UUID}$`, 'i').test(value);
}

function isBotId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 50;
}

function sameJob(jobId: string, input: { jobId: string; botId: string }): boolean {
  return isUuid(jobId) && isObject(input) && isUuid(input.jobId) && jobId.toLowerCase() === input.jobId.toLowerCase() && isBotId(input.botId);
}

const TEXT_FIELDS = [
  'username', 'displayName', 'chatTitle', 'chatUsername', 'repliedUsername', 'repliedDisplayName', 'repliedText', 'telegramPhotoFileId', 'repliedAssetUrl',
  'arguments', 'callbackData',
];

function validateContext(value: unknown): asserts value is FortmeTelegramContext {
  const missing = (item: unknown) => item === undefined || item === null;
  if (!isObject(value) || !isBotId(value.botId) || !isPositive(value.telegramUserId) || !isChatId(value.telegramChatId) || !isUuid(value.correlationId)
    || !['private', 'group', 'supergroup', 'channel'].includes(String(value.chatType))
    || ['telegramMessageId', 'repliedMessageId', 'repliedUserId'].some((key) => value[key] !== undefined && !isPositive(value[key]))
    || ['repliedUserIsBot', 'chatIsForum'].some((key) => value[key] !== undefined && typeof value[key] !== 'boolean')
    || TEXT_FIELDS.some((key) => !missing(value[key]) && typeof value[key] !== 'string')
    || (!missing(value.telegramMediaType) && !['photo', 'video', 'animation'].includes(String(value.telegramMediaType)))
    || (!missing(value.repliedAssetUrl) && !String(value.repliedAssetUrl).startsWith('/uploads/assets/'))) {
    throw new FortmeError(400, 'Invalid Telegram context.');
  }
}
