import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { html } from '../fortme/fortme.session';
import { inClub } from '../vips/club-rights.service';
import { Coin, coinName, COINS } from './fortcards.config';
import { BotDelivery, BY_BOT, messagePlayer, NOTICE_PLAYERS, notify, noticeUrl, PlayerMessage } from './fortcards.notices';
import { rewardText } from './fortcards.quest-rewards';
import { LIVE_QUEST } from './fortcards.quests';
import { STORY_READY } from './fortcards.site-story';
import { rememberTradeArt, tradeNotice } from './fortcards.trade-notice';

const POLL_MS = 5_000;
/** O Telegram aceita cerca de 30 mensagens por segundo de um bot, e ele ainda responde aos comandos. */
const PAUSE_MS = 60;
const MAX_ATTEMPTS = 5;
/** Quem cadastra várias missões seguidas gera um aviso só. */
const QUEST_WAIT = `INTERVAL '5 minutes'`;

/** Avisa das missões e dos álbuns que entraram no ar. Com o aviso desligado eles também são marcados, para não saírem todos quando alguém ligar. */
export async function announceNews(): Promise<void> {
  await transaction(async (client) => {
    const quests = (await client.query<{ id: string; title: string; position: number } & Parameters<typeof rewardText>[0]>(
      `UPDATE gamification.tb_fortcards_quest q SET announced_at = NOW()
       WHERE ${LIVE_QUEST} AND q.announced_at IS NULL AND NOT EXISTS (
         SELECT 1 FROM gamification.tb_fortcards_quest q WHERE ${LIVE_QUEST} AND q.announced_at IS NULL AND q.created_at > NOW() - ${QUEST_WAIT})
       RETURNING id_quest::text AS id, title, display_order AS position, reward_coin AS "rewardCoin", reward_amount AS "rewardAmount", first_count AS "firstCount", GREATEST(first_count - first_given, 0) AS "firstLeft", first_coin AS "firstCoin", first_amount AS "firstAmount"`)).rows
      .sort((a, b) => a.position - b.position || Number(a.id) - Number(b.id));
    if (quests.length) {
      await notify(client, 'quest', {
        title: quests.length === 1 ? 'Nova missão disponível' : `${quests.length} novas missões disponíveis`, link: '/conta/missoes',
        body: quests.map((quest) => quest.firstLeft ? `${quest.title}: ${rewardText(quest)}` : `${COINS[quest.rewardCoin].icon} ${quest.title}: +${quest.rewardAmount.toLocaleString('pt-BR')} ${coinName(quest.rewardCoin, quest.rewardAmount)}`).join('\n'),
      });
    }
    const stories = (await client.query<{ code: string; title: string; description: string }>(
      `UPDATE gamification.tb_fortcards_story s SET announced_at = NOW() WHERE s.announced_at IS NULL AND ${STORY_READY} RETURNING s.code, s.title, s.description`)).rows;
    for (const { code, title, description } of stories) {
      await notify(client, 'story', { title: `Novo álbum: ${title}`, body: description || 'Um novo álbum ilustrado chegou. Veja os seus cards na história!', link: `/album/${code}` });
    }
  });
}

/** Define quem recebe cada aviso que chegou na hora. A partir daqui ele aparece no site. */
export async function startDue(): Promise<number> {
  return transaction(async (client) => {
    const due = (await client.query<{ id: string }>(
      `SELECT id_notice AS id FROM gamification.tb_fortcards_notice WHERE started_at IS NULL AND send_at <= NOW() ORDER BY send_at LIMIT 20 FOR UPDATE SKIP LOCKED`)).rows;
    for (const { id } of due) {
      await client.query(
        `INSERT INTO gamification.tb_fortcards_notice_target (fk_id_notice, fk_id_user, bot_status)
         SELECT n.id_notice, p.fk_id_user, CASE WHEN n.to_bot AND ${BY_BOT} THEN 'pending' END FROM gamification.tb_fortcards_notice n CROSS JOIN ${NOTICE_PLAYERS}
         WHERE n.id_notice = $1 AND (n.to_site OR ${BY_BOT})
           AND CASE n.audience WHEN 'all' THEN TRUE WHEN 'club' THEN ${inClub('p.fk_id_user')} ELSE p.fk_id_user = n.fk_id_user END
         ON CONFLICT DO NOTHING`, [id]);
      await client.query('UPDATE gamification.tb_fortcards_notice SET started_at = NOW() WHERE id_notice = $1', [id]);
    }
    return due.length;
  });
}

