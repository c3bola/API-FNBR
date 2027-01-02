import { promises as fs } from 'fs';
import path from 'path';
import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../../shared/http';
import { IMAGE_EXTENSIONS, inspectImage, uploadsDirectory } from '../../shared/storage/image-store';

interface PackInput {
  setName: string | null;
  setTitle: string | null;
  items: { id: string; emoji: string; title?: string; format: 'static' | 'animated' | 'video' }[];
}

const escapeHtml = (value: string): string => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** O que se cola num texto dos bots. Onde o emoji premium não puder aparecer, o Telegram mostra o comum. */
export const emojiCode = (id: string, emoji: string): string => `<tg-emoji emoji-id="${id}">${escapeHtml(emoji)}</tg-emoji>`;

const COLUMNS = `id_emoji AS id, emoji, title, set_name AS "setName", set_title AS "setTitle", format, image_url AS "imageUrl"`;
const withCode = <T extends { id: string; emoji: string }>(row: T) => ({ ...row, code: emojiCode(row.id, row.emoji) });

export const customEmojisService = {
  async list() {
    const { rows } = await pool.query(`SELECT ${COLUMNS} FROM bot_engine.tb_custom_emoji ORDER BY set_title NULLS LAST, set_name NULLS LAST, position, id_emoji`);
    return rows.map(withCode);
  },

  /** Registra um pacote. Repetir atualiza o que mudou no Telegram e mantém os nomes dados pela equipe. */
  async savePack({ setName, setTitle, items }: PackInput) {
    const unique = [...new Map(items.map((item) => [item.id, item])).values()];
    const { rows } = await pool.query<{ id: string; created: boolean; image: string | null }>(
      `INSERT INTO bot_engine.tb_custom_emoji (id_emoji, emoji, title, format, position, set_name, set_title)
       SELECT i.id, i.emoji, i.title, i.format, i.position, $2, $3
       FROM jsonb_to_recordset($1::jsonb) AS i(id text, emoji text, title text, format text, position int)
       ON CONFLICT (id_emoji) DO UPDATE SET emoji = EXCLUDED.emoji, title = COALESCE(EXCLUDED.title, tb_custom_emoji.title), format = EXCLUDED.format,
         position = EXCLUDED.position, set_name = COALESCE(EXCLUDED.set_name, tb_custom_emoji.set_name), set_title = COALESCE(EXCLUDED.set_title, tb_custom_emoji.set_title), updated_at = NOW()
       RETURNING id_emoji AS id, (xmax = 0) AS created, image_url AS image`,
      [JSON.stringify(unique.map((item, position) => ({ ...item, title: item.title?.trim() || null, position }))), setName, setTitle]);
    return { created: rows.filter((row) => row.created).length, total: rows.length, withoutImage: rows.filter((row) => !row.image).map((row) => row.id) };
  },

  /** Fica fora da biblioteca de mídias: um pacote tem até 200 imagens, que só servem para escolher o emoji. */
  async saveImage(id: string, data: Buffer): Promise<void> {
    const image = inspectImage(data);
    if (!image) throw new HttpError(415, 'Envie uma imagem PNG, JPEG ou WebP.');
    const known = await pool.query('SELECT 1 FROM bot_engine.tb_custom_emoji WHERE id_emoji = $1', [id]);
    if (!known.rowCount) throw new HttpError(404, 'Emoji não registrado.');
    const file = `emojis/${id}.${IMAGE_EXTENSIONS[image.mimeType]}`;
    const target = path.join(uploadsDirectory(), file);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, data);
    await pool.query('UPDATE bot_engine.tb_custom_emoji SET image_url = $2, updated_at = NOW() WHERE id_emoji = $1', [id, `/uploads/${file}`]);
  },

  async rename(id: string, title: string | null) {
    const { rows } = await pool.query(`UPDATE bot_engine.tb_custom_emoji SET title = $2, updated_at = NOW() WHERE id_emoji = $1 RETURNING ${COLUMNS}`, [id, title?.trim() || null]);
    if (!rows[0]) throw new HttpError(404, 'Emoji não registrado.');
    return withCode(rows[0]);
  },

  async remove(column: 'id_emoji' | 'set_name', value: string): Promise<void> {
    const { rows } = await pool.query<{ image: string | null }>(`DELETE FROM bot_engine.tb_custom_emoji WHERE ${column} = $1 RETURNING image_url AS image`, [value]);
    if (!rows.length) throw new HttpError(404, column === 'set_name' ? 'Pacote não registrado.' : 'Emoji não registrado.');
    for (const { image } of rows) if (image) await fs.rm(path.join(uploadsDirectory(), 'emojis', path.basename(image)), { force: true });
  },
};
