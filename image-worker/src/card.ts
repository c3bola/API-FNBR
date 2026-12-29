import { FabricImage, StaticCanvas, Textbox } from 'fabric/node';
import { createCanvas, type Canvas, type Image } from 'canvas';
import { availableFont } from './fonts.js';
import { loadPicture } from './images.js';
import { encode, type Output } from './output.js';
import type { Template } from './queue.js';
import { drawWatermark, type Watermark } from './watermark.js';

export interface CardPayload {
  fields: Record<string, string>; images: Record<string, string | null>;
  /** Raridade do card. Camadas com `showFor` só entram nas raridades que listam. */
  variant?: string;
  /** Cores originais da raridade e as escolhidas no painel. Trocadas só nas camadas que são de alguma raridade. */
  colors?: Record<string, string>;
}

export type FabricNode = Record<string, unknown> & {
  type?: string; bindField?: string | null; customType?: string; imageFit?: string; src?: string; objects?: FabricNode[];
  width?: number; height?: number; scaleX?: number; scaleY?: number; left?: number; top?: number;
  originX?: string; originY?: string; picture?: Image; showFor?: string[];
  /** Campo do qual a camada depende: sem ele no payload, ela sai junto (ex.: os arcos de um item que não veio). */
  showIf?: string | null;
};

type Node = FabricNode;

/** Nomes que o campo já teve no editor. */
const ALIASES: Record<string, string> = { 'elemental.rarity': 'elemental.category' };
const MIN_FONT_RATIO = 0.4;
/** Ocupa o `src` até `showPicture`: o Fabric leva segundos para abrir uma arte grande por endereço `data:`. */
const PLACEHOLDER = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

const isText = (node: Node) => ['textbox', 'itext', 'i-text', 'text'].includes(String(node.type).toLowerCase());
const isImage = (node: Node) => String(node.type).toLowerCase() === 'image';

export async function renderCard(template: Template, payload: CardPayload, output: Output = 'png'): Promise<Buffer> {
  const rendered = await renderFabricSurface(template, (template.canvas.objects ?? []) as Node[], payload, true);
  return encode(await stampWatermark(rendered, template), output);
}

/** Marca d'água do modelo, quando ligada no Fabric. Devolve a mesma imagem, já marcada. */
export async function stampWatermark(image: Canvas, template: Template): Promise<Canvas> {
  const mark = template.canvas.watermark as Watermark | undefined;
  if (!mark?.isEnabled) return image;
  const picture = mark.kind === 'image' && mark.src ? await loadPicture(mark.src) : null;
  drawWatermark(image.getContext('2d') as never, image.width, image.height, mark, picture);
  return image;
}

/** Desenha um conjunto de camadas Fabric em um canvas isolado (reutilizado por cards e mosaicos). */
export async function renderFabricSurface(
  template: Template,
  sourceNodes: FabricNode[],
  payload: CardPayload,
  includeBackground: boolean,
): Promise<Canvas> {
  const { width, height } = template;
  const objects = await prepare(structuredClone(sourceNodes) as Node[], payload, width, height);
  const canvas = new StaticCanvas(undefined, { width, height, renderOnAddRemove: false, enableRetinaScaling: false });
  try {
    const baseJson = includeBackground ? template.canvas : { ...template.canvas, background: undefined, backgroundImage: undefined };
    await canvas.loadFromJSON({ ...baseJson, objects });
    // loadFromJSON devolve ao canvas as medidas do JSON quando elas existem; as da versão são as que valem.
    canvas.setDimensions({ width, height });
    canvas.getObjects().forEach((object) => {
      showPicture(object);
      fitText(object, payload);
    });
    canvas.renderAll();
    const out = createCanvas(width, height);
    out.getContext('2d').drawImage(canvas.getNodeCanvas() as unknown as Canvas, 0, 0);
    return out;
  } finally {
    await canvas.dispose();
  }
}

const HEX = /#[0-9a-f]{6}(?![0-9a-f])/gi;
const recolor = (node: Node, colors: Record<string, string>): Node =>
  JSON.parse(JSON.stringify(node).replace(HEX, (color) => colors[color.toLowerCase()] ?? color)) as Node;

