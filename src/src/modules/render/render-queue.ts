import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../../shared/http';

const WAIT_MS = 25_000;
const POLL_MS = 250;

export interface DrawInput { kind: 'card' | 'mosaic'; width: number; height: number; canvas: string; payload: object; output?: 'png' | 'jpeg'; waitMs?: number }

/** Pede um desenho ao image-worker e espera por ele. A imagem volta pelo banco, sem passar pelo Telegram. */
export async function drawImage({ kind, width, height, canvas, payload, output = 'png', waitMs = WAIT_MS }: DrawInput): Promise<{ image: Buffer; cellSize: number | null }> {
  await pool.query(`DELETE FROM bot_engine.tb_render_preview WHERE created_at < NOW() - INTERVAL '5 minutes'`);
  const created = await pool.query(
    `INSERT INTO bot_engine.tb_render_preview (kind, width, height, canvas_json, payload, output) VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6) RETURNING id_preview AS id`,
    [kind, width, height, canvas, JSON.stringify(payload), output]);
  const { id } = created.rows[0];
  const deadline = Date.now() + waitMs;
  try {
    while (Date.now() < deadline) {
      const row = (await pool.query(
        'SELECT status, image, cell_size AS "cellSize", error_message AS error FROM bot_engine.tb_render_preview WHERE id_preview = $1', [id])).rows[0];
      if (row?.status === 'done') return { image: row.image, cellSize: row.cellSize };
      if (row?.status === 'failed') throw new HttpError(409, `Não foi possível desenhar: ${row.error}`);
      await new Promise((resolve) => { setTimeout(resolve, POLL_MS); });
    }
    throw new HttpError(503, 'O serviço que desenha as imagens não respondeu. Confira se o image-worker está ligado.');
  } finally {
    await pool.query('DELETE FROM bot_engine.tb_render_preview WHERE id_preview = $1', [id]);
  }
}
