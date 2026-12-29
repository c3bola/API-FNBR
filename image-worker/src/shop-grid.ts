import { type CanvasRenderingContext2D, createCanvas, type Image } from 'canvas';
import { visibleArea } from './card.js';

export interface ShopCardItem {
  name: string; subtitle: string | null; priceLabel: string; imageUrl: string | null; rarityColor: string | null;
  paintName: string | null; paintColor: string | null; badge: string | null;
  /** Preço sem o nome da moeda, para sair ao lado do ícone dela. */
  priceText?: string; hasCoin?: boolean;
  /** Só no estilo da loja do Fortnite. */
  colors?: string[]; oldPrice?: string | null; isHit?: boolean;
}
export interface ShopSectionBand {
  title: string; subtitle: string | null; upcoming: boolean; items: ShopCardItem[];
  /** Quantos cards vão em cada fileira. */
  lines?: number[];
  /** Seções pequenas com o mesmo número dividem uma fileira. */
  row?: number;
}
export interface ShopGridTheme { maxColumns: number; itemGap: number; rowGap: number; categoryGap: number }
export interface Box { x: number; y: number; width: number; height: number }
export type Point = [x: number, y: number];

/** O desenho foi pensado para uma área desta largura; em outra, tudo acompanha a proporção. */
const DESIGN_WIDTH = 1360;
const HEADER = 58;
const HEADER_GAP = 14;
const [WIDE_ROW, ROW] = [446, 380];
const SLANT = 20;
/** Quanto as fileiras podem crescer quando sobra espaço na página. */
const MAX_STRETCH = 1.45;
const CYAN = '#00E1F5';
const DEFAULT_GLOW = '#1D6FE8';
const title = (size: number) => `italic bold ${size}px "Kanit"`;
const small = (size: number) => `italic ${size}px "Fira Sans Condensed"`;

/** Como uma loja desenha seus títulos e cards. A grade cuida das fileiras e do espaço. */
export interface ShopPainter {
  headerHeight: (sections: ShopSectionBand[]) => number; headerGap: number; rowHeight: (cells: number) => number; slant: (cells: number) => number;
  drawHeader: (context: CanvasRenderingContext2D, section: ShopSectionBand, x: number, y: number, width: number) => void;
  drawCard: (context: CanvasRenderingContext2D, item: ShopCardItem, pictures: Map<string, Image>, box: Box, slantLeft: number, slantRight: number) => void;
}
/** O da loja do Rocket League. */
export const rocketPainter = (emptyArt: Image | null): ShopPainter => ({
  headerHeight: () => HEADER, headerGap: HEADER_GAP, rowHeight: (cells) => cells <= 3 ? WIDE_ROW : ROW,
  // Como no modelo, as divisas das fileiras de cards grandes são inclinadas. As pontas ficam retas.
  slant: (cells) => cells <= 3 ? SLANT : 0,
  drawHeader, drawCard: (context, item, pictures, box, slantLeft, slantRight) => drawCard(context, item, pictures, emptyArt, box, slantLeft, slantRight),
});

interface Group { section: ShopSectionBand; columns: number }
interface Row { groups: Group[]; lines: { cells: number; items: ShopCardItem[] }[] }

function rowsOf(sections: ShopSectionBand[], maxColumns: number): Row[] {
  const rows: Row[] = [];
  let shared: number | undefined;
  for (const section of sections) {
    const last = rows.at(-1);
    const total = last ? last.groups.reduce((sum, group) => sum + group.columns, 0) + section.items.length : 0;
    if (last && section.row !== undefined && section.row === shared && total <= maxColumns) {
      last.groups.push({ section, columns: section.items.length });
      last.lines[0].cells = total;
      last.lines[0].items.push(...section.items);
      continue;
    }
    shared = section.row;
    const { items } = section;
    const planned = section.lines?.reduce((sum, count) => sum + count, 0) === items.length && section.lines.every((count) => count > 0 && count <= maxColumns)
      ? section.lines : Array.from({ length: Math.ceil(items.length / maxColumns) }, (_, index) => Math.min(maxColumns, items.length - index * maxColumns));
    let start = 0;
    rows.push({ groups: [{ section, columns: planned[0] }], lines: planned.map((cells) => ({ cells, items: items.slice(start, start += cells) })) });
  }
  return rows;
}

