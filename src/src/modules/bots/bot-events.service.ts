import { pool } from '../../infra/database/postgres.config';
import { callGateway } from '../../shared/gateway-client';
import { HttpError } from '../../shared/http';

export interface NewBotEvent {
  kind: string; outcome?: string; summary: string; chatId?: number | null; actorId?: number | null; targetId?: number | null; reference?: string | null;
  delivery: 'delivered' | 'no_channel' | 'failed' | 'skipped';
  destinationChatId?: number | null; destinationThreadId?: number | null; destinationMessageId?: number | null; deliveryError?: string | null;
}

const RETENTION_DAYS = 90;

/** Assuntos com tópico próprio. O painel usa esta lista para configurar destinos e mostrar o que falta. */
const LOG_PURPOSES: Record<string, { purpose: string; label: string }[]> = {
  'Moderação': [
    { purpose: 'log', label: 'Padrão (o que não tem tópico próprio)' }, { purpose: 'log:boas-vindas', label: 'Entradas' }, { purpose: 'log:ban', label: 'Banimentos' },
    { purpose: 'log:mute', label: 'Silenciamentos' }, { purpose: 'log:warn', label: 'Advertências' }, { purpose: 'log:liberacao', label: 'Liberações' },
    { purpose: 'log:deteccao', label: 'Detecção automática' }, { purpose: 'log:divulgacao', label: 'Divulgações' }, { purpose: 'log:clubinho', label: 'Clubinho' },
    { purpose: 'log:configuracao', label: 'Configurações' }, { purpose: 'log:rotinas', label: 'Rotinas' }, { purpose: 'log:erro', label: 'Erros' },
    { purpose: 'log:votacao', label: 'Votações de banimento' },
    { purpose: 'rules', label: 'Canal de regras (usado pelo /livre)' }, { purpose: 'noticias', label: 'Canal de notícias (divulgações aprovadas)' },
    { purpose: 'clube:votacao', label: 'Votações do Clubinho (criado pelo bot na primeira)' },
    { purpose: 'ticket:denuncia', label: 'Atendimento: denúncia' }, { purpose: 'ticket:reclamacao', label: 'Atendimento: reclamação' },
    { purpose: 'ticket:elogio', label: 'Atendimento: elogio' }, { purpose: 'ticket:sugestao', label: 'Atendimento: sugestão' },
    { purpose: 'ticket:divulgacao', label: 'Atendimento: divulgação (aprova posts do canal)' }, { purpose: 'ticket:duvida', label: 'Atendimento: dúvida' },
    { purpose: 'ticket:adms', label: 'Atendimento: falar com ADMs' },
  ],
  'Sorteios': [
    { purpose: 'log', label: 'Padrão (o que não tem tópico próprio)' }, { purpose: 'log:basic', label: 'Geral' }, { purpose: 'log:raffle', label: 'Sorteios' },
    { purpose: 'log:subscription', label: 'Assinaturas' }, { purpose: 'log:erro', label: 'Erros' },
  ],
  'Engajamento': [{ purpose: 'log', label: 'Padrão (o que não tem tópico próprio)' }, { purpose: 'log:erro', label: 'Erros' }],
};

/** O resumo é gravado sem formatação e sem nada com cara de credencial. */
const clean = (value: string): string => value.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
  .replace(/\b\d{6,12}:[\w-]{30,}\b/g, '[token]').replace(/\s+/g, ' ').trim().slice(0, 500);

class BotEventsService {
  async record(botId: string, event: NewBotEvent): Promise<void> {
    await pool.query(
      `INSERT INTO bot_engine.tb_bot_event (fk_id_bot, kind, outcome, summary, chat_id, actor_telegram_id, target_telegram_id, reference, delivery,
                                            destination_chat_id, destination_thread_id, destination_message_id, delivery_error)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [botId, event.kind, event.outcome ?? 'info', clean(event.summary) || event.kind, event.chatId ?? null, event.actorId ?? null, event.targetId ?? null,
        event.reference ?? null, event.delivery, event.destinationChatId ?? null, event.destinationThreadId ?? null, event.destinationMessageId ?? null,
        event.deliveryError ? clean(event.deliveryError).slice(0, 300) : null]);
    await pool.query(
      `DELETE FROM bot_engine.tb_bot_event WHERE id_event IN (
         SELECT id_event FROM bot_engine.tb_bot_event WHERE created_at < NOW() - INTERVAL '${RETENTION_DAYS} days' ORDER BY created_at LIMIT 100)`);
  }

  async list(botId: string, filters: { kind?: string; delivery?: string; before?: number }) {
    const bot = await this.bot(botId);
    const purposes = LOG_PURPOSES[bot.category] ?? LOG_PURPOSES.Engajamento;
    const [events, channels, week] = await Promise.all([
      pool.query(
        `SELECT e.id_event::float8 AS id, e.kind, e.outcome, e.summary, e.delivery, e.delivery_error AS "deliveryError", e.reference, e.created_at AS "createdAt",
                c.name AS "groupName", actor.name AS "actorName", target.name AS "targetName"
         FROM bot_engine.tb_bot_event e
         LEFT JOIN community.tb_comunidade c ON c.platform = 'telegram' AND c.platform_id = e.chat_id::text
         LEFT JOIN iam.vw_user_profile actor ON actor.telegram_id = e.actor_telegram_id
         LEFT JOIN iam.vw_user_profile target ON target.telegram_id = e.target_telegram_id
         WHERE e.fk_id_bot = $1 AND ($2::text IS NULL OR e.kind = $2) AND ($3::text IS NULL OR e.delivery = $3) AND ($4::bigint IS NULL OR e.id_event < $4)
         ORDER BY e.id_event DESC LIMIT 50`, [botId, filters.kind ?? null, filters.delivery ?? null, filters.before ?? null]),
      pool.query('SELECT purpose, chat_id::float8 AS "chatId", thread_id::float8 AS "threadId" FROM bot_engine.tb_bot_channel WHERE fk_id_bot = $1', [botId]),
      pool.query(
        `SELECT COUNT(*) FILTER (WHERE delivery = 'delivered')::int AS delivered, COUNT(*) FILTER (WHERE delivery = 'failed')::int AS failed,
                COUNT(*) FILTER (WHERE delivery = 'no_channel')::int AS "noChannel"
         FROM bot_engine.tb_bot_event WHERE fk_id_bot = $1 AND created_at > NOW() - INTERVAL '7 days'`, [botId]),
    ]);
    const fallback = channels.rows.find((channel) => channel.purpose === 'log') ?? null;
    return {
      events: events.rows,
      week: week.rows[0],
      destinations: purposes.map((item) => {
        const channel = channels.rows.find((row) => row.purpose === item.purpose) ?? null;
        const effective = channel ?? (item.purpose.startsWith('log') ? fallback : null);
        return {
          ...item, status: channel ? 'configured' : effective ? 'fallback' : 'missing', chatId: effective?.chatId ?? null, threadId: effective?.threadId ?? null,
        };
      }),
    };
  }

  async test(botId: string, purpose: string) {
    await this.bot(botId);
    return callGateway<{ chatId: number; messageId: number }>(`/internal/bots/${encodeURIComponent(botId)}/log-test`, { purpose });
  }

  private async bot(botId: string): Promise<{ category: string }> {
    const result = await pool.query('SELECT category FROM bot_engine.tb_bot WHERE id_bot = $1', [botId]);
    if (!result.rows[0]) throw new HttpError(404, 'Bot não encontrado.');
    return result.rows[0];
  }
}

export const botEventsService = new BotEventsService();
