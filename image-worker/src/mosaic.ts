import path from 'node:path';
import { createCanvas, loadImage, type Canvas, type CanvasRenderingContext2D, type Image } from 'canvas';
import { renderFabricSurface, type FabricNode } from './card.js';
import { ROOT } from './env.js';
import { PermanentError } from './errors.js';
import { DEFAULT_FONT } from './fonts.js';
import { loadPicture } from './images.js';
import { encode } from './output.js';
import type { Template } from './queue.js';

interface Item { imageUrl: string | null; isOwned: boolean; isDominated: boolean }
interface Band {
  name: string; cardColor: string | null; panelColor: string | null; borderColor: string | null; progressColor: string | null; items: Item[];
}
export interface ShopCardItem {
  name: string;
  subtitle: string | null;
  priceLabel: string;
  imageUrl: string | null;
  rarityColor: string | null;
  paintName: string | null;
  paintColor: string | null;
  badge: string | null;
}
export interface ShopSectionBand {
  title: string;
  subtitle: string | null;
  upcoming: boolean;
  items: ShopCardItem[];
}
/** Mesmos campos de MosaicTheme, na API. */
interface Theme {
  backgroundDarken: number; gradientIntensity: number; missingDarken: number; missingOpacity: number; finalScale: number; spriteScale: number;
  margin: number; itemGap: number; categoryGap: number; rowGap: number; paddingLeft: number; paddingRight: number; maxColumns: number;
}
/** Ajustes guardados na área da grade do modelo. Valem sobre os da temporada e do bot. */
type GridTheme = Partial<Theme> & { autoColumns?: boolean };
/** Preenchido durante o desenho, para a prévia avisar quando as cartas ficam pequenas. */
export interface MosaicReport { cellSize: number | null }
export interface MosaicPayload {
  layout: 'categories' | 'sprite' | 'shop';
  title: string | null;
  theme: Theme;
  backgroundUrl: string | null;
  bands: Band[];
  shopSections?: ShopSectionBand[];
  fields?: Record<string, string>;
  images?: Record<string, string | null>;
}

const CARD = 140;
const SPRITE_CARD = 280;
const INFO_WIDTH = 280;
const HEADER = 200;
const ROW_PADDING = 20;
const DEFAULT_COLOR = '#1E90FF';
/** O Telegram reduz fotos maiores que isto e recusa as compridas demais. */
const MAX_SIDE = 2560;
const MAX_RATIO = 19;

let crown: Promise<Image> | undefined;
const loadCrown = () => crown ??= loadImage(path.join(ROOT, 'assets/crown.png'));

export async function renderMosaic(payload: MosaicPayload, template?: Template | null, report?: MosaicReport): Promise<Buffer> {
  if (payload.layout === 'shop') {
    const sections = (payload.shopSections ?? []).filter((section) => section.items.length > 0);
    if (!sections.length) throw new PermanentError('A loja não possui itens para desenhar.');
    const pictures = await loadPictureUrls(sections.flatMap((section) => section.items.map((item) => item.imageUrl)));
    if (template) return encode(await fabricMosaicLayout({ ...payload, shopSections: sections }, template, pictures, report));
    return encode(await shopContentCanvas(sections, pictures, payload.theme));
  }
  const items = payload.bands.flatMap((band) => band.items);
  if (!items.length) throw new PermanentError('O mosaico não tem elementais.');
  const pictures = await loadPictures(items);
  if (template) return encode(await fabricMosaicLayout(payload, template, pictures, report));
  return encode(payload.layout === 'sprite' ? await spriteLayout(payload, pictures) : await categoryLayout(payload, pictures));
}

const isGridPlaceholder = (node: FabricNode) => node.bindField === 'mosaic.grid' || node.customType === 'mosaic_grid';

