import { type CanvasRenderingContext2D, type Image } from 'canvas';
import { visibleArea } from './card.js';
import { availableFont } from './fonts.js';
import { type Box, cut, fit, type Point, polygon, rgb, rgba, rounded, type ShopCardItem, type ShopPainter, type ShopSectionBand } from './shop-grid.js';

const YELLOW = '#FFE84A';
const NAVY = '#0A1240';
const RADIUS = 16;
const font = (size: number) => `${size}px "${availableFont('Burbank')}"`;
const small = (size: number) => `bold ${size}px "Lato"`;

/** Cards no estilo da loja do Fortnite: o fundo vem das cores da oferta, e o nome e o preço ficam sobre a arte. */
export function fortnitePainter(coin: Image | null): ShopPainter {
  return {
    // A lista de palpites tem uma seção só, sem nome.
    headerHeight: (sections) => sections.some(({ title }) => title) ? 46 : 0,
    headerGap: 10,
    rowHeight: (cells) => cells <= 2 ? 300 : cells <= 4 ? 280 : 250,
    slant: () => 0,
    drawHeader,
    drawCard: (context, item, pictures, box) => drawCard(context, item, pictures, box, coin),
  };
}

function drawHeader(context: CanvasRenderingContext2D, section: ShopSectionBand, x: number, y: number, width: number): void {
  const middle = y + 24;
  context.fillStyle = YELLOW;
  polygon(context, [[x + 8, middle - 17], [x + 18, middle - 17], [x + 10, middle + 17], [x, middle + 17]]);
  const start = x + 28;
  context.font = small(22);
  const noteWidth = section.subtitle ? context.measureText(section.subtitle).width + 20 : 0;
  const name = section.title.toUpperCase();
  context.font = font(30);
  const showNote = noteWidth > 0 && context.measureText(name).width + noteWidth < width - 28;
  const available = width - 28 - (showNote ? noteWidth : 0);
  const size = fit(context, name, font, 40, 20, available);
  context.textBaseline = 'alphabetic';
  context.fillStyle = '#FFFFFF';
  context.fillText(cut(context, name, available), start, middle + size * 0.35);
  if (!showNote) return;
  context.font = small(22);
  context.fillStyle = '#C9D9FF';
  context.fillText(section.subtitle!, x + width - noteWidth + 20, middle + 8);
}

