import { PoolClient } from 'pg';
import { COINS } from './fortcards.config';
import { FOR_TRADE } from './fortcards.wanted';

/**
 * Leva o FortCards da conta criada só pelo Google para a do Telegram, dentro da transação de quem chama.
 * O que se ganha uma vez só (boas-vindas, estrela do dia, missão) e já foi pago à outra conta não conta em dobro.
 */
export async function mergeFortcards(client: PoolClient, from: string, into: string): Promise<void> {
  await client.query(
    `INSERT INTO gamification.tb_fortcards_audience_member (fk_id_audience, fk_id_user, created_at)
     SELECT fk_id_audience, $2, created_at FROM gamification.tb_fortcards_audience_member WHERE fk_id_user = $1 ON CONFLICT DO NOTHING`, [from, into]);
  await client.query('DELETE FROM gamification.tb_fortcards_audience_member WHERE fk_id_user = $1', [from]);
  const moved = await client.query(
    `INSERT INTO gamification.tb_fortcards_player AS p (fk_id_user, fk_id_cover, album_at, free_until, created_at)
     SELECT $2, fk_id_cover, album_at, free_until, created_at FROM gamification.tb_fortcards_player WHERE fk_id_user = $1
     ON CONFLICT (fk_id_user) DO UPDATE SET fk_id_cover = COALESCE(p.fk_id_cover, EXCLUDED.fk_id_cover), album_at = LEAST(p.album_at, EXCLUDED.album_at),
       free_until = GREATEST(p.free_until, EXCLUDED.free_until), created_at = LEAST(p.created_at, EXCLUDED.created_at)`, [from, into]);
  if (!moved.rowCount) return;
  const values = [from, into];
  await client.query('SELECT 1 FROM gamification.tb_fortcards_player WHERE fk_id_user = ANY($1::uuid[]) ORDER BY fk_id_user FOR UPDATE', [values]);
  await client.query(
    `DELETE FROM gamification.tb_fortcards_statement s USING gamification.tb_fortcards_statement kept
     WHERE s.fk_id_user = $1 AND kept.fk_id_user = $2 AND s.origin IN ('start', 'daily', 'quest')
       AND (kept.origin, kept.coin, kept.reference) = (s.origin, s.coin, s.reference)`, values);
  // Quem já gastou o crédito repetido ficaria devendo: o saldo para em zero.
  const sum = (coin: string) => `COALESCE(SUM(amount) FILTER (WHERE coin = '${coin}'), 0)::int`;
  await client.query(
    `UPDATE gamification.tb_fortcards_player p SET ${Object.entries(COINS).map(([coin, { column }]) => `${column} = GREATEST(0, p.${column} + extra.${coin})`).join(', ')}
     FROM (SELECT ${Object.keys(COINS).map((coin) => `${sum(coin)} AS ${coin}`).join(', ')} FROM gamification.tb_fortcards_statement WHERE fk_id_user = $1) extra
     WHERE p.fk_id_user = $2`, values);
  await client.query('UPDATE gamification.tb_fortcards_statement SET fk_id_user = $2 WHERE fk_id_user = $1', values);
  await client.query(
    `INSERT INTO gamification.tb_fortcards_album AS a (fk_id_user, fk_id_card, amount, is_for_trade, trade_amount, is_favorite, created_at)
     SELECT $2, fk_id_card, amount, is_for_trade, trade_amount, is_favorite, created_at FROM gamification.tb_fortcards_album WHERE fk_id_user = $1
     ON CONFLICT (fk_id_user, fk_id_card) DO UPDATE SET amount = a.amount + EXCLUDED.amount, is_for_trade = a.is_for_trade OR EXCLUDED.is_for_trade,
       is_favorite = a.is_favorite OR EXCLUDED.is_favorite, trade_amount = NULLIF(${FOR_TRADE} + ${FOR_TRADE.replaceAll('a.', 'EXCLUDED.')}, 0)`, values);
  await client.query(
    `INSERT INTO gamification.tb_fortcards_evolved AS e (fk_id_user, fk_id_card, stage, amount, created_at)
     SELECT $2, fk_id_card, stage, amount, created_at FROM gamification.tb_fortcards_evolved WHERE fk_id_user = $1
     ON CONFLICT (fk_id_user, fk_id_card, stage) DO UPDATE SET amount = e.amount + EXCLUDED.amount`, values);
  await client.query('UPDATE gamification.tb_fortcards_evolution SET fk_id_user = $2 WHERE fk_id_user = $1', values);
  await client.query(
    `INSERT INTO gamification.tb_fortcards_quest_done AS d (fk_id_user, fk_id_quest, created_at, period_at, times)
     SELECT $2, fk_id_quest, created_at, period_at, times FROM gamification.tb_fortcards_quest_done WHERE fk_id_user = $1
     ON CONFLICT (fk_id_user, fk_id_quest) DO UPDATE SET period_at = GREATEST(d.period_at, EXCLUDED.period_at), times = GREATEST(d.times, EXCLUDED.times)`, values);
  // Quem se curtiu com as duas contas não fica curtindo o próprio álbum.
  await client.query(
    `INSERT INTO gamification.tb_fortcards_album_like (fk_id_user, fk_id_owner, created_at)
     SELECT mine.liker, mine.owner, MIN(mine.created_at) FROM (
       SELECT CASE WHEN fk_id_user = $1 THEN $2 ELSE fk_id_user END AS liker, CASE WHEN fk_id_owner = $1 THEN $2 ELSE fk_id_owner END AS owner, created_at
       FROM gamification.tb_fortcards_album_like WHERE $1 IN (fk_id_user, fk_id_owner)) mine
     WHERE mine.liker <> mine.owner GROUP BY 1, 2 ON CONFLICT DO NOTHING`, values);
  await client.query('UPDATE gamification.tb_fortcards_crew_claim SET fk_id_user = $2 WHERE fk_id_user = $1', values);
  await client.query('UPDATE gamification.tb_fortcards_delivery SET fk_id_user = $2 WHERE fk_id_user = $1', values);
  await client.query('UPDATE gamification.tb_fortcards_trade SET fk_id_user = $2 WHERE fk_id_user = $1', values);
  await client.query('UPDATE gamification.tb_fortcards_trade SET fk_id_partner = $2 WHERE fk_id_partner = $1', values);
  await client.query('UPDATE gamification.tb_fortcards_notice SET fk_id_user = $2 WHERE fk_id_user = $1', values);
  await client.query(
    `INSERT INTO gamification.tb_fortcards_notice_target (fk_id_notice, fk_id_user, read_at, bot_status, attempts, next_at, error_message)
     SELECT fk_id_notice, $2, read_at, bot_status, attempts, next_at, error_message FROM gamification.tb_fortcards_notice_target WHERE fk_id_user = $1 ON CONFLICT DO NOTHING`, values);
  await client.query('DELETE FROM gamification.tb_fortcards_player WHERE fk_id_user = $1', [from]);
}