function nodeBox(node: FabricNode): { x: number; y: number; width: number; height: number } {
  const width = Math.max(1, (node.width ?? 0) * (node.scaleX ?? 1));
  const height = Math.max(1, (node.height ?? 0) * (node.scaleY ?? 1));
  const left = node.left ?? 0;
  const top = node.top ?? 0;
  const x = node.originX === 'center' ? left - width / 2 : node.originX === 'right' ? left - width : left;
  const y = node.originY === 'center' ? top - height / 2 : node.originY === 'bottom' ? top - height : top;
  return { x, y, width, height };
}

/** Renderiza o mosaico usando fielmente o modelo criado no Fabric, encaixando a grade na área `mosaic.grid`. */
async function fabricMosaicLayout(payload: MosaicPayload, template: Template, pictures: Map<string, Image>, report?: MosaicReport): Promise<Canvas> {
  const allNodes = (template.canvas.objects ?? []) as FabricNode[];
  const gridIndex = allNodes.findIndex(isGridPlaceholder);
  const gridNode = gridIndex >= 0 ? allNodes[gridIndex] : null;
  const belowNodes = (gridIndex >= 0 ? allNodes.slice(0, gridIndex) : allNodes).filter((node) => !isGridPlaceholder(node));
  const aboveNodes = (gridIndex >= 0 ? allNodes.slice(gridIndex + 1) : []).filter((node) => !isGridPlaceholder(node));

  const cardPayload = {
    fields: payload.fields ?? {},
    images: payload.images ?? {},
  };

  const base = await renderFabricSurface(template, belowNodes, cardPayload, true);
  const context = base.getContext('2d');

  const box = gridNode
    ? nodeBox(gridNode)
    : {
      x: Math.round(template.width * 0.04),
      y: Math.round(template.height * 0.18),
      width: Math.round(template.width * 0.92),
      height: Math.round(template.height * 0.77),
    };

  const { autoColumns, ...overrides } = (gridNode?.mosaicTheme ?? {}) as GridTheme;
  const theme = { ...payload.theme, ...overrides };
  if (payload.layout === 'shop') {
    const gridCanvas = await shopContentCanvas(payload.shopSections ?? [], pictures, theme);
    const scale = Math.min(box.width / gridCanvas.width, box.height / gridCanvas.height);
    if (report) report.cellSize = Math.round(SHOP_CARD_W * scale);
    const drawW = gridCanvas.width * scale;
    const drawH = gridCanvas.height * scale;
    const drawX = box.x + (box.width - drawW) / 2;
    const drawY = box.y + (box.height - drawH) / 2;
    context.drawImage(gridCanvas, drawX, drawY, drawW, drawH);
  } else {
    if (autoColumns) theme.maxColumns = bestColumns(payload.bands, theme, box);
    const isSprite = payload.layout === 'sprite';
    const gridCanvas = isSprite ? await spriteContentCanvas({ ...payload, theme }, pictures) : await categoryContentCanvas({ ...payload, theme }, pictures);

    const scale = Math.min(box.width / gridCanvas.width, box.height / gridCanvas.height);
    if (report) report.cellSize = Math.round((isSprite ? SPRITE_CARD : CARD) * scale);
    const drawW = gridCanvas.width * scale;
    const drawH = gridCanvas.height * scale;
    const drawX = box.x + (box.width - drawW) / 2;
    const drawY = box.y + (box.height - drawH) / 2;
    context.drawImage(gridCanvas, drawX, drawY, drawW, drawH);
  }

  if (aboveNodes.length) {
    const overlay = await renderFabricSurface(template, aboveNodes, cardPayload, false);
    context.drawImage(overlay, 0, 0);
  }

  return base;
}

