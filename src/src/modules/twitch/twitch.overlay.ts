import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { Card, findCards } from '../fortcards/fortcards.cards';
import { COINS } from '../fortcards/fortcards.config';
import type { PackCoin } from '../fortcards/fortcards.draw';
import { fortcardsEffects, receiveMoments } from '../fortcards/fortcards.effects';
import { fortcardsPacks } from '../fortcards/fortcards.packs';
import { siteCard } from '../fortcards/fortcards.site';

const BATCH = 20;
const TESTS_PER_MINUTE = 20;
interface Event { id: number; coin: PackCoin; cardId: number; amount: number; viewer: string; isTest: boolean }

/** Pacotinho, efeito e card como no site, para o overlay tocar. */
async function received({ coin, amount }: Event, card: Card) {
  const [effect, opening] = await Promise.all([fortcardsEffects.pick(receiveMoments(card, amount)), fortcardsPacks.opening(coin, 1, { min: 1, max: 1 })]);
  return { card: siteCard(card), amount, effect, gainedStar: false, quests: [], ...opening };
}

/** O que chegou depois de `after`. Sem ele, só a posição atual: um overlay que acaba de abrir não repete cards antigos. */
export async function overlayFeed(token: string, after?: number) {
  const channel = (await pool.query(
    `SELECT fk_id_user AS id, overlay_seen_at IS NULL OR overlay_seen_at < NOW() - INTERVAL '1 minute' AS "isStale" FROM gamification.tb_fortcards_streamer WHERE overlay_token = $1 AND status <> 'disconnected'`, [token])).rows[0];
  if (!channel) throw new HttpError(404, 'Este endereço do overlay não vale mais. Copie o atual na sua página de streamer.');
  if (channel.isStale) await pool.query('UPDATE gamification.tb_fortcards_streamer SET overlay_seen_at = NOW() WHERE fk_id_user = $1', [channel.id]);
  if (after === undefined) {
    const { rows } = await pool.query('SELECT COALESCE(MAX(id_event), 0)::float8 AS cursor FROM gamification.tb_fortcards_stream_event WHERE fk_id_user = $1', [channel.id]);
    return { cursor: rows[0].cursor as number, events: [] };
  }
  const events = (await pool.query<Event>(
    `SELECT id_event::float8 AS id, coin, fk_id_card AS "cardId", amount, viewer, is_test AS "isTest" FROM gamification.tb_fortcards_stream_event WHERE fk_id_user = $1 AND id_event > $2 ORDER BY id_event LIMIT ${BATCH}`,
    [channel.id, after])).rows;
  if (!events.length) return { cursor: after, events: [] };
  const cards = await findCards([...new Set(events.map(({ cardId }) => cardId))]);
  return {
    cursor: events.at(-1)!.id,
    events: await Promise.all(events.map(async (event) => ({ id: event.id, viewer: event.viewer, isTest: event.isTest, received: await received(event, cards.get(event.cardId)!) }))),
  };
}

/** Toca um card qualquer no overlay. Não gasta a cota e ninguém o recebe. */
export async function testOverlay(userId: string, coin: PackCoin): Promise<void> {
  await transaction(async (client) => {
    // A mesma trava das entregas: os avisos ficam na ordem dos IDs, e o overlay não pula nenhum.
    if (!(await client.query(`SELECT 1 FROM gamification.tb_fortcards_streamer WHERE fk_id_user = $1 AND status <> 'disconnected' FOR UPDATE`, [userId])).rowCount) throw new HttpError(409, 'Conecte o seu canal antes de testar.');
    const recent = (await client.query(`SELECT COUNT(*)::int AS total FROM gamification.tb_fortcards_stream_event WHERE fk_id_user = $1 AND is_test AND created_at > NOW() - INTERVAL '1 minute'`, [userId])).rows[0].total;
    if (recent >= TESTS_PER_MINUTE) throw new HttpError(429, 'Muitos testes seguidos. Espere um minuto.');
    const added = await client.query(
      `INSERT INTO gamification.tb_fortcards_stream_event (fk_id_user, coin, fk_id_card, amount, viewer, is_test)
       SELECT $1, $2, id_card, 1, 'Espectador de teste', TRUE FROM gamification.tb_fortcards_card WHERE status = 'available' AND source = ANY($3::text[]) ORDER BY RANDOM() LIMIT 1`, [userId, coin, COINS[coin].sources]);
    if (!added.rowCount) throw new HttpError(409, 'Ainda não há cards liberados neste pacotinho.');
  });
}

/** O overlay consulta a cada poucos segundos: um dia de histórico já é de sobra. */
export async function clearOldEvents(): Promise<void> {
  await pool.query(`DELETE FROM gamification.tb_fortcards_stream_event WHERE created_at < NOW() - INTERVAL '1 day'`);
}
