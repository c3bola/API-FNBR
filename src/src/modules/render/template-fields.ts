/**
 * Um modelo copiado para um bot de outro tipo passa a receber os dados de um modelo de lá. Os campos são ligados pelo
 * fim do nome (`skin.name` vira `card.name`), porque é ele que diz o que o campo mostra.
 */
type Node = Record<string, unknown> & { type?: string; bindField?: string | null; objects?: Node[]; showFor?: string[]; showIf?: string };

const nodesOf = (canvas: object) => ((canvas as { objects?: Node[] }).objects ?? []);
const isImage = (node: Node) => String(node.type).toLowerCase() === 'image';

/** Campos que o modelo usa e se ele muda conforme a raridade. */
export function fieldsOf(canvases: object[]): { fields: Set<string>; hasRarity: boolean } {
  const fields = new Set<string>();
  let hasRarity = false;
  const visit = (node: Node) => {
    if (node.bindField) fields.add(node.bindField);
    if (node.showFor?.length) hasRarity = true;
    node.objects?.forEach(visit);
  };
  canvases.flatMap(nodesOf).forEach(visit);
  return { fields, hasRarity };
}

/**
 * Liga as camadas aos campos do modelo de destino. Um texto sem par fica como texto fixo, avisado no nome da camada;
 * uma imagem sem par e as camadas de uma raridade que o destino não tem saem.
 */
export function adaptFields(canvas: object, target: { fields: Set<string>; hasRarity: boolean }): object {
  const pair = (field: string) => target.fields.has(field) ? field
    : [...target.fields].find((known) => known.split('.').pop() === field.split('.').pop());
  const convert = (node: Node): Node[] => {
    if (node.showFor?.length && !target.hasRarity) return [];
    const { bindField, showIf, ...rest } = node;
    const result: Node = { ...rest };
    if (node.objects) result.objects = node.objects.flatMap(convert);
    const condition = showIf ? pair(showIf) : undefined;
    if (condition) result.showIf = condition;
    if (bindField === undefined || bindField === null) return [{ ...result, ...(bindField === null ? { bindField } : {}) }];
    const field = pair(bindField);
    if (field) return [{ ...result, bindField: field }];
    if (isImage(node) || bindField === 'mosaic.grid') return [];
    return [{ ...result, bindField: null, customName: `${String(node.customName ?? 'Texto').slice(0, 44)} (sem campo)` }];
  };
  return { ...canvas, objects: nodesOf(canvas).flatMap(convert) };
}