/** Medidas da grade dentro da área: `used` é a altura que as fileiras ocupam de verdade, na escala da área. */
export function shopGridLayout(box: Box, sections: ShopSectionBand[], theme: ShopGridTheme, painter: ShopPainter) {
  const unit = box.width / DESIGN_WIDTH;
  const height = box.height / unit;
  const [gap, lineGap, sectionGap] = [clamp(theme.itemGap, 6, 40), clamp(theme.rowGap, 6, 60), clamp(theme.categoryGap, 10, 80)];
  const rows = rowsOf(sections, clamp(theme.maxColumns || 4, 1, 6));
  const headers = painter.headerHeight(sections);
  const header = headers ? headers + painter.headerGap : 0;
  const fixed = rows.reduce((sum, row, index) => sum + header + (row.lines.length - 1) * lineGap + (index ? sectionGap : 0), 0);
  const flexible = rows.reduce((sum, row) => sum + row.lines.reduce((total, line) => total + painter.rowHeight(line.cells), 0), 0);
  const stretch = Math.min(MAX_STRETCH, Math.max(0.4, (height - fixed) / flexible));
  // Com fileiras demais, tudo encolhe para nada passar da área.
  const shrink = Math.min(1, height / (fixed + flexible * stretch));
  return { unit, gap, lineGap, sectionGap, rows, header, stretch, shrink, used: (fixed + flexible * stretch) * unit * shrink };
}

/** Desenha as seções na área da grade e devolve a largura do menor card. */
export function drawShopGrid(context: CanvasRenderingContext2D, box: Box, sections: ShopSectionBand[], pictures: Map<string, Image>, theme: ShopGridTheme, painter: ShopPainter): number {
  const { unit, gap, lineGap, sectionGap, rows, header, stretch, shrink } = shopGridLayout(box, sections, theme, painter);
  let smallest = DESIGN_WIDTH;

  context.save();
  context.translate(box.x + (box.width * (1 - shrink)) / 2, box.y);
  context.scale(unit * shrink, unit * shrink);
  let y = 0;
  for (const [index, row] of rows.entries()) {
    if (index) y += sectionGap;
    const cells = row.lines[0].cells;
    const cellWidth = (DESIGN_WIDTH - (cells - 1) * gap) / cells;
    let column = 0;
    for (const { section, columns } of row.groups) {
      const share = row.groups.length > 1 ? columns : cells;
      if (header) painter.drawHeader(context, section, column * (cellWidth + gap), y, share * cellWidth + (share - 1) * gap);
      column += share;
    }
    y += header;
    for (const [lineIndex, line] of row.lines.entries()) {
      if (lineIndex) y += lineGap;
      const width = (DESIGN_WIDTH - (line.cells - 1) * gap) / line.cells;
      const rowHeight = painter.rowHeight(line.cells) * stretch;
      smallest = Math.min(smallest, width);
      const slant = painter.slant(line.cells);
      for (const [cell, item] of line.items.entries()) {
        painter.drawCard(context, item, pictures, { x: cell * (width + gap), y, width, height: rowHeight }, cell ? slant / 2 : 0, cell < line.cells - 1 ? slant / 2 : 0);
      }
      y += rowHeight;
    }
  }
  context.restore();
  return smallest * unit * shrink;
}

