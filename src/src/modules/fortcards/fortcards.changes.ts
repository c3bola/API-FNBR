import { PoolClient } from 'pg';
import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { CardFilter, CardScope } from './fortcards.cards';
import { AutoRelease, readSettings, saveSettings, SOURCES } from './fortcards.config';
import { fortcardsSiteImages } from './fortcards.site-images';

export type ChangeAction = 'status' | 'source' | 'rarity' | 'group' | 'audience' | 'only' | 'card' | 'undo' | 'recover';
/** O que uma pessoa pode mudar num card. Cada grupo é um campo à parte (`group:12`), nulo quando o card nunca passou por ele. */
type State = Record<string, unknown>;
interface CardChange { id: number; before: State; after: State }
interface Entry { action: ChangeAction; summary: string; userId: string | null }

const KEEP_DAYS = 180;
const STATUS: Record<string, string> = { available: 'Disponível', pending: 'Pendente', hidden: 'Fora dos pacotinhos' };
export const statusName = (status: string): string => STATUS[status] ?? status;

/** Quais cards a pessoa escolheu, para reconhecer a ação no histórico. */
export function describeScope({ cardIds, filter = {} }: CardScope): string {
  if (cardIds) return cardIds.length === 1 ? `card #${cardIds[0]}` : 'cards marcados';
  const { chapter, season, status, source, rarity, search, groupId, audienceId, needsReview }: CardFilter = filter;
  const parts = [
    chapter !== undefined && (chapter ? `Capítulo ${chapter}` : 'lançamento desconhecido'), season && `temporada ${season}`, status && statusName(status),
    source && SOURCES[source as keyof typeof SOURCES], rarity && `raridade ${rarity}`, search && `busca "${search}"`, groupId && 'um grupo', audienceId && 'quem recebe', needsReview && 'origem a conferir'];
  return parts.filter(Boolean).join(', ') || 'catálogo inteiro';
}

async function snapshot(client: PoolClient, cardIds: number[]): Promise<Map<number, State>> {
  const { rows } = await client.query(
    `SELECT k.id_card AS id, jsonb_build_object('source', k.source, 'status', k.status, 'price', k.price, 'imageUrl', k.image_url, 'templateCode', k.template_code,
              'rarity', k.rarity_key, 'isAuto', k.is_auto, 'needsReview', k.needs_review, 'updatedAt', (k.updated_at AT TIME ZONE 'UTC')::text,
              'audiences', (SELECT COALESCE(jsonb_agg(x.fk_id_audience ORDER BY x.fk_id_audience), '[]') FROM gamification.tb_fortcards_card_audience x WHERE x.fk_id_card = k.id_card))
            || (SELECT COALESCE(jsonb_object_agg('group:' || m.fk_id_group, jsonb_build_array(m.is_member, m.is_manual)), '{}') FROM gamification.tb_fortcards_group_card m WHERE m.fk_id_card = k.id_card) AS state
     FROM gamification.tb_fortcards_card k WHERE k.id_card = ANY($1::int[])`, [cardIds]);
  return new Map(rows.map((row) => [row.id as number, row.state as State]));
}

const same = (left: unknown, right: unknown) => JSON.stringify(left ?? null) === JSON.stringify(right ?? null);

/** Só o que mudou, dos dois lados. Um card igual ao que era não entra. */
function difference(before: Map<number, State>, after: Map<number, State>): CardChange[] {
  return [...after].flatMap(([id, now]) => {
    const old = before.get(id) ?? {};
    const keys = [...new Set([...Object.keys(old), ...Object.keys(now)])].filter((key) => !same(old[key], now[key]));
    const pick = (state: State) => Object.fromEntries(keys.map((key) => [key, state[key] ?? null]));
    return keys.some((key) => key !== 'updatedAt') ? [{ id, before: pick(old), after: pick(now) }] : [];
  });
}

/**
 * Executa uma mudança feita por uma pessoa e guarda como cada card estava. Quem chama já está numa transação: a mudança e o registro
 * valem juntos ou não valem. `ids` é uma consulta que devolve `id_card`.
 */
