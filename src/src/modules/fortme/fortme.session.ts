import { randomInt } from 'crypto';
import { FortmeApiResponse, FortmeButton, FortmeDirectMessage, FortmeReplyMarkup, FortmeTelegramContext, FortmeTelegramResponse } from '../../generated/fortme/models';
import { pool } from '../../infra/database/postgres.config';
import { blockingIssues, configuredButtons, extractButtons, fill, InlineButton, ResponseButton, ResponseConfig, ResponseVariant, Values, withSupport } from '../resources/command-response';

export interface BotSupport { text: string; commands: string[] }

/** Quem está usando o bot, em qual chat e com quais permissões. */
export interface Session {
  context: FortmeTelegramContext;
  userId: string;
  communityId: string | null;
  isAdmin: boolean;
  /** Assinantes do Clubinho e administradores. */
  isVip: boolean;
  /** Num grupo, só quem pediu vê a resposta: é a opção "Resposta efêmera" do comando no painel. */
  isPersonal?: boolean;
  /** Nome já escapado para HTML. */
  name: string;
  argument: string;
  /** Configuração de resposta do comando definida no painel do bot. */
  responseConfig?: ResponseConfig;
  /** Textos do painel por comando, nos bots cujas respostas estão registradas. Nos botões entram todos os do bot. */
  texts?: Record<string, ResponseConfig>;
  /** O texto desta resposta já é o do painel (`say`); restam os botões escritos dentro dele. */
  said?: { buttons: InlineButton[][] };
  /** Mensagem do código de apoiador deste bot e os comandos em que ela entra sozinha. Sem valor, está desligada. */
  support?: BotSupport | null;
  /** Na prévia o texto com problema é mostrado como ficou, em vez de dar lugar ao nativo. */
  isPreview?: boolean;
}

export type Reply = Omit<FortmeApiResponse, 'correlationId'>;
type ResponseFields = Partial<FortmeTelegramResponse>;
export type Keyboard = FortmeButton[][];

/** Recado para a pessoa, e não uma falha: vira texto em comandos e alerta em botões. */
export class Notice extends Error {}

