/**
 * De onde veio e para onde foi cada cópia. A soma por pessoa e card tem que ser o que está no álbum: `fortcards.issues.ts` compara os
 * dois. Uma forma nova de ganhar ou perder cards precisa entrar aqui, ou aparece no painel como inconsistência.
 */
const S = 'gamification.tb_fortcards';

/** As cópias fora do álbum de `$1`, seguras por uma missão de canal. Um pacotinho preso por duas missões conta uma vez. */
export const LOCKED_COPIES = `SELECT id, COUNT(*)::int AS amount FROM (SELECT DISTINCT l.fk_id_statement, held.position, held.id FROM ${S}_locked_card l
  CROSS JOIN LATERAL UNNEST(l.fk_id_card || l.extra_cards) WITH ORDINALITY held(id, position) WHERE l.fk_id_user = $1) locked GROUP BY id`;

const PACKS = `s.origin IN ('card', 'shop') AND s.amount < 0 AND s.reference ~ '^[0-9]{1,9}$'`;

/** Linhas `(user_id, card_id, amount)`: entradas positivas e saídas negativas. */
export const CARD_MOVES = `
  SELECT s.fk_id_user AS user_id, s.reference::int AS card_id, 1 AS amount FROM ${S}_statement s WHERE ${PACKS}
  UNION ALL SELECT s.fk_id_user, extra, 1 FROM ${S}_statement s CROSS JOIN LATERAL UNNEST(s.extra_cards) extra WHERE ${PACKS}
  UNION ALL SELECT fk_id_user, fk_id_card, amount FROM ${S}_delivery
  UNION ALL SELECT fk_id_user, fk_id_card, 1 FROM ${S}_crew_claim
  UNION ALL SELECT fk_id_user, fk_id_card, 1 FROM gamification.tb_game_prize WHERE fk_id_card IS NOT NULL AND taken_at IS NULL
  UNION ALL SELECT fk_id_user, fk_id_card, 1 FROM ${S}_stream_redemption WHERE status = 'delivered' AND fk_id_user IS NOT NULL
  UNION ALL SELECT r.fk_id_user, extra, 1 FROM ${S}_stream_redemption r CROSS JOIN LATERAL UNNEST(r.extra_cards) extra WHERE r.status = 'delivered' AND r.fk_id_user IS NOT NULL
  UNION ALL SELECT CASE WHEN (i.side = 'give') = gives.value THEN t.fk_id_user ELSE t.fk_id_partner END, i.fk_id_card, CASE WHEN gives.value THEN -1 ELSE 1 END
    FROM ${S}_trade t JOIN ${S}_trade_item i ON i.fk_id_trade = t.id_trade CROSS JOIN (VALUES (TRUE), (FALSE)) gives(value) WHERE t.status = 'done' AND t.fk_id_partner IS NOT NULL
  UNION ALL SELECT fk_id_user, fk_id_card, -spent FROM ${S}_evolution WHERE stage = 2
  UNION ALL SELECT fk_id_user, fk_id_card, -amount FROM ${S}_removal
  UNION ALL SELECT held.fk_id_user, held.id, -1 FROM (SELECT DISTINCT l.fk_id_user, l.fk_id_statement, k.position, k.id FROM ${S}_locked_card l
    CROSS JOIN LATERAL UNNEST(l.fk_id_card || l.extra_cards) WITH ORDINALITY k(id, position)) held`;