function drawHeader(context: CanvasRenderingContext2D, section: ShopSectionBand, x: number, y: number, width: number): void {
  const middle = y + HEADER / 2;
  context.fillStyle = CYAN;
  for (let index = 0; index < 3; index++) polygon(context, [[x + 24 + index * 22, middle - 17], [x + 38 + index * 22, middle - 17], [x + 16 + index * 22, middle + 17], [x + 2 + index * 22, middle + 17]]);
  const start = x + 100;
  const note = section.upcoming ? 'Em breve' : section.subtitle;
  context.font = small(29);
  const noteWidth = note ? context.measureText(note).width + 50 : 0;
  const name = section.title.toUpperCase();
  // O prazo só entra se o nome couber inteiro ao lado dele.
  context.font = title(30);
  const showNote = Boolean(note) && context.measureText(name).width + noteWidth + 40 < width - 100;
  const available = width - 100 - (showNote ? noteWidth + 24 : 0);
  const size = fit(context, name, title, 46, 17, available);
  context.textBaseline = 'alphabetic';
  context.fillStyle = '#FFFFFF';
  const shown = cut(context, name, available);
  context.fillText(shown, start, middle + size * 0.33);
  const end = start + context.measureText(shown).width + 18;
  const limit = x + width - (showNote ? noteWidth + 22 : 0);
  if (limit - end > 60) {
    const line = context.createLinearGradient(end, 0, limit, 0);
    line.addColorStop(0, CYAN);
    line.addColorStop(1, 'rgba(0, 150, 200, 0.55)');
    context.fillStyle = line;
    context.fillRect(end, middle + 14, limit - end, 4);
  }
  if (!showNote || !note) return;
  const noteX = x + width - noteWidth;
  const color = section.upcoming ? '#FFB020' : '#FFFFFF';
  context.strokeStyle = color;
  context.lineWidth = 3;
  context.lineCap = 'round';
  context.beginPath();
  context.arc(noteX + 17, middle, 15, 0, Math.PI * 2);
  context.moveTo(noteX + 17, middle - 8);
  context.lineTo(noteX + 17, middle);
  context.lineTo(noteX + 24, middle);
  context.stroke();
  context.font = small(29);
  context.fillStyle = color;
  context.fillText(note, noteX + 48, middle + 10);
}

function drawCard(context: CanvasRenderingContext2D, item: ShopCardItem, pictures: Map<string, Image>, emptyArt: Image | null, box: Box, slantLeft: number, slantRight: number): void {
  const { x, y, width, height } = box;
  const outline: Point[] = [[x + slantLeft, y], [x + width + slantRight, y], [x + width - slantRight, y + height], [x - slantLeft, y + height]];
  const glow = rgb(item.paintColor) ?? rgb(item.rarityColor) ?? rgb(DEFAULT_GLOW)!;
  const inset = x + 26;
  const isLarge = width > 400;
  const [nameSize, typeSize, priceSize] = isLarge ? [40, 27, 42] : [34, 25, 37];
  const priceY = y + height - 26;
  const typeY = priceY - priceSize - 8;
  const nameY = typeY - typeSize - 10;

  context.save();
  rounded(context, outline, 18);
  context.clip();
  const background = context.createLinearGradient(0, y, 0, y + height);
  background.addColorStop(0, '#070D1C');
  background.addColorStop(0.55, '#0A1326');
  background.addColorStop(1, '#101D38');
  context.fillStyle = background;
  context.fillRect(x - SLANT, y, width + SLANT * 2, height);
  const corner = context.createRadialGradient(x + width * 0.92, y + height, 0, x + width * 0.92, y + height, Math.max(width, height) * 0.85);
  corner.addColorStop(0, rgba(glow, 0.5));
  corner.addColorStop(0.45, rgba(glow, 0.18));
  corner.addColorStop(1, rgba(glow, 0));
  context.fillStyle = corner;
  context.fillRect(x - SLANT, y, width + SLANT * 2, height);
  // Riscos de luz do canto.
  context.fillStyle = rgba(glow, 0.13);
  polygon(context, [[x + width + SLANT, y + height * 0.62], [x + width + SLANT, y + height * 0.7], [x + width * 0.6, y + height], [x + width * 0.5, y + height]]);

  // Um card muito largo leva a arte para a direita, ao lado do texto.
  const isBanner = width / height > 1.9;
  const area = isBanner ? { x: x + width * 0.42, y: y + 12, width: width * 0.55, height: height - 24 } : { x, y: y + 8, width, height: nameY - nameSize * 0.55 - y - 8 };
  const picture = item.imageUrl ? pictures.get(item.imageUrl) : undefined;
  if (picture) drawArt(context, picture, area);
  else if (emptyArt) {
    context.globalAlpha = 0.16;
    contain(context, emptyArt, { x: area.x, y: area.y + area.height * 0.18, width: area.width, height: area.height * 0.64 });
    context.globalAlpha = 1;
  }

  // Escurece só atrás do texto, para ele ser lido sobre qualquer arte.
  if (!isBanner) {
    const shade = context.createLinearGradient(0, nameY - nameSize * 1.7, 0, nameY + 10);
    shade.addColorStop(0, 'rgba(8, 14, 30, 0)');
    shade.addColorStop(1, 'rgba(8, 14, 30, 0.72)');
    context.fillStyle = shade;
    context.fillRect(x - SLANT, nameY - nameSize * 1.7, width + SLANT * 2, nameSize * 1.7 + 10);
    const fade = context.createLinearGradient(0, nameY + 10, 0, y + height);
    fade.addColorStop(0, 'rgba(8, 14, 30, 0.72)');
    fade.addColorStop(1, 'rgba(8, 14, 30, 0)');
    context.fillStyle = fade;
    context.fillRect(x - SLANT, nameY + 10, width + SLANT * 2, y + height - nameY - 10);
  }

  context.textBaseline = 'alphabetic';
  context.shadowColor = 'rgba(0, 4, 14, 0.9)';
  context.shadowBlur = 8;
  if (item.paintName) {
    const top = context.createLinearGradient(0, y, 0, y + 78);
    top.addColorStop(0, 'rgba(8, 14, 30, 0.85)');
    top.addColorStop(0.5, 'rgba(8, 14, 30, 0.6)');
    top.addColorStop(1, 'rgba(8, 14, 30, 0)');
    context.fillStyle = top;
    context.fillRect(x - SLANT, y, width + SLANT * 2, 78);
    context.fillStyle = item.paintColor && rgb(item.paintColor) ? item.paintColor : '#E2E8F0';
    context.beginPath();
    context.arc(inset + 11, y + 32, 10, 0, Math.PI * 2);
    context.fill();
    // Sem o contorno, a bolinha preta some no fundo.
    context.strokeStyle = 'rgba(255, 255, 255, 0.45)';
    context.lineWidth = 1.5;
    context.stroke();
    context.fillStyle = '#FFFFFF';
    context.font = small(25);
    context.fillText(cut(context, item.paintName, width * 0.6), inset + 32, y + 41);
  }
  const textWidth = isBanner ? width * 0.42 : width - 44;
  fit(context, item.name, title, nameSize, nameSize * 0.62, textWidth);
  context.fillStyle = '#FFFFFF';
  context.fillText(cut(context, item.name, textWidth), inset - 2, nameY);
  if (item.subtitle) {
    context.font = small(typeSize);
    context.fillStyle = '#A9B4C8';
    context.fillText(cut(context, item.subtitle, textWidth), inset, typeY);
  }
  const hasCoin = item.hasCoin === true;
  if (hasCoin) drawCoin(context, inset + priceSize * 0.42, priceY - priceSize * 0.35, priceSize * 0.44);
  const price = item.priceText ?? item.priceLabel;
  const priceX = inset + (hasCoin ? priceSize * 1.12 : 0);
  fit(context, price, title, priceSize, priceSize * 0.5, inset + textWidth - priceX);
  context.fillStyle = '#FFFFFF';
  context.fillText(price, priceX, priceY);
  if (item.badge) drawBadge(context, item.badge, x + width - slantRight - 18, y + 16);
  context.restore();

  rounded(context, outline, 18);
  context.strokeStyle = 'rgba(120, 160, 220, 0.42)';
  context.lineWidth = 2;
  context.stroke();
}

