import { PoolClient } from 'pg';
import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { Notice } from '../fortme/fortme.session';
import { requireTradable } from './fortcards.audiences';
import { Card, findCards } from './fortcards.cards';
import { readSettings } from './fortcards.config';
import { notify } from './fortcards.notices';
import { qualify } from './fortcards.qualify';
import { requireQuota, TradeMode } from './fortcards.quota';
import { addCard, completeAndNotify, removeCard } from './fortcards.wallet';
import { alertWishes } from './fortcards.wishes';

const MAX_OPEN_OFFERS = 5;
/** Propostas diretas esperando resposta ao mesmo tempo. */
const MAX_OPEN_DIRECT = 5;

export interface Trader { userId: string; name: string; telegramId: number | null }
export interface Trade { id: string; kind: 'direct' | 'offer'; status: 'draft' | 'open' | 'done' | 'cancelled'; owner: Trader; partner: Trader | null; give: Card[]; take: Card[]; isExpired: boolean;
  /** Quem abriu só disse o que quer. `give` fica vazio até alguém escolher o card. */
  isWanted: boolean;
  /** Num pedido em aberto, quantos cards quem aceita pode escolher, no máximo. */
  giveLimit: number;
  /** Oferta que esta troca quer negociar: uma contraproposta, enviada a quem publicou. */
  counterOf: string | null }

/** `x3`, `3x` ou `até 3`, no lugar dos meus cards: quantos eu aceito entregar pelo que pedi. */
const GIVE_LIMIT = /^(?:x\s*(\d{1,2})|(\d{1,2})\s*x|at[eé]\s*(\d{1,2}))$/i;

/**
 * `/trocar 123,321 > 32,15`: os meus, o sinal e os da outra pessoa. Sem os meus (`> 32`), quem aceita escolhe o que recebe: um card ou,
 * com `x3 > 32`, até três. `maxGive` é o maior número aceito nesse caso.
 */
export function parseTrade(input: string, maxCards: number, maxGive = maxCards): { give: number[]; take: number[]; giveLimit: number } | null {
  const sides = input.split('>');
  if (sides.length !== 2) return null;
  const limit = GIVE_LIMIT.exec(sides[0].trim())?.slice(1).find(Boolean);
  const giveLimit = Number(limit ?? 1);
  const [give, take] = sides.map((side, index) => (index || (side.trim() !== '?' && !limit) ? side : '').split(/[\s,;]+/).filter(Boolean));
  if (![...give, ...take].every((id) => /^\d{1,9}$/.test(id)) || !take.length) return null;
  if (!give.length && take.length > 1) throw new Notice('🙋 Para deixar em aberto o que você entrega, peça um card só.');
  if (giveLimit < 1 || giveLimit > maxGive) throw new Notice(`🙋 Num pedido em aberto você pode entregar de 1 a ${maxGive} card${maxGive > 1 ? 's' : ''}.`);
  if (Math.max(give.length, take.length) > maxCards) throw new Notice(`🔁 Cada lado da troca pode ter até ${maxCards} card${maxCards > 1 ? 's' : ''}.`);
  const ids = [...give, ...take].map(Number);
  if (new Set(ids).size !== ids.length) throw new Notice('🔁 O mesmo card não pode aparecer duas vezes na troca.');
  return { give: give.map(Number), take: take.map(Number), giveLimit };
}

