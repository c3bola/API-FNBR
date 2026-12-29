import { pool } from '../../infra/database/postgres.config';
import { Queryable, transaction } from '../../infra/database/transaction';
import { Notice } from '../fortme/fortme.session';
import { Card, CARD_COLUMNS, CARD_FROM, cardFilter, CardFilter, findCards } from './fortcards.cards';
import { readSettings } from './fortcards.config';
import { Page } from './fortcards.filter';
import { completeQuests, lockPlayer, Quest } from './fortcards.wallet';

/** `amount`: cópias que a pessoa tem agora. `isUnlocked`: já teve este estágio, mesmo que tenha gasto as cópias dele. */
export interface Stage { stage: number; name: string; imageUrl: string | null; amount: number; isUnlocked: boolean }
export interface Evolution {
  stages: Stage[];
  /** Cópias de um estágio que viram uma do seguinte. */
  copies: number;
  /** Estágio que já dá para liberar, o mais alto possível. Nulo enquanto faltarem cópias. */
  nextStage: number | null;
}
interface Row { cardId: number; stages: Stage[] }

/** Os estágios de um card `k` para a pessoa `user`, do primeiro (o próprio card) ao último. */
export const STAGES = (user: string) => `(SELECT JSON_BUILD_ARRAY(JSON_BUILD_OBJECT('stage', 1, 'name', 'Original', 'imageUrl', COALESCE(k.image_url, c.featured_url, c.icon_url),
    'amount', COALESCE((SELECT own.amount FROM gamification.tb_fortcards_album own WHERE own.fk_id_card = k.id_card AND own.fk_id_user = ${user}), 0),
    'isUnlocked', EXISTS (SELECT 1 FROM gamification.tb_fortcards_album own WHERE own.fk_id_card = k.id_card AND own.fk_id_user = ${user})))::jsonb
  || JSONB_AGG(JSONB_BUILD_OBJECT('stage', s.stage, 'name', s.name, 'imageUrl', s.image_url, 'amount', COALESCE(e.amount, 0), 'isUnlocked', e.stage IS NOT NULL) ORDER BY s.stage)
  FROM gamification.tb_fortcards_style s LEFT JOIN gamification.tb_fortcards_evolved e ON e.fk_id_card = s.fk_id_card AND e.stage = s.stage AND e.fk_id_user = ${user}
  WHERE s.fk_id_card = k.id_card)`;

/** O maior estágio com cópias bastantes no anterior. */
export function nextStage(stages: Stage[], copies: number): number | null {
  const ready = stages.filter(({ stage, amount }) => amount >= copies && stages.some((item) => item.stage === stage + 1));
  return ready.length ? Math.max(...ready.map(({ stage }) => stage)) + 1 : null;
}

export const evolutionView = (stages: Stage[], copies: number): Evolution => ({ stages, copies, nextStage: nextStage(stages, copies) });

/** A evolução de um card para a pessoa. Nada quando a skin não tem estilos ou a evolução está desligada. */
export async function evolutionOf(userId: string, cardId: number, db: Queryable = pool): Promise<Evolution | undefined> {
  const { evolutionEnabled, evolutionCopies } = await readSettings(db);
  if (!evolutionEnabled) return undefined;
  const row = (await db.query<Row>(`SELECT ${STAGES('$1::uuid')} AS stages ${CARD_FROM} WHERE k.id_card = $2`, [userId, cardId])).rows[0];
  return row?.stages ? evolutionView(row.stages, evolutionCopies) : undefined;
}

/** Os estágios de um card, para qualquer visitante: o próprio e os estilos, em ordem. Vazio quando ele não evolui. */
export async function cardStyles(cardId: number): Promise<Pick<Stage, 'stage' | 'name' | 'imageUrl'>[]> {
  if (!(await readSettings()).evolutionEnabled) return [];
  const row = (await pool.query<Row>(`SELECT ${STAGES('NULL::uuid')} AS stages ${CARD_FROM} WHERE k.id_card = $1`, [cardId])).rows[0];
  return (row?.stages ?? []).map(({ stage, name, imageUrl }) => ({ stage, name, imageUrl }));
}

