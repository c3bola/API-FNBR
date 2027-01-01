import { pool } from '../../infra/database/postgres.config';
import { Queryable } from '../../infra/database/transaction';
import { BRASILIA_OFFSET_MS, Coin, DAY_MS } from './fortcards.config';

/** O que cada tipo de missão pede. Um novo precisa existir aqui, em `PROGRESS`, na migração, no contrato e no painel. */
export const QUEST_KINDS = [
  'start', 'album', 'cards', 'star', 'join', 'pack', 'receive', 'crew', 'shop', 'evolve', 'trade', 'offer', 'wanted', 'mark', 'favorite', 'like', 'liked',
  'accounts', 'twitch', 'live_coupon', 'live_star', 'follow',
  'game_run', 'game_day', 'game_score', 'game_distance', 'game_metres', 'game_stage', 'game_coin', 'game_elemental', 'game_legend', 'game_prize', 'game_skin',
  'game_word', 'game_invade', 'game_overtake', 'game_win', 'game_secret'] as const;
export type QuestKind = (typeof QUEST_KINDS)[number];
/** Olham como a pessoa está agora, e não o que ela fez: repetidas, pagariam de novo sem ninguém fazer nada. */
export const ONCE_KINDS: readonly QuestKind[] = ['start', 'album', 'cards', 'join', 'mark', 'favorite', 'accounts', 'twitch', 'follow', 'game_secret'];
/** Não têm quantidade: ou a pessoa fez, ou não. */
export const SINGLE_KINDS: readonly QuestKind[] = ['start', 'album', 'join', 'twitch', 'game_secret'];

/** Telegram, Google e Twitch. */
export const MAX_ACCOUNTS = 3;

export type RepeatUnit = 'hour' | 'day' | 'week' | 'month';
export interface QuestSchedule { repeatUnit: RepeatUnit | null; repeatEvery: number; startsAt: Date | null; endsAt: Date | null }
export interface Quest extends QuestSchedule {
  id: number; kind: QuestKind; title: string; description: string; target: number; chat: string | null; chatName: string | null; chatUrl: string | null; rewardCoin: Coin; rewardAmount: number;
  /** O prêmio que só as primeiras pessoas levam, no lugar da recompensa comum. `firstLeft` diz quantos ainda não saíram. */
  firstCount: number; firstLeft: number; firstCoin: Coin; firstAmount: number; /** Esta pessoa levou o prêmio dos primeiros. */ isFirst?: boolean;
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
  const { rows } = await db.query<QuestSchedule & { id: number; createdAt: Date; activatedAt: Date | null; isRetroactive: boolean }>(
    `SELECT id_quest AS id, activated_at AS "activatedAt", is_retroactive AS "isRetroactive", repeat_unit AS "repeatUnit", repeat_every AS "repeatEvery", starts_at AS "startsAt", ends_at AS "endsAt", created_at AS "createdAt" FROM gamification.tb_fortcards_quest`);
  return new Map(rows.map(({ id, repeatUnit, repeatEvery, startsAt, endsAt, createdAt, activatedAt, isRetroactive }): [number, QuestWindow] => {
    const start = startsAt ?? (isRetroactive ? null : activatedAt);
    if (!repeatUnit) return [id, { id, since: start, renewsAt: null }];
    const { from, until } = questPeriod(repeatUnit, repeatEvery, startsAt ?? createdAt, now);
    return [id, { id, since: start && start > from ? start : from, renewsAt: endsAt && endsAt <= until ? null : until }];
  }));
}

/** Parâmetros de `WINDOW_JOIN`, na ordem. */
export const windowValues = (windows: Map<number, QuestWindow>): [number[], (string | null)[]] =>
  [[...windows.keys()], [...windows.values()].map(({ since }) => since?.toISOString() ?? null)];
export const windowJoin = (ids: string, since: string) =>
  `JOIN (SELECT id, COALESCE(since, '-infinity') AS since FROM UNNEST(${ids}::int[], ${since}::timestamptz[]) w(id, since)) win ON win.id = q.id_quest`;

/** Está no ar: ligada, já começou e ainda não acabou. A que só premia os primeiros acaba com os prêmios. */
export const LIVE_QUEST = '(q.is_active AND (q.starts_at IS NULL OR q.starts_at <= NOW()) AND (q.ends_at IS NULL OR q.ends_at > NOW()) AND (q.reward_amount > 0 OR q.first_given < q.first_count))';
/** A pessoa já cumpriu: uma vez, ou neste período quando a missão se repete. `d` é a linha de `tb_fortcards_quest_done`. */
export const QUEST_DONE = '(d.fk_id_user IS NOT NULL AND (q.repeat_unit IS NULL OR COALESCE(d.period_at, d.created_at) >= win.since))';