export async function loadTrade(id: string, client: PoolClient): Promise<Trade> {
  const person = (alias: string) => `CASE WHEN ${alias}.id_user IS NULL THEN NULL ELSE json_build_object('userId', ${alias}.id_user, 'name', ${alias}.name, 'telegramId', ${alias}.telegram_id) END`;
  // A oferta negociada é travada antes da contraproposta: quem fecha uma das duas mexe na outra, e a ordem é sempre esta.
  await client.query('SELECT 1 FROM gamification.tb_fortcards_trade WHERE id_trade = (SELECT fk_id_counter_of FROM gamification.tb_fortcards_trade WHERE id_trade = $1) FOR UPDATE', [id]);
  // A trava fica numa consulta à parte: ela não combina com as junções externas.
  if (!(await client.query('SELECT 1 FROM gamification.tb_fortcards_trade WHERE id_trade = $1 FOR UPDATE', [id])).rowCount) throw new Notice('🔁 Esta troca não existe mais.');
  const row = (await client.query(
    `SELECT t.id_trade AS id, t.kind, t.status, t.is_wanted AS "isWanted", t.give_limit AS "giveLimit", t.fk_id_counter_of AS "counterOf", t.expires_at < NOW() AS "isExpired", ${person('o')} AS owner, ${person('p')} AS partner,
            ARRAY(SELECT fk_id_card FROM gamification.tb_fortcards_trade_item WHERE fk_id_trade = t.id_trade AND side = 'give' ORDER BY fk_id_card) AS give,
            ARRAY(SELECT fk_id_card FROM gamification.tb_fortcards_trade_item WHERE fk_id_trade = t.id_trade AND side = 'take' ORDER BY fk_id_card) AS take
     FROM gamification.tb_fortcards_trade t JOIN iam.vw_user_profile o ON o.id_user = t.fk_id_user LEFT JOIN iam.vw_user_profile p ON p.id_user = t.fk_id_partner
     WHERE t.id_trade = $1`, [id])).rows[0];
  const cards = await findCards([...row.give, ...row.take], client);
  const pick = (ids: number[]) => ids.map((cardId) => cards.get(cardId)!);
  return { ...row, give: pick(row.give), take: pick(row.take) };
}

/** Quais destes cards a pessoa não tem. */
async function missing(client: PoolClient, userId: string, ids: number[]): Promise<number[]> {
  const owned = await client.query('SELECT fk_id_card AS id FROM gamification.tb_fortcards_album WHERE fk_id_user = $1 AND amount > 0 AND fk_id_card = ANY($2::int[])', [userId, ids]);
  const found = new Set(owned.rows.map((row) => row.id));
  return ids.filter((id) => !found.has(id));
}

async function requireAlbum(client: PoolClient, userId: string, message: string): Promise<void> {
  if (!(await client.query('SELECT 1 FROM gamification.tb_fortcards_player WHERE fk_id_user = $1 AND album_at IS NOT NULL', [userId])).rowCount) throw new Notice(message);
}

const NO_ALBUM = '📔 Você ainda não tem um álbum. Envie /capa no privado do bot para criar o seu!';
const names = (cards: Card[]) => cards.map((card) => `#${card.id} ${card.name}`).join(', ');
const codes = (ids: number[]) => ids.join(', ');
const modeOf = (isWanted: boolean): TradeMode => isWanted ? 'wanted' : 'exact';

/** Um pedido em aberto só faz sentido se houver o que escolher. */
async function requireMarked(client: PoolClient, userId: string, wanted: number[]): Promise<void> {
  const marked = await client.query('SELECT 1 FROM gamification.tb_fortcards_album WHERE fk_id_user = $1 AND is_for_trade AND amount > 0 AND NOT fk_id_card = ANY($2::int[]) LIMIT 1', [userId, wanted]);
  if (!marked.rowCount) throw new Notice('📌 Antes de pedir um card, marque os que você aceita entregar: envie /paratroca com os números deles, ou marque no site.');
}

interface NewTrade { userId: string; partner: { userId: string; name: string } | null; communityId: string | null; give: number[]; take: number[]; giveLimit?: number;
  /** A oferta negociada e a conferência dela, feita na mesma transação. */
  counter?: { id: string; check: (client: PoolClient) => Promise<void> } }