/** O octógono com um C, da moeda do jogo. */
function drawCoin(context: CanvasRenderingContext2D, x: number, y: number, radius: number): void {
  const ring = (size: number, from: number, to: number) => {
    context.beginPath();
    for (let index = from; index <= to; index++) {
      const angle = (index * Math.PI) / 4 + Math.PI / 8;
      context.lineTo(x + Math.cos(angle) * size, y + Math.sin(angle) * size);
    }
    context.stroke();
  };
  context.save();
  context.strokeStyle = CYAN;
  context.lineJoin = 'miter';
  context.lineCap = 'butt';
  context.lineWidth = radius * 0.24;
  ring(radius * 0.94, 0, 7);
  context.lineWidth = radius * 0.27;
  ring(radius * 0.48, 0, 7);
  context.restore();
}

function drawBadge(context: CanvasRenderingContext2D, label: string, right: number, y: number): void {
  context.save();
  context.shadowBlur = 0;
  context.font = title(20);
  const content = label.toUpperCase();
  const width = context.measureText(content).width + 28;
  context.fillStyle = CYAN;
  polygon(context, [[right - width + 8, y], [right, y], [right - 8, y + 30], [right - width, y + 30]]);
  context.fillStyle = '#04101F';
  context.fillText(content, right - width + 13, y + 22);
  context.restore();
}

