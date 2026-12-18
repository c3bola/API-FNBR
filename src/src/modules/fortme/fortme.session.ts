import { randomInt } from 'crypto';
import { FortmeApiResponse, FortmeButton, FortmeDirectMessage, FortmeReplyMarkup, FortmeTelegramContext, FortmeTelegramResponse } from '../../generated/fortme/models';
import { pool } from '../../infra/database/postgres.config';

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
