import { randomInt } from 'crypto';
import { Injectable } from '@nestjs/common';
import { pool } from '../../../infra/database/postgres.config';
import { transaction } from '../../../infra/database/transaction';
import { FortmeExpiredDuel } from '../../../generated/fortme/models';
import { ensureTelegramUser } from '../../../shared/telegram/telegram-identity';
import { TODAY } from '../../bots/bots.service';
import { answer, button, medal, mention, Notice, pick, Reply, self, Session, text } from '../fortme.session';
import { X1_PHRASES } from './x1.phrases';

export type DuelMove = 'attack' | 'defend' | 'flee';

interface Player { id: string; telegramId: number; name: string; tryhard: number | null; move: DuelMove | null }

const MOVES: Record<DuelMove, string> = { attack: '⚔️ Atacar', defend: '🛡️ Defender', flee: '💨 Fugir' };
/** O que cada jogada vence. */
const BEATS: Record<DuelMove, DuelMove> = { attack: 'flee', defend: 'attack', flee: 'defend' };
const ON_TODAY = `(d.created_at AT TIME ZONE 'America/Sao_Paulo')::date = ${TODAY}`;

/** As marcas são trocadas de uma vez só: um nome com chaves não vira outra marca. */
function phrase(kind: keyof typeof X1_PHRASES, values: Record<string, string | number> = {}): string {
  return pick(X1_PHRASES[kind]).replace(/\{(\w+)\}/g, (mark, key) => String(values[key] ?? mark));
}

const tag = (player: Player) => mention(player.telegramId, player.name);

