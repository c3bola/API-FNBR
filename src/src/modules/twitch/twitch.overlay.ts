import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { Card, findCards } from '../fortcards/fortcards.cards';
import { COINS } from '../fortcards/fortcards.config';
import type { PackCoin } from '../fortcards/fortcards.draw';
import { fortcardsEffects, receiveMoments } from '../fortcards/fortcards.effects';
import { fortcardsPacks } from '../fortcards/fortcards.packs';
import { packSize } from '../fortcards/fortcards.pack-cards';
import { siteCard } from '../fortcards/fortcards.site';
import { clubRightsService } from '../vips/club-rights.service';

const BATCH = 20;
const TESTS_PER_MINUTE = 20;
interface Event { id: number; coin: PackCoin; cardId: number; amount: number; viewer: string; isTest: boolean; extras: { cardId: number; amount: number }[]; min: number; max: number }

/** Pacotinho, efeitos e cards como no site, para o overlay tocar. */
async function received({ coin, cardId, amount, extras, min, max }: Event, cards: Map<number, Card>) {
  const arrival = async (item: { cardId: number; amount: number }) => {
    const card = cards.get(item.cardId)!;
    return { card: siteCard(card), amount: item.amount, effect: await fortcardsEffects.pick(receiveMoments(card, item.amount)) };
  };
  const others = extras.filter((extra) => cards.has(extra.cardId));
  const [first, more, opening] = await Promise.all([arrival({ cardId, amount }), Promise.all(others.map(arrival)), fortcardsPacks.opening(coin, others.length + 1, { min, max })]);
  return { ...first, extras: more, gainedStar: false, quests: [], ...opening };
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
    `SELECT id_event::float8 AS id, coin, fk_id_card AS "cardId", amount, viewer, is_test AS "isTest", extra_cards AS extras, min_cards AS min, max_cards AS max FROM gamification.tb_fortcards_stream_event WHERE fk_id_user = $1 AND id_event > $2 ORDER BY id_event LIMIT ${BATCH}`,
    [channel.id, after])).rows;
  if (!events.length) return { cursor: after, events: [] };
  const cards = await findCards([...new Set(events.flatMap(({ cardId, extras }) => [cardId, ...extras.map((extra) => extra.cardId)]))]);
  return {
    cursor: events.at(-1)!.id,
    events: await Promise.all(events.map(async (event) => ({ id: event.id, viewer: event.viewer, isTest: event.isTest, received: await received(event, cards) }))),
  };
}

/** Toca um pacotinho qualquer no overlay, com a quantidade de cards do plano do próprio streamer. Não gasta a cota e ninguém recebe nada. */
export async function testOverlay(userId: string, coin: PackCoin): Promise<void> {
  await transaction(async (client) => {
    // A mesma trava das entregas: os avisos ficam na ordem dos IDs, e o overlay não pula nenhum.
    if (!(await client.query(`SELECT 1 FROM gamification.tb_fortcards_streamer WHERE fk_id_user = $1 AND status <> 'disconnected' FOR UPDATE`, [userId])).rowCount) throw new HttpError(409, 'Conecte o seu canal antes de testar.');
    const recent = (await client.query(`SELECT COUNT(*)::int AS total FROM gamification.tb_fortcards_stream_event WHERE fk_id_user = $1 AND is_test AND created_at > NOW() - INTERVAL '1 minute'`, [userId])).rows[0].total;
    if (recent >= TESTS_PER_MINUTE) throw new HttpError(429, 'Muitos testes seguidos. Espere um minuto.');
    const { size, range } = await packSize(await clubRightsService.plansWith(userId, 'maisCards', client), coin, client);
    const [first, ...extras] = (await client.query<{ id: number }>(
      `SELECT id_card AS id FROM gamification.tb_fortcards_card WHERE status = 'available' AND source = ANY($1::text[]) ORDER BY RANDOM() LIMIT $2`, [COINS[coin].sources, size])).rows;
    if (!first) throw new HttpError(409, 'Ainda não há cards liberados neste pacotinho.');
    await client.query(
      `INSERT INTO gamification.tb_fortcards_stream_event (fk_id_user, coin, fk_id_card, amount, viewer, is_test, extra_cards, min_cards, max_cards) VALUES ($1, $2, $3, 1, 'Espectador de teste', TRUE, $4, $5, $6)`,
      [userId, coin, first.id, JSON.stringify(extras.map(({ id }) => ({ cardId: id, amount: 1 }))), range.min, range.max]);
  });
}

/** O overlay consulta a cada poucos segundos: um dia de histórico já é de sobra. */
export async function clearOldEvents(): Promise<void> {
  await pool.query(`DELETE FROM gamification.tb_fortcards_stream_event WHERE created_at < NOW() - INTERVAL '1 day'`);
}
