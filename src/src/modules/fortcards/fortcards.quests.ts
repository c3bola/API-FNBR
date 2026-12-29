import { pool } from '../../infra/database/postgres.config';
import { Queryable } from '../../infra/database/transaction';
import { BRASILIA_OFFSET_MS, Coin, DAY_MS } from './fortcards.config';

/** O que cada tipo de missão pede. Um novo precisa existir aqui, em `PROGRESS`, na migração, no contrato e no painel. */
export const QUEST_KINDS = [
  'start', 'album', 'cards', 'star', 'join', 'pack', 'receive', 'crew', 'shop', 'evolve', 'trade', 'offer', 'wanted', 'mark', 'favorite', 'like', 'liked'] as const;
export type QuestKind = (typeof QUEST_KINDS)[number];
/** Olham como a pessoa está agora, e não o que ela fez: repetidas, pagariam de novo sem ninguém fazer nada. */
export const ONCE_KINDS: readonly QuestKind[] = ['start', 'album', 'cards', 'join', 'mark', 'favorite'];
/** Não têm quantidade: ou a pessoa fez, ou não. */
export const SINGLE_KINDS: readonly QuestKind[] = ['start', 'album', 'join'];

export type RepeatUnit = 'hour' | 'day' | 'week' | 'month';
export interface QuestSchedule { repeatUnit: RepeatUnit | null; repeatEvery: number; startsAt: Date | null; endsAt: Date | null }
export interface Quest extends QuestSchedule {
  id: number; kind: QuestKind; title: string; description: string; target: number; chat: string | null; chatName: string | null; chatUrl: string | null; rewardCoin: Coin; rewardAmount: number;
}

const HOUR_MS = 60 * 60 * 1000;
const UNIT_MS = { hour: HOUR_MS, day: DAY_MS, week: 7 * DAY_MS };

/** Começo da hora, do dia, da semana (segunda-feira) ou do mês. `local` já está no horário de Brasília. */
function floor(local: number, unit: RepeatUnit): number {
  if (unit === 'month') { const date = new Date(local); return Date.UTC(date.getUTCFullYear(), date.getUTCMonth()); }
  // 1970-01-01 foi uma quinta-feira: a segunda-feira seguinte é o dia 5.
  const origin = unit === 'week' ? 4 * DAY_MS : 0;
  return Math.floor((local - origin) / UNIT_MS[unit]) * UNIT_MS[unit] + origin;
}

/** O período de agora de uma missão que se repete, contado em Brasília a partir de `anchor`: `from` inclusive, `until` exclusive. */
export function questPeriod(unit: RepeatUnit, every: number, anchor: Date, now: Date): { from: Date; until: Date } {
  const start = floor(anchor.getTime() - BRASILIA_OFFSET_MS, unit);
  const local = now.getTime() - BRASILIA_OFFSET_MS;
  const at = (index: number): number => {
    if (unit !== 'month') return start + index * every * UNIT_MS[unit];
    const date = new Date(start);
    return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + index * every);
  };
  const [first, current] = [new Date(start), new Date(local)];
  const index = Math.floor(unit === 'month'
    ? ((current.getUTCFullYear() - first.getUTCFullYear()) * 12 + current.getUTCMonth() - first.getUTCMonth()) / every
    : (local - start) / (every * UNIT_MS[unit]));
  return { from: new Date(at(index) + BRASILIA_OFFSET_MS), until: new Date(at(index + 1) + BRASILIA_OFFSET_MS) };
}

export interface QuestWindow { id: number; /** O que a pessoa fez antes disto não conta. */ since: Date | null; /** Quando ela volta a valer. */ renewsAt: Date | null }

