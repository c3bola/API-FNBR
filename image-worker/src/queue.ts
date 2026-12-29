import pg from 'pg';
import { env } from './env.js';

const LEASE = '3 minutes';

export interface Template { canvas: { objects?: object[]; watermark?: unknown }; width: number; height: number }

export interface Job {
  id: string;
  botId: string;
  kind: 'card' | 'mosaic';
  templateVersionId: string | null;
  payload: unknown;
  attempt: number;
  maxAttempts: number;
}

/** Pedido do painel: o rascunho vem junto e a imagem volta pelo banco, sem passar pelo Telegram. */
export interface Preview { id: string; kind: 'card' | 'mosaic'; template: Template; payload: unknown; output: 'png' | 'jpeg' }

export interface Destination {
  jobId: string; botId: string; chatId: number; userId: number; commandMessageId: number | null; temporaryMessageId: number | null;
  caption: string | null; buttons: object[][]; ephemeral: boolean; discardMessage: boolean;
}

const DESTINATION = `
  id_job AS "jobId", bot_id AS "botId", telegram_chat_id::float8 AS "chatId", telegram_user_id::float8 AS "userId",
  telegram_command_message_id::float8 AS "commandMessageId", telegram_temporary_message_id::float8 AS "temporaryMessageId",
  caption, buttons, is_ephemeral AS "ephemeral", discard_message AS "discardMessage"`;

/** Cada atualização confere o número da tentativa: quem perdeu a reserva não mexe no trabalho de quem a retomou. */
export class Queue {
  private readonly pool = new pg.Pool({ ...env.database, max: env.concurrency + 1 });
  private readonly templates = new Map<string, Template>();

  constructor() {
    this.pool.on('error', (error) => console.error('[Fila] Conexão com o banco perdida.', { message: error.message }));
  }

  /**
   * Reserva o próximo job. Um job `ready` continua `ready`: a imagem já foi enviada ao gateway, que pode confirmar a entrega a qualquer momento.
   * Quem esgotou as tentativas também é devolvido, para ser encerrado com aviso.
   */
  async claim(): Promise<Job | null> {
    const result = await this.pool.query<Job>(
      `UPDATE gamification.tb_fortme_async_job SET status = CASE status WHEN 'ready' THEN 'ready' ELSE 'processing' END,
              attempt_count = attempt_count + 1, lease_expires_at = NOW() + INTERVAL '${LEASE}', updated_at = NOW()
       WHERE id_job = (
         SELECT id_job FROM gamification.tb_fortme_async_job
         WHERE status IN ('queued', 'processing', 'ready') AND next_attempt_at <= NOW() AND (lease_expires_at IS NULL OR lease_expires_at <= NOW())
         ORDER BY priority DESC, next_attempt_at LIMIT 1 FOR UPDATE SKIP LOCKED)
       RETURNING id_job AS id, bot_id AS "botId", kind, fk_id_template_version AS "templateVersionId", payload,
                 attempt_count AS attempt, max_attempts AS "maxAttempts"`);
    return result.rows[0] ?? null;
  }

  /** Devolve o destino atualizado: a mensagem temporária pode ter chegado enquanto a imagem era desenhada. */
  async ready(job: Job): Promise<Destination | null> {
    const result = await this.pool.query<Destination>(
      `UPDATE gamification.tb_fortme_async_job SET status = 'ready', lease_expires_at = NOW() + INTERVAL '${LEASE}', updated_at = NOW()
       WHERE id_job = $1 AND attempt_count = $2 AND status IN ('processing', 'ready') RETURNING ${DESTINATION}`, [job.id, job.attempt]);
    return result.rows[0] ?? null;
  }

  async retry(job: Job, error: string, delaySeconds: number): Promise<void> {
    await this.pool.query(
      `UPDATE gamification.tb_fortme_async_job
       SET status = CASE status WHEN 'ready' THEN 'ready' ELSE 'queued' END, lease_expires_at = NULL, error_message = $3,
           next_attempt_at = NOW() + make_interval(secs => $4), updated_at = NOW()
       WHERE id_job = $1 AND attempt_count = $2 AND status IN ('processing', 'ready')`, [job.id, job.attempt, error.slice(0, 500), delaySeconds]);
  }

  async fail(job: Job, error: string): Promise<Destination | null> {
    const result = await this.pool.query<Destination>(
      `UPDATE gamification.tb_fortme_async_job SET status = 'failed', lease_expires_at = NULL, error_message = COALESCE($3, error_message),
              completed_at = NOW(), updated_at = NOW()
       WHERE id_job = $1 AND attempt_count = $2 AND status IN ('processing', 'ready') RETURNING ${DESTINATION}`, [job.id, job.attempt, error.slice(0, 500)]);
    return result.rows[0] ?? null;
  }

  async claimPreview(): Promise<Preview | null> {
    const result = await this.pool.query(
      `UPDATE bot_engine.tb_render_preview SET status = 'processing'
       WHERE id_preview = (SELECT id_preview FROM bot_engine.tb_render_preview WHERE status = 'queued' ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
       RETURNING id_preview AS id, kind, canvas_json AS canvas, width, height, payload, output`);
    const row = result.rows[0];
    return row ? { id: row.id, kind: row.kind, template: { canvas: row.canvas, width: row.width, height: row.height }, payload: row.payload, output: row.output } : null;
  }

  async finishPreview(id: string, result: { image: Buffer; cellSize: number | null } | { error: string }): Promise<void> {
    const [image, cellSize, error] = 'error' in result ? [null, null, result.error.slice(0, 500)] : [result.image, result.cellSize, null];
    await this.pool.query(
      `UPDATE bot_engine.tb_render_preview SET status = CASE WHEN $4::text IS NULL THEN 'done' ELSE 'failed' END, image = $2, cell_size = $3, error_message = $4
       WHERE id_preview = $1`, [id, image, cellSize, error]);
  }

  /** Versões não mudam depois de salvas, então ficam na memória. */
  async template(versionId: string): Promise<Template | null> {
    const cached = this.templates.get(versionId);
    if (cached) return cached;
    const result = await this.pool.query<Template>(
      'SELECT canvas_json AS canvas, width, height FROM bot_engine.tb_render_template_version WHERE id_version = $1', [versionId]);
    const template = result.rows[0];
    if (!template) return null;
    if (this.templates.size >= 20) this.templates.clear();
    this.templates.set(versionId, template);
    return template;
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
