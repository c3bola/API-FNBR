import { FortmeApiResponse, FortmeTelegramContext } from '../../generated/fortme/models';
import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../../shared/http';
import { ensureTelegramUser } from '../../shared/telegram/telegram-identity';
import { BotContext, botContextService, CommandAccess } from '../bot-runtime/bot-context.service';
import { botsService } from '../bots/bots.service';
import { ResponseConfig } from '../resources/command-response';
import { supportersService } from '../supporters/supporters.service';
import { FortmeError } from './fortme.errors';
import { answer, applyCommandResponseConfig, html, Notice, pick, Reply, Responses, Session, text } from './fortme.session';

export type CommandHandler = (session: Session) => Reply | Promise<Reply>;

export interface CallbackRoute {
  pattern: RegExp;
  /** `owner`: o último grupo da expressão é o id de quem abriu o menu. */
  guard?: 'admin' | 'owner';
  run: (session: Session, values: string[]) => Reply | Promise<Reply>;
}

/** O que muda de um bot para outro. */
export interface BotRoutes {
  commands: Record<string, CommandHandler>;
  callbacks: CallbackRoute[];
  /** Comandos que abrem a tela do botão. Vazio para os que só fecham ou não fazem nada. */
  commandsOf(data: string): string[];
  /** Botões de um menu que pertence a quem enviou o comando respondido por ele. */
  isMenuOfReply?(data: string): boolean;
  /** Textos nativos, que o painel mostra e deixa trocar. */
  responses: Responses;
}

export const UUID = '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})';
export const ID = '(\\d{1,9})';
export const OWNER = '_(\\d{1,16})';

export const callbackRoute = (pattern: string, run: CallbackRoute['run'], guard?: CallbackRoute['guard']): CallbackRoute =>
  ({ pattern: new RegExp(`^${pattern}$`), run, guard });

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

/** Entrada dos bots que só mostram o que a API responde: valida o contexto, confere o acesso e encaminha para o domínio certo. */
export class CommandDispatcher {
  constructor(private readonly routes: BotRoutes) {}

  async command(command: string, context: FortmeTelegramContext): Promise<FortmeApiResponse> {
    validateContext(context);
    const access = await this.resolve(context, command);
    const entry = access.command!;
    const name = entry.trigger.slice(1);
    const handler = this.routes.commands[name];
    // Comandos criados no painel são respondidos pelo gateway.
    if (entry.reason === 'unknown' || !handler) throw new FortmeError(404, 'Command not found.');
    if (!available(access) || entry.reason === 'not_addressed') return silent(context);
    const isGroup = context.chatType !== 'private';
    // Recusas, recados e o que sair com `ephemeral` são pessoais mesmo nos comandos que o painel deixou públicos.
    const isPersonal = isGroup && entry.isEphemeral;
    const session: Session = { ...await this.session(access, context), isPersonal };
    const personal = (reply: Reply): Reply => isGroup && reply.response ? { ...reply, response: { ...reply.response, ephemeral: true } } : reply;
    if (this.routes.responses[name]) session.texts = { [name]: session.responseConfig! };
    const reply = !entry.allowed ? personal(refusal(entry))
      : await this.run(async () => applyCommandResponseConfig(await handler(session), session), (message) => personal(text(html(message))));
    // A resposta fica sempre presa ao comando, em grupos e no privado.
    const response = reply.response && context.telegramMessageId
      ? { replyToMessageId: context.telegramMessageId, ...reply.response, ...(isPersonal ? { ephemeral: true } : {}) } : reply.response;
    return { ...reply, response, correlationId: context.correlationId };
  }

