import crypto from 'crypto';
import { promises as fs } from 'fs';
import path from 'path';
import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../http';

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_DIMENSION = 8192;
export const IMAGE_EXTENSIONS: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
const ASSET_PATH = '/uploads/assets/';

export interface StoredImage {
  id: string;
  url: string;
  reference: string;
  fileName: string;
  mimeType: string;
  width: number;
  height: number;
  sizeBytes: number;
}

export function uploadsDirectory(): string {
  return path.resolve(process.env.UPLOADS_DIR || path.join(process.cwd(), 'public', 'uploads'));
}

/** Lê formato e dimensões do próprio conteúdo: nome e Content-Type enviados não são confiáveis. */
export function inspectImage(data: Buffer): { mimeType: string; width: number; height: number } | null {
  if (data.length >= 24 && data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
    return { mimeType: 'image/png', width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  }
  if (data.length >= 30 && data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') {
    const chunk = data.toString('latin1', 12, 16);
    if (chunk === 'VP8X') return { mimeType: 'image/webp', width: data.readUIntLE(24, 3) + 1, height: data.readUIntLE(27, 3) + 1 };
    if (chunk === 'VP8 ') return { mimeType: 'image/webp', width: data.readUInt16LE(26) & 0x3fff, height: data.readUInt16LE(28) & 0x3fff };
    if (chunk === 'VP8L') {
      const bits = data.readUInt32LE(21);
      return { mimeType: 'image/webp', width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    return null;
  }
  if (data.length >= 4 && data[0] === 0xff && data[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < data.length && data[offset] === 0xff) {
      const marker = data[offset + 1];
      if (marker === 0xff) { offset += 1; continue; }
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { mimeType: 'image/jpeg', width: data.readUInt16BE(offset + 7), height: data.readUInt16BE(offset + 5) };
      }
      offset += 2 + data.readUInt16BE(offset + 2);
    }
  }
  return null;
}

/** De onde a imagem veio. Sem isso, conta como enviada por alguém. */
export interface ImageOrigin {
  origin: 'upload' | 'knowledge' | 'fabric';
  /** Versão do modelo do Fabric que montou a imagem. */
  templateVersionId?: string | null;
  cosmeticId?: number | null;
}

export async function storeImage(data: Buffer, fileName: string, userId: string | null, source?: ImageOrigin): Promise<StoredImage> {
  if (data.length > MAX_IMAGE_BYTES) throw new HttpError(413, 'A imagem passa de 10 MB.');
  const image = inspectImage(data);
  if (!image) throw new HttpError(415, 'Envie uma imagem PNG, JPEG ou WebP.');
  if (image.width < 1 || image.height < 1 || image.width > MAX_DIMENSION || image.height > MAX_DIMENSION) {
    throw new HttpError(400, `A imagem deve ter no máximo ${MAX_DIMENSION} pixels de lado.`);
  }
  const sha256 = crypto.createHash('sha256').update(data).digest('hex');
  const storagePath = `assets/${sha256}.${IMAGE_EXTENSIONS[image.mimeType]}`;
  const target = path.join(uploadsDirectory(), storagePath);
  await fs.mkdir(path.dirname(target), { recursive: true });
  // O nome é o hash do conteúdo: regravar um arquivo existente não altera nada.
  await fs.writeFile(target, data);
  const result = await pool.query(
    // O mesmo arquivo de novo mantém a linha; uma origem conhecida substitui a de "enviada", que diz menos.
    `INSERT INTO bot_engine.tb_render_asset (sha256, mime_type, file_name, size_bytes, width, height, storage_path, fk_id_created_by,
                                            origin, fk_id_template_version, fk_id_cosmetic)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     ON CONFLICT (sha256) DO UPDATE SET
       origin = CASE WHEN EXCLUDED.origin = 'upload' THEN tb_render_asset.origin ELSE EXCLUDED.origin END,
       fk_id_template_version = COALESCE(EXCLUDED.fk_id_template_version, tb_render_asset.fk_id_template_version),
       fk_id_cosmetic = COALESCE(EXCLUDED.fk_id_cosmetic, tb_render_asset.fk_id_cosmetic)
     RETURNING id_asset, file_name`,
    [sha256, image.mimeType, path.basename(fileName || 'imagem').slice(0, 255), data.length, image.width, image.height, storagePath, userId,
      source?.origin ?? 'upload', source?.templateVersionId ?? null, source?.cosmeticId ?? null],
  );
  const { id_asset: id, file_name: storedName } = result.rows[0];
  return {
    id, url: `${ASSET_PATH}${id}`, reference: `asset://${id}`, fileName: storedName,
    mimeType: image.mimeType, width: image.width, height: image.height, sizeBytes: data.length,
  };
}

/** Campos de imagem do painel aceitam uma URL já salva ou uma data URL, que é gravada como asset. */
export async function resolveImageField(value: string | null | undefined, userId: string | null): Promise<string | null | undefined> {
  if (!value) return value === undefined ? undefined : null;
  if (value.startsWith('data:')) {
    const match = /^data:image\/[a-z+]+;base64,([A-Za-z0-9+/=]+)$/.exec(value);
    if (!match) throw new HttpError(415, 'Envie uma imagem PNG, JPEG ou WebP.');
    return (await storeImage(Buffer.from(match[1], 'base64'), 'imagem', userId)).url;
  }
  if (value.startsWith('/uploads/') || /^https:\/\//i.test(value)) return value;
  throw new HttpError(400, 'O endereço da imagem é inválido.');
}

export async function findAssetFile(id: string): Promise<{ file: string; mimeType: string } | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const result = await pool.query('SELECT storage_path, mime_type FROM bot_engine.tb_render_asset WHERE id_asset = $1', [id]);
  const row = result.rows[0];
  return row ? { file: path.join(uploadsDirectory(), row.storage_path), mimeType: row.mime_type } : null;
}
