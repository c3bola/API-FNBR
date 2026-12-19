import { randomInt } from 'crypto';
import { FortmeApiResponse, FortmeButton, FortmeDirectMessage, FortmeReplyMarkup, FortmeTelegramContext, FortmeTelegramResponse } from '../../generated/fortme/models';
import { pool } from '../../infra/database/postgres.config';

export interface CommandResponseButtonConfig {
  text: string;
  type: 'callback' | 'url';
  value: string;
  color?: 'default' | 'primary' | 'success' | 'danger';
  row?: number;
}

export interface CommandResponseConfigData {
  text?: string | null;
  mediaUrl?: string | null;
  textEnabled?: boolean;
  imageEnabled?: boolean;
  imageMode?: 'default' | 'fabric' | 'fixed';
  fabricTemplateCode?: string | null;
  buttonsEnabled?: boolean;
  buttonsMode?: 'append' | 'replace';
  buttons?: CommandResponseButtonConfig[];
}

/** Quem está usando o bot, em qual chat e com quais permissões. */
export interface Session {
  context: FortmeTelegramContext;
  userId: string;
  communityId: string | null;
  isAdmin: boolean;
  /** Assinantes do Clubinho e administradores. */
  isVip: boolean;
  /** Nome já escapado para HTML. */
  name: string;
  argument: string;
  /** Configuração de resposta do comando definida no painel do bot. */
  responseConfig?: CommandResponseConfigData;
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

/** Para legendas em Markdown, como as cadastradas no painel com `{user}`. */
export function markdownMention(session: Session): string {
  const name = (session.context.username || session.context.displayName || 'Colecionador').replace(/[\\_*`[\]]/g, '\\$&');
  return `[${name}](tg://user?id=${session.context.telegramUserId})`;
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

export function button(text: string, callbackData: string): FortmeButton {
  return { text, callback_data: callbackData };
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

/** Mensagem para o canal de log do bot, se houver um configurado. */
export async function logMessage(botId: string, content: string, fields: Partial<FortmeDirectMessage> = {}): Promise<FortmeDirectMessage[]> {
  const result = await pool.query(
    `SELECT chat_id::float8 AS "chatId", thread_id::float8 AS "threadId" FROM bot_engine.tb_bot_channel WHERE fk_id_bot = $1 AND purpose = 'log'`, [botId]);
  const channel = result.rows[0];
  if (!channel) return [];
  return [{ chatId: channel.chatId, ...(channel.threadId ? { threadId: channel.threadId } : {}), type: 'text', text: content, parseMode: 'HTML', ...fields }];
}

/** Substitui variáveis simples na resposta personalizada do comando. */
export function resolveCommandText(defaultText: string, session: Session): string {
  const cfg = session.responseConfig;
  if (!cfg) return defaultText;
  if (cfg.textEnabled === false) return '';
  const template = typeof cfg.text === 'string' ? cfg.text.trim() : '';
  if (!template) return defaultText;
  const username = session.context.username ? `@${html(session.context.username)}` : session.name;
  const values: Record<string, string> = {
    user: self(session),
    username,
    userid: String(session.context.telegramUserId),
    group: html(session.context.chatTitle || 'conversa privada'),
    default: defaultText,
    texto: defaultText,
  };
  return template
    .replace(/{{%}}/g, () => String(1 + randomInt(100)))
    .replace(/{{(\w+)}}/g, (tag, key: string) => (key in values ? values[key] : tag));
}

/** Constrói botões configurados no painel (callback ou link externo + cor/estilo opcional). */
export function configuredButtonsKeyboard(buttons?: CommandResponseButtonConfig[]): Keyboard {
  if (!Array.isArray(buttons) || !buttons.length) return [];
  const rows = new Map<number, FortmeButton[]>();
  buttons.forEach((item, index) => {
    const label = typeof item?.text === 'string' ? item.text.trim() : '';
    const value = typeof item?.value === 'string' ? item.value.trim() : '';
    if (!label || !value) return;
    const btn: FortmeButton = item.type === 'url'
      ? { text: label, url: value }
      : { text: label, callback_data: value.slice(0, 64) };
    if (item.color && item.color !== 'default') {
      (btn as FortmeButton & { style?: string }).style = item.color;
    }
    const rowIndex = typeof item.row === 'number' && Number.isInteger(item.row) && item.row >= 0 ? item.row : index;
    const list = rows.get(rowIndex) ?? [];
    list.push(btn);
    rows.set(rowIndex, list);
  });
  return [...rows.entries()].sort(([a], [b]) => a - b).map(([, list]) => list);
}

/** Combina os botões dinâmicos do bot com os botões configurados no painel do comando. */
export function resolveCommandKeyboard(defaultKeyboard: Keyboard | undefined, session: Session): Keyboard | undefined {
  const cfg = session.responseConfig;
  if (!cfg) return defaultKeyboard;
  if (cfg.buttonsEnabled === false) return undefined;
  const extra = configuredButtonsKeyboard(cfg.buttons);
  if (!extra.length) return defaultKeyboard;
  if (cfg.buttonsMode === 'replace') return extra;
  return [...(defaultKeyboard ?? []), ...extra];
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

  if (response.type === 'text') {
    const nextText = resolveCommandText(response.text ?? '', session);
    if (cfg.imageEnabled === true && cfg.imageMode === 'fixed' && cfg.mediaUrl) {
      const media = mediaSource(null, cfg.mediaUrl);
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
  const nextCaption = resolveCommandText(response.caption ?? response.text ?? '', session);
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
