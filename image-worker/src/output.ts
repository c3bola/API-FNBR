import { createCanvas, type Canvas } from 'canvas';

const MAX_PHOTO_BYTES = 10 * 1024 * 1024;

export type Output = 'png' | 'jpeg';

/** PNG, ou JPEG quando pedido ou quando o PNG passa do limite de fotos do Telegram. */
export function encode(canvas: Canvas, output: Output = 'png'): Buffer {
  if (output === 'jpeg') return jpeg(canvas);
  // O nível padrão (6) demora mais que todo o desenho, para um arquivo só 10% menor.
  const png = canvas.toBuffer('image/png', { compressionLevel: 3 });
  return png.length <= MAX_PHOTO_BYTES ? png : jpeg(canvas);
}

function jpeg(canvas: Canvas): Buffer {
  const opaque = createCanvas(canvas.width, canvas.height);
  const context = opaque.getContext('2d');
  context.fillStyle = '#05070D';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(canvas, 0, 0);
  return opaque.toBuffer('image/jpeg', { quality: 0.9 });
}
