import { PoolClient } from 'pg';
import { transaction } from '../../infra/database/transaction';
import { Notice } from '../fortme/fortme.session';
import { canReceive, receiverOf } from './fortcards.audiences';
import { Card, CARD_COLUMNS, CARD_FROM } from './fortcards.cards';
import { Filter, Page } from './fortcards.filter';
import { loadTrade, openTrade, requirePartner, Trade } from './fortcards.trades';

/** Propostas da mesma pessoa para a mesma oferta, contando as recusadas: insistir vira incômodo. */
const MAX_PROPOSALS = 3;

/** Condição SQL: a pessoa pode pedir o card do álbum `a` a quem publicou a oferta. Um álbum privado só mostra o que o dono ofereceu ou marcou. */
const requestable = (trade: string) => `a.amount > 0 AND (a.is_for_trade
  OR EXISTS (SELECT 1 FROM gamification.tb_fortcards_trade_item i WHERE i.fk_id_trade = ${trade}::uuid AND i.side = 'give' AND i.fk_id_card = a.fk_id_card)
  OR EXISTS (SELECT 1 FROM gamification.tb_elemental_user_config config WHERE config.fk_id_user = a.fk_id_user AND config.is_public))`;

function requireOffer(trade: Trade, userId: string): void {
  requirePartner(trade, userId);
  if (trade.kind !== 'offer') throw new Notice('🔁 Só dá para negociar as ofertas da vitrine.');
}

/** O que a pessoa pode pedir a quem publicou a oferta: primeiro os oferecidos nela, depois os marcados para troca e o resto do álbum público. */
export async function requestableCards(tradeId: string, userId: string, { search, ...page }: { search?: string } & Page): Promise<{ items: Card[]; total: number }> {
  const trade = await transaction((client) => loadTrade(tradeId, client));
  requireOffer(trade, userId);
  const { isClub, plans } = await receiverOf(userId);
  return new Filter()
    .add(tradeId, requestable).add(trade.owner.userId, (value) => `a.fk_id_user = ${value}`)
    .add(userId, (value) => canReceive(`${value}::uuid`, isClub ? 'TRUE' : 'FALSE', `'{${plans.join(',')}}'::int[]`))
    .add(search?.trim(), (value) => `(POSITION(LOWER(${value}) IN LOWER(c.name)) > 0 OR k.id_card::text = LTRIM(${value}, '#'))`)
    .page<Card>(CARD_COLUMNS, `${CARD_FROM} JOIN gamification.tb_fortcards_album a ON a.fk_id_card = k.id_card`,
      `EXISTS (SELECT 1 FROM gamification.tb_fortcards_trade_item i WHERE i.fk_id_trade = $1::uuid AND i.side = 'give' AND i.fk_id_card = k.id_card) DESC, a.is_for_trade DESC, k.id_card`, page);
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
    const found = new Set((await client.query(
      `SELECT a.fk_id_card AS id FROM gamification.tb_fortcards_album a WHERE a.fk_id_user = $2 AND a.fk_id_card = ANY($3::int[]) AND ${requestable('$1')}`, [offerId, owner.userId, take])).rows.map((row) => row.id));
    const gone = take.filter((id) => !found.has(id));
    // A mesma resposta para o que a pessoa não tem e para o que um álbum privado não mostra.
    if (gone.length) throw new Notice(`🔎 ${owner.name} não tem para troca: ${gone.join(', ')}.`);
  };
  return openTrade({ userId, partner: owner, communityId: null, give, take, counter: { id: offerId, check } });
}
