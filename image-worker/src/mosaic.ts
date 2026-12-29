import path from 'node:path';
import { createCanvas, loadImage, type Canvas, type CanvasRenderingContext2D, type Image } from 'canvas';
import { renderFabricSurface, stampWatermark, type CardPayload, type FabricNode } from './card.js';
import { ROOT } from './env.js';
import { PermanentError } from './errors.js';
import { DEFAULT_FONT } from './fonts.js';
import { fortnitePainter } from './fortnite-cards.js';
import { loadPicture, loadThumbnail } from './images.js';
import { encode } from './output.js';
import type { Template } from './queue.js';
import { drawShopGrid, rocketPainter, shopGridLayout, type ShopPainter, type ShopSectionBand } from './shop-grid.js';

interface Item { imageUrl: string | null; isOwned: boolean; isDominated: boolean }
interface Band {
  name: string; cardColor: string | null; panelColor: string | null; borderColor: string | null; progressColor: string | null; items: Item[];
}
/** Mesmos campos de MosaicTheme, na API. */
interface Theme {
  backgroundDarken: number; gradientIntensity: number; missingDarken: number; missingOpacity: number; finalScale: number; spriteScale: number;
  margin: number; itemGap: number; categoryGap: number; rowGap: number; paddingLeft: number; paddingRight: number; maxColumns: number;
}
/** Ajustes guardados na área da grade do modelo. Valem sobre os da temporada e do bot. */
type GridTheme = Partial<Theme> & {
  autoColumns?: boolean;
  /** A imagem acompanha o conteúdo: o que sobra (ou falta) em volta das cartas sai (ou entra), menos a borda. */
  fitBackground?: boolean; border?: number;
};
interface Box { x: number; y: number; width: number; height: number }
/** Preenchido durante o desenho, para a prévia avisar quando as cartas ficam pequenas. */
export interface MosaicReport { cellSize: number | null }
export interface MosaicPayload {
  layout: 'categories' | 'sprite' | 'shop';
  title: string | null;
  theme: Theme;
  backgroundUrl: string | null;
  bands: Band[];
  shopSections?: ShopSectionBand[];
  /** Desenho dos cards da loja; sem ele, o do Rocket League. */
  style?: 'fortnite';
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
/** Aparece apagado no lugar da arte dos itens da loja que não têm imagem. */
const SHOP_EMPTY_ART = '/uploads/lojarl/logo.webp';
/** Borda em volta do conteúdo quando o fundo o acompanha e o modelo não diz outra. */
const DEFAULT_BORDER = 40;
/** Quanto uma imagem que acompanha o conteúdo pode crescer, em relação à largura do modelo. */
const MAX_GROWTH = 3;
/** Ali, poucas cartas não crescem mais que isto: a imagem é que fica menor. */
const MAX_CARD_SCALE = 1.2;
const VBUCK_ART = '/uploads/lojafortnite/vbuck.png';
/** As artes da loja do Fortnite têm 2048 px, e o maior card usa menos que isto. */
const THUMBNAIL = 480;

/** A loja do Fortnite carrega as artes reduzidas: inteiras, as de uma página passariam de 500 MB na memória. */
async function shopArt({ style }: MosaicPayload, sections: ShopSectionBand[]): Promise<{ pictures: Map<string, Image>; painter: ShopPainter }> {
  const urls = sections.flatMap((section) => section.items.map((item) => item.imageUrl));
  const own = style === 'fortnite' ? VBUCK_ART : SHOP_EMPTY_ART;
  const [pictures, extra] = await Promise.all([
    style === 'fortnite' ? loadPictureUrls(urls, 3, (url) => loadThumbnail(url, THUMBNAIL)) : loadPictureUrls(urls), loadPictureUrls([own])]);
  const art = extra.get(own) ?? null;
  return { pictures, painter: style === 'fortnite' ? fortnitePainter(art) : rocketPainter(art) };
}

let crown: Promise<Image> | undefined;
const loadCrown = () => crown ??= loadImage(path.join(ROOT, 'assets/crown.png'));

export async function renderMosaic(payload: MosaicPayload, template?: Template | null, report?: MosaicReport): Promise<Buffer> {
  if (payload.layout === 'shop') {
    const sections = (payload.shopSections ?? []).filter((section) => section.items.length > 0);
    if (!sections.length) throw new PermanentError('A loja não possui itens para desenhar.');
    const { pictures, painter } = await shopArt(payload, sections);
    if (template) return encode(await stampWatermark(await fabricMosaicLayout({ ...payload, shopSections: sections }, template, pictures, report, painter), template));
    const canvas = createCanvas(1400, 1420);
    const context = canvas.getContext('2d');
    context.fillStyle = '#020A1C';
    context.fillRect(0, 0, canvas.width, canvas.height);
    drawShopGrid(context, { x: 20, y: 20, width: 1360, height: 1380 }, sections, pictures, payload.theme, painter);
    return encode(canvas);
  }
  const items = payload.bands.flatMap((band) => band.items);
  if (!items.length) throw new PermanentError('O mosaico não tem elementais.');
  const pictures = await loadPictures(items);
  if (template) return encode(await stampWatermark(await fabricMosaicLayout(payload, template, pictures, report), template));
  return encode(payload.layout === 'sprite' ? await spriteLayout(payload, pictures) : await categoryLayout(payload, pictures));
}

const isGridPlaceholder = (node: FabricNode) => node.bindField === 'mosaic.grid' || node.customType === 'mosaic_grid';

function nodeBox(node: FabricNode): Box {
  const width = Math.max(1, (node.width ?? 0) * (node.scaleX ?? 1));
  const height = Math.max(1, (node.height ?? 0) * (node.scaleY ?? 1));
  const left = node.left ?? 0;
  const top = node.top ?? 0;
  const x = node.originX === 'center' ? left - width / 2 : node.originX === 'right' ? left - width : left;
  const y = node.originY === 'center' ? top - height / 2 : node.originY === 'bottom' ? top - height : top;
  return { x, y, width, height };
}

/** Renderiza o mosaico usando fielmente o modelo criado no Fabric, encaixando a grade na área `mosaic.grid`. */
async function fabricMosaicLayout(payload: MosaicPayload, template: Template, pictures: Map<string, Image>, report?: MosaicReport, painter: ShopPainter = rocketPainter(null)): Promise<Canvas> {
  const allNodes = (template.canvas.objects ?? []) as FabricNode[];
  const gridIndex = allNodes.findIndex(isGridPlaceholder);
  const gridNode = gridIndex >= 0 ? allNodes[gridIndex] : null;
  const belowNodes = (gridIndex >= 0 ? allNodes.slice(0, gridIndex) : allNodes).filter((node) => !isGridPlaceholder(node));
  const aboveNodes = (gridIndex >= 0 ? allNodes.slice(gridIndex + 1) : []).filter((node) => !isGridPlaceholder(node));

  const cardPayload = {
    fields: payload.fields ?? {},
    images: payload.images ?? {},
  };

  const { autoColumns, fitBackground, border, ...overrides } = (gridNode?.mosaicTheme ?? {}) as GridTheme;
  const theme = { ...payload.theme, ...overrides };
  if (gridNode && fitBackground) return fittedMosaic({ payload: { ...payload, theme }, template, pictures, report, painter, autoColumns, border, area: nodeBox(gridNode), belowNodes, aboveNodes, cardPayload });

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

  if (payload.layout === 'shop') {
    const cellSize = drawShopGrid(context, box, payload.shopSections ?? [], pictures, theme, painter);
    if (report) report.cellSize = Math.round(cellSize);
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

interface FittedMosaic {
  payload: MosaicPayload; template: Template; pictures: Map<string, Image>; report?: MosaicReport; painter: ShopPainter;
  autoColumns?: boolean; border?: number; area: Box; belowNodes: FabricNode[]; aboveNodes: FabricNode[]; cardPayload: CardPayload;
}

/**
 * O mesmo modelo, com a imagem do tamanho do conteúdo. As cartas usam a largura toda menos a borda, e a altura vem delas.
 * O que está acima da grade fica onde está, o que está abaixo a acompanha, e o que a envolve (fundo, moldura) estica junto.
 */
async function fittedMosaic({ payload, template, pictures, report, painter, autoColumns, border: requested, area, belowNodes, aboveNodes, cardPayload }: FittedMosaic): Promise<Canvas> {
  const { width, height } = template;
  const border = Math.min(requested ?? DEFAULT_BORDER, Math.min(width, height) / 4);
  const surrounds = (node: FabricNode) => {
    const box = nodeBox(node);
    return node.customType === 'background_layer' || (box.x <= area.x && box.y <= area.y && box.x + box.width >= area.x + area.width && box.y + box.height >= area.y + area.height);
  };
  const loose = [...belowNodes, ...aboveNodes].filter((node) => node.visible !== false && !surrounds(node));
  const isHeader = (node: FabricNode) => nodeBox(node).y < area.y;
  const isFooter = (node: FabricNode) => !isHeader(node) && nodeBox(node).y >= area.y + area.height * 0.9;
  const footers = loose.filter(isFooter);
  const footerHeight = footers.length ? Math.max(...footers.map((node) => { const box = nodeBox(node); return box.y + box.height; })) - (area.y + area.height) : 0;
  const top = loose.some(isHeader) ? area.y : border;
  const room = { x: border, y: top, width: width - border * 2, height: Math.max(height / 4, height - top - border - Math.max(0, footerHeight)) };

  const { theme, layout } = payload;
  let content: { width: number; height: number };
  let grid: Canvas | null = null;
  let cell = 0;
  if (layout === 'shop') {
    content = { width: room.width, height: Math.min(room.height, shopGridLayout(room, payload.shopSections ?? [], theme, painter).used) };
  } else {
    if (autoColumns) theme.maxColumns = bestColumns(payload.bands, theme, room, MAX_CARD_SCALE);
    grid = layout === 'sprite' ? await spriteContentCanvas(payload, pictures) : await categoryContentCanvas(payload, pictures);
    // Só colunas fixas fazem a imagem passar da altura do modelo; nas automáticas, elas já foram escolhidas para caber.
    const tallest = autoColumns || layout === 'sprite' ? room.height : Math.max(room.height, width * MAX_GROWTH);
    const scale = Math.min(MAX_CARD_SCALE, room.width / grid.width, tallest / grid.height);
    content = { width: grid.width * scale, height: grid.height * scale };
    cell = (layout === 'sprite' ? SPRITE_CARD : CARD) * scale;
  }

  const shift = top + content.height - (area.y + area.height);
  const newWidth = Math.round(loose.length ? width : content.width + border * 2);
  // Um rodapé que encosta no fim do modelo continua encostado: a borda ali seria uma faixa vazia.
  const touchesEnd = area.y + area.height + footerHeight >= height - 1;
  const newHeight = Math.round(top + content.height + Math.max(0, footerHeight) + (touchesEnd ? 0 : border));
  const adapt = (node: FabricNode): FabricNode => surrounds(node) ? grow(node, newWidth - width, newHeight - height)
    : footers.includes(node) ? { ...node, top: (node.top ?? 0) + shift } : node;
  const resized = { ...template, width: newWidth, height: newHeight };

  const base = await renderFabricSurface(resized, belowNodes.map(adapt), cardPayload, true);
  const context = base.getContext('2d');
  const left = (newWidth - content.width) / 2;
  if (grid) context.drawImage(grid, left, top, content.width, content.height);
  else cell = drawShopGrid(context, { ...room, x: left }, payload.shopSections ?? [], pictures, theme, painter);
  if (aboveNodes.length) context.drawImage(await renderFabricSurface(resized, aboveNodes.map(adapt), cardPayload, false), 0, 0);

  const scale = Math.min(1, Math.max(MAX_SIDE, width, height) / Math.max(newWidth, newHeight));
  if (report) report.cellSize = Math.round(cell * scale);
  if (scale === 1) return base;
  const reduced = createCanvas(Math.round(newWidth * scale), Math.round(newHeight * scale));
  reduced.getContext('2d').drawImage(base, 0, 0, reduced.width, reduced.height);
  return reduced;
}

/** Aumenta (ou diminui) uma camada mantendo a distância dela até cada borda da imagem. */
function grow(node: FabricNode, extraWidth: number, extraHeight: number): FabricNode {
  const box = nodeBox(node);
  const width = Math.max(1, box.width + extraWidth);
  const height = Math.max(1, box.height + extraHeight);
  const place = { originX: 'center', originY: 'center', left: box.x + width / 2, top: box.y + height / 2 };
  const [scaleX, scaleY] = [node.scaleX ?? 1, node.scaleY ?? 1];
  // Uma imagem enviada cobre a área nova sem deformar; a de um campo é encaixada na caixa por quem desenha.
  if (String(node.type).toLowerCase() === 'image' && !node.bindField) {
    const scale = Math.max(width / box.width, height / box.height);
    return { ...node, ...place, scaleX: scaleX * scale, scaleY: scaleY * scale };
  }
  // Retângulo de cor sólida muda de medida, para a moldura e os cantos não deformarem. Um degradê estica com ele.
  if (String(node.type).toLowerCase() === 'rect' && typeof node.fill !== 'object') return { ...node, ...place, width: width / scaleX, height: height / scaleY };
  return { ...node, ...place, scaleX: (scaleX * width) / box.width, scaleY: (scaleY * height) / box.height };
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

/** Quantidade de colunas que deixa as cartas maiores dentro da área. Com um tamanho máximo, entre as que chegam nele, a mais larga. */
function bestColumns(bands: Band[], theme: Theme, box: { width: number; height: number }, limit = Infinity): number {
  const scaleOf = (maxColumns: number) => {
    const { rowWidth, height } = categoryGrid(bands, { ...theme, maxColumns });
    return Math.min(limit, box.width / rowWidth, box.height / height);
  };
  const most = Math.max(...bands.map((band) => band.items.length));
  return Array.from({ length: 24 }, (_, index) => index + 1)
    .reduce((best, columns) => scaleOf(columns) > scaleOf(best) || (scaleOf(columns) === limit && columns <= most) ? columns : best);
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

async function loadPictureUrls(rawUrls: (string | null)[], together = 8, load = loadPicture): Promise<Map<string, Image>> {
  const urls = [...new Set(rawUrls.filter((url): url is string => Boolean(url)))];
  const pictures = new Map<string, Image>();
  for (let index = 0; index < urls.length; index += together) {
    await Promise.all(urls.slice(index, index + together).map(async (url) => {
      try {
        pictures.set(url, await load(url));
      } catch (error) {
        if (!(error instanceof PermanentError)) throw error;
        console.warn('[Mosaico] Arte indisponível.', { url, message: error.message });
      }
    }));
  }
  return pictures;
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