/** Com `partner`, uma troca direta; sem, uma oferta que a pessoa ainda vai publicar. */
export async function openTrade({ userId, partner, communityId, give, take, giveLimit = 1, counter }: NewTrade): Promise<Trade> {
  const settings = await readSettings();
  const isWanted = !give.length;
  return transaction(async (client) => {
    await counter?.check(client);
    await requireAlbum(client, userId, NO_ALBUM);
    if (partner) await requireAlbum(client, partner.userId, `📔 ${partner.name} ainda não tem um álbum no FortCards.`);
    const known = await findCards([...give, ...take], client);
    const unknown = [...give, ...take].filter((id) => !known.has(id));
    if (unknown.length) throw new Notice(`🔎 Verifique os números dos cards. Não encontrei: ${codes(unknown)}.`);
    const mine = await missing(client, userId, give);
    if (mine.length) throw new Notice(`🔎 Você não tem: ${codes(mine)}. Use /album para ver os seus números.`);
    if (partner) {
      const theirs = await missing(client, partner.userId, take);
      if (theirs.length) throw new Notice(`🔎 ${partner.name} não tem: ${codes(theirs)}.`);
    }
    if (isWanted) await requireMarked(client, userId, take);
    await requireTradable(client, [...known.values()], [{ userId, name: '' }, ...(partner ? [partner] : [])], userId);
    // A cota trava a pessoa, então duas propostas ao mesmo tempo não passam do limite.
    await requireQuota(client, userId, modeOf(isWanted));
    if (partner) {
      const open = await client.query(`SELECT COUNT(*)::int AS total FROM gamification.tb_fortcards_trade WHERE fk_id_user = $1 AND kind = 'direct' AND status = 'open' AND expires_at > NOW()`, [userId]);
      if (open.rows[0].total >= MAX_OPEN_DIRECT) throw new Notice(`🔁 Você já tem ${MAX_OPEN_DIRECT} propostas esperando resposta. Cancele uma ou espere o prazo antes de abrir outra.`);
    }
    const created = await client.query(
      `INSERT INTO gamification.tb_fortcards_trade (fk_id_user, fk_id_partner, fk_id_comunidade, kind, status, expires_at, is_wanted, give_limit, fk_id_counter_of)
       VALUES ($1, $2, $3, $4, $5, COALESCE((SELECT expires_at FROM gamification.tb_fortcards_trade WHERE id_trade = $9), NOW() + MAKE_INTERVAL(mins => $6)), $7, $8, $9) RETURNING id_trade AS id`,
      [userId, partner?.userId ?? null, communityId, partner ? 'direct' : 'offer', partner ? 'open' : 'draft', partner ? settings.tradeMinutes : settings.offerDays * 1440, isWanted, isWanted ? giveLimit : 1, counter?.id ?? null]);
    const { id } = created.rows[0];
    await client.query(
      `INSERT INTO gamification.tb_fortcards_trade_item (fk_id_trade, fk_id_card, side)
       SELECT $1::uuid, UNNEST($2::int[]), 'give' UNION ALL SELECT $1::uuid, UNNEST($3::int[]), 'take'`, [id, give, take]);
    if (partner) await completeAndNotify(client, userId);
    const trade = await loadTrade(id, client);
    if (counter) {
      await notify(client, 'trade', { title: 'Você recebeu uma proposta', body: `${trade.owner.name} quer negociar a sua oferta.\nVocê receberia: ${names(trade.give)}\nVocê entregaria: ${names(trade.take)}`, link: '/conta/trocas' },
        { userId: partner!.userId, tradeId: id });
    }
    return trade;
  });
}

function requireOpen(trade: Trade): void {
  if (trade.status === 'done') throw new Notice('🏆 Esta troca já foi feita.');
  if (trade.status === 'cancelled') throw new Notice('❌ Esta troca foi cancelada.');
  if (trade.isExpired) throw new Notice('⌛ O prazo desta troca acabou.');
}

/** Quem pode ver as opções ou aceitar: a pessoa da troca direta ou, na vitrine, qualquer uma menos quem abriu. */
export function requirePartner(trade: Trade, userId: string): void {
  requireOpen(trade);
  const { owner, partner } = trade;
  if (trade.status !== 'open') throw new Notice('📣 Esta oferta ainda não foi publicada.');
  if (trade.kind === 'direct' && partner?.userId !== userId) throw new Notice(`⚠️ Só ${partner?.name ?? 'quem recebeu a proposta'} pode aceitar esta troca.`);
  if (owner.userId === userId) throw new Notice('⚠️ Você não pode aceitar a sua própria oferta.');
}