/** Quase toda arte da loja é um quadrado de fundo preto: somada como luz, com as bordas apagadas, só o desenho aparece. */
function drawArt(context: CanvasRenderingContext2D, picture: Image, area: Box): void {
  if (!isOpaque(picture)) {
    const { x, y, width, height } = area;
    return contain(context, picture, { x: x + width * 0.08, y: y + height * 0.1, width: width * 0.84, height: height * 0.86 });
  }
  const size = Math.min(Math.max(area.height * 1.06, Math.min(area.width, area.height * 1.2)) / picture.height, (area.width * 1.02) / picture.width);
  const width = Math.max(1, Math.round(picture.width * size));
  const height = Math.max(1, Math.round(picture.height * size));
  const layer = createCanvas(width, height);
  const inner = layer.getContext('2d');
  inner.drawImage(picture, 0, 0, width, height);
  inner.globalCompositeOperation = 'destination-in';
  for (const [toX, toY] of [[width, 0], [0, height]]) {
    const mask = inner.createLinearGradient(0, 0, toX, toY);
    mask.addColorStop(0, 'rgba(0, 0, 0, 0)');
    mask.addColorStop(0.13, 'rgba(0, 0, 0, 1)');
    mask.addColorStop(0.87, 'rgba(0, 0, 0, 1)');
    mask.addColorStop(1, 'rgba(0, 0, 0, 0)');
    inner.fillStyle = mask;
    inner.fillRect(0, 0, width, height);
  }
  context.save();
  context.globalCompositeOperation = 'screen';
  context.drawImage(layer, area.x + (area.width - width) / 2, area.y + (area.height - height) / 2);
  context.restore();
}

function isOpaque(picture: Image): boolean {
  const sample = createCanvas(16, 16);
  const context = sample.getContext('2d');
  context.drawImage(picture, 0, 0, 16, 16);
  const { data } = context.getImageData(0, 0, 16, 16);
  return [0, 15, 240, 255].every((pixel) => data[pixel * 4 + 3] > 200);
}

function contain(context: CanvasRenderingContext2D, picture: Image, area: Box): void {
  const art = visibleArea(picture);
  const scale = Math.min(area.width / art.width, area.height / art.height);
  const [width, height] = [art.width * scale, art.height * scale];
  context.drawImage(picture, art.x, art.y, art.width, art.height, area.x + area.width / 2 - (art.centerX - art.x) * scale, area.y + (area.height - height) / 2, width, height);
}

/** Maior letra com que o texto cabe na largura. A fonte escolhida fica no contexto. */
export function fit(context: CanvasRenderingContext2D, content: string, font: (size: number) => string, size: number, minimum: number, width: number): number {
  for (let current = size; ; current -= 1) {
    context.font = font(current);
    if (current <= minimum || context.measureText(content).width <= width) return current;
  }
}

export function cut(context: CanvasRenderingContext2D, content: string, width: number): string {
  if (context.measureText(content).width <= width) return content;
  let end = content.length - 1;
  while (end > 1 && context.measureText(`${content.slice(0, end).trimEnd()}…`).width > width) end--;
  return `${content.slice(0, end).trimEnd()}…`;
}

export function polygon(context: CanvasRenderingContext2D, points: Point[]): void {
  context.beginPath();
  for (const [x, y] of points) context.lineTo(x, y);
  context.closePath();
  context.fill();
}

export function rounded(context: CanvasRenderingContext2D, points: Point[], radius: number): void {
  const [last, first] = [points[points.length - 1], points[0]];
  context.beginPath();
  context.moveTo((last[0] + first[0]) / 2, (last[1] + first[1]) / 2);
  points.forEach(([x, y], index) => {
    const [nextX, nextY] = points[(index + 1) % points.length];
    context.arcTo(x, y, nextX, nextY, radius);
  });
  context.closePath();
}

const clamp = (value: number, minimum: number, maximum: number) => Math.min(maximum, Math.max(minimum, value));

export function rgb(color: string | null | undefined): [number, number, number] | null {
  if (!color || !/^#[0-9a-f]{6}$/i.test(color)) return null;
  const value = parseInt(color.slice(1), 16);
  return [value >> 16, (value >> 8) & 255, value & 255];
}

export const rgba = (color: [number, number, number], alpha: number) => `rgba(${color.join(', ')}, ${alpha})`;