export async function questWindows(db: Queryable = pool, now = new Date()): Promise<Map<number, QuestWindow>> {
  const { rows } = await db.query<QuestSchedule & { id: number; createdAt: Date }>(
    `SELECT id_quest AS id, repeat_unit AS "repeatUnit", repeat_every AS "repeatEvery", starts_at AS "startsAt", ends_at AS "endsAt", created_at AS "createdAt" FROM gamification.tb_fortcards_quest`);
  return new Map(rows.map(({ id, repeatUnit, repeatEvery, startsAt, endsAt, createdAt }): [number, QuestWindow] => {
    if (!repeatUnit) return [id, { id, since: startsAt, renewsAt: null }];
    const { from, until } = questPeriod(repeatUnit, repeatEvery, startsAt ?? createdAt, now);
    return [id, { id, since: startsAt && startsAt > from ? startsAt : from, renewsAt: endsAt && endsAt <= until ? null : until }];
  }));
}

/** Parâmetros de `WINDOW_JOIN`, na ordem. */
export const windowValues = (windows: Map<number, QuestWindow>): [number[], (string | null)[]] =>
  [[...windows.keys()], [...windows.values()].map(({ since }) => since?.toISOString() ?? null)];
export const windowJoin = (ids: string, since: string) =>
  `JOIN (SELECT id, COALESCE(since, '-infinity') AS since FROM UNNEST(${ids}::int[], ${since}::timestamptz[]) w(id, since)) win ON win.id = q.id_quest`;

/** Está no ar: ligada, já começou e ainda não acabou. */
export const LIVE_QUEST = '(q.is_active AND (q.starts_at IS NULL OR q.starts_at <= NOW()) AND (q.ends_at IS NULL OR q.ends_at > NOW()))';
/** A pessoa já cumpriu: uma vez, ou neste período quando a missão se repete. `d` é a linha de `tb_fortcards_quest_done`. */
export const QUEST_DONE = '(d.fk_id_user IS NOT NULL AND (q.repeat_unit IS NULL OR COALESCE(d.period_at, d.created_at) >= win.since))';

const S = 'gamification.tb_fortcards';
/**
 * Uma troca `t` só conta quando leva algo novo: os mesmos cards indo e voltando entre as mesmas duas pessoas valem uma vez a cada 30 dias.
 */
export const REPEATED_TRADE = `EXISTS (SELECT 1 FROM ${S}_trade before JOIN ${S}_trade_item old ON old.fk_id_trade = before.id_trade JOIN ${S}_trade_item item ON item.fk_id_card = old.fk_id_card AND item.fk_id_trade = t.id_trade
  WHERE before.status = 'done' AND before.id_trade <> t.id_trade AND ((before.fk_id_user, before.fk_id_partner) IN ((t.fk_id_user, t.fk_id_partner), (t.fk_id_partner, t.fk_id_user)))
    AND before.finished_at < t.finished_at AND before.finished_at > t.finished_at - INTERVAL '30 days')`;
