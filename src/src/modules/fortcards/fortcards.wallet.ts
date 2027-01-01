import { PoolClient } from 'pg';
import { pool } from '../../infra/database/postgres.config';
import { Queryable, transaction } from '../../infra/database/transaction';
import { Notice } from '../fortme/fortme.session';
import { isTwitchChat, twitchChatName, twitchChatUrl } from '../twitch/twitch.profile';
import { clubRightsService } from '../vips/club-rights.service';
import { CLUB_ONLY, receiverOf } from './fortcards.audiences';
import { Card, drawCrewCard } from './fortcards.cards';
import { brasiliaDay, brasiliaMonth, Coin, coinName, COINS, FortcardsSettings, freeCouponSlots, readSettings } from './fortcards.config';
import { drawCard } from './fortcards.draw';
import { PackRange, packSize } from './fortcards.pack-cards';
import { notify } from './fortcards.notices';
import { firstText } from './fortcards.quest-rewards';
import { LIVE_QUEST, PROGRESS, Quest, QUEST_DONE, QuestWindow, questWindows, windowJoin, windowValues } from './fortcards.quests';

export interface Player { userId: string; coverId: number | null; coupons: number; stars: number; vbucks: number; hasAlbum: boolean; freeUntil: Date }
export type { Quest } from './fortcards.quests';
export interface PackCard { card: Card; /** Quantas cópias a pessoa passa a ter. */ amount: number }
/** `extras`: os outros cards do mesmo pacotinho, quando o plano da pessoa dá mais de um. `range`: entre quantos o sorteio podia dar. */
export interface OpenedPack extends PackCard { extras: PackCard[]; range: PackRange; player: Player; gainedStar: boolean; quests: Quest[] }

const PLAYER = `SELECT fk_id_user AS "userId", fk_id_cover AS "coverId", coupons, stars, vbucks, album_at IS NOT NULL AS "hasAlbum", free_until AS "freeUntil"
  FROM gamification.tb_fortcards_player WHERE fk_id_user = $1`;
const chatFrom = (chat: string) => `FROM community.tb_comunidade c WHERE c.platform = 'telegram' AND (c.platform_id = ${chat} OR '@' || LOWER(c.username) = LOWER(${chat})) LIMIT 1`;
/** Nome e link de um canal ou grupo. `chat` é a coluna com o @usuario ou o ID do Telegram, ou com `twitch:<ID>`. */
export const chatName = (chat: string) => `CASE WHEN ${isTwitchChat(chat)} THEN ${twitchChatName(chat)} ELSE COALESCE((SELECT c.name ${chatFrom(chat)}), ${chat}) END`;
/** Um canal sem @ só tem link pelo convite salvo no painel. O convite do grupo exclusivo do Clubinho nunca sai daqui. */
export const chatUrl = (chat: string) => `CASE WHEN ${isTwitchChat(chat)} THEN ${twitchChatUrl(chat)} ELSE COALESCE((SELECT COALESCE('https://t.me/' || c.username, CASE WHEN NOT c.is_vip THEN c.invite_link END) ${chatFrom(chat)}),
           CASE WHEN ${chat} LIKE '@%' THEN 'https://t.me/' || SUBSTRING(${chat} FROM 2) END) END`;
export const questColumns = (chat = 'q.chat') => `q.id_quest AS id, q.kind, q.title, q.description, q.target, ${chat} AS chat, q.reward_coin AS "rewardCoin", q.reward_amount AS "rewardAmount",
  q.first_count AS "firstCount", GREATEST(q.first_count - q.first_given, 0) AS "firstLeft", q.first_coin AS "firstCoin", q.first_amount AS "firstAmount",
  q.repeat_unit AS "repeatUnit", q.repeat_every AS "repeatEvery", q.starts_at AS "startsAt", q.ends_at AS "endsAt",
  ${chatName(chat)} AS "chatName", ${chatUrl(chat)} AS "chatUrl"`;
const NO_ALBUM = '📔 Você ainda não tem um álbum. Envie /capa no privado para escolher a capa e criar o seu!';

