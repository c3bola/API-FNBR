import { PoolClient } from 'pg';
import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { callGateway } from '../../shared/gateway-client';
import { HttpError } from '../../shared/http';
import { Keyboard } from '../fortme/fortme.session';
import { inClub } from '../vips/club-rights.service';
import { FORTCARDS_BOT } from './fortcards.config';
import { Filter, Page } from './fortcards.filter';

export type AutoKind = 'trade' | 'wish' | 'bonus' | 'quest' | 'story';
type Audience = 'all' | 'club' | 'user';
export interface NoticeText { title: string; body: string; link?: string | null }
interface NoticeInput extends NoticeText { audience: Audience; userId?: string | null; toSite: boolean; toBot: boolean; sendAt?: string | null }
interface Rule { kind: AutoKind; toSite: boolean; toBot: boolean }

const SITE = 'https://fortcards.me';
const MAX_TITLE = 100;
const MAX_BODY = 1000;

/** Quem pode receber: jogadores `p` com a conta `u` ativa. */
export const NOTICE_PLAYERS = `gamification.tb_fortcards_player p JOIN iam.vw_user_profile u ON u.id_user = p.fk_id_user AND u.status = 'active'`;
/** Quem recebe também no privado: tem Telegram e não desligou os avisos do bot. */
export const BY_BOT = '(p.bot_notices AND u.telegram_id IS NOT NULL)';

const NOTICE = `n.id_notice::int AS id, n.kind, n.title, n.body, n.link, n.audience, person.name AS "personName", n.to_site AS "toSite", n.to_bot AS "toBot", n.send_at AS "sendAt",
  CASE WHEN n.started_at IS NULL THEN CASE WHEN n.send_at > NOW() THEN 'scheduled' ELSE 'sending' END WHEN totals.pending > 0 THEN 'sending' ELSE 'sent' END AS status,
  author.name AS author, totals.people, totals.read, totals.sent AS "botSent", totals.failed AS "botFailed", totals.pending AS "botPending"`;
const NOTICE_FROM = `FROM gamification.tb_fortcards_notice n LEFT JOIN iam.vw_user_profile person ON person.id_user = n.fk_id_user LEFT JOIN iam.vw_user_profile author ON author.id_user = n.fk_id_created_by
  CROSS JOIN LATERAL (SELECT COUNT(*)::int AS people, COUNT(t.read_at)::int AS read, (COUNT(*) FILTER (WHERE t.bot_status = 'sent'))::int AS sent,
    (COUNT(*) FILTER (WHERE t.bot_status = 'failed'))::int AS failed, (COUNT(*) FILTER (WHERE t.bot_status = 'pending'))::int AS pending
    FROM gamification.tb_fortcards_notice_target t WHERE t.fk_id_notice = n.id_notice) totals`;

const cut = (text: string, max: number) => text.length > max ? `${text.slice(0, max - 1)}…` : text;

/** Só páginas do site ou endereços https: o link vira botão no Telegram e âncora no site. */
export function checkLink(value: string | null | undefined): string | null {
  const link = value?.trim();
  if (!link) return null;
  const isPath = /^\/(?![/\\])\S*$/.test(link);
  if (!isPath && !(/^https:\/\/\S+$/.test(link) && URL.canParse(link))) throw new HttpError(400, 'O link precisa ser uma página do site, como /loja, ou um endereço que comece com https://.');
  return link;
}

/** Link completo, para fora do site. */
export const noticeUrl = (link: string): string => link.startsWith('/') ? `${SITE}${link}` : link;

/** `retryAfter`: o Telegram pediu uma pausa, em segundos. `permanent`: a pessoa bloqueou o bot ou nunca o abriu. */
export interface BotDelivery { sent: boolean; permanent?: boolean; retryAfter?: number; error?: string; /** O arquivo da imagem no Telegram, para reaproveitar. */ fileId?: string }
/** `image` é a imagem em base64. Se o Telegram recusar a foto, o texto sai sozinho. */
export interface PlayerMessage { link?: { text: string; url: string }; photo?: { fileId?: string; fileUrl?: string; image?: string }; buttons?: Keyboard }

/** Mensagem no privado de alguém, pelo FortCards. Falha com exceção só quando o gateway ou o bot não atende. */
export const messagePlayer = (telegramId: number, text: string, extras: PlayerMessage = {}): Promise<BotDelivery> =>
  callGateway<BotDelivery>(`/internal/bots/${FORTCARDS_BOT}/message`, { userId: telegramId, text, ...extras });

/** Aviso automático, para uma pessoa ou para todos, onde o painel mandar. Entra na transação do que aconteceu: ou os dois valem, ou nenhum. */
export async function notify(client: PoolClient, kind: AutoKind, { title, body, link }: NoticeText, { userId = null, skipBot = false, tradeId = null }: { userId?: string | null; skipBot?: boolean; /** Troca do assunto: no bot, o aviso leva a imagem e os botões dela. */ tradeId?: string | null } = {}): Promise<void> {
  await client.query(
    `INSERT INTO gamification.tb_fortcards_notice (kind, title, body, link, audience, fk_id_user, to_site, to_bot, fk_id_trade)
     SELECT r.kind, $2, $3, $4, CASE WHEN $5::uuid IS NULL THEN 'all' ELSE 'user' END, $5::uuid, r.to_site, r.to_bot AND NOT $6::boolean, $7::uuid
     FROM gamification.tb_fortcards_notice_rule r WHERE r.kind = $1 AND (r.to_site OR (r.to_bot AND NOT $6::boolean))`,
    [kind, cut(title, MAX_TITLE), cut(body, MAX_BODY), link ?? null, userId, skipBot, tradeId]);
}