/** Troca referências e campos por conteúdo. Objetos ligados a um campo vazio saem do desenho. */
async function prepare(nodes: Node[], payload: CardPayload, width: number, height: number): Promise<Node[]> {
  const prepared = await Promise.all(nodes.map(async (source): Promise<Node | null> => {
    if (source.showFor?.length && !source.showFor.includes(payload.variant ?? '')) return null;
    const node = source.showFor?.length && payload.colors ? recolor(source, payload.colors) : source;
    if (node.showIf && !payload.fields[node.showIf] && !payload.images[node.showIf]) return null;
    if (node.visible === false) return node;
    const field = node.bindField ? ALIASES[node.bindField] ?? node.bindField : null;
    if (node.objects) node.objects = await prepare(node.objects, payload, width, height);
    if (isText(node)) {
      node.fontFamily = availableFont(node.fontFamily);
      return field && !payload.fields[field] ? null : node;
    }
    if (field) {
      const reference = payload.images[field];
      // Sem arte, um fundo em cor sólida continua valendo.
      if (!reference) return isImage(node) ? null : node;
      return place(node, reference, width, height);
    }
    if (isImage(node)) {
      if (!node.src) return null;
      node.picture = await loadPicture(node.src);
      node.src = PLACEHOLDER;
    }
    return node;
  }));
  return prepared.filter((node) => node !== null);
}

export interface Area { x: number; y: number; width: number; height: number }
/** `centerX` é o meio do corpo da arte, sem as partes quase transparentes, como a sombra no chão. */
export interface ArtArea extends Area { centerX: number }

/**
 * Onde a arte entra na caixa, com a mesma conta do editor (`fitArt` em card-canvas.ts do painel).
 * `art` é a parte visível da imagem; o que passa da caixa (preencher, tamanho original) é recortado da arte, e o desenho fica
 * centrado na caixa pelo corpo da arte. `livre` e `contain` cabem inteiros; neles a sombra pode passar da caixa (`shiftX`).
 */
export function fitArt(fit: string, box: { width: number; height: number }, art: Area & { centerX?: number }) {
  const [ratioX, ratioY] = [box.width / art.width, box.height / art.height];
  const scale = fit === 'cover' ? Math.max(ratioX, ratioY) : fit === 'original' ? 1 : Math.min(ratioX, ratioY);
  const [scaleX, scaleY] = fit === 'stretch' ? [ratioX, ratioY] : [scale, scale];
  const width = Math.min(art.width, box.width / scaleX);
  const height = Math.min(art.height, box.height / scaleY);
  const center = art.centerX ?? art.x + art.width / 2;
  const cropX = Math.min(art.x + art.width - width, Math.max(art.x, center - width / 2));
  return {
    cropX, cropY: art.y + (art.height - height) / 2, width, height, scaleX, scaleY,
    drawnWidth: width * scaleX, drawnHeight: height * scaleY,
    shiftX: fit === 'cover' || fit === 'stretch' ? 0 : (cropX + width / 2 - center) * scaleX,
  };
}

const ALPHA_VISIBLE = 8;
/** A partir daqui o pixel é do corpo da arte. A sombra das skins fica bem abaixo. */
const ALPHA_BODY = 200;
/** Com menos que isto de pixels firmes, a arte é toda translúcida e vale o centro dela inteira. */
const MIN_BODY = 0.2;
const visibleAreas = new WeakMap<Image, ArtArea>();

/**
 * Retângulo com pixels visíveis. As artes dos itens vêm com margens transparentes; encaixar a imagem inteira deixaria o item
 * pequeno dentro da caixa. Uma imagem toda transparente fica com a área inteira.
 */