const S = 'gamification.tb_fortcards';
/**
 * O card do item `i` já passou entre as mesmas duas pessoas da troca `t` nos 30 dias anteriores, em qualquer direção. Vale por card: a parte
 * nova de uma troca continua contando. Cada passagem recomeça o prazo, então um card que vai e volta toda semana conta uma vez só.
 */
const REPEATED_CARD = `EXISTS (SELECT 1 FROM ${S}_trade before JOIN ${S}_trade_item old ON old.fk_id_trade = before.id_trade AND old.fk_id_card = i.fk_id_card
  WHERE before.status = 'done' AND before.id_trade <> t.id_trade AND ((before.fk_id_user, before.fk_id_partner) IN ((t.fk_id_user, t.fk_id_partner), (t.fk_id_partner, t.fk_id_user)))
    AND before.finished_at < t.finished_at AND before.finished_at > t.finished_at - INTERVAL '30 days')`;
/** Os cards repetidos da troca `t`. */
export const REPEATED_CARDS = `(SELECT i.fk_id_card FROM ${S}_trade_item i WHERE i.fk_id_trade = t.id_trade AND ${REPEATED_CARD})`;
/** Pelo menos um card da troca `t` ainda não tinha passado entre as duas pessoas. */
const HAS_NEW_CARD = `EXISTS (SELECT 1 FROM ${S}_trade_item i WHERE i.fk_id_trade = t.id_trade AND NOT ${REPEATED_CARD})`;
/** Das corridas aprovadas da pessoa `$1`, contadas quando acabaram. As de menos de 100 metros ficam de fora: cair de propósito não é jogar. */
const races = (what: string) => `(SELECT ${what} FROM gamification.tb_game_run g WHERE g.fk_id_user = $1 AND g.status = 'approved' AND g.counts_quests AND g.metres >= 100 AND g.finished_at >= win.since)`;
/** As invasões das corridas da pessoa `$1`, pelos valores de `INVADED` do motor. O mesmo rival conta uma vez por dia, também em corridas diferentes dele: encontrar alguém várias vezes não rende mais. */
const invasions = (when: string) => `(SELECT COUNT(DISTINCT ((g.finished_at AT TIME ZONE 'America/Sao_Paulo')::date, COALESCE(owner.fk_id_user, met.rival))) FROM gamification.tb_game_run g
    CROSS JOIN LATERAL UNNEST(g.rivals, g.invaded) met(rival, how) LEFT JOIN gamification.tb_game_run owner ON owner.id_run = met.rival
    WHERE g.fk_id_user = $1 AND g.status = 'approved' AND g.counts_quests AND g.metres >= 100 AND g.finished_at >= win.since AND ${when})`;