/** Junta as cópias de um estágio e entrega uma do seguinte. Sem `stage`, o mais alto que já dá. */
export async function evolve(userId: string, cardId: number, stage?: number): Promise<{ card: Card; stage: Stage; evolution: Evolution; quests: Quest[] }> {
  return transaction(async (client) => {
    await lockPlayer(client, userId);
    const card = (await findCards([cardId], client)).get(cardId);
    const current = card && await evolutionOf(userId, cardId, client);
    if (!card || !current) throw new Notice('🧬 Este card não tem evolução.');
    const target = stage ?? current.nextStage ?? current.stages.find((item) => item.stage > 1 && !item.isUnlocked)?.stage ?? 2;
    const from = current.stages.find((item) => item.stage === target - 1);
    if (!from || !current.stages.some((item) => item.stage === target)) throw new Notice('🧬 Este card não tem esse estágio.');
    if (from.amount < current.copies) {
      const missing = current.copies - from.amount;
      throw new Notice(`🧬 Falta${missing > 1 ? 'm' : ''} ${missing} ${missing > 1 ? 'cópias' : 'cópia'} de ${card.name}${from.stage > 1 ? ` (${from.name})` : ''} para evoluir.`);
    }
    await (from.stage === 1
      ? client.query('UPDATE gamification.tb_fortcards_album SET amount = amount - $3 WHERE fk_id_user = $1 AND fk_id_card = $2', [userId, cardId, current.copies])
      : client.query('UPDATE gamification.tb_fortcards_evolved SET amount = amount - $3 WHERE fk_id_user = $1 AND fk_id_card = $2 AND stage = $4', [userId, cardId, current.copies, from.stage]));
    await client.query(
      `INSERT INTO gamification.tb_fortcards_evolved AS e (fk_id_user, fk_id_card, stage, amount) VALUES ($1, $2, $3, 1)
       ON CONFLICT (fk_id_user, fk_id_card, stage) DO UPDATE SET amount = e.amount + 1`, [userId, cardId, target]);
    await client.query('INSERT INTO gamification.tb_fortcards_evolution (fk_id_user, fk_id_card, stage, spent) VALUES ($1, $2, $3, $4)', [userId, cardId, target, current.copies]);
    const evolution = (await evolutionOf(userId, cardId, client))!;
    return { card, stage: evolution.stages.find((item) => item.stage === target)!, evolution, quests: await completeQuests(client, userId) };
  });
}

/** Cards da pessoa que podem evoluir, os prontos primeiro e depois os que estão mais perto. */
export async function evolutions(userId: string, { ready, page, pageSize, ...filter }: CardFilter & Page & { ready?: boolean }): Promise<{ items: { card: Card; evolution: Evolution }[]; total: number }> {
  const { evolutionEnabled, evolutionCopies } = await readSettings();
  if (!evolutionEnabled) return { items: [], total: 0 };
  // `best` é o estágio com mais cópias entre os que ainda têm um seguinte.
  const from = `${CARD_FROM} JOIN gamification.tb_fortcards_album a ON a.fk_id_card = k.id_card
    JOIN LATERAL (SELECT MAX(amount) AS best FROM (
      SELECT a.amount UNION ALL SELECT e.amount FROM gamification.tb_fortcards_evolved e WHERE e.fk_id_user = a.fk_id_user AND e.fk_id_card = k.id_card
        AND EXISTS (SELECT 1 FROM gamification.tb_fortcards_style s WHERE s.fk_id_card = k.id_card AND s.stage = e.stage + 1)) copies) progress ON TRUE`;
  const { items, total } = await cardFilter(filter).add(userId, (value) => `a.fk_id_user = ${value}::uuid`)
    .add(true, (value) => `EXISTS (SELECT 1 FROM gamification.tb_fortcards_style s WHERE s.fk_id_card = k.id_card) = ${value}`)
    .add(ready ? evolutionCopies : null, (value) => `progress.best >= ${value}`)
    .page(`${CARD_COLUMNS}, ${STAGES('a.fk_id_user')} AS stages`, from, `LEAST(progress.best, ${Number(evolutionCopies)}) DESC, k.id_card`, { page, pageSize });
  return { items: (items as (Card & { stages: Stage[] })[]).map(({ stages, ...card }) => ({ card, evolution: evolutionView(stages, evolutionCopies) })), total };
}
