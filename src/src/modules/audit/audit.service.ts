import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { callGateway, invalidateGatewayCache } from '../../shared/gateway-client';
import { AuditChange } from './audit.diff';
import { AREAS, AuditArea } from './audit.rules';

export type AuditOrigin = 'panel' | 'bot' | 'system';
export interface NewAuditEvent {
  origin: AuditOrigin; area: AuditArea; action: string; summary: string; targetId?: string | null; targetName?: string | null; botId?: string | null;
  /** Conta de quem agiu ou, vindo do gateway, o id dela no Telegram. */
  actorId?: string | null; actorTelegramId?: number | null;
  changes?: AuditChange[]; details?: AuditChange[];
}
export interface AuditFilters { area?: string; origin?: string; actorId?: string; search?: string; from?: string; to?: string; before?: number }

export const AUDIT_DAYS = 365;
const PAGE_SIZE = 50;
const PURPOSE = 'log:auditoria';
const MAX_LINES = 8;

const esc = (value: string): string => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const short = (value: string | null): string => value === null ? 'vazio' : value.length > 80 ? `${value.slice(0, 80)}…` : value;

class AuditService {
  /** Um envio de cada vez: uma sequência de mudanças não estoura o limite do Telegram. */
  private sending: Promise<void> = Promise.resolve();

  async record(event: NewAuditEvent): Promise<void> {
    const { rows: [saved] } = await pool.query(
      `INSERT INTO audit.tb_event (origin, area, action, summary, target_id, target_name, actor_id, actor_name, bot_id, changes, details)
       SELECT $1, $2, $3, $4, $5, $6, COALESCE(p.id_user, $7::uuid), p.name, $9, $10::jsonb, $11::jsonb
       FROM (SELECT 1) one LEFT JOIN iam.vw_user_profile p ON p.id_user = $7::uuid OR p.telegram_id = $8::bigint LIMIT 1 RETURNING actor_name AS "actorName"`,
      [event.origin, event.area, event.action.slice(0, 150), event.summary.slice(0, 300), event.targetId?.slice(0, 150) ?? null, event.targetName?.slice(0, 300) ?? null,
        event.actorId ?? null, event.actorTelegramId ?? null, event.botId ?? null, JSON.stringify(event.changes ?? []), JSON.stringify(event.details ?? [])]);
    // O que é feito pelos comandos os bots já publicam nos próprios logs.
    if (event.origin !== 'bot') await this.publish(event, saved.actorName);
  }

  private async publish(event: NewAuditEvent, actorName: string | null): Promise<void> {
    const wanted = await pool.query('SELECT 1 FROM audit.tb_telegram_area WHERE area = $1', [event.area]);
    const bot = wanted.rows.length ? await this.moderationBot() : null;
    if (!bot) return;
    const lines = (event.changes?.length ? event.changes : event.details ?? []);
    const html = [
      `#AUDITORIA 📝 <b>${esc(event.summary)}</b>`, '', `<b>👤 Quem:</b> ${esc(actorName ?? 'Sistema')}`, ...(event.targetName ? [`<b>🎯 Item:</b> ${esc(event.targetName)}`] : []),
      ...lines.slice(0, MAX_LINES).map(({ field, before, after }) => `• ${esc(field)}: ${before === null ? '' : `<s>${esc(short(before))}</s> → `}${esc(short(after))}`),
      ...(lines.length > MAX_LINES ? [`• e mais ${lines.length - MAX_LINES}, no painel`] : [])].join('\n');
    this.sending = this.sending.then(() => callGateway(`/internal/bots/${encodeURIComponent(bot)}/log`, { kind: 'auditoria', html }).then(() => undefined, (error: Error) => {
      console.warn('[Auditoria] O registro foi gravado, mas não foi enviado ao Telegram:', error.message);
    }));
    await this.sending;
  }

  async list({ area, origin, actorId, search, from, to, before }: AuditFilters) {
    const { rows } = await pool.query(
      `SELECT id_event::float8 AS id, origin, area, summary, target_name AS target, actor_id AS "actorId", actor_name AS "actorName", bot_id AS "botId", changes, details, created_at AS "createdAt"
       FROM audit.tb_event
       WHERE ($1::text IS NULL OR area = $1) AND ($2::text IS NULL OR origin = $2) AND ($3::uuid IS NULL OR actor_id = $3)
         AND ($4::text IS NULL OR summary ILIKE $4 OR target_name ILIKE $4 OR actor_name ILIKE $4)
         AND ($5::date IS NULL OR created_at >= $5::date::timestamp AT TIME ZONE 'America/Sao_Paulo')
         AND ($6::date IS NULL OR created_at < ($6::date + 1)::timestamp AT TIME ZONE 'America/Sao_Paulo')
         AND ($7::bigint IS NULL OR id_event < $7)
       ORDER BY id_event DESC LIMIT ${PAGE_SIZE + 1}`,
      [area ?? null, origin ?? null, actorId ?? null, search?.trim() ? `%${search.trim().replace(/[\\%_]/g, '\\$&')}%` : null, from ?? null, to ?? null, before ?? null]);
    return { events: rows.slice(0, PAGE_SIZE), hasMore: rows.length > PAGE_SIZE };
  }

  async options() {
    const [actors, chosen, bot] = await Promise.all([
      pool.query(`SELECT DISTINCT ON (actor_id) actor_id AS id, actor_name AS name FROM audit.tb_event WHERE actor_id IS NOT NULL AND actor_name IS NOT NULL ORDER BY actor_id, id_event DESC`),
      pool.query('SELECT area FROM audit.tb_telegram_area ORDER BY area'), this.moderationBot()]);
    const purposes = bot ? (await pool.query('SELECT purpose FROM bot_engine.tb_bot_channel WHERE fk_id_bot = $1 AND purpose = ANY($2::text[])', [bot, [PURPOSE, 'log']])).rows.map((row) => row.purpose) : [];
    return {
      areas: Object.entries(AREAS).map(([code, label]) => ({ code, label })),
      actors: actors.rows.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')),
      telegramAreas: chosen.rows.map((row) => row.area as AuditArea),
      telegramStatus: purposes.includes(PURPOSE) ? 'configured' : purposes.length ? 'fallback' : 'missing',
      retentionDays: AUDIT_DAYS,
    };
  }

  async saveSettings(areas: AuditArea[]) {
    await transaction(async (client) => {
      await client.query('DELETE FROM audit.tb_telegram_area');
      await client.query('INSERT INTO audit.tb_telegram_area (area) SELECT DISTINCT UNNEST($1::text[])', [areas]);
    });
    const bot = await this.moderationBot();
    if (bot) await invalidateGatewayCache({ botId: bot, scopes: ['channels'] });
    return this.options();
  }

  private async moderationBot(): Promise<string | null> {
    return (await pool.query(
      `SELECT id_bot AS id FROM bot_engine.tb_bot WHERE category = 'Moderação' AND is_active AND fk_id_source_bot IS NULL ORDER BY sort_order LIMIT 1`)).rows[0]?.id ?? null;
  }
}

export const auditService = new AuditService();