export async function findPlayer(userId: string, db: Queryable = pool): Promise<Player | null> {
  return (await db.query<Player>(PLAYER, [userId])).rows[0] ?? null;
}

interface CreditOptions { reference?: string | null; note?: string | null; authorId?: string | null }
type Origin = 'start' | 'free' | 'card' | 'daily' | 'quest' | 'bonus' | 'shop' | 'reset' | 'left' | 'back' | 'fix' | 'game';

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
  await collectOwed(client, userId);
  const quests = await completeQuests(client, userId);
  return { player: (await findPlayer(userId, client))!, isNew: Boolean(created.rowCount), quests };
}

/** Quem saiu de um canal depois de gastar a recompensa paga o que faltou com o que ganhar (`fortcards.membership.ts`). */
async function collectOwed(client: PoolClient, userId: string): Promise<void> {
  const debts = (await client.query<{ questId: number; title: string; coin: Coin; owed: number }>(
    `SELECT q.id_quest AS "questId", q.title, s.coin, d.owed FROM gamification.tb_fortcards_quest_done d JOIN gamification.tb_fortcards_quest q ON q.id_quest = d.fk_id_quest
     JOIN gamification.tb_fortcards_statement s ON s.fk_id_user = d.fk_id_user AND s.origin = 'quest' AND s.reference = q.id_quest::text WHERE d.fk_id_user = $1 AND d.owed > 0 ORDER BY q.id_quest`, [userId])).rows;
  for (const { questId, title, coin, owed } of debts) {
    const taken = Math.min(owed, (await lockPlayer(client, userId))[COINS[coin].column]);
    if (!taken) continue;
    await credit(client, userId, coin, -taken, 'left', { reference: String(questId), note: title });
    await client.query('UPDATE gamification.tb_fortcards_quest_done SET taken = taken + $3, owed = owed - $3 WHERE fk_id_user = $1 AND fk_id_quest = $2', [userId, questId, taken]);
  }
}

/** `quests` são as missões pagas agora: quem chama precisa mostrá-las. Sem onde mostrar, use `visit`. */
export async function openAccount(userId: string): Promise<{ player: Player; isNew: boolean; quests: Quest[] }> {
  const settings = await readSettings();
  return transaction((client) => enter(client, userId, settings));
}

/** O mesmo, para as telas que não listam missões concluídas: o crédito vira uma notificação, em vez de aparecer no saldo sem explicação. */
export async function visit(userId: string): Promise<Player> {
  const settings = await readSettings();
  return transaction(async (client) => {
    const { player, quests } = await enter(client, userId, settings);
    await notifyQuests(client, userId, quests);
    return player;
  });
}

/** Cada período de uma missão que se repete é pago uma vez; as outras, uma vez só. */
const questReference = (quest: Quest, windows: Map<number, QuestWindow>) => quest.repeatUnit ? `${quest.id}@${windows.get(quest.id)!.since!.toISOString()}` : String(quest.id);

