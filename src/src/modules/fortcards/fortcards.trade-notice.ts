import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { cacheKeyOf, FortmeJobs } from '../fortme/fortme.jobs';
import { button, html, Keyboard, mention } from '../fortme/fortme.session';
import { drawImage } from '../render/render-queue';
import { publishedTemplates } from '../render/site-templates';
import { MAX_CAPTION, visibleLength } from '../resources/command-response';
import { Card, cardLine, TRADE_TEMPLATE, tradePayload } from './fortcards.cards';
import { FORTCARDS_BOT } from './fortcards.config';
import { NoticeText, PlayerMessage } from './fortcards.notices';
import { art } from './fortcards.responses';
import { loadTrade, Trade } from './fortcards.trades';

/** Início do /start que abre a escolha de um pedido em aberto. */
export const CHOOSE_LINK = 't_';
/** O aviso não espera muito pela imagem: há outros na fila. */
const DRAW_WAIT_MS = 12_000;
/** Com o image-worker parado, os próximos avisos nem tentam por este tempo. */
const DRAW_PAUSE_MS = 5 * 60_000;

const jobs = new FortmeJobs();
let drawPausedUntil = 0;

/** O modelo escolhido no painel para o /trocar, ou o padrão. */
export async function tradeTemplate(botId: string): Promise<string> {
  const result = await pool.query(
    `SELECT c.response_config->>'fabricTemplateCode' AS code FROM bot_engine.tb_command c JOIN bot_engine.tb_module m ON m.id_module = c.fk_id_module
     WHERE m.fk_id_bot = $1 AND c.command_trigger = '/trocar' AND c.response_config->>'imageMode' = 'fabric'`, [botId]);
  return result.rows[0]?.code || TRADE_TEMPLATE;
}

/** Verde. Num pedido em aberto, o botão leva ao privado, onde a pessoa vê os cards marcados e escolhe um. */
export async function acceptButton(botId: string, trade: Trade, label: string): Promise<Keyboard[number][number]> {
  if (!trade.isWanted) return button(label, `fc_ok_${trade.id}`, 'success');
  const username = (await pool.query(`SELECT LTRIM(username, '@') AS username FROM bot_engine.tb_bot WHERE id_bot = $1`, [botId])).rows[0]?.username as string | undefined;
  return { text: '🔎 Ver os cards e escolher', url: username ? `https://t.me/${username}?start=${CHOOSE_LINK}${trade.id}` : 'https://fortcards.me/trocas', style: 'success' };
}

/** Vermelho: recusa a proposta recebida ou cancela a que a pessoa abriu. */
export const refuseButton = (trade: Pick<Trade, 'id'>, label = '❌ Recusar') => button(label, `fc_no_${trade.id}`, 'danger');

export interface TradeNotice { text: string; photo?: PlayerMessage['photo']; buttons: Keyboard; /** Só quando a imagem acabou de ser desenhada: onde guardar o arquivo que o Telegram devolver. */ artKey?: string }

/** A imagem do /trocar com as skins desta troca: a que já está no Telegram ou uma nova. Sem o image-worker, a arte comum de trocas. */
async function tradeArt({ give, take, giveLimit }: Trade): Promise<Pick<TradeNotice, 'photo' | 'artKey'>> {
  const usual = { photo: { fileUrl: art('trocas') } };
  const template = [...(await publishedTemplates(FORTCARDS_BOT, [await tradeTemplate(FORTCARDS_BOT)])).values()][0];
  if (!template) return usual;
  const payload = tradePayload(give, take, giveLimit);
  const artKey = cacheKeyOf([template.id, payload]);
  const sent = (await jobs.cachedFileIds(FORTCARDS_BOT, [artKey])).get(artKey);
  if (sent) return { photo: { fileId: sent } };
  if (Date.now() < drawPausedUntil) return usual;
  try {
    const { image } = await drawImage({ kind: 'card', width: template.width, height: template.height, canvas: JSON.stringify(template.canvas), payload, output: 'jpeg', waitMs: DRAW_WAIT_MS });
    return { photo: { image: image.toString('base64') }, artKey };
  } catch (error) {
    drawPausedUntil = Date.now() + DRAW_PAUSE_MS;
    console.warn('[FortCards] O aviso da troca vai com a imagem comum:', error instanceof Error ? error.message : error);
    return usual;
  }
}

