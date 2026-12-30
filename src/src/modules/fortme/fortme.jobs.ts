import { createHash } from 'crypto';
import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { FortmeDeliveryResult, FortmeTemporaryMessage, FortmeTemporaryMessageResult } from '../../generated/fortme/models';
import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { FortmeError } from './fortme.errors';
import { Keyboard } from './fortme.session';

interface JobRow {
  bot_id: string;
  telegram_chat_id: string;
  telegram_user_id: string;
  telegram_command_message_id: string | null;
  telegram_temporary_message_id: string | null;
  cache_key: string | null;
  status: 'queued' | 'processing' | 'ready' | 'delivered' | 'failed';
}

export interface NewJob {
  correlationId: string | null;
  botId: string;
  command: string;
  kind: 'card' | 'mosaic';
  communityId: string | null;
  userId: string | null;
  chatId: number;
  telegramUserId: number;
  commandMessageId?: number;
  templateVersionId?: string;
  payload: object;
  cacheKey: string;
  caption?: string;
  keyboard?: Keyboard;
  ephemeral?: boolean;
  discardMessage?: boolean;
  priority?: number;
}

/** Aumente quando o image-worker passar a desenhar diferente: as imagens antigas deixam de ser reaproveitadas. */
const RENDERER_REVISION = 7;

export function cacheKeyOf(content: unknown): string {
  return createHash('sha256').update(JSON.stringify([RENDERER_REVISION, content])).digest('hex');
}

/** Fila de imagens. O image-worker reserva e desenha; aqui ficam a criação e o encerramento dos jobs. */
@Injectable()
export class FortmeJobs {
  /** Repetir a mesma correlação devolve o job existente, sem criar outro nem alterá-lo. */
  async create(input: NewJob): Promise<string> {
    const result = await pool.query<{ id_job: string }>(
      `WITH inserted AS (
         INSERT INTO gamification.tb_fortme_async_job
           (correlation_id, bot_id, command, kind, fk_id_comunidade, fk_id_user, telegram_chat_id, telegram_user_id, telegram_command_message_id,
            fk_id_template_version, payload, cache_key, caption, buttons, is_ephemeral, discard_message, priority)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13, $14::jsonb, $15, $16, $17)
         ON CONFLICT (correlation_id) DO NOTHING RETURNING id_job
       )
       SELECT id_job FROM inserted UNION ALL SELECT id_job FROM gamification.tb_fortme_async_job WHERE correlation_id = $1 LIMIT 1`,
      [input.correlationId, input.botId, input.command, input.kind, input.communityId, input.userId, input.chatId, input.telegramUserId,
        input.commandMessageId ?? null, input.templateVersionId ?? null, JSON.stringify(input.payload), input.cacheKey, input.caption ?? null,
        JSON.stringify(input.keyboard ?? []), input.ephemeral ?? false, input.discardMessage ?? false, input.priority ?? 0]);
    if (!result.rows[0]) throw new FortmeError(409, 'Job correlation already exists.');
    return result.rows[0].id_job;
  }

  async cachedFileIds(botId: string, cacheKeys: string[]): Promise<Map<string, string>> {
    const result = await pool.query(
      'SELECT cache_key, telegram_file_id FROM gamification.tb_render_cache WHERE bot_id = $1 AND cache_key = ANY($2)', [botId, cacheKeys]);
    return new Map(result.rows.map((row) => [row.cache_key, row.telegram_file_id]));
  }

  /** Guarda o arquivo de uma imagem enviada fora desta fila, para as próximas mensagens a reaproveitarem. */
  async remember(botId: string, cacheKey: string, fileId: string): Promise<void> {
    await pool.query(
      `INSERT INTO gamification.tb_render_cache (bot_id, cache_key, telegram_file_id) VALUES ($1, $2, $3)
       ON CONFLICT (bot_id, cache_key) DO UPDATE SET telegram_file_id = EXCLUDED.telegram_file_id`, [botId, cacheKey, fileId]);
  }

  async forget(botId: string, cacheKeys: string[]): Promise<void> {
    await pool.query('DELETE FROM gamification.tb_render_cache WHERE bot_id = $1 AND cache_key = ANY($2)', [botId, cacheKeys]);
  }

  /** `discard` avisa que a imagem já saiu e a mensagem temporária deve ser apagada pelo gateway. */
  async recordTemporaryMessage(input: FortmeTemporaryMessage): Promise<FortmeTemporaryMessageResult> {
    return this.withLockedJob(input.jobId, async (client, job) => {
      if (job.bot_id !== input.botId || job.telegram_chat_id !== String(input.chatId) || job.telegram_user_id !== String(input.userId)
        // Um gateway anterior não informa o comando nos botões.
        || (input.commandMessageId !== undefined && job.telegram_command_message_id !== String(input.commandMessageId))) {
        throw new FortmeError(400, 'Job correlation does not match.');
      }
      const finished = job.status === 'delivered' || job.status === 'failed';
      if (job.telegram_temporary_message_id === String(input.temporaryMessageId)) return { discard: finished };
      if (job.telegram_temporary_message_id !== null) throw new FortmeError(409, 'Job already has another temporary message.');
      if (finished) return { discard: true };
      await client.query(
        'UPDATE gamification.tb_fortme_async_job SET telegram_temporary_message_id = $2, updated_at = NOW() WHERE id_job = $1',
        [input.jobId, input.temporaryMessageId]);
      return { discard: false };
    });
  }

  async recordDeliveryResult(input: FortmeDeliveryResult): Promise<void> {
    await this.withLockedJob(input.jobId, async (client, job) => {
      if (job.bot_id !== input.botId) throw new FortmeError(400, 'Job correlation does not match.');
      if (job.status === input.status) return;
      if (job.status !== 'ready') throw new FortmeError(409, 'Invalid job state transition.');
      await client.query(
        `UPDATE gamification.tb_fortme_async_job
         SET status = $2, telegram_file_id = $3, telegram_message_id = $4, lease_expires_at = NULL, completed_at = NOW(), updated_at = NOW()
         WHERE id_job = $1`, [input.jobId, input.status, input.telegramFileId ?? null, input.telegramMessageId ?? null]);
      if (input.status === 'delivered' && input.telegramFileId && job.cache_key) {
        await client.query(
          `INSERT INTO gamification.tb_render_cache (bot_id, cache_key, telegram_file_id) VALUES ($1, $2, $3)
           ON CONFLICT (bot_id, cache_key) DO UPDATE SET telegram_file_id = EXCLUDED.telegram_file_id`,
          [job.bot_id, job.cache_key, input.telegramFileId]);
      }
    });
  }

  private withLockedJob<T>(id: string, operation: (client: PoolClient, job: JobRow) => Promise<T>): Promise<T> {
    return transaction(async (client) => {
      const result = await client.query<JobRow>(
        `SELECT bot_id, telegram_chat_id, telegram_user_id, telegram_command_message_id, telegram_temporary_message_id, cache_key, status
         FROM gamification.tb_fortme_async_job WHERE id_job = $1 FOR UPDATE`, [id]);
      if (!result.rows[0]) throw new FortmeError(404, 'Job not found.');
      return operation(client, result.rows[0]);
    });
  }
}
