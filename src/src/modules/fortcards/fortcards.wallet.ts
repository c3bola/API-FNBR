import { PoolClient } from 'pg';
import { pool } from '../../infra/database/postgres.config';
import { Queryable, transaction } from '../../infra/database/transaction';
import { callGateway } from '../../shared/gateway-client';
import { Notice } from '../fortme/fortme.session';
import { clubRightsService } from '../vips/club-rights.service';
import { CLUB_ONLY, receiverOf } from './fortcards.audiences';
import { Card, drawCrewCard } from './fortcards.cards';
import { brasiliaDay, brasiliaMonth, Coin, COINS, FortcardsSettings, freeCouponSlots, readSettings, Source } from './fortcards.config';
import { drawCard } from './fortcards.draw';

const MEMBERSHIP_TIMEOUT_MS = 5_000;

export interface Player { userId: string; coverId: number | null; coupons: number; stars: number; vbucks: number; hasAlbum: boolean; freeUntil: Date }
export interface Quest {
  id: number; kind: 'start' | 'album' | 'cards' | 'star' | 'join'; title: string; description: string; target: number; chat: string | null; chatName: string | null; chatUrl: string | null; rewardCoin: Coin; rewardAmount: number;
}
export interface OpenedPack { card: Card; amount: number; player: Player; gainedStar: boolean; quests: Quest[] }

const PLAYER = `SELECT fk_id_user AS "userId", fk_id_cover AS "coverId", coupons, stars, vbucks, album_at IS NOT NULL AS "hasAlbum", free_until AS "freeUntil"
  FROM gamification.tb_fortcards_player WHERE fk_id_user = $1`;
const CHAT = `FROM community.tb_comunidade c WHERE c.platform = 'telegram' AND (c.platform_id = q.chat OR '@' || LOWER(c.username) = LOWER(q.chat)) LIMIT 1`;
/** Um canal sem @ só tem link pelo convite salvo no painel. O convite do grupo exclusivo do Clubinho nunca sai daqui. */
const QUEST = `q.id_quest AS id, q.kind, q.title, q.description, q.target, q.chat, q.reward_coin AS "rewardCoin", q.reward_amount AS "rewardAmount",
  COALESCE((SELECT c.name ${CHAT}), q.chat) AS "chatName",
  COALESCE((SELECT COALESCE('https://t.me/' || c.username, CASE WHEN NOT c.is_vip THEN c.invite_link END) ${CHAT}),
           CASE WHEN q.chat LIKE '@%' THEN 'https://t.me/' || SUBSTRING(q.chat FROM 2) END) AS "chatUrl"`;
const NO_ALBUM = '📔 Você ainda não tem um álbum. Envie /capa no privado para escolher a capa e criar o seu!';

export async function findPlayer(userId: string, db: Queryable = pool): Promise<Player | null> {
  return (await db.query<Player>(PLAYER, [userId])).rows[0] ?? null;
}

interface CreditOptions { reference?: string | null; note?: string | null; authorId?: string | null }
type Origin = 'start' | 'free' | 'card' | 'daily' | 'quest' | 'bonus' | 'shop' | 'reset';

/** Lançamento e saldo na mesma transação. `false` quando este crédito único já tinha sido dado. */
export async function credit(client: PoolClient, userId: string, coin: Coin, amount: number, origin: Origin, options: CreditOptions = {}): Promise<boolean> {
  const inserted = await client.query(
    `INSERT INTO gamification.tb_fortcards_statement (fk_id_user, coin, amount, origin, reference, note, fk_id_author) VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT DO NOTHING`, [userId, coin, amount, origin, options.reference ?? null, options.note ?? null, options.authorId ?? null]);
  if (!inserted.rowCount) return false;
  const { column } = COINS[coin];
  await client.query(`UPDATE gamification.tb_fortcards_player SET ${column} = ${column} + $2 WHERE fk_id_user = $1`, [userId, amount]);
  return true;
}