export const rememberTradeArt = (artKey: string, fileId: string): Promise<void> => jobs.remember(FORTCARDS_BOT, artKey, fileId);

const DEADLINE = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const listOf = (cards: Card[], giveLimit: number) => cards.map(cardLine).join('\n') || `❓ <b>${giveLimit > 1 ? `Até ${giveLimit} cards` : 'Um card'} à escolha</b>`;

/** O texto com os cards dos dois lados, do ponto de vista de quem recebe o aviso. Só para quem participa de uma troca aberta ou feita. */
function tradeText({ title, body }: NoticeText, trade: Trade, userId: string, isWaiting: boolean, expiresAt: Date): string | null {
  const isOwner = trade.owner.userId === userId;
  if ((!isOwner && trade.partner?.userId !== userId) || !(isWaiting || trade.status === 'done')) return null;
  const [received, given] = isOwner ? [trade.take, trade.give] : [trade.give, trade.take];
  const [gets, gives] = isWaiting ? ['recebe', 'entrega'] : ['recebeu', 'entregou'];
  const other = isOwner ? trade.partner : trade.owner;
  // A primeira linha do aviso conta o que houve; as outras repetiriam os cards.
  const intro = html(body.split('\n')[0]).replace(html(other?.name ?? ''), (name) => name && mention(other!.telegramId, other!.name));
  return `${isWaiting ? '🔁' : '🏆'} <b>${html(title)}</b>\n\n${intro}\n\n📥 <b>Você ${gets}</b>\n${listOf(received, trade.giveLimit)}\n\n📤 <b>Você ${gives}</b>\n${listOf(given, trade.giveLimit)}`
    + (isWaiting ? `\n\n<i>Vale até ${DEADLINE.format(expiresAt)}. A troca só acontece se você aceitar.</i>` : '');
}

/** O aviso de uma troca no privado: a imagem com as skins e, enquanto a pessoa pode decidir, os botões de aceitar e recusar. */
export async function tradeNotice(tradeId: string, userId: string, notice: NoticeText): Promise<TradeNotice> {
  const { trade, expiresAt } = await transaction(async (client) => ({
    trade: await loadTrade(tradeId, client),
    expiresAt: (await client.query('SELECT expires_at AS date FROM gamification.tb_fortcards_trade WHERE id_trade = $1', [tradeId])).rows[0].date as Date,
  }));
  const isOpen = trade.status === 'open' && !trade.isExpired && trade.owner.userId !== userId;
  const isAsked = isOpen && trade.kind === 'direct' && trade.partner?.userId === userId;
  const buttons: Keyboard = isAsked ? [[await acceptButton(FORTCARDS_BOT, trade, '✅ Aceitar'), refuseButton(trade)]]
    // Uma oferta da vitrine é para qualquer pessoa: não há o que recusar.
    : isOpen && trade.kind === 'offer' ? [[await acceptButton(FORTCARDS_BOT, trade, '✅ Aceitar a troca')]] : [];
  const plain = `🔔 <b>${html(notice.title)}</b>${notice.body ? `\n\n${html(notice.body)}` : ''}`;
  const detailed = tradeText(notice, trade, userId, isAsked, expiresAt);
  const text = detailed && visibleLength(detailed) <= MAX_CAPTION ? detailed : plain;
  // Um texto que não cabe na legenda vai inteiro, sem a imagem.
  return { text, buttons, ...(visibleLength(text) <= MAX_CAPTION ? await tradeArt(trade) : {}) };
}
