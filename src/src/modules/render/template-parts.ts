/** Peças em JSON do Fabric usadas pelos modelos prontos. */
export const FABRIC_VERSION = '7.4.0';
/** Sem a Burbank instalada, o image-worker e o painel usam Lilita One no lugar. */
export const TEMPLATE_FONT = 'Burbank';

type Extra = Record<string, unknown>;

export const rect = (name: string, left: number, top: number, width: number, height: number, fill: unknown, extra: Extra = {}) => ({
  type: 'Rect', version: FABRIC_VERSION, originX: 'center', originY: 'center', left, top, width, height, fill, stroke: null, strokeWidth: 0, rx: 0, ry: 0,
  opacity: 1, visible: true, customName: name, customType: 'static_shape', bindField: null, ...extra,
});

export const textbox = (name: string, bindField: string | null, text: string, left: number, top: number, width: number, fontSize: number, fill: string,
  extra: Extra = {}) => ({
  type: 'Textbox', version: FABRIC_VERSION, originX: 'center', originY: 'center', left, top, width, text, fontFamily: TEMPLATE_FONT, fontSize, lineHeight: 1.16,
  textAlign: 'center', fill, stroke: '#0b0716', strokeWidth: 2, opacity: 1, visible: true, customName: name,
  customType: bindField ? 'dynamic_text' : 'static_text', bindField, ...extra,
});

export const boundImage = (name: string, bindField: string, left: number, top: number, width: number, height: number,
  customType: 'background_layer' | 'dynamic_image', imageFit: 'livre' | 'cover' | 'contain' | 'stretch' = customType === 'background_layer' ? 'cover' : 'livre') => ({
  type: 'Image', version: FABRIC_VERSION, originX: 'center', originY: 'center', left, top, width, height, scaleX: 1, scaleY: 1, src: '', opacity: 1, visible: true,
  customName: name, customType, bindField, imageFit,
});

/** Desenho em linhas. A posição sai do próprio traçado, em pixels do card. */
export const path = (name: string, d: string, extra: Extra = {}) => ({
  type: 'Path', version: FABRIC_VERSION, path: d, fill: '', stroke: '#ffffff', strokeWidth: 2, strokeLineCap: 'round', strokeLineJoin: 'round', opacity: 1, visible: true,
  customName: name, customType: 'static_shape', bindField: null, ...extra,
});

export type Stop = [offset: number, color: string];
const stops = (list: Stop[]) => list.map(([offset, color]) => ({ offset, color }));

/** Degradê vertical do tamanho da forma. */
export const vertical = (height: number, list: Stop[]) => ({
  type: 'linear', coords: { x1: 0, y1: 0, x2: 0, y2: height }, colorStops: stops(list), offsetX: 0, offsetY: 0, gradientUnits: 'pixels' });
/** Degradê do centro para as bordas, com o centro medido a partir do canto da forma. */
export const radial = (x: number, y: number, radius: number, list: Stop[]) => ({
  type: 'radial', coords: { x1: x, y1: y, r1: 0, x2: x, y2: y, r2: radius }, colorStops: stops(list), offsetX: 0, offsetY: 0, gradientUnits: 'pixels' });
