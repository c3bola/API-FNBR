import { FabricImage, StaticCanvas, Textbox } from 'fabric/node';
import { createCanvas, type Canvas, type Image } from 'canvas';
import { availableFont } from './fonts.js';
import { loadPicture } from './images.js';
import { encode, type Output } from './output.js';
import type { Template } from './queue.js';

export interface CardPayload {
  fields: Record<string, string>; images: Record<string, string | null>;
  /** Raridade do card. Camadas com `showFor` só entram nas raridades que listam. */
  variant?: string;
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
  return encode(rendered, output);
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

/** Troca referências e campos por conteúdo. Objetos ligados a um campo vazio saem do desenho. */
async function prepare(nodes: Node[], payload: CardPayload, width: number, height: number): Promise<Node[]> {
  const prepared = await Promise.all(nodes.map(async (node): Promise<Node | null> => {
    if (node.showFor?.length && !node.showFor.includes(payload.variant ?? '')) return null;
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

/** Encaixa a arte na caixa do modelo. Com `imageFit`, a caixa é o card inteiro, como no editor. */
async function place(node: Node, reference: string, canvasWidth: number, canvasHeight: number): Promise<Node> {
  const picture = await loadPicture(reference);
  const fit = node.imageFit ?? (node.customType === 'background_layer' ? 'cover' : 'livre');
  const box = fit === 'livre'
    ? { width: (node.width ?? 0) * (node.scaleX ?? 1), height: (node.height ?? 0) * (node.scaleY ?? 1) }
    : { width: canvasWidth, height: canvasHeight };
  const [ratioX, ratioY] = [box.width / picture.width, box.height / picture.height];
  const scale = fit === 'cover' ? Math.max(ratioX, ratioY) : fit === 'original' ? 1 : Math.min(ratioX, ratioY);
  const placed: Node = {
    ...node, type: 'Image', src: PLACEHOLDER, picture, width: picture.width, height: picture.height, cropX: 0, cropY: 0,
    scaleX: fit === 'stretch' ? ratioX : scale, scaleY: fit === 'stretch' ? ratioY : scale,
    ...(fit === 'livre' ? {} : { originX: 'center', originY: 'center', left: canvasWidth / 2, top: canvasHeight / 2 }),
  };
  if (!isImage(node)) for (const key of ['fill', 'rx', 'ry', 'stroke', 'strokeWidth']) delete placed[key];
  if (fit === 'livre') {
    // A caixa pode ter outra proporção: mantém a arte no centro dela.
    const offset = (origin: unknown, size: number, used: number) => origin === 'center' ? 0 : origin === 'right' || origin === 'bottom' ? (used - size) / 2 : (size - used) / 2;
    placed.left = (node.left ?? 0) + offset(node.originX, box.width, picture.width * scale);
    placed.top = (node.top ?? 0) + offset(node.originY, box.height, picture.height * scale);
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

/** O texto de exemplo do modelo define quantas linhas cabem. */
function fitText(object: unknown, payload: CardPayload): void {
  const group = object as { getObjects?: () => unknown[] };
  if (group.getObjects) group.getObjects().forEach((child) => fitText(child, payload));
  const text = object as Textbox & { bindField?: string | null };
  if (!text.bindField || !isText(text as unknown as Node)) return;
  const value = payload.fields[ALIASES[text.bindField] ?? text.bindField];
  const { width, fontSize } = text;
  const maxLines = Math.max(1, text.textLines.length);
  text.set({ text: value });
  if (!(text instanceof Textbox)) return;
  // Uma palavra maior que a caixa alarga a Textbox, por isso a largura volta ao original a cada medida.
  for (let size = fontSize; size > fontSize * MIN_FONT_RATIO; size -= 1) {
    text.set({ fontSize: size, width });
    text.initDimensions();
    if (text.textLines.length <= maxLines && text.width <= width) return;
  }
}