function categoryGrid(bands: Band[], theme: Theme) {
  const columns = Math.min(theme.maxColumns, Math.max(...bands.map((band) => band.items.length)));
  const rowWidth = INFO_WIDTH + theme.paddingLeft + columns * CARD + (columns - 1) * theme.itemGap + theme.paddingRight;
  let height = 0;
  const rows = bands.map((band, idx) => {
    const lines = Math.ceil(band.items.length / columns);
    const rowHeight = Math.max(180, lines * CARD + (lines - 1) * theme.rowGap + ROW_PADDING * 2);
    const y = height;
    height += rowHeight + (idx < bands.length - 1 ? theme.categoryGap : 0);
    return { band, y, height: rowHeight };
  });
  return { columns, rowWidth, height, rows };
}

/** Quantidade de colunas que deixa as cartas maiores dentro da área. */
function bestColumns(bands: Band[], theme: Theme, box: { width: number; height: number }): number {
  const scaleOf = (maxColumns: number) => {
    const { rowWidth, height } = categoryGrid(bands, { ...theme, maxColumns });
    return Math.min(box.width / rowWidth, box.height / height);
  };
  return Array.from({ length: 24 }, (_, index) => index + 1).reduce((best, columns) => scaleOf(columns) > scaleOf(best) ? columns : best);
}

/** Faixas por categoria sem fundo/cabeçalho fixo: usado dentro da área `mosaic.grid` do modelo Fabric. */
async function categoryContentCanvas({ bands, theme }: MosaicPayload, pictures: Map<string, Image>): Promise<Canvas> {
  const { columns, rowWidth, height, rows } = categoryGrid(bands, theme);
  const canvas = createCanvas(Math.max(1, Math.round(rowWidth)), Math.max(1, Math.round(height)));
  const context = canvas.getContext('2d');
  for (const { band, y, height: rowHeight } of rows) {
    const border = band.borderColor ?? DEFAULT_COLOR;
    const panel = context.createLinearGradient(0, 0, rowWidth, 0);
    panel.addColorStop(0, rgba(band.panelColor, theme.gradientIntensity / 100));
    panel.addColorStop(1, rgba(band.panelColor, 0.12));
    context.fillStyle = panel;
    context.fillRect(0, y, rowWidth, rowHeight);
    outline(context, 0, y, rowWidth, rowHeight, border, 2);

    const owned = band.items.filter((item) => item.isOwned).length;
    const x = 20;
    const lines = wrap(context, band.name.toUpperCase(), INFO_WIDTH - 40, 34);
    let textY = y + (rowHeight - lines.length * 40 - 45) / 2;
    for (const line of lines) { write(context, line, x, textY, 34); textY += 40; }
    write(context, `${owned} / ${band.items.length}`, x, textY, 20);
    context.fillStyle = '#1A2533';
    context.fillRect(x, textY + 28, 100, 8);
    context.fillStyle = band.progressColor ?? DEFAULT_COLOR;
    context.fillRect(x, textY + 28, (100 * owned) / band.items.length, 8);

    for (const [index, item] of band.items.entries()) {
      await drawCard(context, item, pictures, theme, {
        x: INFO_WIDTH + theme.paddingLeft + (index % columns) * (CARD + theme.itemGap),
        y: y + ROW_PADDING + Math.floor(index / columns) * (CARD + theme.rowGap),
        size: CARD, border: 2, borderColor: border, missingBorder: '#172338', color: band.cardColor, crown: 45, crownInset: 8,
      });
    }
  }
  return canvas;
}

/** Cartas grandes de um único personagem sem fundo/cabeçalho fixo: usado dentro da área `mosaic.grid` do modelo Fabric. */
async function spriteContentCanvas({ bands, theme }: MosaicPayload, pictures: Map<string, Image>): Promise<Canvas> {
  const cards = bands.flatMap((band) => band.items.map((item) => ({ band, item })));
  const cols = Math.min(3, Math.max(1, cards.length));
  const [size, gapX, gapY] = [SPRITE_CARD, 56, 110];
  const rowsCount = Math.ceil(cards.length / cols);
  const width = cols * size + (cols - 1) * gapX + 40;
  const height = rowsCount * (size + gapY) + 20;
  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  for (const [index, { band, item }] of cards.entries()) {
    const x = 20 + (index % cols) * (size + gapX);
    const y = 20 + Math.floor(index / cols) * (size + gapY);
    await drawCard(context, item, pictures, theme, {
      x, y, size, border: 4, borderColor: band.borderColor ?? DEFAULT_COLOR, missingBorder: '#1A2533', color: band.cardColor, crown: 80, crownInset: 15,
    });
    wrap(context, band.name.toUpperCase(), size + gapX - 24, 34).slice(0, 2).forEach((line, position) => {
      context.font = font(34);
      write(context, line, x + (size - context.measureText(line).width) / 2, y + size + 15 + position * 40, 34);
    });
  }
  return canvas;
}