export async function recordChange<T>(
  client: PoolClient, { action, summary, userId }: Entry, { ids, values }: { ids: string; values: unknown[] }, change: () => Promise<T>,
): Promise<{ result: T; changeId: number | null }> {
  // A trava da sincronização: sem ela, o que o catálogo mudasse no meio entraria como feito pela pessoa.
  await client.query(`SELECT pg_advisory_xact_lock(hashtext('fortcards_card'))`);
  const cardIds = (await client.query(ids, values)).rows.map((row) => row.id_card as number);
  const before = await snapshot(client, cardIds);
  const release = (await readSettings(client)).autoRelease;
  const result = await change();
  const cards = difference(before, await snapshot(client, cardIds));
  if (!cards.length) return { result, changeId: null };
  const released = (await readSettings(client)).autoRelease;
  await client.query(`DELETE FROM gamification.tb_fortcards_change WHERE created_at < NOW() - INTERVAL '${KEEP_DAYS} days'`);
  const { rows } = await client.query(
    `INSERT INTO gamification.tb_fortcards_change (action, summary, cards, cards_count, settings, fk_id_author) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id_change AS id`,
    [action, summary.slice(0, 300), JSON.stringify(cards), cards.length, release === released ? null : JSON.stringify({ before: release, after: released }), userId]);
  return { result, changeId: rows[0].id };
}

/** Grava em cada card só os campos presentes no estado dele. */
async function apply(client: PoolClient, cards: { id: number; state: State }[]): Promise<void> {
  const values = [JSON.stringify(cards)];
  const text = (column: string, key: string, cast = '') => `${column} = CASE WHEN c.state ? '${key}' THEN (c.state->>'${key}')${cast} ELSE k.${column} END`;
  const FROM = 'jsonb_to_recordset($1::jsonb) AS c(id int, state jsonb)';
  await client.query(
    `UPDATE gamification.tb_fortcards_card k SET ${[
      text('source', 'source'), text('status', 'status'), text('price', 'price', '::int'), text('image_url', 'imageUrl'), text('template_code', 'templateCode'), text('rarity_key', 'rarity'),
      text('is_auto', 'isAuto', '::boolean'), text('needs_review', 'needsReview', '::boolean')].join(', ')},
       updated_at = CASE WHEN c.state ? 'updatedAt' THEN (c.state->>'updatedAt')::timestamp AT TIME ZONE 'UTC' ELSE NOW() END
     FROM ${FROM} WHERE k.id_card = c.id AND EXISTS (SELECT 1 FROM jsonb_object_keys(c.state) name WHERE name <> 'audiences' AND name NOT LIKE 'group:%')`, values);
  await client.query(`DELETE FROM gamification.tb_fortcards_card_audience x USING ${FROM} WHERE x.fk_id_card = c.id AND c.state ? 'audiences'`, values);
  await client.query(
    `INSERT INTO gamification.tb_fortcards_card_audience (fk_id_card, fk_id_audience)
     SELECT c.id, a.id::int FROM ${FROM} CROSS JOIN LATERAL jsonb_array_elements_text(c.state->'audiences') a(id) WHERE c.state ? 'audiences'`, values);
  const GROUPS = `${FROM} CROSS JOIN LATERAL jsonb_each(c.state) g(name, value) WHERE g.name LIKE 'group:%'`;
  await client.query(
    `DELETE FROM gamification.tb_fortcards_group_card m USING (SELECT c.id, SUBSTRING(g.name FROM 7)::int AS id_group FROM ${GROUPS} AND g.value = 'null'::jsonb) gone
     WHERE m.fk_id_card = gone.id AND m.fk_id_group = gone.id_group`, values);
  await client.query(
    `INSERT INTO gamification.tb_fortcards_group_card (fk_id_card, fk_id_group, is_member, is_manual)
     SELECT c.id, SUBSTRING(g.name FROM 7)::int, (g.value->>0)::boolean, (g.value->>1)::boolean FROM ${GROUPS} AND g.value <> 'null'::jsonb
     ON CONFLICT (fk_id_group, fk_id_card) DO UPDATE SET is_member = EXCLUDED.is_member, is_manual = EXCLUDED.is_manual`, values);
}

