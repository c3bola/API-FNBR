import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { TODAY } from '../bots/bots.service';

interface GroupCount { chatId: number; day: string; hour: number; messages: number; joins: number; leaves: number }
interface MemberCount { chatId: number; userId: number; name: string; username?: string; day: string; messages: number; spacedMessages: number }
export interface MetricsBatch { batchId: string; groups: GroupCount[]; members: MemberCount[] }

export const MEMBER_DAYS = 365;
const TOP_MEMBERS = 20;

/** Contagem das mensagens dos grupos. O texto delas nunca chega à API. */
class MetricsService {
  async add({ batchId, groups, members }: MetricsBatch): Promise<{ accepted: boolean }> {
    return transaction(async (client) => {
      const isNew = await client.query('INSERT INTO metrics.tb_batch (id_batch) VALUES ($1) ON CONFLICT DO NOTHING', [batchId]);
      if (!isNew.rowCount) return { accepted: false };
      await client.query(
        `INSERT INTO metrics.tb_group_hour AS g (chat_id, day, hour, messages, joins, leaves)
         SELECT "chatId", day, hour, SUM(messages), SUM(joins), SUM(leaves) FROM jsonb_to_recordset($1::jsonb) AS x("chatId" bigint, day date, hour int, messages int, joins int, leaves int)
         GROUP BY 1, 2, 3 ORDER BY 1, 2, 3
         ON CONFLICT (chat_id, day, hour) DO UPDATE SET messages = g.messages + EXCLUDED.messages, joins = g.joins + EXCLUDED.joins, leaves = g.leaves + EXCLUDED.leaves`, [JSON.stringify(groups)]);
      const written = await client.query(
        `INSERT INTO metrics.tb_member_day AS m (chat_id, telegram_user_id, day, messages, spaced_messages)
         SELECT "chatId", "userId", day, SUM(messages), SUM("spacedMessages") FROM jsonb_to_recordset($1::jsonb) AS x("chatId" bigint, "userId" bigint, day date, messages int, "spacedMessages" int)
         GROUP BY 1, 2, 3 ORDER BY 1, 3, 2
         ON CONFLICT (chat_id, day, telegram_user_id) DO UPDATE SET messages = m.messages + EXCLUDED.messages, spaced_messages = m.spaced_messages + EXCLUDED.spaced_messages
         RETURNING chat_id AS "chatId", day::text AS day, xmax = 0 AS "isFirst"`, [JSON.stringify(members)]);
      // Quem escreve pela primeira vez no dia soma uma pessoa ativa.
      await client.query(
        `INSERT INTO metrics.tb_group_day AS g (chat_id, day, active_members)
         SELECT "chatId", day, COUNT(*) FROM jsonb_to_recordset($1::jsonb) AS x("chatId" bigint, day date) GROUP BY 1, 2 ORDER BY 1, 2
         ON CONFLICT (chat_id, day) DO UPDATE SET active_members = g.active_members + EXCLUDED.active_members`, [JSON.stringify(written.rows.filter((row) => row.isFirst))]);
      await client.query(
        `INSERT INTO metrics.tb_person AS p (telegram_user_id, name, username)
         SELECT DISTINCT ON ("userId") "userId", name, username FROM jsonb_to_recordset($1::jsonb) AS x("userId" bigint, name text, username text) ORDER BY "userId"
         ON CONFLICT (telegram_user_id) DO UPDATE SET name = EXCLUDED.name, username = EXCLUDED.username, updated_at = NOW()
         WHERE (p.name, p.username) IS DISTINCT FROM (EXCLUDED.name, EXCLUDED.username)`, [JSON.stringify(members)]);
      return { accepted: true };
    });
  }