/** Trava a pessoa até o fim da transação: dois pedidos ao mesmo tempo não gastam o mesmo cupom. */
export async function lockPlayer(client: PoolClient, userId: string): Promise<Player> {
  const player = (await client.query<Player>(`${PLAYER} FOR UPDATE`, [userId])).rows[0];
  if (!player) throw new Notice('👋 Envie /start no privado do bot para começar a sua coleção.');
  return player;
}

/** Cria a conta no primeiro uso, com os cupons de boas-vindas, e entrega os cupons grátis que venceram desde a última visita. */
async function enter(client: PoolClient, userId: string, settings: FortcardsSettings): Promise<{ player: Player; isNew: boolean; quests: Quest[] }> {
  const created = await client.query('INSERT INTO gamification.tb_fortcards_player (fk_id_user) VALUES ($1) ON CONFLICT DO NOTHING', [userId]);
  if (created.rowCount && settings.startCoupons) await credit(client, userId, 'coupon', settings.startCoupons, 'start', { reference: 'boas-vindas' });
  const player = await lockPlayer(client, userId);
  const now = new Date();
  const slots = freeCouponSlots(settings.freeCouponTimes, player.freeUntil, now);
  if (slots) {
    const amount = Math.min(slots, settings.couponLimit - player.coupons);
    if (amount > 0) await credit(client, userId, 'coupon', amount, 'free', { reference: now.toISOString() });
    await client.query('UPDATE gamification.tb_fortcards_player SET free_until = $2 WHERE fk_id_user = $1', [userId, now]);
  }
  const quests = await completeQuests(client, userId);
  return { player: (await findPlayer(userId, client))!, isNew: Boolean(created.rowCount), quests };
}

export async function openAccount(userId: string): Promise<{ player: Player; isNew: boolean; quests: Quest[] }> {
  const settings = await readSettings();
  return transaction((client) => enter(client, userId, settings));
}

/** Credita as missões que a pessoa já cumpriu. As de participar de um canal só entram com a conferência feita no Telegram. */
export async function completeQuests(client: PoolClient, userId: string, joinedChats: string[] = []): Promise<Quest[]> {
  const ready = await client.query<Quest>(
    `SELECT ${QUEST} FROM gamification.tb_fortcards_quest q JOIN gamification.tb_fortcards_player p ON p.fk_id_user = $1
     WHERE q.is_active AND NOT EXISTS (SELECT 1 FROM gamification.tb_fortcards_quest_done d WHERE d.fk_id_quest = q.id_quest AND d.fk_id_user = $1)
       AND CASE q.kind
         WHEN 'start' THEN TRUE
         WHEN 'album' THEN p.album_at IS NOT NULL
         WHEN 'cards' THEN (SELECT COUNT(*) FROM gamification.tb_fortcards_album a WHERE a.fk_id_user = $1) >= q.target
         WHEN 'star' THEN EXISTS (SELECT 1 FROM gamification.tb_fortcards_statement s WHERE s.fk_id_user = $1 AND s.origin = 'card' AND s.coin = 'star')
         ELSE q.chat = ANY($2::text[]) END
     ORDER BY q.display_order, q.id_quest`, [userId, joinedChats]);
  const done: Quest[] = [];
  for (const quest of ready.rows) {
    const inserted = await client.query('INSERT INTO gamification.tb_fortcards_quest_done (fk_id_user, fk_id_quest) VALUES ($1, $2) ON CONFLICT DO NOTHING', [userId, quest.id]);
    if (inserted.rowCount && await credit(client, userId, quest.rewardCoin, quest.rewardAmount, 'quest', { reference: String(quest.id), note: quest.title })) done.push(quest);
  }
  return done;
}