/** A oferta passa a valer para qualquer pessoa. */
export async function publishOffer(id: string, userId: string): Promise<Trade> {
  const { offerDays } = await readSettings();
  return transaction(async (client) => {
    const trade = await loadTrade(id, client);
    if (trade.owner.userId !== userId) throw new Notice('⚠️ Esta oferta é de outra pessoa.');
    requireOpen(trade);
    if (trade.status !== 'draft') throw new Notice('📣 Esta oferta já está na vitrine.');
    await requireTradable(client, [...trade.give, ...trade.take], [trade.owner], userId);
    // A cota trava a pessoa: os dois limites são contados depois da trava, e duas publicações ao mesmo tempo não passam de nenhum.
    await requireQuota(client, userId, modeOf(trade.isWanted));
    const open = await client.query(
      `SELECT COUNT(*)::int AS total FROM gamification.tb_fortcards_trade WHERE fk_id_user = $1 AND kind = 'offer' AND status = 'open' AND expires_at > NOW()`, [userId]);
    if (open.rows[0].total >= MAX_OPEN_OFFERS) throw new Notice(`📣 Você já tem ${MAX_OPEN_OFFERS} ofertas na vitrine. Cancele uma antes de publicar outra.`);
    const gone = await missing(client, userId, trade.give.map((card) => card.id));
    if (gone.length) throw new Notice(`🔎 Você não tem mais: ${codes(gone)}.`);
    if (trade.isWanted) await requireMarked(client, userId, trade.take.map((card) => card.id));
    // A vez conta no período em que a oferta foi ao ar, e não no da prévia.
    await client.query(`UPDATE gamification.tb_fortcards_trade SET status = 'open', created_at = NOW(), expires_at = NOW() + MAKE_INTERVAL(days => $2) WHERE id_trade = $1`, [id, offerDays]);
    await completeAndNotify(client, userId);
    await alertWishes(client, trade);
    return trade;
  });
}

/** Os cards escolhidos por quem atende um pedido passam a ser o que o dono entrega, até o limite que ele definiu. */
async function choose(client: PoolClient, { id, owner, take, giveLimit }: Trade, cardIds: number[]): Promise<Card[]> {
  const ids = [...new Set(cardIds)];
  if (!ids.length) throw new Notice('🔎 Escolha primeiro o card que você quer receber.');
  if (ids.length > giveLimit) throw new Notice(`🔎 ${owner.name} aceita entregar no máximo ${giveLimit} card${giveLimit > 1 ? 's' : ''} por esta troca.`);
  const marked = new Set((await client.query(
    'SELECT fk_id_card AS id FROM gamification.tb_fortcards_album WHERE fk_id_user = $1 AND fk_id_card = ANY($2::int[]) AND is_for_trade AND amount > 0', [owner.userId, ids])).rows.map((row) => row.id));
  const cards = await findCards(ids, client);
  const gone = ids.find((cardId) => !marked.has(cardId) || take.some((item) => item.id === cardId));
  if (gone) throw new Notice(`🔎 ${owner.name} não tem mais o card ${cards.get(gone)?.name ?? gone} marcado para troca. Escolha outro.`);
  await client.query(`INSERT INTO gamification.tb_fortcards_trade_item (fk_id_trade, fk_id_card, side) SELECT $1, UNNEST($2::int[]), 'give'`, [id, ids]);
  return ids.map((cardId) => cards.get(cardId)!);
}

/** Uma troca feita encerra a negociação: saem a oferta que a originou e as outras propostas, e quem as enviou é avisado. */
async function closeNegotiation(client: PoolClient, { id, counterOf }: Trade, userId?: string): Promise<void> {
  if (counterOf) await qualify(client, counterOf);
  const closed = await client.query(
    `UPDATE gamification.tb_fortcards_trade SET status = 'cancelled', finished_at = NOW()
     WHERE status = 'open' AND id_trade <> $1 AND (id_trade = $2 OR fk_id_counter_of = $2)
     RETURNING id_trade AS id, fk_id_user AS "userId", fk_id_counter_of IS NOT NULL AND expires_at > NOW() AS "isWaiting"`, [id, counterOf ?? id]);
  for (const proposal of closed.rows.filter((row) => row.isWaiting && row.userId !== userId)) {
    await notify(client, 'trade', { title: 'A negociação terminou', body: 'A oferta para a qual você enviou uma proposta não está mais aberta. Os seus cards continuam com você.', link: '/trocas' }, { userId: proposal.userId, tradeId: proposal.id });
  }
}

