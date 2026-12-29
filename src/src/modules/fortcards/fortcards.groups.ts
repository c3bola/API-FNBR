import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { cardScope, CardScope } from './fortcards.cards';
import { describeScope, recordChange } from './fortcards.changes';
import { eventsOf } from './fortcards.events';

interface GroupInput { name: string; kind: 'event' | 'custom' }

const GROUPS = `
  SELECT g.id_group AS id, g.name, g.kind, g.code IS NOT NULL AS "isAutomatic", COUNT(k.id_card)::int AS cards,
         (COUNT(k.id_card) FILTER (WHERE k.status = 'available'))::int AS "availableCards"
  FROM gamification.tb_fortcards_group g LEFT JOIN gamification.tb_fortcards_group_card m ON m.fk_id_group = g.id_group AND m.is_member
  LEFT JOIN gamification.tb_fortcards_card k ON k.id_card = m.fk_id_card`;
const ORDER = `GROUP BY g.id_group ORDER BY g.kind DESC, g.display_order, LOWER(g.name)`;

const isDuplicate = (error: unknown) => typeof error === 'object' && error !== null && Reflect.get(error, 'code') === '23505';

/** Conjuntos de cards para filtrar e liberar em lote. Os eventos vêm classificados; os outros são montados no painel. */
class FortcardsGroups {
  async list() {
    return (await pool.query(`${GROUPS} ${ORDER}`)).rows;
  }

  /** O que o site oferece no filtro: só eventos com algum card liberado. */
  async publicEvents() {
    const result = await pool.query(`${GROUPS} WHERE g.kind = 'event' ${ORDER}`);
    return result.rows.filter((group) => group.availableCards).map(({ id, name, availableCards }) => ({ id, name, cards: availableCards }));
  }

  async save(groupId: number | null, input: GroupInput) {
    const name = input.name.trim();
    if (!name) throw new HttpError(400, 'Informe o nome do grupo.');
    const result = await (groupId === null
      ? pool.query(
        `INSERT INTO gamification.tb_fortcards_group (name, kind, display_order)
         SELECT $1, $2, COALESCE(MAX(display_order), 0) + 10 FROM gamification.tb_fortcards_group RETURNING id_group AS id`, [name, input.kind])
      : pool.query('UPDATE gamification.tb_fortcards_group SET name = $1, kind = $2 WHERE id_group = $3 RETURNING id_group AS id', [name, input.kind, groupId]))
      .catch((error) => { throw isDuplicate(error) ? new HttpError(409, 'Já existe um grupo com este nome.') : error; });
    if (!result.rows[0]) throw new HttpError(404, 'Grupo não encontrado.');
    return (await pool.query(`${GROUPS} WHERE g.id_group = $1 ${ORDER}`, [result.rows[0].id])).rows[0];
  }

  /** Os cards continuam como estão: só deixam de estar reunidos. */
  async remove(groupId: number): Promise<void> {
    if (!(await pool.query('DELETE FROM gamification.tb_fortcards_group WHERE id_group = $1', [groupId])).rowCount) throw new HttpError(404, 'Grupo não encontrado.');
  }

  /** Põe ou tira cards. A escolha de uma pessoa fica marcada e a classificação automática não a desfaz. */
  async setCards(groupId: number, { isMember, ...scope }: CardScope & { isMember: boolean }, userId: string | null) {
    const found = (await pool.query('SELECT name FROM gamification.tb_fortcards_group WHERE id_group = $1', [groupId])).rows[0];
    if (!found) throw new HttpError(404, 'Grupo não encontrado.');
    const { ids, values } = cardScope(scope);
    const cards = { ids, values: [...values] };
    const [group, member] = [values.push(groupId), values.push(isMember)];
    const summary = `${isMember ? 'Pôr em' : 'Tirar de'} “${found.name}”: ${describeScope(scope)}`;
    const { result, changeId } = await transaction((client) => recordChange(client, { action: 'group', summary, userId }, cards, () => client.query(
      `INSERT INTO gamification.tb_fortcards_group_card AS m (fk_id_group, fk_id_card, is_member, is_manual)
       SELECT $${group}, chosen.id_card, $${member}, TRUE FROM (${ids}) chosen
       WHERE $${member} OR EXISTS (SELECT 1 FROM gamification.tb_fortcards_group_card old WHERE old.fk_id_group = $${group} AND old.fk_id_card = chosen.id_card)
       ON CONFLICT (fk_id_group, fk_id_card) DO UPDATE SET is_member = EXCLUDED.is_member, is_manual = TRUE WHERE m.is_member <> EXCLUDED.is_member`, values)));
    return { updated: result.rowCount ?? 0, changeId };
  }

  /**
   * Preenche os eventos pelas regras de `fortcards.events.ts`: entram os cards que passaram a servir e saem os que uma regra antiga
   * tinha posto. Pode repetir à vontade, porque o que alguém pôs ou tirou no painel não é tocado.
   */
  async classify(): Promise<void> {
    await transaction(async (client) => {
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('fortcards_group'))`);
      const groups = new Map((await client.query('SELECT id_group AS id, code FROM gamification.tb_fortcards_group WHERE code IS NOT NULL')).rows
        .map((row) => [row.code as string, row.id as number]));
      const cards = await client.query(
        `SELECT k.id_card AS id, c.game_id AS "gameId", c.name, e.code AS "setCode", e.name AS "setName"
         FROM gamification.tb_fortcards_card k JOIN cosmetics.tb_cosmetic c ON c.id_cosmetic = k.fk_id_cosmetic
         LEFT JOIN cosmetics.tb_cosmetic_set e ON e.id_set = c.fk_id_set`);
      const pairs = cards.rows.flatMap((card) => eventsOf(card).flatMap((code) => groups.has(code) ? [[groups.get(code)!, card.id as number]] : []));
      const values = [pairs.map(([group]) => group), pairs.map(([, card]) => card)];
      await client.query(
        `DELETE FROM gamification.tb_fortcards_group_card m WHERE NOT m.is_manual
           AND NOT EXISTS (SELECT 1 FROM UNNEST($1::int[], $2::int[]) AS p(id_group, id_card) WHERE p.id_group = m.fk_id_group AND p.id_card = m.fk_id_card)`, values);
      await client.query(
        `INSERT INTO gamification.tb_fortcards_group_card (fk_id_group, fk_id_card) SELECT * FROM UNNEST($1::int[], $2::int[]) ON CONFLICT DO NOTHING`, values);
    });
  }
}

export const fortcardsGroups = new FortcardsGroups();