/** Uma troca aberta conta quando alguém a aceita ou, na vitrine, depois de uma hora no ar: abrir e cancelar em seguida não paga missão. */
const OPENED_TRADE = `(t.status = 'done' OR (t.status = 'open' AND t.kind = 'offer' AND t.created_at < NOW() - INTERVAL '1 hour'))`;
/** Quanto a pessoa `$1` já fez de cada missão `q`. As de canal dependem da conferência no Telegram, que chega em `$2`. */
export const PROGRESS = `(CASE q.kind
  WHEN 'start' THEN 1
  WHEN 'album' THEN (p.album_at IS NOT NULL)::int
  WHEN 'cards' THEN (SELECT COUNT(*) FROM ${S}_album a WHERE a.fk_id_user = $1)
  WHEN 'mark' THEN (SELECT COUNT(*) FROM ${S}_album a WHERE a.fk_id_user = $1 AND a.is_for_trade AND a.amount > 0)
  WHEN 'favorite' THEN (SELECT COUNT(*) FROM ${S}_album a WHERE a.fk_id_user = $1 AND a.is_favorite)
  WHEN 'pack' THEN (SELECT COUNT(*) FROM ${S}_statement s WHERE s.fk_id_user = $1 AND s.origin = 'card' AND s.coin = 'coupon' AND s.created_at >= win.since)
  WHEN 'star' THEN (SELECT COUNT(*) FROM ${S}_statement s WHERE s.fk_id_user = $1 AND s.origin = 'card' AND s.coin = 'star' AND s.created_at >= win.since)
  WHEN 'shop' THEN (SELECT COUNT(*) FROM ${S}_statement s WHERE s.fk_id_user = $1 AND s.origin = 'shop' AND s.created_at >= win.since)
  WHEN 'crew' THEN (SELECT COUNT(*) FROM ${S}_crew_claim c WHERE c.fk_id_user = $1 AND c.created_at >= win.since)
  WHEN 'evolve' THEN (SELECT COUNT(*) FROM ${S}_evolution e WHERE e.fk_id_user = $1 AND e.created_at >= win.since)
  WHEN 'trade' THEN (SELECT COUNT(*) FROM ${S}_trade t WHERE t.status = 'done' AND (t.fk_id_user = $1 OR t.fk_id_partner = $1) AND t.finished_at >= win.since AND NOT ${REPEATED_TRADE})
  WHEN 'offer' THEN (SELECT COUNT(*) FROM ${S}_trade t WHERE ${OPENED_TRADE} AND NOT t.is_wanted AND t.fk_id_user = $1 AND t.created_at >= win.since)
  WHEN 'wanted' THEN (SELECT COUNT(*) FROM ${S}_trade t WHERE ${OPENED_TRADE} AND t.is_wanted AND t.fk_id_user = $1 AND t.created_at >= win.since)
  WHEN 'like' THEN (SELECT COUNT(*) FROM ${S}_album_like l WHERE l.fk_id_user = $1 AND l.removed_at IS NULL AND l.created_at >= win.since)
  WHEN 'liked' THEN (SELECT COUNT(*) FROM ${S}_album_like l WHERE l.fk_id_owner = $1 AND l.removed_at IS NULL AND l.created_at >= win.since)
  WHEN 'receive' THEN
    (SELECT COALESCE(SUM(1 + CARDINALITY(s.extra_cards)), 0) FROM ${S}_statement s WHERE s.fk_id_user = $1 AND s.origin IN ('card', 'shop') AND s.created_at >= win.since)
    + (SELECT COUNT(*) FROM ${S}_crew_claim c WHERE c.fk_id_user = $1 AND c.created_at >= win.since)
    + (SELECT COALESCE(SUM(v.amount), 0) FROM ${S}_delivery v WHERE v.fk_id_user = $1 AND v.created_at >= win.since)
    + (SELECT COUNT(*) FROM ${S}_trade t JOIN ${S}_trade_item i ON i.fk_id_trade = t.id_trade WHERE t.status = 'done' AND t.finished_at >= win.since AND NOT ${REPEATED_TRADE}
         AND ((t.fk_id_user = $1 AND i.side = 'take') OR (t.fk_id_partner = $1 AND i.side = 'give')))
  ELSE COALESCE(q.chat = ANY($2::text[]), FALSE)::int END)`;

const UNIT_NAMES: Record<RepeatUnit, [one: string, many: string]> = { hour: ['toda hora', 'horas'], day: ['todo dia', 'dias'], week: ['toda semana', 'semanas'], month: ['todo mês', 'meses'] };
/** `todo dia`, `a cada 3 dias`. Vazio quando a missão não se repete. */
export const repeatText = ({ repeatUnit, repeatEvery }: Pick<QuestSchedule, 'repeatUnit' | 'repeatEvery'>): string =>
  !repeatUnit ? '' : repeatEvery === 1 ? UNIT_NAMES[repeatUnit][0] : `a cada ${repeatEvery} ${UNIT_NAMES[repeatUnit][1]}`;