/** A central de notificações: o que o painel escreve e o que cada pessoa vê no site. O envio está em `fortcards.notice-sender.ts`. */
class FortcardsNotices {
  // Painel ------------------------------------------------------------------------------------------------------
  list({ kind, ...page }: { kind?: string } & Page) {
    return new Filter().add(kind, (value) => `n.kind = ${value}`).page(NOTICE, NOTICE_FROM, 'n.send_at DESC, n.id_notice DESC', page);
  }

  async create(input: NoticeInput, authorId: string | null) {
    const [title, body, link] = [input.title.trim(), input.body.trim(), checkLink(input.link)];
    if (!title || !body) throw new HttpError(400, 'Informe o título e a mensagem.');
    if (!input.toSite && !input.toBot) throw new HttpError(400, 'Escolha onde avisar: no site, no bot ou nos dois.');
    const sendAt = input.sendAt ? new Date(input.sendAt) : null;
    if (sendAt && sendAt.getTime() <= Date.now()) throw new HttpError(400, 'Escolha uma data futura.');
    const userId = input.audience === 'user' ? input.userId ?? null : null;
    if (input.audience === 'user') {
      if (!userId) throw new HttpError(400, 'Escolha quem recebe.');
      const person = (await pool.query(`SELECT ${BY_BOT} AS "byBot" FROM ${NOTICE_PLAYERS} WHERE p.fk_id_user = $1`, [userId])).rows[0];
      if (!person) throw new HttpError(404, 'Esta pessoa ainda não joga o FortCards.');
      if (!input.toSite && !person.byBot) throw new HttpError(409, 'Esta pessoa não recebe avisos pelo bot. Avise pelo site.');
    }
    const { rows } = await pool.query(
      `INSERT INTO gamification.tb_fortcards_notice (kind, title, body, link, audience, fk_id_user, to_site, to_bot, send_at, fk_id_created_by)
       VALUES ('manual', $1, $2, $3, $4, $5, $6, $7, COALESCE($8::timestamptz, NOW()), $9) RETURNING id_notice AS id`,
      [title, body, link, input.audience, userId, input.toSite, input.toBot, sendAt, authorId]);
    return (await pool.query(`SELECT ${NOTICE} ${NOTICE_FROM} WHERE n.id_notice = $1`, [rows[0].id])).rows[0];
  }

  async remove(noticeId: number): Promise<void> {
    if (!(await pool.query('DELETE FROM gamification.tb_fortcards_notice WHERE id_notice = $1', [noticeId])).rowCount) throw new HttpError(404, 'Notificação não encontrada.');
  }

  async settings() {
    const [rules, reach] = await Promise.all([
      pool.query<Rule>('SELECT kind, to_site AS "toSite", to_bot AS "toBot" FROM gamification.tb_fortcards_notice_rule'),
      pool.query(
        `SELECT COUNT(*)::int AS people, (COUNT(*) FILTER (WHERE "byBot"))::int AS bot, (COUNT(*) FILTER (WHERE "isClub"))::int AS "clubPeople", (COUNT(*) FILTER (WHERE "isClub" AND "byBot"))::int AS "clubBot"
         FROM (SELECT ${BY_BOT} AS "byBot", ${inClub('p.fk_id_user')} AS "isClub" FROM ${NOTICE_PLAYERS}) players`)]);
    const { people, bot, clubPeople, clubBot } = reach.rows[0];
    return { rules: rules.rows, all: { people, bot }, club: { people: clubPeople, bot: clubBot } };
  }

  async saveRules(rules: Rule[]) {
    await transaction(async (client) => {
      for (const { kind, toSite, toBot } of rules) await client.query('UPDATE gamification.tb_fortcards_notice_rule SET to_site = $2, to_bot = $3 WHERE kind = $1', [kind, toSite, toBot]);
    });
    return this.settings();
  }

  // Site --------------------------------------------------------------------------------------------------------
  async mine(userId: string, page: Page) {
    const from = 'FROM gamification.tb_fortcards_notice_target t JOIN gamification.tb_fortcards_notice n ON n.id_notice = t.fk_id_notice AND n.to_site';
    const [list, unread] = await Promise.all([
      new Filter().add(userId, (value) => `t.fk_id_user = ${value}`).page(
        'n.id_notice::int AS id, n.kind, n.title, n.body, n.link, n.started_at AS date, t.read_at IS NULL AS "isUnread"', from, 'n.started_at DESC, n.id_notice DESC', page),
      pool.query(`SELECT COUNT(*)::int AS total ${from} WHERE t.fk_id_user = $1 AND t.read_at IS NULL`, [userId])]);
    return { ...list, unread: unread.rows[0].total as number };
  }

  /** Sem `ids`, todas. */
  async read(userId: string, ids?: number[]): Promise<void> {
    await pool.query(
      `UPDATE gamification.tb_fortcards_notice_target SET read_at = NOW() WHERE fk_id_user = $1 AND read_at IS NULL AND ($2::bigint[] IS NULL OR fk_id_notice = ANY($2::bigint[]))`, [userId, ids ?? null]);
  }
}

export const fortcardsNotices = new FortcardsNotices();