/** Duelos de /x1: cada lado escolhe uma jogada em até 30 minutos. */
@Injectable()
export class X1Service {
  async challenge(session: Session): Promise<Reply> {
    const { context } = session;
    const communityId = this.requireGroup(session);
    if (!context.repliedUserId && session.argument.startsWith('@')) {
      return text('⚠️ Para desafiar alguém, você precisa <b>responder à mensagem</b> da pessoa!\n\n'
        + '💡 Menções com @usuario não funcionam porque não consigo identificar quem você quer desafiar.\n\n'
        + '✅ <b>Como usar:</b> responda uma mensagem da pessoa e digite /x1');
    }
    if (!context.repliedUserId || context.repliedUserId === context.telegramUserId) return text(phrase('solo', { player: self(session) }));
    if (context.repliedUserIsBot) return text(phrase('bot', { player: self(session) }));

    const challenged = await ensureTelegramUser(pool, {
      id: context.repliedUserId, firstName: context.repliedDisplayName, username: context.repliedUsername });
    const rival = mention(context.repliedUserId, context.repliedDisplayName || context.repliedUsername || 'Anônimo');
    const pair = [session.userId, challenged.userId].sort();
    const duelId = await transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`x1:${communityId}:${pair.join(':')}`]);
      const active = await client.query(
        `SELECT 1 FROM gamification.tb_duel WHERE fk_id_comunidade = $1 AND status IN ('pending', 'active') AND expires_at > NOW()
         AND challenger_id = ANY($2::uuid[]) AND challenged_id = ANY($2::uuid[])`, [communityId, pair]);
      if (active.rows[0]) return null;
      const created = await client.query(
        `INSERT INTO gamification.tb_duel (fk_id_comunidade, challenger_id, challenged_id, expires_at)
         VALUES ($1, $2, $3, NOW() + INTERVAL '30 minutes') RETURNING id_duel`, [communityId, session.userId, challenged.userId]);
      return created.rows[0].id_duel as string;
    });
    if (!duelId) return text(`⚡ Já existe um duelo rolando entre ${self(session)} e ${rival}! Aguardem o resultado!`);
    return text(`🔥 <b>DUELO INICIADO!</b> 🔥\n\n${self(session)} desafiou ${rival} para um X1!\n\n⚡ Escolham suas ações:`,
      [(Object.keys(MOVES) as DuelMove[]).map((move) => button(MOVES[move], `x1_${move}_${duelId}`))]);
  }

  async play(session: Session, move: DuelMove, duelId: string): Promise<Reply> {
    const outcome = await transaction(async (client) => {
      const found = await client.query(
        `SELECT challenger_id, challenged_id, status IN ('pending', 'active') AND expires_at > NOW() AS is_open
         FROM gamification.tb_duel WHERE id_duel = $1 AND fk_id_comunidade = $2 FOR UPDATE`, [duelId, session.communityId]);
      const duel = found.rows[0];
      if (!duel?.is_open) throw new Notice('⏰ Este duelo já terminou ou expirou!');
      const ids: string[] = [duel.challenger_id, duel.challenged_id];
      if (!ids.includes(session.userId)) {
        throw new Notice(`Esse X1 não é seu, ${session.context.displayName || 'jogador'}! Vai arrumar outro desafiante. 😤`);
      }
      const saved = await client.query(
        'INSERT INTO gamification.tb_duel_moves (fk_id_duel, fk_id_user, move, move_order) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING',
        [duelId, session.userId, move, ids.indexOf(session.userId) + 1]);
      if (!saved.rowCount) throw new Notice('Você já escolheu sua ação! Aguarde o oponente.');
      const { rows: players } = await client.query<Player>(
        `SELECT p.id_user AS id, p.telegram_id::float8 AS "telegramId", p.name, m.move,
                (SELECT u.tryhard_percentage FROM gamification.tb_fortme_daily_usage u
                 WHERE u.fk_id_user = p.id_user AND u.fk_id_comunidade = $3 AND u.usage_date = ${TODAY} AND u.tryhard_percentage IS NOT NULL) AS tryhard
         FROM iam.vw_user_profile p LEFT JOIN gamification.tb_duel_moves m ON m.fk_id_user = p.id_user AND m.fk_id_duel = $1
         WHERE p.id_user = ANY($2::uuid[]) ORDER BY ARRAY_POSITION($2::uuid[], p.id_user)`, [duelId, ids, session.communityId]);
      if (players.some((player) => !player.move)) {
        // A mensagem do duelo só é conhecida aqui: o aviso de expiração usa isto para remover os botões.
        await client.query(`UPDATE gamification.tb_duel SET status = 'active', telegram_message_id = $2, updated_at = NOW() WHERE id_duel = $1`,
          [duelId, session.context.telegramMessageId ?? null]);
        return null;
      }
      const result = resolve(players[0], players[1]);
      await client.query(`UPDATE gamification.tb_duel SET status = 'finished', winner_id = $2, finished_at = NOW(), updated_at = NOW() WHERE id_duel = $1`,
        [duelId, result.winnerId]);
      return result;
    });
    const choice = `Você escolheu: ${MOVES[move]}!`;
    if (!outcome) return answer(choice, true);
    return text(`🏁 <b>RESULTADO DO DUELO!</b> 🏁\n\n${outcome.message}`, undefined, { action: 'replace', callbackAnswer: { text: choice } });
  }

  /** Quem jogou e ficou esperando vence por W.O. */
  async expire(botId: string): Promise<FortmeExpiredDuel[]> {
    const result = await pool.query(
      `WITH expired AS (
         UPDATE gamification.tb_duel d
         SET status = 'cancelled', rejection_reason = 'expired', cancelled_at = NOW(), updated_at = NOW(),
             winner_id = (SELECT m.fk_id_user FROM gamification.tb_duel_moves m WHERE m.fk_id_duel = d.id_duel LIMIT 1)
         WHERE d.status IN ('pending', 'active') AND d.expires_at <= NOW()
           AND EXISTS (SELECT 1 FROM bot_engine.tb_comunidade_bot_setting s WHERE s.fk_id_comunidade = d.fk_id_comunidade AND s.fk_id_bot = $1)
         RETURNING d.*
       )
       SELECT c.platform_id::bigint::float8 AS "chatId", e.telegram_message_id::float8 AS "messageId",
              w.telegram_id::float8 AS "waiterId", w.name AS "waiterName", a.telegram_id::float8 AS "abandonerId", a.name AS "abandonerName"
       FROM expired e JOIN community.tb_comunidade c ON c.id_comunidade = e.fk_id_comunidade
       LEFT JOIN iam.vw_user_profile w ON w.id_user = e.winner_id
       LEFT JOIN iam.vw_user_profile a ON a.id_user = CASE e.winner_id WHEN e.challenger_id THEN e.challenged_id ELSE e.challenger_id END`, [botId]);
    return result.rows.map((row) => ({
      chatId: row.chatId, ...(row.messageId ? { messageId: row.messageId } : {}),
      text: row.waiterId
        ? phrase('abandoned', { waiter: mention(row.waiterId, row.waiterName), abandoner: mention(row.abandonerId, row.abandonerName) })
        : `⏰ <b>Duelo expirado!</b>\n\n${phrase('forgotten')}`,
    }));
  }

  async stats(session: Session): Promise<Reply> {
    const communityId = this.requireGroup(session);
    const [{ rows: [totals] }, { rows: players }] = await Promise.all([
      pool.query(
        `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status = 'finished')::int AS completed, COUNT(*) FILTER (WHERE status = 'cancelled')::int AS abandoned
         FROM gamification.tb_duel d WHERE fk_id_comunidade = $1 AND ${ON_TODAY}`, [communityId]),
      pool.query(
        `SELECT p.telegram_id::float8 AS "telegramId", p.name, COUNT(*)::int AS duels, COUNT(*) FILTER (WHERE d.winner_id = p.id_user)::int AS wins,
                COUNT(*) FILTER (WHERE d.status = 'cancelled' AND d.winner_id IS DISTINCT FROM p.id_user)::int AS fled
         FROM gamification.tb_duel d JOIN iam.vw_user_profile p ON p.id_user IN (d.challenger_id, d.challenged_id)
         WHERE d.fk_id_comunidade = $1 AND ${ON_TODAY} GROUP BY p.telegram_id, p.name ORDER BY duels DESC, p.name`, [communityId]),
    ]);
    const title = '📊 <b>Estatísticas de X1 do dia:</b>\n\n';
    if (!totals.total) return text(`${title}🤷‍♂️ Nenhum duelo foi iniciado hoje ainda!\n💥 Use /x1 em resposta à mensagem de alguém para começar as estatísticas!`);
    const rate = (count: number) => ((count / totals.total) * 100).toFixed(1);
    const person = (player: { telegramId: number; name: string }) => mention(player.telegramId, player.name);
    const top = (key: 'wins' | 'fled') => players.reduce((best, player) => player[key] > best[key] ? player : best);
    const champion = top('wins');
    const runaway = top('fled');
    const completion = Number(rate(totals.completed));
    const tip = completion >= 80 ? `Excelente! ${completion}% dos duelos foram concluídos! 🎉`
      : completion >= 60 ? `Boa participação! ${completion}% dos duelos foram concluídos! 👍`
        : `Muitas fugas hoje! Apenas ${completion}% dos duelos foram concluídos. 😅`;
    return text([
      `${title}🎯 <b>Números Gerais:</b>\n• Duelos iniciados: <b>${totals.total}</b>\n• Concluídos: <b>${totals.completed}</b> (${rate(totals.completed)}%)\n`
        + `• Abandonados: <b>${totals.abandoned}</b> (${rate(totals.abandoned)}%)`,
      champion.wins ? `🏆 <b>Campeão do dia:</b>\n${person(champion)} – ${champion.wins} vitória(s)` : '',
      runaway.fled ? `🏃‍♂️ <b>Rei da fuga:</b>\n${person(runaway)} – ${runaway.fled} fuga(s)` : '',
      `⚡ <b>Mais ativos:</b>\n${players.slice(0, 5).map((player, index) => `${medal(index)} ${person(player)} – ${player.duels} duelo(s)`).join('\n')}`,
      `👥 <b>Participação:</b>\n• Jogadores únicos: <b>${players.length}</b>\n• Média de duelos por jogador: <b>${((totals.total * 2) / players.length).toFixed(1)}</b>`,
      totals.completed ? `💡 <b>Dica:</b> ${tip}` : '',
      '🔄 <i>As estatísticas resetam todo dia à meia-noite!</i>',
    ].filter(Boolean).join('\n\n'));
  }

  private requireGroup(session: Session): string {
    if (!session.communityId) throw new Notice('⚠️ O X1 só funciona em grupos!');
    return session.communityId;
  }
}