function drawCard(context: CanvasRenderingContext2D, item: ShopCardItem, pictures: Map<string, Image>, box: Box, coin: Image | null): void {
  const { x, y, width, height } = box;
  const outline: Point[] = [[x, y], [x + width, y], [x + width, y + height], [x, y + height]];
  const colors = (item.colors ?? []).map(rgb).filter((color) => color !== null);
  const [top, bottom] = [colors[0] ?? rgb(item.rarityColor) ?? [47, 107, 255], colors[1] ?? colors[0] ?? [27, 47, 158]] as [number, number, number][];
  const unit = Math.max(0.7, Math.min(1.35, width / 215, height / 225));

  context.save();
  rounded(context, outline, RADIUS);
  context.clip();
  const background = context.createLinearGradient(0, y, 0, y + height);
  background.addColorStop(0, rgba(top, 1));
  background.addColorStop(1, rgba(bottom, 1));
  context.fillStyle = background;
  context.fillRect(x, y, width, height);
  const glow = context.createRadialGradient(x + width / 2, y + height * 0.4, 0, x + width / 2, y + height * 0.4, Math.max(width, height) * 0.6);
  glow.addColorStop(0, 'rgba(255, 255, 255, 0.3)');
  glow.addColorStop(1, 'rgba(255, 255, 255, 0)');
  context.fillStyle = glow;
  context.fillRect(x, y, width, height);

  const picture = item.imageUrl ? pictures.get(item.imageUrl) : undefined;
  if (picture) drawArt(context, picture, box);
  else {
    context.fillStyle = 'rgba(255, 255, 255, 0.35)';
    context.font = font(height * 0.4);
    context.textBaseline = 'alphabetic';
    context.fillText('?', x + (width - context.measureText('?').width) / 2, y + height * 0.52);
  }

  const inset = 12 * unit;
  const [nameSize, typeSize, priceSize] = [27 * unit, 16 * unit, 24 * unit];
  const priceY = y + height - 13 * unit;
  const typeY = priceY - priceSize - 3 * unit;
  const nameY = item.subtitle ? typeY - typeSize - 3 * unit : typeY;
  const shadeTop = nameY - nameSize * 1.5;
  const shade = context.createLinearGradient(0, shadeTop, 0, y + height);
  shade.addColorStop(0, 'rgba(6, 10, 38, 0)');
  shade.addColorStop(0.42, 'rgba(6, 10, 38, 0.5)');
  shade.addColorStop(1, 'rgba(6, 10, 38, 0.9)');
  context.fillStyle = shade;
  context.fillRect(x, shadeTop, width, y + height - shadeTop);

  const textWidth = width - inset * 2;
  context.textBaseline = 'alphabetic';
  context.shadowColor = 'rgba(4, 8, 32, 0.85)';
  context.shadowBlur = 5;
  fit(context, item.name, font, nameSize, nameSize * 0.68, textWidth);
  context.fillStyle = '#FFFFFF';
  context.fillText(cut(context, item.name, textWidth), x + inset, nameY);
  if (item.subtitle) {
    context.font = small(typeSize);
    context.fillStyle = '#D3DEFF';
    context.fillText(cut(context, item.subtitle, textWidth), x + inset, typeY);
  }

  let cursor = x + inset;
  if (item.hasCoin && coin) {
    const side = priceSize * 1.12;
    context.drawImage(coin, cursor, priceY - side * 0.86, side, side);
    cursor += side + 5 * unit;
  }
  const price = item.priceText ?? item.priceLabel;
  fit(context, price, font, priceSize, priceSize * 0.6, x + width - inset - cursor);
  context.fillStyle = item.hasCoin ? '#FFFFFF' : YELLOW;
  context.fillText(price, cursor, priceY);
  cursor += context.measureText(price).width + 9 * unit;
  if (item.oldPrice) {
    context.font = font(priceSize * 0.76);
    const oldWidth = context.measureText(item.oldPrice).width;
    // Sem espaço, o preço antigo não aparece.
    if (cursor + oldWidth <= x + width - inset) {
      context.fillStyle = 'rgba(255, 255, 255, 0.65)';
      context.fillText(item.oldPrice, cursor, priceY);
      context.fillRect(cursor - 2, priceY - priceSize * 0.3, oldWidth + 4, 2.5);
    }
  }
  context.shadowBlur = 0;
  if (item.badge) drawBadge(context, item.badge, x + 9 * unit, y + 9 * unit, unit, item.isHit === true);
  context.restore();

  rounded(context, outline, RADIUS);
  context.strokeStyle = item.isHit ? '#5CFFA4' : 'rgba(255, 255, 255, 0.28)';
  context.lineWidth = item.isHit ? 5 : 2;
  context.stroke();
}

/** Um personagem de corpo inteiro ocupa o card pela largura e perde as pernas, como no jogo. O resto cabe inteiro. */
function drawArt(context: CanvasRenderingContext2D, picture: Image, { x, y, width, height }: Box): void {
  const art = visibleArea(picture);
  const isScene = art.width >= picture.width * 0.98 && art.height >= picture.height * 0.98;
  const area = { width: width * 0.92, height: height * 0.72 };
  const whole = Math.min(area.width / art.width, area.height / art.height);
  const scale = isScene ? Math.max(width / art.width, height / art.height) : art.height > art.width * 1.25 ? Math.min((width * 0.74) / art.width, whole * 1.75) : whole;
  const [drawnWidth, drawnHeight] = [art.width * scale, art.height * scale];
  const top = isScene ? y : drawnHeight > area.height ? y + height * 0.06 : y + height * 0.05 + (area.height - drawnHeight) / 2;
  context.drawImage(picture, art.x, art.y, art.width, art.height, isScene ? x + (width - drawnWidth) / 2 : x + width / 2 - (art.centerX - art.x) * scale, top, drawnWidth, drawnHeight);
}

function drawBadge(context: CanvasRenderingContext2D, label: string, x: number, y: number, unit: number, isHit: boolean): void {
  const height = 25 * unit;
  context.font = font(17 * unit);
  const content = label.toUpperCase();
  const width = context.measureText(content).width + 22 * unit;
  context.fillStyle = isHit ? '#5CFFA4' : YELLOW;
  polygon(context, [[x + 6, y], [x + width, y], [x + width - 6, y + height], [x, y + height]]);
  context.fillStyle = NAVY;
  context.fillText(content, x + 11 * unit, y + height * 0.74);
}