/** Uma arte que falhe vira "?": uma imagem perdida não pode impedir a coleção inteira. */
async function loadPictures(items: Item[]): Promise<Map<string, Image>> {
  return loadPictureUrls(items.map((item) => item.imageUrl));
}

async function loadPictureUrls(rawUrls: (string | null)[]): Promise<Map<string, Image>> {
  const urls = [...new Set(rawUrls.filter((url): url is string => Boolean(url)))];
  const pictures = new Map<string, Image>();
  for (let index = 0; index < urls.length; index += 8) {
    await Promise.all(urls.slice(index, index + 8).map(async (url) => {
      try {
        pictures.set(url, await loadPicture(url));
      } catch (error) {
        if (!(error instanceof PermanentError)) throw error;
        console.warn('[Mosaico] Arte indisponível.', { url, message: error.message });
      }
    }));
  }
  return pictures;
}

const SHOP_CARD_W = 280;
const SHOP_CARD_H = 338;
const SHOP_HEADER_H = 54;
const SHOP_DEFAULT_COLOR = '#38BDF8';

function roundedRectPath(context: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const radius = Math.min(r, w / 2, h / 2);
  context.beginPath();
  context.moveTo(x + radius, y);
  context.arcTo(x + w, y, x + w, y + h, radius);
  context.arcTo(x + w, y + h, x, y + h, radius);
  context.arcTo(x, y + h, x, y, radius);
  context.arcTo(x, y, x + w, y, radius);
  context.closePath();
}

/** Grade de loja por seções (ex.: Rocket League) encaixada na área `mosaic.grid` do modelo Fabric. */
async function shopContentCanvas(sections: ShopSectionBand[], pictures: Map<string, Image>, theme: Theme): Promise<Canvas> {
  const maxItemsInSection = Math.max(1, ...sections.map((section) => section.items.length));
  const columns = Math.max(1, Math.min(theme.maxColumns || 4, Math.min(4, maxItemsInSection)));
  const gapX = Math.max(14, Math.min(40, theme.itemGap || 20));
  const gapY = Math.max(14, Math.min(40, theme.rowGap || 22));
  const sectionGap = Math.max(24, Math.min(60, theme.categoryGap || 34));
  const pad = 16;

  const contentWidth = pad * 2 + columns * SHOP_CARD_W + (columns - 1) * gapX;
  let totalHeight = pad;
  const layout = sections.map((section, idx) => {
    const rows = Math.ceil(section.items.length / columns);
    const blockHeight = SHOP_HEADER_H + rows * SHOP_CARD_H + Math.max(0, rows - 1) * gapY;
    const y = totalHeight;
    totalHeight += blockHeight + (idx < sections.length - 1 ? sectionGap : pad);
    return { section, y, rows };
  });

  const canvas = createCanvas(Math.max(1, Math.round(contentWidth)), Math.max(1, Math.round(totalHeight)));
  const context = canvas.getContext('2d');

  for (const { section, y } of layout) {
    // Cabeçalho da seção
    roundedRectPath(context, pad, y, contentWidth - pad * 2, 42, 10);
    context.fillStyle = 'rgba(12, 22, 46, 0.88)';
    context.fill();
    context.strokeStyle = section.upcoming ? 'rgba(245, 158, 11, 0.65)' : 'rgba(56, 189, 248, 0.45)';
    context.lineWidth = 2;
    context.stroke();

    context.fillStyle = section.upcoming ? '#F59E0B' : '#38BDF8';
    context.fillRect(pad + 12, y + 10, 5, 22);

    write(context, section.title.toUpperCase().slice(0, 38), pad + 26, y + 9, 24);
    const rightMeta = section.upcoming ? 'EM BREVE' : (section.subtitle ?? `${section.items.length} ${section.items.length === 1 ? 'ITEM' : 'ITENS'}`);
    context.font = font(18);
    const metaW = context.measureText(rightMeta).width;
    context.fillStyle = section.upcoming ? '#FDE047' : '#94A3B8';
    context.textBaseline = 'top';
    context.fillText(rightMeta, contentWidth - pad - 16 - metaW, y + 12);

    const gridTop = y + SHOP_HEADER_H;
    for (const [index, item] of section.items.entries()) {
      const col = index % columns;
      const row = Math.floor(index / columns);
      const x = pad + col * (SHOP_CARD_W + gapX);
      const cy = gridTop + row * (SHOP_CARD_H + gapY);
      drawShopCard(context, item, pictures, x, cy, SHOP_CARD_W, SHOP_CARD_H);
    }
  }
  return canvas;
}