/** Confere os canais no Telegram, pelo gateway, e devolve todas as missões com a situação de cada uma. */
export async function reviewQuests(botId: string, telegramUserId: number | null, userId: string): Promise<{ completed: Quest[]; quests: (Quest & { isDone: boolean })[] }> {
  await openAccount(userId);
  const pending = await pool.query<{ chat: string }>(
    `SELECT DISTINCT q.chat FROM gamification.tb_fortcards_quest q WHERE q.is_active AND q.kind = 'join'
       AND NOT EXISTS (SELECT 1 FROM gamification.tb_fortcards_quest_done d WHERE d.fk_id_quest = q.id_quest AND d.fk_id_user = $1)`, [userId]);
  const chats = pending.rows.map((row) => row.chat);
  // Sem o gateway, as missões de canal só ficam para a próxima conferência.
  const joined = chats.length && telegramUserId ? await callGateway<{ joined: string[] }>(
    `/internal/bots/${encodeURIComponent(botId)}/memberships`, { userId: telegramUserId, chats }, MEMBERSHIP_TIMEOUT_MS).then((result) => result.joined, () => []) : [];
  const completed = joined.length ? await transaction(async (client) => {
    await lockPlayer(client, userId);
    return completeQuests(client, userId, joined);
  }) : [];
  const quests = await pool.query(
    `SELECT ${QUEST}, d.fk_id_user IS NOT NULL AS "isDone" FROM gamification.tb_fortcards_quest q
     LEFT JOIN gamification.tb_fortcards_quest_done d ON d.fk_id_quest = q.id_quest AND d.fk_id_user = $1 WHERE q.is_active ORDER BY q.display_order, q.id_quest`, [userId]);
  return { completed, quests: quests.rows };
}

/** Pacotinhos de cupom abertos hoje, em Brasília, e se a estrela do dia já saiu. */
export async function todayOf(userId: string, db: Queryable = pool): Promise<{ packsToday: number; hasTodayStar: boolean }> {
  const day = brasiliaDay(new Date());
  return (await db.query(
    `SELECT (COUNT(*) FILTER (WHERE origin = 'card' AND coin = 'coupon'))::int AS "packsToday", COUNT(*) FILTER (WHERE origin = 'daily' AND reference = $2::text) > 0 AS "hasTodayStar"
     FROM gamification.tb_fortcards_statement WHERE fk_id_user = $1 AND (created_at AT TIME ZONE 'America/Sao_Paulo')::date = $2::date`, [userId, day])).rows[0];
}

/** Abre um pacotinho: gasta a moeda, sorteia e guarda no álbum. Qualquer recusa desfaz tudo. */
export async function openPack(userId: string, coin: 'coupon' | 'star'): Promise<OpenedPack> {
  const settings = await readSettings();
  const source: Source = coin === 'star' ? 'battlepass' : 'itemshop';
  // Os cupons grátis e a conta valem mesmo que a pessoa ainda não possa abrir o pacotinho.
  const entry = await openAccount(userId);
  return transaction(async (client) => {
    const player = await lockPlayer(client, userId);
    if (!player.hasAlbum) throw new Notice(NO_ALBUM);
    if (player[COINS[coin].column] < 1) {
      throw new Notice(coin === 'star'
        ? `⭐️ Você não possui Estrela de batalha. Abra ${settings.couponsPerStar} pacotinhos no mesmo dia para ganhar uma.`
        : `🎟 Você não possui Cupom de skin. ${settings.freeCouponTimes.length ? `Novos cupons chegam às ${settings.freeCouponTimes.join(', ')} (horário de Brasília).` : 'Volte mais tarde!'}`);
    }
    const card = await drawCard(source, await receiverOf(userId, client), client);
    await credit(client, userId, coin, -1, 'card', { reference: String(card.id) });
    const amount = await addCard(client, userId, card.id);
    let gainedStar = false;
    if (coin === 'coupon' && player.stars < settings.starLimit) {
      const day = brasiliaDay(new Date());
      const { packsToday } = await todayOf(userId, client);
      gainedStar = packsToday >= settings.couponsPerStar && await credit(client, userId, 'star', 1, 'daily', { reference: day });
    }
    const quests = await completeQuests(client, userId);
    return { card, amount, gainedStar, quests: [...entry.quests, ...quests], player: (await findPlayer(userId, client))! };
  });
}

const NO_CARDS = '💎 O seu plano do Clubinho não inclui as skins do Clube. Fale com a equipe para mudar de plano.';

/** Quantas skins do Clube a pessoa já recebeu neste mês. */
export async function crewClaims(userId: string, db: Queryable = pool): Promise<number> {
  return (await db.query('SELECT COUNT(*)::int AS total FROM gamification.tb_fortcards_crew_claim WHERE fk_id_user = $1 AND month = $2', [userId, brasiliaMonth(new Date())])).rows[0].total;
}