export function visibleArea(picture: Image): ArtArea {
  const known = visibleAreas.get(picture);
  if (known) return known;
  const { width, height } = picture;
  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  context.drawImage(picture, 0, 0);
  const { data } = context.getImageData(0, 0, width, height);
  let [left, top, right, bottom] = [width, height, -1, -1];
  let [bodyLeft, bodyRight, visible, body] = [width, -1, 0, 0];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const alpha = data[(y * width + x) * 4 + 3];
      if (alpha <= ALPHA_VISIBLE) continue;
      visible++;
      if (alpha >= ALPHA_BODY) {
        body++;
        if (x < bodyLeft) bodyLeft = x;
        if (x > bodyRight) bodyRight = x;
      }
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  const area = right < 0 ? { x: 0, y: 0, width, height } : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
  const centerX = visible && body >= visible * MIN_BODY ? (bodyLeft + bodyRight + 1) / 2 : area.x + area.width / 2;
  const art = { ...area, centerX };
  visibleAreas.set(picture, art);
  return art;
}

/**
 * Encaixa a arte na caixa da camada. O ajuste vale dentro da própria caixa; só o fundo usa o card inteiro.
 * As margens transparentes da arte não contam.
 */
async function place(node: Node, reference: string, canvasWidth: number, canvasHeight: number): Promise<Node> {
  const picture = await loadPicture(reference);
  const isBackground = node.customType === 'background_layer';
  const fit = node.imageFit ?? (isBackground ? 'cover' : 'livre');
  const box = isBackground
    ? { width: canvasWidth, height: canvasHeight }
    : { width: (node.width ?? 0) * (node.scaleX ?? 1), height: (node.height ?? 0) * (node.scaleY ?? 1) };
  const art = isBackground ? { x: 0, y: 0, width: picture.width, height: picture.height } : visibleArea(picture);
  const fitted = fitArt(fit, box, art);
  const placed: Node = {
    ...node, type: 'Image', src: PLACEHOLDER, picture, width: fitted.width, height: fitted.height, cropX: fitted.cropX, cropY: fitted.cropY,
    scaleX: fitted.scaleX, scaleY: fitted.scaleY,
    ...(isBackground ? { originX: 'center', originY: 'center', left: canvasWidth / 2, top: canvasHeight / 2 } : {}),
  };
  if (!isImage(node)) for (const key of ['fill', 'rx', 'ry', 'stroke', 'strokeWidth']) delete placed[key];
  if (!isBackground) {
    // O desenho pode sobrar de um lado da caixa: fica no centro dela.
    const offset = (origin: unknown, size: number, used: number) => origin === 'center' ? 0 : origin === 'right' || origin === 'bottom' ? (used - size) / 2 : (size - used) / 2;
    placed.left = (node.left ?? 0) + offset(node.originX, box.width, fitted.drawnWidth) + fitted.shiftX;
    placed.top = (node.top ?? 0) + offset(node.originY, box.height, fitted.drawnHeight);
  }
  return placed;
}

function showPicture(object: unknown): void {
  const group = object as { getObjects?: () => unknown[] };
  if (group.getObjects) group.getObjects().forEach(showPicture);
  if (!(object instanceof FabricImage)) return;
  const { picture, width, height } = object as FabricImage & { picture?: Image };
  if (picture) object.setElement(picture as unknown as HTMLImageElement, { width, height });
}

/** Quantas linhas cabem: `maxLines` da camada ou, sem ele, as do texto de exemplo do modelo. */
function fitText(object: unknown, payload: CardPayload): void {
  const group = object as { getObjects?: () => unknown[] };
  if (group.getObjects) group.getObjects().forEach((child) => fitText(child, payload));
  const text = object as Textbox & { bindField?: string | null; maxLines?: number };
  if (!text.bindField || !isText(text as unknown as Node)) return;
  const value = payload.fields[ALIASES[text.bindField] ?? text.bindField];
  const { width, fontSize } = text;
  const maxLines = Math.max(1, text.maxLines ?? text.textLines.length);
  text.set({ text: value });
  if (!(text instanceof Textbox)) return;
  // Uma palavra maior que a caixa alarga a Textbox, por isso a largura volta ao original a cada medida.
  for (let size = fontSize; size > fontSize * MIN_FONT_RATIO; size -= 1) {
    text.set({ fontSize: size, width });
    text.initDimensions();
    if (text.textLines.length <= maxLines && text.width <= width) return;
  }
}