function drawShopCard(
  context: CanvasRenderingContext2D,
  item: ShopCardItem,
  pictures: Map<string, Image>,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const accent = item.rarityColor && /^#[0-9a-f]{6}$/i.test(item.rarityColor) ? item.rarityColor : SHOP_DEFAULT_COLOR;
  const [r, g, b] = rgb(accent);

  context.save();
  roundedRectPath(context, x, y, w, h, 16);
  const bg = context.createLinearGradient(x, y, x, y + h);
  bg.addColorStop(0, `rgba(${Math.round(r * 0.34 + 10)}, ${Math.round(g * 0.34 + 14)}, ${Math.round(b * 0.34 + 28)}, 0.96)`);
  bg.addColorStop(0.65, 'rgba(11, 18, 36, 0.96)');
  bg.addColorStop(1, 'rgba(6, 10, 22, 0.98)');
  context.fillStyle = bg;
  context.fill();
  context.clip();

  // Faixa superior sutil da raridade
  context.fillStyle = accent;
  context.fillRect(x, y, w, 5);

  // Arte do item
  const artTop = y + 16;
  const artHeight = 196;
  const picture = item.imageUrl ? pictures.get(item.imageUrl) : undefined;
  if (picture) {
    const scale = Math.min((w - 28) / picture.width, artHeight / picture.height);
    const drawW = picture.width * scale;
    const drawH = picture.height * scale;
    context.drawImage(picture, x + (w - drawW) / 2, artTop + (artHeight - drawH) / 2, drawW, drawH);
  } else {
    context.font = font(58);
    context.fillStyle = 'rgba(255,255,255,0.22)';
    context.textBaseline = 'top';
    const qW = context.measureText('?').width;
    context.fillText('?', x + (w - qW) / 2, artTop + 62);
  }

  // Selo de pintura (Rocket League Painted Variant)
  if (item.paintName) {
    const label = item.paintName.slice(0, 16).toUpperCase();
    context.font = font(14);
    const pillW = Math.min(w - 24, context.measureText(label).width + 32);
    const pillX = x + w - pillW - 10;
    const pillY = y + 14;
    roundedRectPath(context, pillX, pillY, pillW, 24, 12);
    context.fillStyle = 'rgba(5, 9, 20, 0.86)';
    context.fill();
    context.strokeStyle = 'rgba(255, 255, 255, 0.25)';
    context.lineWidth = 1.5;
    context.stroke();
    context.beginPath();
    context.arc(pillX + 12, pillY + 12, 5, 0, Math.PI * 2);
    context.fillStyle = item.paintColor && /^#[0-9a-f]{6}$/i.test(item.paintColor) ? item.paintColor : '#E2E8F0';
    context.fill();
    context.fillStyle = '#F8FAFC';
    context.textBaseline = 'top';
    context.fillText(label, pillX + 22, pillY + 5);
  }

  // Painel inferior com nome, subtítulo e preço
  const footerY = y + h - 114;
  context.fillStyle = 'rgba(5, 9, 20, 0.88)';
  context.fillRect(x, footerY, w, 114);

  const nameLines = wrap(context, item.name, w - 24, 22).slice(0, 2);
  nameLines.forEach((line, idx) => {
    write(context, line, x + 12, footerY + 10 + idx * 24, 22);
  });

  if (item.subtitle) {
    context.font = font(14);
    context.fillStyle = '#94A3B8';
    context.textBaseline = 'top';
    context.fillText(item.subtitle.slice(0, 28), x + 12, footerY + 60);
  }

  // Barra de preço
  roundedRectPath(context, x + 12, y + h - 34, w - 24, 24, 8);
  context.fillStyle = 'rgba(56, 189, 248, 0.16)';
  context.fill();
  context.font = font(17);
  context.fillStyle = '#FDE047';
  context.textBaseline = 'top';
  const priceText = item.priceLabel.slice(0, 22);
  const priceW = context.measureText(priceText).width;
  context.fillText(priceText, x + (w - priceW) / 2, y + h - 30);

  context.restore();

  // Borda arredondada da raridade
  roundedRectPath(context, x + 1.5, y + 1.5, w - 3, h - 3, 16);
  context.strokeStyle = accent;
  context.lineWidth = 3;
  context.stroke();
}