  async callback(context: FortmeTelegramContext): Promise<FortmeApiResponse> {
    validateContext(context);
    const data = context.callbackData;
    if (!data || Buffer.byteLength(data, 'utf8') > 64) throw new FortmeError(400, 'Invalid callback data.');
    const route = this.routes.callbacks.find(({ pattern }) => pattern.test(data));
    if (!route) throw new FortmeError(400, 'Callback operation is not supported.');
    const access = await this.resolve(context);
    if (!available(access)) return silent(context);
    const session = await this.session(access, context);
    session.texts = await panelTexts(context.botId);
    // Uma imagem pedida por um botão segue a regra do comando que abriu a tela.
    const commands = this.routes.commandsOf(data);
    session.isPersonal = context.chatType !== 'private' && await areEphemeral(context.botId, commands);
    const values = route.pattern.exec(data)!.slice(1);
    const blocked = await this.blockedButton(context.botId, data, access);
    const reply = await this.run(async () => {
      if (blocked) throw new Notice(blocked);
      if (route.guard === 'admin' && !session.isAdmin) throw new Notice('🔒 Apenas administradores do bot podem usar este botão.');
      const owner = route.guard === 'owner' ? Number(values[values.length - 1]) : this.routes.isMenuOfReply?.(data) ? context.repliedUserId : undefined;
      if (owner && owner !== context.telegramUserId) throw new Notice('⚠️ Este menu é de outra pessoa. Envie o comando para abrir o seu!');
      const result = await route.run(session, values);
      // Imagem e botões do painel valem para o comando; nas telas dos botões, só o que foi escrito no texto.
      return session.said?.buttons.length ? applyCommandResponseConfig(result, session) : result;
    }, (message) => answer(message, true));
    return { ...reply, correlationId: context.correlationId };
  }

  private resolve(context: FortmeTelegramContext, command?: string): Promise<BotContext> {
    const chat = context.chatType === 'private' ? null : {
      id: context.telegramChatId, type: context.chatType, title: context.chatTitle, username: context.chatUsername, isForum: context.chatIsForum };
    return botContextService.resolve(
      context.botId, { id: context.telegramUserId, firstName: context.displayName, username: context.username }, chat, command, 'native', context.isAddressed);
  }

  /** Motivo para um botão não agir: o comando que o criou foi desligado ou bloqueado depois que a mensagem saiu. */
  private async blockedButton(botId: string, data: string, access: BotContext): Promise<string | null> {
    const commands = this.routes.commandsOf(data);
    if (!commands.length) return null;
    let message: string | null = null;
    for (const command of commands) {
      const result = await botContextService.evaluate(botId, command, access, 'none');
      if (result.allowed || result.reason === 'unknown') return null;
      message ??= result.blockMessage;
    }
    return message ?? '🚫 Este comando não está disponível aqui no momento.';
  }