/** Quem usou /tryhardme hoje pode cair no lobby especial; fora dele, há 5% de crítico e 10% de falha. */
function resolve(first: Player, second: Player): { winnerId: string | null; message: string } {
  const lucky = () => randomInt(2) ? [first, second] : [second, first];
  const result = ([winner, loser]: Player[], kind: keyof typeof X1_PHRASES, values = {}) =>
    ({ winnerId: winner.id, message: phrase(kind, { winner: tag(winner), loser: tag(loser), ...values }) });

  if (first.tryhard !== null && second.tryhard !== null && randomInt(2)) {
    const [winner, loser] = lucky();
    const bonus = result([winner, loser], 'bonus', {
      winnerTryhard: winner.tryhard!, winnerBanana: 100 - winner.tryhard!, loserTryhard: loser.tryhard!, loserBanana: 100 - loser.tryhard! });
    return { ...bonus, message: `🎉 <b>LOBBY ESPECIAL ATIVADO!</b> 🎉\n${bonus.message}` };
  }
  const luck = randomInt(100);
  if (luck < 15) return result(lucky(), luck < 5 ? 'critical' : 'fail');
  if (first.move === second.move) return { winnerId: null, message: phrase('tie', { player1: tag(first), player2: tag(second) }) };
  const winner = BEATS[first.move!] === second.move ? first : second;
  return result([winner, winner === first ? second : first], winner.move!);
}