interface Pending { noticeId: string; userId: string; telegramId: number | null; title: string; body: string; link: string | null; tradeId: string | null; attempts: number }

/**
 * Envia uma mensagem do bot, as de uma pessoa só na frente. A reserva (`next_at`) vale até a resposta: se a API cair no meio, outra volta
 * tenta de novo. Devolve se dá para seguir com a próxima agora.
 */
export async function sendNext(): Promise<boolean> {
  const target = (await pool.query<Pending>(
    `WITH next AS (
       SELECT t.fk_id_notice, t.fk_id_user FROM gamification.tb_fortcards_notice_target t JOIN gamification.tb_fortcards_notice n ON n.id_notice = t.fk_id_notice
       WHERE t.bot_status = 'pending' AND t.next_at <= NOW() ORDER BY n.audience = 'user' DESC, t.next_at LIMIT 1 FOR UPDATE OF t SKIP LOCKED)
     UPDATE gamification.tb_fortcards_notice_target t SET attempts = t.attempts + 1, next_at = NOW() + (t.attempts + 1) * INTERVAL '5 minutes'
     FROM next, gamification.tb_fortcards_notice n, iam.vw_user_profile u
     WHERE t.fk_id_notice = next.fk_id_notice AND t.fk_id_user = next.fk_id_user AND n.id_notice = t.fk_id_notice AND u.id_user = t.fk_id_user
     RETURNING t.fk_id_notice AS "noticeId", t.fk_id_user AS "userId", u.telegram_id::float8 AS "telegramId", n.title, n.body, n.link, n.fk_id_trade AS "tradeId", t.attempts`)).rows[0];
  if (!target) return false;
  const { noticeId, userId, telegramId, title, body, link, tradeId, attempts } = target;
  let isReachable = true;
  // Sem a imagem ou os botões da troca, o aviso ainda precisa chegar.
  const trade = telegramId && tradeId ? await tradeNotice(tradeId, userId, { title, body }).catch((error) => { console.warn('[FortCards] O aviso da troca vai só com o texto:', error); return null; }) : null;
  const extras: PlayerMessage = { ...(link ? { link: { text: '🌐 Abrir no site', url: noticeUrl(link) } } : {}), ...(trade ? { photo: trade.photo, buttons: trade.buttons } : {}) };
  const result: BotDelivery = telegramId
    ? await messagePlayer(telegramId, trade?.text ?? `🔔 <b>${html(title)}</b>${body ? `\n\n${html(body)}` : ''}`, extras)
      .catch((error: Error) => { isReachable = false; return { sent: false, error: error.message }; })
    : { sent: false, permanent: true, error: 'A conta não tem mais Telegram.' };
  if (trade?.artKey && result.fileId) await rememberTradeArt(trade.artKey, result.fileId).catch(() => undefined);
  const isOver = result.permanent || (!result.retryAfter && attempts >= MAX_ATTEMPTS);
  await pool.query(
    `UPDATE gamification.tb_fortcards_notice_target SET bot_status = $3, error_message = $4, attempts = attempts - $5::int,
            next_at = CASE WHEN $6::int > 0 THEN NOW() + MAKE_INTERVAL(secs => $6::int) ELSE next_at END WHERE fk_id_notice = $1 AND fk_id_user = $2`,
    // Uma pausa pedida pelo Telegram não conta como tentativa.
    [noticeId, userId, result.sent ? 'sent' : isOver ? 'failed' : 'pending', result.error?.slice(0, 500) ?? null, result.retryAfter ? 1 : 0, result.retryAfter ?? 0]);
  if (result.retryAfter) pausedUntil = Date.now() + result.retryAfter * 1000;
  return isReachable && !result.retryAfter;
}

let timer: NodeJS.Timeout | null = null;
let isRunning = false;
let pausedUntil = 0;

async function tick(): Promise<void> {
  if (isRunning) return;
  isRunning = true;
  try {
    await announceNews();
    await startDue();
    // Um aviso para todos leva minutos: os que surgirem no meio, como o de uma troca, não esperam por ele.
    for (let count = 1; timer && Date.now() >= pausedUntil && await sendNext(); count += 1) {
      await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
      if (count % 50 === 0) await startDue();
    }
  } catch (error) {
    console.error('[FortCards] Erro ao enviar as notificações:', error);
  } finally {
    isRunning = false;
  }
}

export function startFortcardsNotices(): void {
  if (timer) return;
  timer = setInterval(() => void tick(), POLL_MS);
  timer.unref();
}

export function stopFortcardsNotices(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