async function categoryLayout({ bands, theme, backgroundUrl }: MosaicPayload, pictures: Map<string, Image>): Promise<Canvas> {
  const columns = Math.min(theme.maxColumns, Math.max(...bands.map((band) => band.items.length)));
  const rowWidth = INFO_WIDTH + theme.paddingLeft + columns * CARD + (columns - 1) * theme.itemGap + theme.paddingRight;
  let height = HEADER;
  const rows = bands.map((band) => {
    const lines = Math.ceil(band.items.length / columns);
    const row = { band, y: height, height: Math.max(180, lines * CARD + (lines - 1) * theme.rowGap + ROW_PADDING * 2) };
    height += row.height + theme.categoryGap;
    return row;
  });
  const { canvas, context, width } = surface(rowWidth + theme.margin * 2, height + theme.margin, theme.finalScale, '#05070D');
  if (backgroundUrl) {
    try {
      const background = await loadPicture(backgroundUrl);
      const scale = Math.max(width / background.width, (height + theme.margin) / background.height);
      context.drawImage(background, (width - background.width * scale) / 2, (height + theme.margin - background.height * scale) / 2,
        background.width * scale, background.height * scale);
      context.fillStyle = `rgba(0, 0, 0, ${theme.backgroundDarken / 100})`;
      context.fillRect(0, 0, width, height + theme.margin);
    } catch (error) {
      if (!(error instanceof PermanentError)) throw error;
      console.warn('[Mosaico] Fundo indisponível; usando cor sólida.', { backgroundUrl, message: error.message });
    }
  }
  write(context, 'COLEÇÃO DE', theme.margin, 40, 34);
  write(context, 'ELEMENTAIS', theme.margin - 5, 70, 90);
  write(context, 'Fortnite Brasil no Telegram', theme.margin, 165, 20);

  for (const { band, y, height: rowHeight } of rows) {
    const border = band.borderColor ?? DEFAULT_COLOR;
    const panel = context.createLinearGradient(theme.margin, 0, theme.margin + rowWidth, 0);
    panel.addColorStop(0, rgba(band.panelColor, theme.gradientIntensity / 100));
    panel.addColorStop(1, rgba(band.panelColor, 0));
    context.fillStyle = panel;
    context.fillRect(theme.margin, y, rowWidth, rowHeight);
    outline(context, theme.margin, y, rowWidth, rowHeight, border, 1);

    const owned = band.items.filter((item) => item.isOwned).length;
    const x = theme.margin + 20;
    const lines = wrap(context, band.name.toUpperCase(), INFO_WIDTH - 40, 34);
    let textY = y + (rowHeight - lines.length * 40 - 45) / 2;
    for (const line of lines) { write(context, line, x, textY, 34); textY += 40; }
    write(context, `${owned} / ${band.items.length}`, x, textY, 20);
    context.fillStyle = '#1A2533';
    context.fillRect(x, textY + 28, 100, 8);
    context.fillStyle = band.progressColor ?? DEFAULT_COLOR;
    context.fillRect(x, textY + 28, (100 * owned) / band.items.length, 8);

    for (const [index, item] of band.items.entries()) {
      await drawCard(context, item, pictures, theme, {
        x: theme.margin + INFO_WIDTH + theme.paddingLeft + (index % columns) * (CARD + theme.itemGap),
        y: y + ROW_PADDING + Math.floor(index / columns) * (CARD + theme.rowGap),
        size: CARD, border: 2, borderColor: border, missingBorder: '#172338', color: band.cardColor, crown: 45, crownInset: 8,
      });
    }
  }
  return canvas;
}

