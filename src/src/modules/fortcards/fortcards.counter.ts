import { PoolClient } from 'pg';
import { transaction } from '../../infra/database/transaction';
import { Notice } from '../fortme/fortme.session';
import { canReceive, receiverOf } from './fortcards.audiences';
import { CARD_COLUMNS, CARD_FROM, cardFilter, cardOrder } from './fortcards.cards';
import { loadTrade, openTrade, requirePartner, Trade } from './fortcards.trades';
import { readTradeOptions, TradeOptions } from './fortcards.trade-options';
import { FOR_TRADE, TradeCard, TradeCardQuery, withMissing } from './fortcards.wanted';

/** Propostas da mesma pessoa para a mesma oferta, contando as recusadas: insistir vira incômodo. */
const MAX_PROPOSALS = 3;

/** Condição SQL: o card do álbum `a` está no que a oferta entrega. */
const offered = (trade: string) => `EXISTS (SELECT 1 FROM gamification.tb_fortcards_trade_item i WHERE i.fk_id_trade = ${trade}::uuid AND i.side = 'give' AND i.fk_id_card = a.fk_id_card)`;
/** Condição SQL: a pessoa pode pedir o card do álbum `a` a quem publicou a oferta: o que o dono marcou para troca e, conforme o painel, o que ofereceu nela ou o resto de um álbum público. */
const requestable = (trade: string, { counterFrom, counterOffered }: TradeOptions) => `a.amount > 0 AND ${trade}::uuid IS NOT NULL AND (a.is_for_trade${counterOffered ? ` OR ${offered(trade)}` : ''}${counterFrom === 'album'
  ? ' OR EXISTS (SELECT 1 FROM gamification.tb_elemental_user_config config WHERE config.fk_id_user = a.fk_id_user AND config.is_public)' : ''})`;

function requireOffer(trade: Trade, userId: string): void {
  requirePartner(trade, userId);
  if (trade.kind !== 'offer') throw new Notice('🔁 Só dá para negociar as ofertas da vitrine.');
}

/** O que a pessoa pode pedir a quem publicou a oferta: primeiro os oferecidos nela, depois os outros. */
export async function requestableCards(tradeId: string, userId: string, query: TradeCardQuery): Promise<{ items: TradeCard[]; total: number }> {
  const trade = await transaction((client) => loadTrade(tradeId, client));
  requireOffer(trade, userId);
  const [{ isClub, plans }, options] = await Promise.all([receiverOf(userId), readTradeOptions()]);
  let isOffered = '';
  return withMissing(cardFilter(query), query, userId)
    .add(tradeId, (value) => { isOffered = offered(value); return requestable(value, options); }).add(trade.owner.userId, (value) => `a.fk_id_user = ${value}`)
    .add(userId, (value) => canReceive(`${value}::uuid`, isClub ? 'TRUE' : 'FALSE', `'{${plans.join(',')}}'::int[]`))
    .page<TradeCard>(`${CARD_COLUMNS}, GREATEST(${FOR_TRADE}, 1) AS available`, `${CARD_FROM} JOIN gamification.tb_fortcards_album a ON a.fk_id_card = k.id_card`,
      `${isOffered} DESC, ${cardOrder(query.order)}`, query);
}

/** Envia a quem publicou a oferta uma troca com outros cards. Vale até a oferta acabar, e aceitar uma encerra a outra. */
export async function proposeTrade(offerId: string, userId: string, { give, take }: { give: number[]; take: number[] }): Promise<Trade> {
  const { owner } = await transaction((client) => loadTrade(offerId, client));
  const check = async (client: PoolClient) => {
    requireOffer(await loadTrade(offerId, client), userId);
    const sent = (await client.query(
      `SELECT COUNT(*)::int AS total, (COUNT(*) FILTER (WHERE status = 'open'))::int AS open FROM gamification.tb_fortcards_trade WHERE fk_id_counter_of = $1 AND fk_id_user = $2`, [offerId, userId])).rows[0];
    if (sent.open) throw new Notice(`📨 ${owner.name} ainda não respondeu à sua proposta. Para enviar outra, cancele a primeira em Minhas trocas.`);
    if (sent.total >= MAX_PROPOSALS) throw new Notice(`📨 Você já enviou ${MAX_PROPOSALS} propostas para esta oferta.`);
    const options = await readTradeOptions(client);
    const found = new Set((await client.query(
      `SELECT a.fk_id_card AS id FROM gamification.tb_fortcards_album a WHERE a.fk_id_user = $2 AND a.fk_id_card = ANY($3::int[]) AND ${requestable('$1', options)}`, [offerId, owner.userId, take])).rows.map((row) => row.id));
    const gone = take.filter((id) => !found.has(id));
    // A mesma resposta para o que a pessoa não tem e para o que ela não marcou.
    if (gone.length) throw new Notice(`🔎 ${owner.name} não tem para troca: ${gone.join(', ')}.`);
  };
  return openTrade({ userId, partner: owner, communityId: null, give, take, counter: { id: offerId, check } });
}