/** A skin do Clube do mês: não gasta moeda, só a cota do plano de quem assina (benefício `receberCards`). Primeiro saem as que a pessoa ainda não tem. */
export async function claimCrewCard(userId: string): Promise<{ card: Card; amount: number; remaining: number; quests: Quest[] }> {
  const rights = await clubRightsService.of(userId);
  if (!rights || rights.isSuspended) throw new Notice(CLUB_ONLY);
  const { cardQuota } = rights;
  if (!cardQuota) throw new Notice(NO_CARDS);
  const entry = await openAccount(userId);
  return transaction(async (client) => {
    const player = await lockPlayer(client, userId);
    if (!player.hasAlbum) throw new Notice(NO_ALBUM);
    const claimed = await crewClaims(userId, client);
    if (claimed >= cardQuota) {
      throw new Notice(cardQuota === 1 ? '💎 Você já recebeu a skin do Clube deste mês. A próxima chega no dia 1º!' : `💎 Você já recebeu as ${cardQuota} skins do Clube deste mês. As próximas chegam no dia 1º!`);
    }
    const card = await drawCrewCard(await receiverOf(userId, client), client);
    await client.query('INSERT INTO gamification.tb_fortcards_crew_claim (fk_id_user, fk_id_card, month) VALUES ($1, $2, $3)', [userId, card.id, brasiliaMonth(new Date())]);
    const amount = await addCard(client, userId, card.id);
    const quests = await completeQuests(client, userId);
    return { card, amount, remaining: cardQuota - claimed - 1, quests: [...entry.quests, ...quests] };
  });
}

/** Devolve quantos a pessoa passa a ter. */
export async function addCard(client: PoolClient, userId: string, cardId: number, copies = 1): Promise<number> {
  const result = await client.query(
    `INSERT INTO gamification.tb_fortcards_album AS a (fk_id_user, fk_id_card, amount) VALUES ($1, $2, $3)
     ON CONFLICT (fk_id_user, fk_id_card) DO UPDATE SET amount = a.amount + EXCLUDED.amount RETURNING amount`, [userId, cardId, copies]);
  return result.rows[0].amount;
}

/** `false` se a pessoa não tem mais o card. Quem já o evoluiu fica com zero cópias, e o card continua no álbum. */
export async function removeCard(client: PoolClient, userId: string, cardId: number): Promise<boolean> {
  const values = [userId, cardId];
  const reduced = await client.query(`UPDATE gamification.tb_fortcards_album SET amount = amount - 1 WHERE fk_id_user = $1 AND fk_id_card = $2
    AND (amount > 1 OR (amount = 1 AND EXISTS (SELECT 1 FROM gamification.tb_fortcards_evolved WHERE fk_id_user = $1 AND fk_id_card = $2)))`, values);
  if (reduced.rowCount) return true;
  return Boolean((await client.query('DELETE FROM gamification.tb_fortcards_album WHERE fk_id_user = $1 AND fk_id_card = $2 AND amount = 1', values)).rowCount);
}

/** Escolher a primeira capa cria o álbum. Sem nenhuma capa cadastrada, ele nasce sem capa. */
export async function chooseCover(userId: string, coverId: number | null): Promise<{ isNewAlbum: boolean; quests: Quest[] }> {
  await openAccount(userId);
  return transaction(async (client) => {
    const { hasAlbum } = await lockPlayer(client, userId);
    if (coverId !== null && !(await client.query('SELECT 1 FROM gamification.tb_fortcards_cover WHERE id_cover = $1 AND is_active', [coverId])).rowCount) {
      throw new Notice('🖼 Esta capa não está mais disponível. Envie /capa para ver as atuais.');
    }
    await client.query('UPDATE gamification.tb_fortcards_player SET fk_id_cover = $2, album_at = COALESCE(album_at, NOW()) WHERE fk_id_user = $1', [userId, coverId]);
    return { isNewAlbum: !hasAlbum, quests: await completeQuests(client, userId) };
  });
}