  private async session(access: BotContext, context: FortmeTelegramContext): Promise<Session> {
    // Administrar um grupo não basta: aqui, a administração vale para o bot inteiro.
    const isAdmin = access.role !== null && await botsService.role(pool, context.botId, access.userId, null) !== null;
    return {
      context, userId: access.userId, communityId: access.communityId, isAdmin, isVip: isAdmin || access.isSubscriber,
      name: html(context.displayName || context.username || 'Colecionador'), argument: context.arguments?.trim() ?? '',
      responseConfig: (access.command?.responseConfig ?? {}) as ResponseConfig,
      support: await supportersService.botSupport(context.botId, access.communityId),
    };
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

/** Textos personalizados do bot: um botão pode abrir a tela de outro comando. */
export async function panelTexts(botId: string): Promise<Record<string, ResponseConfig>> {
  const { rows } = await pool.query<{ command: string; text: string | null; variants: Record<string, string> | null }>(
    `SELECT SUBSTRING(c.command_trigger FROM 2) AS command, c.response_config->>'text' AS text, c.response_config->'variants' AS variants
     FROM bot_engine.tb_command c JOIN bot_engine.tb_module m ON m.id_module = c.fk_id_module
     WHERE m.fk_id_bot = $1 AND (c.response_config->>'text' <> '' OR c.response_config ? 'variants')`, [botId]);
  return Object.fromEntries(rows.map(({ command, text: main, variants }) => [command, { text: main, variants: variants ?? {} }]));
}

/** Verdadeiro quando o painel deixou todos estes comandos visíveis só para quem pediu. */
async function areEphemeral(botId: string, commands: string[]): Promise<boolean> {
  if (!commands.length) return false;
  const { rows } = await pool.query(
    `SELECT COALESCE(BOOL_AND(c.is_ephemeral), FALSE) AS personal FROM bot_engine.tb_command c JOIN bot_engine.tb_module m ON m.id_module = c.fk_id_module
     WHERE m.fk_id_bot = $1 AND c.command_trigger = ANY($2)`, [botId, commands.map((name) => `/${name}`)]);
  return rows[0].personal;
}

function available(access: BotContext): boolean {
  return access.userStatus === 'active' && access.isEnabled;
}

function silent(context: FortmeTelegramContext): FortmeApiResponse {
  return { status: 'ok', correlationId: context.correlationId, response: { type: 'none' } };
}

/** Pessoa da mensagem respondida, com conta criada no primeiro contato. */
export async function repliedUser({ context }: Session): Promise<{ userId: string; name: string } | null> {
  if (!context.repliedUserId || context.repliedUserIsBot) return null;
  const { userId } = await ensureTelegramUser(pool, {
    id: context.repliedUserId, firstName: context.repliedDisplayName, username: context.repliedUsername });
  return { userId, name: context.repliedDisplayName || context.repliedUsername || 'Colecionador' };
}

function refusal({ reason, blockMessage, blockSource }: CommandAccess): Reply {
  if (reason === 'group_not_authorized' && blockMessage) return text(html(blockMessage));
  if (reason === 'group_not_authorized' && blockSource !== 'list') return { status: 'ok', response: { type: 'none' } };
  if (reason === 'admin_only') return text('❌ Este comando é apenas para administradores!');
  if (reason === 'club_only') return text('💎 Este comando é exclusivo para membros do <b>Clubinho Fortnite Brasil</b>.');
  if (reason === 'private_only') return text('💬 Este comando só funciona no privado do bot.');
  if (reason === 'group_not_authorized') return text('🚫 Este comando não está liberado neste grupo.');
  return text(pick(DISABLED));
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isPositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function isChatId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value !== 0;
}

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && new RegExp(`^${UUID}$`, 'i').test(value);
}

export function isBotId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 50;
}

const TEXT_FIELDS = [
  'username', 'displayName', 'chatTitle', 'chatUsername', 'repliedUsername', 'repliedDisplayName', 'repliedText', 'telegramPhotoFileId', 'repliedAssetUrl',
  'arguments', 'callbackData',
];

export function validateContext(value: unknown): asserts value is FortmeTelegramContext {
  const missing = (item: unknown) => item === undefined || item === null;
  if (!isObject(value) || !isBotId(value.botId) || !isPositive(value.telegramUserId) || !isChatId(value.telegramChatId) || !isUuid(value.correlationId)
    || !['private', 'group', 'supergroup', 'channel'].includes(String(value.chatType))
    || ['telegramMessageId', 'repliedMessageId', 'repliedUserId'].some((key) => value[key] !== undefined && !isPositive(value[key]))
    || ['repliedUserIsBot', 'chatIsForum', 'isAddressed'].some((key) => value[key] !== undefined && typeof value[key] !== 'boolean')
    || TEXT_FIELDS.some((key) => !missing(value[key]) && typeof value[key] !== 'string')
    || (!missing(value.telegramMediaType) && !['photo', 'video', 'animation'].includes(String(value.telegramMediaType)))
    || (!missing(value.repliedAssetUrl) && !String(value.repliedAssetUrl).startsWith('/uploads/assets/'))) {
    throw new FortmeError(400, 'Invalid Telegram context.');
  }
}