/** Credita as missões que a pessoa já cumpriu. As de ficar num canal só entram com a conferência feita no Telegram ou na Twitch. */
export async function completeQuests(client: PoolClient, userId: string, joinedChats: string[] = []): Promise<Quest[]> {
  const windows = await questWindows(client);
  const ready = await client.query<Quest>(
    `SELECT ${questColumns()}, d.first_at IS NOT NULL AS "isFirst" FROM gamification.tb_fortcards_quest q JOIN gamification.tb_fortcards_player p ON p.fk_id_user = $1 ${windowJoin('$3', '$4')}
     LEFT JOIN gamification.tb_fortcards_quest_done d ON d.fk_id_quest = q.id_quest AND d.fk_id_user = $1
     WHERE ${LIVE_QUEST} AND NOT ${QUEST_DONE} AND ${PROGRESS} >= q.target ORDER BY q.display_order, q.id_quest`, [userId, joinedChats, ...windowValues(windows)]);
  const done: Quest[] = [];
  for (const quest of ready.rows) {
    const since = quest.repeatUnit ? windows.get(quest.id)!.since : null;
    // Duas pessoas podem concluir juntas: a segunda espera aqui e vê quantos prêmios sobraram.
    const isFirst = !quest.isFirst && quest.firstLeft > 0
      && (await client.query<{ left: number }>('SELECT first_count - first_given AS left FROM gamification.tb_fortcards_quest WHERE id_quest = $1 FOR NO KEY UPDATE', [quest.id])).rows[0]?.left > 0;
    const [coin, amount] = isFirst ? [quest.firstCoin, quest.firstAmount] : [quest.rewardCoin, quest.rewardAmount];
    if (!amount) continue;
    const inserted = await client.query(
      `INSERT INTO gamification.tb_fortcards_quest_done AS d (fk_id_user, fk_id_quest, chat, period_at) VALUES ($1, $2, $3, $4)
       ON CONFLICT (fk_id_user, fk_id_quest) DO UPDATE SET period_at = EXCLUDED.period_at, times = d.times + 1 WHERE COALESCE(d.period_at, d.created_at) < EXCLUDED.period_at`,
      [userId, quest.id, quest.kind === 'join' || quest.kind === 'follow' ? quest.chat : null, since]);
    if (!inserted.rowCount || !await credit(client, userId, coin, amount, 'quest', { reference: questReference(quest, windows), note: quest.title })) continue;
    if (isFirst) {
      await client.query('UPDATE gamification.tb_fortcards_quest SET first_given = first_given + 1 WHERE id_quest = $1', [quest.id]);
      await client.query('UPDATE gamification.tb_fortcards_quest_done SET first_at = NOW() WHERE fk_id_user = $1 AND fk_id_quest = $2', [userId, quest.id]);
    }
    done.push({ ...quest, rewardCoin: coin, rewardAmount: amount, isFirst });
  }
  return done;
}

/** Para o que não tem uma resposta em que caiba "missão concluída", como uma troca aceita por outra pessoa: avisa pela central de notificações. */
export async function completeAndNotify(client: PoolClient, userId: string): Promise<void> {
  await notifyQuests(client, userId, await completeQuests(client, userId));
}

export async function notifyQuests(client: PoolClient, userId: string, quests: Quest[]): Promise<void> {
  if (!quests.length) return;
  await notify(client, 'quest', {
    title: quests.length === 1 ? 'Missão concluída!' : `${quests.length} missões concluídas!`, link: '/conta/missoes',
    body: quests.map((quest) => `${COINS[quest.rewardCoin].icon} ${quest.title}: +${quest.rewardAmount.toLocaleString('pt-BR')} ${coinName(quest.rewardCoin, quest.rewardAmount)}${quest.isFirst ? `. ${firstText(quest)}` : ''}`).join('\n'),
  }, { userId });
}

/** Pacotinhos de cupom abertos hoje, em Brasília, e se a estrela do dia já saiu. */
export async function todayOf(userId: string, db: Queryable = pool): Promise<{ packsToday: number; hasTodayStar: boolean }> {
  const day = brasiliaDay(new Date());
  return (await db.query(
    `SELECT (COUNT(*) FILTER (WHERE origin = 'card' AND coin = 'coupon'))::int AS "packsToday", COUNT(*) FILTER (WHERE origin = 'daily' AND reference = $2::text) > 0 AS "hasTodayStar"
     FROM gamification.tb_fortcards_statement WHERE fk_id_user = $1 AND (created_at AT TIME ZONE 'America/Sao_Paulo')::date = $2::date`, [userId, day])).rows[0];
}

/** Sorteia o conteúdo de um pacotinho, com a quantidade do plano de quem o abre. Cada card é um sorteio à parte: as chances são as mesmas de um pacotinho com um só. */
export async function drawPack(client: PoolClient, userId: string, coin: 'coupon' | 'star'): Promise<{ drawn: Card[]; range: PackRange }> {
  const receiver = await receiverOf(userId, client);
  const { size, range } = await packSize(await clubRightsService.plansWith(userId, 'maisCards', client), coin, client);
  const drawn: Card[] = [];
  for (let left = size; left > 0; left -= 1) drawn.push(await drawCard(coin, receiver, client));
  return { drawn, range };
}

