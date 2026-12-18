import crypto from 'crypto';
import { promises as fs } from 'fs';
import path from 'path';
import { HttpError } from '../../shared/http';
import { IMAGE_EXTENSIONS, inspectImage, uploadsDirectory } from '../../shared/storage/image-store';

const FOLDER = 'avatars';
const MAX_BYTES = 500 * 1024;
const MAX_SIDE = 1024;

/** Os avatares ficam fora de tb_render_asset: são dados pessoais e precisam poder ser apagados. */
export async function storeAvatar(dataUrl: string): Promise<string> {
  const match = /^data:image\/[a-z+]+;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  const data = Buffer.from(match?.[1] ?? '', 'base64');
  const image = inspectImage(data);
  if (!image) throw new HttpError(415, 'Envie uma imagem PNG, JPEG ou WebP.');
  if (data.length > MAX_BYTES || image.width > MAX_SIDE || image.height > MAX_SIDE) throw new HttpError(413, 'A foto deve ter até 500 KB e 1024 pixels de lado.');
  const name = `${crypto.randomUUID()}.${IMAGE_EXTENSIONS[image.mimeType]}`;
  await fs.mkdir(path.join(uploadsDirectory(), FOLDER), { recursive: true });
  await fs.writeFile(path.join(uploadsDirectory(), FOLDER, name), data);
  return `/uploads/${FOLDER}/${name}`;
}

/** Ignora fotos do Telegram e do Google, que não estão neste servidor. */
export async function removeAvatar(url: string | null): Promise<void> {
  const name = new RegExp(`^/uploads/${FOLDER}/([0-9a-f-]{36}\\.[a-z]+)$`).exec(url ?? '')?.[1];
  if (name) await fs.rm(path.join(uploadsDirectory(), FOLDER, name), { force: true });
}