/** Um só personagem: cartas grandes com o nome da categoria embaixo. */
async function spriteLayout({ title, bands, theme }: MosaicPayload, pictures: Map<string, Image>): Promise<Canvas> {
  const [size, gapX, gapY, header, pageWidth] = [280, 60, 120, 150, 1100];
  const cards = bands.flatMap((band) => band.items.map((item) => ({ band, item })));
  const height = header + Math.ceil(cards.length / 3) * (size + gapY) + 50;
  const { canvas, context, width } = surface(pageWidth, height, 1, '#0A0F1D');
  context.fillStyle = '#FF4444';
  context.fillRect(0, 0, 10, height);
  const progress = `${cards.filter(({ item }) => item.isOwned).length}/${cards.length}`;
  context.font = font(90);
  const progressWidth = context.measureText(progress).width;
  write(context, progress, width - progressWidth - 60, 40, 90);
  const name = (title ?? '').toUpperCase();
  const available = width - progressWidth - 160;
  write(context, name, 60, 40, Math.min(90, Math.floor((90 * available) / Math.max(1, context.measureText(name).width))));

  for (const [index, { band, item }] of cards.entries()) {
    const x = 60 + (index % 3) * (size + gapX);
    const y = header + Math.floor(index / 3) * (size + gapY);
    await drawCard(context, item, pictures, theme, {
      x, y, size, border: 4, borderColor: band.borderColor ?? DEFAULT_COLOR, missingBorder: '#1A2533', color: band.cardColor, crown: 80, crownInset: 15 });
    wrap(context, band.name.toUpperCase(), size + gapX - 30, 34).slice(0, 2).forEach((line, position) => {
      context.font = font(34);
      write(context, line, x + (size - context.measureText(line).width) / 2, y + size + 15 + position * 40, 34);
    });
  }
  return canvas;
}

interface CardStyle {
  x: number; y: number; size: number; border: number; borderColor: string; missingBorder: string; color: string | null; crown: number; crownInset: number;
}