/** Guarda no álbum o que saiu, na ordem do sorteio. */
export async function keepPack(client: PoolClient, userId: string, drawn: Card[]): Promise<PackCard[]> {
  const cards: PackCard[] = [];
  for (const card of drawn) cards.push({ card, amount: await addCard(client, userId, card.id) });
  return cards;
}

/** Abre um pacotinho: gasta a moeda, sorteia e guarda no álbum. Qualquer recusa desfaz tudo. */
export async function openPack(userId: string, coin: 'coupon' | 'star'): Promise<OpenedPack> {
  const settings = await readSettings();
  // Os cupons grátis e a conta valem mesmo que a pessoa ainda não possa abrir o pacotinho.
  const entry = await openAccount(userId);
  return transaction(async (client) => {
    const player = await lockPlayer(client, userId);
    if (!player.hasAlbum) throw new Notice(NO_ALBUM);
    if (player[COINS[coin].column] < 1) {
      const { icon, label } = COINS[coin];
      throw new Notice(`${icon} Você não possui ${label}. ${coin === 'star' ? `Abra ${settings.couponsPerStar} pacotinhos de ${COINS.coupon.label} no mesmo dia para ganhar 1.`
        : settings.freeCouponTimes.length ? `Você ganha mais às ${settings.freeCouponTimes.join(', ')} (horário de Brasília).` : 'Volte mais tarde!'}`);
    }
    const { drawn, range } = await drawPack(client, userId, coin);
    const [first, ...others] = drawn;
    await credit(client, userId, coin, -1, 'card', { reference: String(first.id) });
    if (others.length) {
      await client.query(
        `UPDATE gamification.tb_fortcards_statement SET extra_cards = $2 WHERE id_statement = (SELECT MAX(id_statement) FROM gamification.tb_fortcards_statement WHERE fk_id_user = $1 AND origin = 'card')`,
        [userId, others.map((card) => card.id)]);
    }
    const cards = await keepPack(client, userId, drawn);
    let gainedStar = false;
    if (coin === 'coupon' && player.stars < settings.starLimit) {
      const day = brasiliaDay(new Date());
      const { packsToday } = await todayOf(userId, client);
      gainedStar = packsToday >= settings.couponsPerStar && await credit(client, userId, 'star', 1, 'daily', { reference: day });
    }
    const quests = await completeQuests(client, userId);
    return { ...cards[0], extras: cards.slice(1), range, gainedStar, quests: [...entry.quests, ...quests], player: (await findPlayer(userId, client))! };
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
  // O desejo foi atendido.
  await client.query('DELETE FROM gamification.tb_fortcards_wish WHERE fk_id_user = $1 AND fk_id_card = $2', [userId, cardId]);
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
  const entry = await openAccount(userId);
  return transaction(async (client) => {
    const { hasAlbum } = await lockPlayer(client, userId);
    if (coverId !== null && !(await client.query('SELECT 1 FROM gamification.tb_fortcards_cover WHERE id_cover = $1 AND is_active', [coverId])).rowCount) {
      throw new Notice('🖼 Esta capa não está mais disponível. Envie /capa para ver as atuais.');
    }
    await client.query('UPDATE gamification.tb_fortcards_player SET fk_id_cover = $2, album_at = COALESCE(album_at, NOW()) WHERE fk_id_user = $1', [userId, coverId]);
    return { isNewAlbum: !hasAlbum, quests: [...entry.quests, ...await completeQuests(client, userId)] };
  });
}

/** Quem nunca jogou ganha a conta e o álbum aqui: o card não espera uma visita ao site. */
export async function ensureAlbum(userId: string): Promise<void> {
  if ((await visit(userId)).hasAlbum) return;
  const { quests } = await chooseCover(userId, null);
  await transaction((client) => notifyQuests(client, userId, quests));
}
