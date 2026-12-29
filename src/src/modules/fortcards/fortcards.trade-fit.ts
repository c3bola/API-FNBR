import { inClub, plansIn } from '../vips/club-rights.service';
import { canReceive, Receiver } from './fortcards.audiences';

const S = 'gamification.tb_fortcards';
const item = (side: 'give' | 'take', card: string) => `SELECT 1 FROM ${S}_trade_item i WHERE i.fk_id_trade = t.id_trade AND i.side = '${side}' AND i.fk_id_card = ${card}`;
const owns = (user: string, card: string) => `EXISTS (SELECT 1 FROM ${S}_album own WHERE own.fk_id_user = ${user} AND own.fk_id_card = ${card} AND own.amount > 0)`;

/** Condição SQL: a oferta `t` está na vitrine e ainda vale. */
export const OPEN_OFFER = `(t.kind = 'offer' AND t.status = 'open' AND t.expires_at > NOW())`;

/** Condição SQL: quem aceita a troca `t` pode receber `card`, por ele estar nela ou entre os marcados por quem fez um pedido em aberto. */
export const tradeGives = (card: string) => `(EXISTS (${item('give', card)}) OR (t.is_wanted AND NOT EXISTS (${item('take', card)})
  AND EXISTS (SELECT 1 FROM ${S}_album marked WHERE marked.fk_id_user = t.fk_id_user AND marked.fk_id_card = ${card} AND marked.is_for_trade AND marked.amount > 0)))`;

/** Quem olha a lista. `viewer` é o parâmetro SQL com o ID da pessoa. */
export interface Viewer extends Receiver { viewer: string; hasTelegram: boolean }

/** SQL: os cards pedidos na troca `t` que a pessoa não tem. */
export const missingCards = (viewer: string) => `ARRAY(SELECT i.fk_id_card FROM ${S}_trade_item i WHERE i.fk_id_trade = t.id_trade AND i.side = 'take' AND NOT ${owns(viewer, 'i.fk_id_card')} ORDER BY 1)`;

/**
 * SQL: se a pessoa pode aceitar a troca `t` agora, ou o motivo de não poder (`FcTradeFit` no contrato). São as mesmas regras de
 * `acceptTrade`, que continua conferindo tudo: aqui elas servem para a lista não oferecer o que seria recusado.
 */
export function tradeFit({ viewer, hasTelegram, isClub, plans }: Viewer): string {
  const mayHold = canReceive(viewer, isClub ? 'TRUE' : 'FALSE', `'{${plans.join(',')}}'::int[]`);
  const ownerMayHold = canReceive('t.fk_id_user', inClub('t.fk_id_user'), plansIn('t.fk_id_user'));
  const card = `${S}_trade_item i JOIN ${S}_card k ON k.id_card = i.fk_id_card WHERE i.fk_id_trade = t.id_trade`;
  return `CASE WHEN t.fk_id_user = ${viewer} THEN 'own'
    WHEN t.status <> 'open' OR t.expires_at <= NOW() OR (t.kind = 'direct' AND t.fk_id_partner IS DISTINCT FROM ${viewer}) THEN 'closed'
    WHEN ${hasTelegram ? 'FALSE' : 'TRUE'} THEN 'telegram'
    WHEN CARDINALITY(${missingCards(viewer)}) > 0 THEN 'missing'
    WHEN EXISTS (SELECT 1 FROM ${card} AND NOT ${mayHold}) THEN 'exclusive'
    WHEN EXISTS (SELECT 1 FROM ${card} AND ((i.side = 'give' AND NOT ${owns('t.fk_id_user', 'i.fk_id_card')}) OR NOT ${ownerMayHold})) THEN 'gone'
    WHEN t.is_wanted AND NOT EXISTS (SELECT 1 FROM ${S}_album a JOIN ${S}_card k ON k.id_card = a.fk_id_card WHERE a.fk_id_user = t.fk_id_user AND a.is_for_trade AND a.amount > 0
      AND NOT EXISTS (${item('take', 'k.id_card')}) AND ${mayHold}) THEN 'gone'
    ELSE 'ready' END`;
}