  async overview(days: number, groupId?: string) {
    const chatId = groupId ? await this.chatOf(groupId) : null;
    /** Só grupos ainda cadastrados: os números de um grupo apagado ficam guardados, sem nome para mostrar. */
    const CHATS = `(SELECT c.platform_id::bigint AS chat_id, c.id_comunidade AS id, c.name FROM community.tb_comunidade c WHERE c.platform = 'telegram' AND c.platform_id ~ '^-?[0-9]+$')`;
    const IN_PERIOD = `day > ${TODAY} - $1::int AND day <= ${TODAY}`;
    const ONE = '($2::bigint IS NULL OR chat_id = $2)';
    const values = [days, chatId];
    const [since, groups, active, daily, hours, topMembers] = await Promise.all([
      pool.query(`SELECT chat_id::text AS chat, MIN(day)::text AS day, MIN(day) <= ${TODAY} - 2 * $1::int + 1 AS "hasPrevious" FROM metrics.tb_group_hour JOIN ${CHATS} c USING (chat_id) GROUP BY chat_id`, [days]),
      pool.query(
        `SELECT c.chat_id::text AS chat, c.id, c.name, COALESCE(SUM(g.messages) FILTER (WHERE ${IN_PERIOD}), 0)::int AS messages, COALESCE(SUM(g.messages) FILTER (WHERE NOT (${IN_PERIOD})), 0)::int AS previous,
                COALESCE(SUM(g.joins) FILTER (WHERE ${IN_PERIOD}), 0)::int AS joins, COALESCE(SUM(g.leaves) FILTER (WHERE ${IN_PERIOD}), 0)::int AS leaves,
                (SELECT COUNT(DISTINCT m.telegram_user_id)::int FROM metrics.tb_member_day m WHERE m.chat_id = c.chat_id AND ${IN_PERIOD.replaceAll('day ', 'm.day ')}) AS "activeMembers"
         FROM ${CHATS} c JOIN metrics.tb_group_hour g ON g.chat_id = c.chat_id AND g.day > ${TODAY} - 2 * $1::int AND g.day <= ${TODAY}
         GROUP BY c.chat_id, c.id, c.name ORDER BY messages DESC, c.name`, [days]),
      pool.query(`SELECT COUNT(DISTINCT telegram_user_id)::int AS total FROM metrics.tb_member_day JOIN ${CHATS} c USING (chat_id) WHERE ${IN_PERIOD} AND ${ONE}`, values),
      pool.query(
        `WITH hours AS (SELECT day, SUM(messages)::int AS messages, SUM(joins)::int AS joins, SUM(leaves)::int AS leaves FROM metrics.tb_group_hour JOIN ${CHATS} c USING (chat_id) WHERE ${IN_PERIOD} AND ${ONE} GROUP BY day),
              -- Entre grupos, a mesma pessoa conta uma vez; num grupo só, o total guardado vale mesmo depois que os dados por pessoa vencem.
              people AS (SELECT day, CASE WHEN $2::bigint IS NULL THEN COUNT(DISTINCT telegram_user_id)::int END AS total FROM metrics.tb_member_day JOIN ${CHATS} c USING (chat_id) WHERE ${IN_PERIOD} AND ${ONE} GROUP BY day)
         SELECT d::date::text AS date, COALESCE(h.messages, 0) AS messages, COALESCE(h.joins, 0) AS joins, COALESCE(h.leaves, 0) AS leaves, COALESCE(p.total, g.active_members, 0) AS "activeMembers"
         FROM generate_series(GREATEST(${TODAY} - $1::int + 1, (SELECT MIN(day) FROM metrics.tb_group_hour WHERE ${ONE})), ${TODAY}, INTERVAL '1 day') d
         LEFT JOIN hours h ON h.day = d::date LEFT JOIN people p ON p.day = d::date LEFT JOIN metrics.tb_group_day g ON g.day = d::date AND g.chat_id = $2
         WHERE EXISTS (SELECT 1 FROM metrics.tb_group_hour WHERE ${ONE}) ORDER BY 1`, values),
      pool.query(`SELECT EXTRACT(ISODOW FROM day)::int AS weekday, hour::int AS hour, SUM(messages)::int AS messages FROM metrics.tb_group_hour JOIN ${CHATS} c USING (chat_id) WHERE ${IN_PERIOD} AND ${ONE} GROUP BY 1, 2 ORDER BY 1, 2`, values),
      pool.query(
        `SELECT m.telegram_user_id::float8 AS "telegramId", u.id_user AS "memberId", COALESCE(p.name, u.name, m.telegram_user_id::text) AS name, COALESCE(p.username, u.username) AS username, m.messages, m.days AS "activeDays"
         FROM (SELECT telegram_user_id, SUM(messages)::int AS messages, COUNT(DISTINCT day)::int AS days FROM metrics.tb_member_day JOIN ${CHATS} c USING (chat_id) WHERE ${IN_PERIOD} AND ${ONE}
               GROUP BY telegram_user_id ORDER BY 2 DESC, 1 LIMIT ${TOP_MEMBERS}) m
         LEFT JOIN metrics.tb_person p USING (telegram_user_id) LEFT JOIN iam.vw_user_profile u ON u.telegram_id = m.telegram_user_id ORDER BY m.messages DESC, m.telegram_user_id`, values)]);
    const started = new Map(since.rows.map((row) => [row.chat as string, row]));
    // Comparar com dias que ainda não eram contados mostraria um crescimento que não houve.
    const list = groups.rows.map(({ chat, previous, ...group }) => ({ chat, ...group, previousMessages: started.get(chat)?.hasPrevious ? previous as number : null }));
    const shown = list.filter((group) => chatId === null || group.chat === chatId);
    const sum = (key: 'messages' | 'joins' | 'leaves') => shown.reduce((total, group) => total + group[key], 0);
    const firstDays = since.rows.filter((row) => chatId === null || row.chat === chatId);
    return {
      days, since: firstDays.map((row) => row.day as string).sort()[0] ?? null,
      totals: {
        messages: sum('messages'), joins: sum('joins'), leaves: sum('leaves'), activeMembers: active.rows[0].total,
        previousMessages: shown.length && shown.every((group) => group.previousMessages !== null) ? shown.reduce((total, group) => total + group.previousMessages!, 0) : null },
      daily: daily.rows, hours: hours.rows, topMembers: topMembers.rows, groups: list.map(({ chat: _chat, ...group }) => group),
    };
  }

  private async chatOf(groupId: string): Promise<string> {
    const { rows } = await pool.query(`SELECT platform_id AS chat FROM community.tb_comunidade WHERE id_comunidade = $1 AND platform = 'telegram'`, [groupId]);
    if (!rows[0]) throw new HttpError(404, 'Grupo não encontrado.');
    return rows[0].chat;
  }
}

export const metricsService = new MetricsService();