/** Troca os cards dos dois lados de uma vez, ou de nenhum. `cardIds` é a escolha de quem atende um pedido em aberto. */
export async function acceptTrade(id: string, userId: string, cardIds: number[] = []): Promise<Trade> {
  return transaction(async (client) => {
    const trade = await loadTrade(id, client);
    requirePartner(trade, userId);
    const { owner } = trade;
    await requireAlbum(client, userId, NO_ALBUM);
    // Sempre na mesma ordem: duas trocas entre as mesmas pessoas não travam uma à outra.
    await client.query('SELECT 1 FROM gamification.tb_fortcards_player WHERE fk_id_user = ANY($1::uuid[]) ORDER BY fk_id_user FOR UPDATE', [[owner.userId, userId]]);
    const give = trade.isWanted ? await choose(client, trade, cardIds) : trade.give;
    await requireTradable(client, [...give, ...trade.take], [{ userId, name: '' }, owner], userId);
    for (const [cards, from, to] of [[give, owner.userId, userId], [trade.take, userId, owner.userId]] as [Card[], string, string][]) {
      for (const card of cards) {
        if (!await removeCard(client, from, card.id)) {
          throw new Notice(from === userId ? `🔎 Você não tem o card ${card.id} (${card.name}).` : `🔎 ${owner.name} não tem mais o card ${card.id} (${card.name}).`);
        }
        // Entregue pela troca que for, a cópia sai das que estavam disponíveis; na última, o card deixa de estar marcado.
        await client.query(
          `UPDATE gamification.tb_fortcards_album SET is_for_trade = LEAST(trade_amount, amount + 1) > 1, trade_amount = NULLIF(LEAST(trade_amount, amount + 1) - 1, 0)
           WHERE fk_id_user = $1 AND fk_id_card = $2 AND is_for_trade AND trade_amount IS NOT NULL`, [from, card.id]);
        await addCard(client, to, card.id);
      }
    }
    await client.query(`UPDATE gamification.tb_fortcards_trade SET status = 'done', fk_id_partner = $2, finished_at = NOW(), qualified_at = COALESCE(qualified_at, NOW()) WHERE id_trade = $1`, [id, userId]);
    await client.query('DELETE FROM gamification.tb_fortcards_trade_pick WHERE fk_id_trade = $1', [id]);
    for (const person of [owner.userId, userId]) await completeAndNotify(client, person);
    const done = await loadTrade(id, client);
    await closeNegotiation(client, trade, userId);
    // Quem ofereceu na vitrine pode não estar no site nem no canal, e quem fez um pedido não sabe qual card foi escolhido.
    if (done.kind === 'offer' || done.isWanted || done.counterOf) {
      await notify(client, 'trade', {
        title: 'Sua troca foi aceita!', body: `${done.partner?.name ?? 'Alguém'} ${done.isWanted ? `atendeu o seu pedido e escolheu ${done.give.length > 1 ? `${done.give.length} cards` : 'o card'}` : done.counterOf ? 'aceitou a sua proposta' : 'aceitou a sua oferta na vitrine'}.\nVocê recebeu: ${names(done.take)}\nVocê entregou: ${names(done.give)}`, link: '/conta/album',
      }, { userId: owner.userId, tradeId: id });
    }
    return done;
  });
}

/** Pelo bot, só quem participa. O painel cancela sem informar a pessoa. */
export async function cancelTrade(id: string, userId: string | null): Promise<Trade> {
  return transaction(async (client) => {
    const trade = await loadTrade(id, client);
    if (userId && trade.owner.userId !== userId && (trade.kind === 'offer' || trade.partner?.userId !== userId)) throw new Notice('⚠️ Só quem participa da troca pode cancelar.');
    if (trade.status === 'done') throw new Notice('🏆 Esta troca já foi feita.');
    if (trade.status === 'cancelled') return trade;
    await qualify(client, id);
    await client.query(`UPDATE gamification.tb_fortcards_trade SET status = 'cancelled', finished_at = NOW() WHERE id_trade = $1`, [id]);
    // Desistir de uma proposta não mexe na oferta; cancelar a oferta encerra as propostas que esperavam por ela.
    if (!trade.counterOf) await closeNegotiation(client, trade);
    else if (userId && userId === trade.partner?.userId && !trade.isExpired) {
      await notify(client, 'trade', { title: 'Sua proposta foi recusada', body: `${trade.partner.name} não aceitou trocar ${names(trade.take)} por ${names(trade.give)}. A oferta original continua na vitrine.`, link: `/trocas?troca=${trade.counterOf}` }, { userId: trade.owner.userId, tradeId: id });
    }
    return trade;
  });
}

/** Destino da vitrine deste bot, ou nada se o painel ainda não configurou. */
export async function tradeChannel(botId: string, purpose: string): Promise<{ chatId: number; threadId: number | null } | null> {
  const result = await pool.query(
    'SELECT chat_id::float8 AS "chatId", thread_id::float8 AS "threadId" FROM bot_engine.tb_bot_channel WHERE fk_id_bot = $1 AND purpose = $2', [botId, purpose]);
  return result.rows[0] ?? null;
}