async function drawCard(context: CanvasRenderingContext2D, item: Item, pictures: Map<string, Image>, theme: Theme, style: CardStyle): Promise<void> {
  const { x, y, size } = style;
  const card = createCanvas(size, size);
  const inner = card.getContext('2d');
  const gradient = inner.createLinearGradient(0, 0, 0, size);
  const [red, green, blue] = rgb(style.color);
  const tint = (base: number, channel: number) => Math.min(255, Math.round(base + channel * 0.25));
  gradient.addColorStop(0, `rgba(${tint(5, red)}, ${tint(8, green)}, ${tint(15, blue)}, 0.7)`);
  gradient.addColorStop(1, 'rgba(5, 8, 15, 0.7)');
  inner.fillStyle = gradient;
  inner.fillRect(0, 0, size, size);
  const picture = item.imageUrl ? pictures.get(item.imageUrl) : undefined;
  if (picture) {
    const scale = Math.min(size / picture.width, size / picture.height) * theme.spriteScale;
    inner.drawImage(picture, (size - picture.width * scale) / 2, (size - picture.height * scale) / 2, picture.width * scale, picture.height * scale);
  } else {
    inner.font = font(64);
    write(inner, '?', (size - inner.measureText('?').width) / 2, (size - 64) / 2, 64);
  }
  if (!item.isOwned) fade(inner, size, theme.missingDarken);
  context.save();
  if (!item.isOwned) context.globalAlpha = theme.missingOpacity;
  context.drawImage(card, x, y);
  context.restore();
  outline(context, x, y, size, size, item.isOwned ? style.borderColor : style.missingBorder, style.border);
  if (item.isOwned && item.isDominated) {
    const image = await loadCrown();
    const scale = style.crown / Math.max(image.width, image.height);
    const [crownWidth, crownHeight] = [image.width * scale, image.height * scale];
    context.drawImage(image, x + size - crownWidth / 2 - style.crownInset, y - crownHeight / 2 + style.crownInset, crownWidth, crownHeight);
  }
}

/** Tons de cinza e mais escuro. */
function fade(context: CanvasRenderingContext2D, size: number, darken: number): void {
  const image = context.getImageData(0, 0, size, size);
  const { data } = image;
  const shade = (darken / 100) * 255;
  for (let index = 0; index < data.length; index += 4) {
    const grey = Math.max(0, 0.2126 * data[index] + 0.7152 * data[index + 1] + 0.0722 * data[index + 2] - shade);
    data[index] = data[index + 1] = data[index + 2] = grey;
  }
  context.putImageData(image, 0, 0);
}

/** Desenha nas medidas do leiaute; a escala final e os limites do Telegram entram só aqui. */
function surface(contentWidth: number, height: number, requestedScale: number, color: string) {
  const width = Math.max(contentWidth, Math.ceil(height / MAX_RATIO));
  const scale = Math.min(requestedScale, MAX_SIDE / Math.max(width, height));
  const canvas = createCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
  const context = canvas.getContext('2d');
  context.scale(canvas.width / width, canvas.height / height);
  context.fillStyle = color;
  context.fillRect(0, 0, width, height);
  return { canvas, context, width };
}

const font = (size: number) => `${size}px "${DEFAULT_FONT}"`;

function write(context: CanvasRenderingContext2D, content: string, x: number, y: number, size: number): void {
  context.font = font(size);
  context.textBaseline = 'top';
  context.fillStyle = '#FFFFFF';
  context.fillText(content, x, y);
}

function wrap(context: CanvasRenderingContext2D, content: string, width: number, size: number): string[] {
  context.font = font(size);
  const lines: string[] = [];
  for (const word of content.split(/\s+/).filter(Boolean)) {
    const current = lines.length ? `${lines[lines.length - 1]} ${word}` : word;
    if (lines.length && context.measureText(current).width <= width) lines[lines.length - 1] = current;
    else lines.push(word);
  }
  return lines;
}

function outline(context: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, color: string, thickness: number): void {
  context.strokeStyle = color;
  context.lineWidth = thickness;
  context.strokeRect(x + thickness / 2, y + thickness / 2, width - thickness, height - thickness);
}

function rgb(color: string | null): [number, number, number] {
  const value = parseInt((color ?? DEFAULT_COLOR).slice(1), 16);
  return [value >> 16, (value >> 8) & 255, value & 255];
}

function rgba(color: string | null, alpha: number): string {
  return `rgba(${rgb(color).join(', ')}, ${alpha})`;
}