export function html(value: unknown): string {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function mention(telegramId: number | string | null | undefined, name: string): string {
  return telegramId ? `<a href="tg://user?id=${telegramId}">${html(name)}</a>` : html(name);
}

export function self(session: Session): string {
  return mention(session.context.telegramUserId, session.context.displayName || session.context.username || 'Colecionador');
}

export function pick<T>(items: T[]): T {
  return items[randomInt(items.length)];
}

/** Posição num ranking. */
export function medal(index: number): string {
  return ['🥇', '🥈', '🥉'][index] ?? '🏅';
}

/** `style` é a cor do Telegram: `success` (verde) para aceitar, `danger` (vermelho) para recusar. */
export function button(text: string, callbackData: string, style?: FortmeButton['style']): FortmeButton {
  return { text, callback_data: callbackData, ...(style ? { style } : {}) };
}

export function columns(buttons: FortmeButton[], size = 2): Keyboard {
  const rows: Keyboard = [];
  for (let index = 0; index < buttons.length; index += size) rows.push(buttons.slice(index, index + size));
  return rows;
}

export function markup(keyboard: Keyboard): FortmeReplyMarkup {
  return { inline_keyboard: keyboard };
}

export function text(content: string, keyboard?: Keyboard, fields: ResponseFields = {}): Reply {
  return { status: 'ok', response: { type: 'text', parseMode: 'HTML', text: content, ...(keyboard ? { replyMarkup: markup(keyboard) } : {}), ...fields } };
}

/** Num comando público, a parte que só interessa a quem o enviou. */
export const personalText = (content: string): Reply => text(content, undefined, { ephemeral: true });

/** Menus e cards seguem a opção do comando no painel. */
export const visibility = ({ isPersonal }: Session): ResponseFields => isPersonal ? { ephemeral: true } : {};

/** Só responde ao toque no botão, sem mexer na mensagem. */
export function answer(content: string, showAlert = false, fields: ResponseFields = {}): Reply {
  return { status: 'ok', response: { type: 'none', callbackAnswer: { text: content.slice(0, 200), showAlert }, ...fields } };
}

export function withAnswer(reply: Reply, content: string): Reply {
  return { ...reply, response: { ...reply.response!, callbackAnswer: { text: content.slice(0, 200) } } };
}

export function close(content?: string): Reply {
  return { status: 'ok', response: { type: 'none', action: 'delete', ...(content ? { callbackAnswer: { text: content } } : {}) } };
}

/** O file_id reaproveita o que já está no Telegram. Caminhos relativos são resolvidos pelo gateway. */
export function mediaSource(fileId: string | null | undefined, url: string | null | undefined): { fileId: string } | { fileUrl: string } | null {
  if (fileId?.trim()) return { fileId: fileId.trim() };
  if (url && (url.startsWith('/uploads/') || /^https?:\/\//i.test(url))) return { fileUrl: url };
  return null;
}

/** Mensagem para o tópico do assunto (`log:<kind>`) ou, sem ele, para o canal de log do bot. */
export async function logMessage(botId: string, kind: 'elementais' | 'skins' | 'rankings' | 'configuracao', content: string, fields: Partial<FortmeDirectMessage> = {}): Promise<FortmeDirectMessage[]> {
  const result = await pool.query(
    `SELECT chat_id::float8 AS "chatId", thread_id::float8 AS "threadId" FROM bot_engine.tb_bot_channel WHERE fk_id_bot = $1 AND purpose IN ('log', $2)
     ORDER BY purpose = 'log' LIMIT 1`, [botId, `log:${kind}`]);
  const channel = result.rows[0];
  if (!channel) return [];
  return [{ chatId: channel.chatId, ...(channel.threadId ? { threadId: channel.threadId } : {}), type: 'text', text: content, parseMode: 'HTML', ...fields }];
}

/** Variáveis que valem em qualquer comando. */
const commonValues = (session: Session): Values => ({
  user: self(session),
  name: session.name,
  username: session.context.username ? `@${html(session.context.username)}` : session.name,
  userid: session.context.telegramUserId,
  group: html(session.context.chatTitle || 'conversa privada'),
  support: session.support?.text ?? '',
});

const fixedImage = (cfg?: ResponseConfig) => cfg?.imageEnabled !== false && cfg?.imageMode === 'fixed' && Boolean(cfg.mediaUrl);

export type Responses = Record<string, ResponseVariant[]>;

/** Situação de um comando: `card` é a principal, `card/star` é a de código `star`. */
export function responseOf(responses: Responses, key: string): { command: string; variant: ResponseVariant } {
  const [command, code = 'main'] = key.split('/');
  const variant = responses[command]?.find((item) => item.code === code);
  if (!variant) throw new Error(`Response ${key} is not registered.`);
  return { command, variant };
}

/** O texto do painel para uma situação ou, sem ele, o nativo. Os valores chegam escapados para HTML. */
export function compileResponse(session: Session, command: string, variant: ResponseVariant, values: Values) {
  const cfg = session.texts?.[command];
  const all = { ...commonValues(session), ...values };
  const hasMedia = Boolean(variant.hasImage) || fixedImage(cfg);
  const supported = (content: string) =>
    variant.code === 'main' && session.support?.commands.includes(`/${command}`) ? withSupport(content, session.support.text, hasMedia) : content;
  const standard = fill(variant.defaultText, all);
  const template = (variant.code === 'main' ? cfg?.text : cfg?.variants?.[variant.code])?.trim();
  if (!template) return { text: supported(standard), buttons: [], isCustom: false };
  const { text: content, buttons } = extractButtons(template);
  const custom = fill(content, { ...all, default: standard, texto: standard });
  // Um texto que o Telegram recusaria dá lugar ao nativo; na prévia ele aparece como ficou.
  if (!session.isPreview && blockingIssues(custom, hasMedia).length) return { text: supported(standard), buttons, isCustom: false };
  return { text: supported(custom), buttons, isCustom: true };
}

/** `say` escreve a resposta que será enviada; `note`, uma mensagem que sai à parte. */
export const responseWriter = (responses: Responses) => ({
  say(session: Session, key: string, values: Values = {}): string {
    const { command, variant } = responseOf(responses, key);
    const { text: content, buttons } = compileResponse(session, command, variant, values);
    session.said = { buttons };
    return content;
  },
  note(session: Session, key: string, values: Values = {}): string {
    const { command, variant } = responseOf(responses, key);
    return compileResponse(session, command, variant, values).text;
  },
});

/** Aplica o texto do painel. Se o resultado seria recusado pelo Telegram, vale o texto nativo. */
export function resolveCommandText(defaultText: string, session: Session, hasMedia = false): string {
  const cfg = session.responseConfig;
  if (!cfg) return defaultText;
  if (cfg.textEnabled === false) return '';
  // Com as respostas registradas, `say` já usou o texto do painel, e recados e recusas saem como são.
  if (session.said || session.texts) return defaultText;
  const template = typeof cfg.text === 'string' ? cfg.text.trim() : '';
  if (!template) return defaultText;
  const resolved = fill(extractButtons(template).text, { ...commonValues(session), default: defaultText, texto: defaultText });
  return !session.isPreview && blockingIssues(resolved, hasMedia).length ? defaultText : resolved;
}

/** Botões configurados no painel (callback ou link externo, com cor opcional). */
export const configuredButtonsKeyboard = (buttons?: ResponseButton[]): Keyboard => configuredButtons(buttons) as Keyboard;

/** Sem estes botões a interação não pode ser concluída: votos, duelos, a publicação de combos, o FNBR Awards, os jogos e os menus do FortCards e das lojas ficam mesmo com o teclado trocado. */
const ESSENTIAL = /^(x1_(attack|defend|flee)_|cb_|aw_|gm_|fc_|rl_|lf_|\w+_(heart|hat)_)/;

/** Combina os botões do bot com os escritos no painel, no texto ou na lista de botões. */
export function resolveCommandKeyboard(defaultKeyboard: Keyboard | undefined, session: Session): Keyboard | undefined {
  const cfg = session.responseConfig;
  if (!cfg) return defaultKeyboard;
  const essential = (defaultKeyboard ?? []).filter((row) => row.some((item) => item.callback_game || ESSENTIAL.test(item.callback_data ?? '')));
  if (cfg.buttonsEnabled === false) return essential.length ? essential : undefined;
  const inline = (cfg.textEnabled === false ? [] : session.said?.buttons ?? (session.texts ? [] : extractButtons(cfg.text ?? '').buttons)) as Keyboard;
  const extra = [...inline, ...configuredButtonsKeyboard(cfg.buttons)];
  if (!extra.length) return defaultKeyboard;
  return [...(cfg.buttonsMode === 'replace' ? essential : defaultKeyboard ?? []), ...extra];
}

/** Aplica texto, imagem fixa e botões configurados no painel para respostas síncronas de comandos. */
export function applyCommandResponseConfig(reply: Reply, session: Session): Reply {
  const cfg = session.responseConfig;
  if (!cfg || reply.status !== 'ok' || !reply.response || reply.response.type === 'none' || reply.response.type === 'temporary_message') {
    return reply;
  }
  const response = { ...reply.response };
  const currentKeyboard = response.replyMarkup?.inline_keyboard;
  const nextKeyboard = resolveCommandKeyboard(currentKeyboard, session);
  if (nextKeyboard?.length) response.replyMarkup = markup(nextKeyboard);
  else delete response.replyMarkup;
  // O texto e a imagem da mensagem de um jogo são os do BotFather.
  if (response.type === 'game') return { ...reply, response };

  if (response.type === 'text') {
    const withImage = cfg.imageEnabled === true && cfg.imageMode === 'fixed' && cfg.mediaUrl;
    const nextText = resolveCommandText(response.text ?? '', session, Boolean(withImage));
    if (withImage) {
      const media = mediaSource(null, withImage);
      if (media) {
        return {
          ...reply,
          response: {
            ...response,
            type: 'photo',
            ...media,
            caption: nextText || undefined,
            text: undefined,
          },
        };
      }
    }
    if (nextText) response.text = nextText;
    return { ...reply, response };
  }

  // Respostas com mídia (photo, video, animation, document)
  const nextCaption = resolveCommandText(response.caption ?? response.text ?? '', session, cfg.imageEnabled !== false);
  if (cfg.imageEnabled === false) {
    return {
      ...reply,
      response: {
        ...response,
        type: 'text',
        text: nextCaption || response.caption || ' ',
        caption: undefined,
        fileId: undefined,
        fileUrl: undefined,
        fileName: undefined,
      },
    };
  }
  if (cfg.imageMode === 'fixed' && cfg.mediaUrl) {
    const media = mediaSource(null, cfg.mediaUrl);
    if (media) {
      response.type = 'photo';
      delete response.fileId;
      delete response.fileUrl;
      Object.assign(response, media);
    }
  }
  response.caption = nextCaption || undefined;
  return { ...reply, response };
}