/** Quanto a pessoa `$1` já fez de cada missão `q`. As de abrir trocas usam `qualified_at` (`fortcards.qualify.ts`): contam no período em que a oferta completou uma hora ou foi aceita. As de ficar num canal, do Telegram ou da Twitch, dependem da conferência que chega em `$2`, e a de seguir qualquer canal do Clubinho, da que `checkFollows` guardou. */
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
  WHEN 'trade' THEN (SELECT COUNT(*) FROM ${S}_trade t WHERE t.status = 'done' AND (t.fk_id_user = $1 OR t.fk_id_partner = $1) AND t.finished_at >= win.since AND ${HAS_NEW_CARD})
  WHEN 'offer' THEN (SELECT COUNT(*) FROM ${S}_trade t WHERE NOT t.is_wanted AND t.fk_id_user = $1 AND t.qualified_at >= win.since)
  WHEN 'wanted' THEN (SELECT COUNT(*) FROM ${S}_trade t WHERE t.is_wanted AND t.fk_id_user = $1 AND t.qualified_at >= win.since)
  WHEN 'like' THEN (SELECT COUNT(*) FROM ${S}_album_like l WHERE l.fk_id_user = $1 AND l.removed_at IS NULL AND l.created_at >= win.since)
  WHEN 'liked' THEN (SELECT COUNT(*) FROM ${S}_album_like l JOIN iam.tb_user liker ON liker.id_user = l.fk_id_user AND liker.status = 'active' WHERE l.fk_id_owner = $1 AND l.removed_at IS NULL AND l.created_at >= win.since)
  WHEN 'accounts' THEN (SELECT COUNT(DISTINCT i.provider) FROM iam.tb_user_identity i WHERE i.fk_id_user = $1 AND i.provider IN ('telegram', 'google', 'twitch'))
  WHEN 'twitch' THEN (SELECT COUNT(*) FROM iam.tb_user_identity i WHERE i.fk_id_user = $1 AND i.provider = 'twitch')
  WHEN 'live_coupon' THEN (SELECT COUNT(*) FROM ${S}_stream_redemption r WHERE r.fk_id_user = $1 AND r.status = 'delivered' AND r.coin = 'coupon' AND r.decided_at >= win.since)
  WHEN 'live_star' THEN (SELECT COUNT(*) FROM ${S}_stream_redemption r WHERE r.fk_id_user = $1 AND r.status = 'delivered' AND r.coin = 'star' AND r.decided_at >= win.since)
  WHEN 'game_run' THEN ${races('COUNT(*)')}
  WHEN 'game_day' THEN ${races(`COUNT(DISTINCT (g.finished_at AT TIME ZONE 'America/Sao_Paulo')::date)`)}
  WHEN 'game_score' THEN ${races('COALESCE(MAX(CASE WHEN g.is_easy THEN COALESCE(g.full_score, g.score) ELSE g.score END), 0)')}
  WHEN 'game_distance' THEN ${races('COALESCE(MAX(g.metres), 0)')}
  WHEN 'game_metres' THEN ${races('COALESCE(SUM(g.metres), 0)')}
  WHEN 'game_stage' THEN ${races('COALESCE(MAX(g.stage + 1), 0)')}
  WHEN 'game_coin' THEN ${races('COALESCE(SUM(g.coins), 0)')}
  WHEN 'game_elemental' THEN ${races('COALESCE(SUM((SELECT SUM(c) FROM UNNEST(g.captured) c)), 0)')}
  WHEN 'game_legend' THEN ${races('COALESCE(SUM(g.captured[6]), 0)')}
  WHEN 'game_prize' THEN (SELECT COUNT(*) FROM gamification.tb_game_prize z WHERE z.fk_id_user = $1 AND z.taken_at IS NULL AND z.paid_at >= win.since)
  WHEN 'game_skin' THEN (SELECT COUNT(*) FROM gamification.tb_game_character x WHERE x.fk_id_user = $1 AND x.price > 0 AND x.created_at >= win.since)
  WHEN 'game_word' THEN ${races('COALESCE(SUM(g.words), 0)')}
  WHEN 'game_invade' THEN ${invasions('met.how > 0')}
  WHEN 'game_overtake' THEN ${invasions('met.how & 2 > 0')}
  WHEN 'game_win' THEN ${invasions('met.how & 4 > 0')}
  WHEN 'game_secret' THEN ${races('(COUNT(*) FILTER (WHERE g.secret = 2) > 0)::int')}
  WHEN 'follow' THEN CASE WHEN q.chat IS NULL THEN (SELECT COUNT(*) FROM ${S}_stream_follow f WHERE f.fk_id_user = $1) ELSE COALESCE(q.chat = ANY($2::text[]), FALSE)::int END
  WHEN 'receive' THEN
    (SELECT COALESCE(SUM(1 + CARDINALITY(s.extra_cards)), 0) FROM ${S}_statement s WHERE s.fk_id_user = $1 AND s.origin IN ('card', 'shop') AND s.created_at >= win.since)
    + (SELECT COUNT(*) FROM ${S}_crew_claim c WHERE c.fk_id_user = $1 AND c.created_at >= win.since)
    + (SELECT COALESCE(SUM(1 + CARDINALITY(r.extra_cards)), 0) FROM ${S}_stream_redemption r WHERE r.fk_id_user = $1 AND r.status = 'delivered' AND r.decided_at >= win.since)
    + (SELECT COUNT(*) FROM gamification.tb_game_prize z WHERE z.fk_id_user = $1 AND z.fk_id_card IS NOT NULL AND z.taken_at IS NULL AND z.paid_at >= win.since)
    + (SELECT COALESCE(SUM(v.amount), 0) FROM ${S}_delivery v WHERE v.fk_id_user = $1 AND v.created_at >= win.since)
    + (SELECT COUNT(*) FROM ${S}_trade t JOIN ${S}_trade_item i ON i.fk_id_trade = t.id_trade WHERE t.status = 'done' AND t.finished_at >= win.since AND NOT ${REPEATED_CARD}
         AND ((t.fk_id_user = $1 AND i.side = 'take') OR (t.fk_id_partner = $1 AND i.side = 'give')))
  ELSE COALESCE(q.chat = ANY($2::text[]), FALSE)::int END)`;

const UNIT_NAMES: Record<RepeatUnit, [one: string, many: string]> = { hour: ['toda hora', 'horas'], day: ['todo dia', 'dias'], week: ['toda semana', 'semanas'], month: ['todo mês', 'meses'] };
/** `todo dia`, `a cada 3 dias`. Vazio quando a missão não se repete. */
export const repeatText = ({ repeatUnit, repeatEvery }: Pick<QuestSchedule, 'repeatUnit' | 'repeatEvery'>): string =>
  !repeatUnit ? '' : repeatEvery === 1 ? UNIT_NAMES[repeatUnit][0] : `a cada ${repeatEvery} ${UNIT_NAMES[repeatUnit][1]}`;