/** O histórico do painel. Número do card, id e álbuns nunca fazem parte de uma mudança. */
class FortcardsChanges {
  async list() {
    return (await pool.query(
      `SELECT h.id_change AS id, h.action, h.summary, h.cards_count AS cards, a.name AS "authorName", h.created_at AS "createdAt", h.undone_at AS "undoneAt", u.name AS "undoneByName"
       FROM gamification.tb_fortcards_change h LEFT JOIN iam.vw_user_profile a ON a.id_user = h.fk_id_author LEFT JOIN iam.vw_user_profile u ON u.id_user = h.fk_id_undone_by
       ORDER BY h.id_change DESC LIMIT 50`)).rows;
  }

  /**
   * Devolve cada card ao que era. Um card em que alguém mexeu de novo nos mesmos campos fica como está: desfazer não pode apagar um
   * trabalho posterior. Desfazer também entra no histórico, então dá para voltar atrás.
   */
  async undo(changeId: number, userId: string | null) {
    const undone = await transaction(async (client) => {
      const change = (await client.query(
        `SELECT summary, cards, settings, undone_at FROM gamification.tb_fortcards_change WHERE id_change = $1 FOR UPDATE`, [changeId])).rows[0];
      if (!change) throw new HttpError(404, 'Alteração não encontrada.');
      if (change.undone_at) throw new HttpError(409, 'Esta alteração já foi desfeita.');
      const cards = change.cards as CardChange[];
      const { result, changeId: undoId } = await recordChange(
        client, { action: 'undo', summary: `Desfeito: ${change.summary}`, userId }, { ids: 'SELECT UNNEST($1::int[]) AS id_card', values: [cards.map((card) => card.id)] },
        async () => {
          const now = await snapshot(client, cards.map((card) => card.id));
          const exists = async (table: 'group' | 'audience') =>
            new Set((await client.query(`SELECT id_${table} AS id FROM gamification.tb_fortcards_${table}`)).rows.map((row) => row.id as number));
          const [groups, audiences] = [await exists('group'), await exists('audience')];
          const states = cards.flatMap(({ id, before, after }) => {
            const current = now.get(id);
            if (!current || Object.keys(after).some((key) => key !== 'updatedAt' && !same(current[key], after[key]) && !(key.startsWith('group:') && !groups.has(Number(key.slice(6)))))) return [];
            // Sem o público que valia antes, o card abriria para todos.
            if (((before.audiences ?? []) as number[]).some((audience) => !audiences.has(audience))) return [];
            const state = Object.fromEntries(Object.entries(before).filter(([key]) => !key.startsWith('group:') || groups.has(Number(key.slice(6)))));
            // Alguém mudou outro campo depois: se o card voltasse a seguir o catálogo, ele desfaria essa escolha.
            if ('updatedAt' in after && !same(current.updatedAt, after.updatedAt)) { delete state.updatedAt; delete state.isAuto; }
            return [{ id, state }];
          });
          if (!states.length) throw new HttpError(409, 'Todos os cards desta alteração foram mudados de novo depois dela. Desfaça antes a mais recente.');
          await apply(client, states);
          const release = change.settings as { before: AutoRelease; after: AutoRelease } | null;
          if (release && (await readSettings(client)).autoRelease === release.after) await saveSettings({ autoRelease: release.before }, client);
          return { updated: states.length, skipped: cards.length - states.length };
        });
      await client.query('UPDATE gamification.tb_fortcards_change SET undone_at = NOW(), fk_id_undone_by = $2 WHERE id_change = $1', [changeId, userId]);
      return { ...result, changeId: undoId };
    });
    fortcardsSiteImages.wake();
    return undone;
  }
}

export const fortcardsChanges = new FortcardsChanges();
