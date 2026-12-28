import { randomInt } from 'crypto';

/** Formato salvo em `tb_command.response_config`. */
export interface ResponseConfig {
  text?: string | null;
  /** Textos das outras situações do comando; `text` é sempre o da principal. */
  variants?: Record<string, string>;
  /** Linha repetida de listas, como as temporadas do /jardim. */
  rowText?: string | null;
  mediaUrl?: string | null;
  textEnabled?: boolean;
  imageEnabled?: boolean;
  imageMode?: 'default' | 'fabric' | 'fixed';
  fabricTemplateCode?: string | null;
  buttonsEnabled?: boolean;
  buttonsMode?: 'append' | 'replace';
  buttons?: ResponseButton[];
}
export interface ResponseButton { text: string; type: 'callback' | 'url'; value: string; color?: 'default' | 'primary' | 'success' | 'danger'; row?: number }
export interface InlineButton { text: string; url?: string; callback_data?: string; style?: string }

export type Values = Record<string, string | number>;
export interface ResponseVariable { tag: string; name: string; example: string }
export interface ResponseScenario { code: string; name: string; values: Values }
export interface ResponseVariant {
  code: string;
  name: string;
  /** Texto nativo, escrito com as mesmas variáveis que o painel oferece. */
  defaultText: string;
  variables: ResponseVariable[];
  scenarios: ResponseScenario[];
  /** Acompanha uma imagem: vale o limite de uma legenda. Sem a marca, decide o modelo do comando. */
  hasImage?: boolean;
  /** Arte fixa que o bot envia por conta própria, como a do tutorial. */
  imageUrl?: string;
}

/** Monta uma situação a partir de `variável: [o que é, amostra]`. A amostra pode ter formatação, como o valor real. */
export function nativeResponse(code: string, name: string, defaultText: string, variables: Record<string, [name: string, sample: string]> = {}, image: boolean | string = false): ResponseVariant {
  const entries = Object.entries(variables);
  return {
    code, name, defaultText, hasImage: Boolean(image), ...(typeof image === 'string' ? { imageUrl: image } : {}),
    variables: entries.map(([tag, [label, sample]]) => ({ tag, name: label, example: sample.replace(/<[^>]*>/g, '').split('\n')[0] })),
    scenarios: [{ code: 'sample', name: 'Exemplo', values: Object.fromEntries(entries.map(([tag, [, sample]]) => [tag, sample])) }],
  };
}

export const MAX_TEXT = 4096;
export const MAX_CAPTION = 1024;
export const MAX_CALLBACK_BYTES = 64;

/** Valores já escapados entram no lugar das variáveis. O que não existe fica à vista, para o erro ser percebido. */
export function fill(template: string, values: Values): string {
  return template
    .replace(/{{%}}/g, () => String(1 + randomInt(100)))
    .replace(/{{(\w+)}}/g, (tag, name: string) => (Object.hasOwn(values, name) ? String(values[name]) : tag))
    // Uma variável vazia não deixa um buraco no meio da mensagem.
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** `{{button:Texto|https://...}}` dentro do texto vira um botão. */
export function extractButtons(template: string): { text: string; buttons: InlineButton[][] } {
  const buttons: InlineButton[][] = [];
  const text = template.replace(/{{button:([^|}]+)\|([^}]+)}}/g, (_, label: string, url: string) => {
    buttons.push([{ text: label.trim(), url: url.trim() }]);
    return '';
  });
  return { text, buttons };
}

/** O Telegram conta só o texto visível, em unidades UTF-16. */
export const visibleLength = (value: string): number => value.replace(/<[^>]*>/g, '').replace(/&(?:lt|gt|amp|quot|#\d+);/g, '.').length;

/** Acrescenta a mensagem do código de apoiador no fim, se o texto ainda não a tem e ela cabe. */
export function withSupport(text: string, support: string, hasMedia: boolean): string {
  if (!text || !support || text.includes(support)) return text;
  const full = `${text}\n\n${support}`;
  // A folga é para o que ainda entra depois do texto, como o link de uma fonte.
  return visibleLength(full) <= (hasMedia ? MAX_CAPTION : MAX_TEXT) - 100 ? full : text;
}

const ALLOWED_TAGS = new Set(['b', 'strong', 'i', 'em', 'u', 'ins', 's', 'strike', 'del', 'span', 'tg-spoiler', 'a', 'tg-emoji', 'code', 'pre', 'blockquote']);

/** Confere a formatação como o Telegram faz: uma tag errada faz a mensagem inteira ser recusada. */
export function htmlIssues(value: string): string[] {
  const open: string[] = [];
  const rest = value.replace(/<(\/?)([a-z][a-z-]*)((?:\s[^<>]*)?)>/gi, (_, closing: string, name: string, attributes: string) => {
    const tag = name.toLowerCase();
    if (!ALLOWED_TAGS.has(tag)) open.push(`!${tag}`);
    else if (!closing) open.push(tag === 'a' && !/\shref\s*=/i.test(attributes) ? '!a' : tag);
    else if (open[open.length - 1] === tag) open.pop();
    else open.push(`!/${tag}`);
    return '';
  });
  if (open.length) {
    const first = open[0];
    return [first.startsWith('!') ? `A formatação <${first.slice(1)}> não é aceita pelo Telegram ou está fora de lugar.` : `A formatação <${first}> foi aberta e não foi fechada.`];
  }
  return rest.includes('<') ? ['Há um sinal "<" solto no texto. Escreva &lt; para mostrá-lo.'] : [];
}

/** Problemas que fariam o Telegram recusar a mensagem. Na execução, o bot volta ao texto nativo. */
export function blockingIssues(text: string, hasMedia: boolean): string[] {
  const limit = hasMedia ? MAX_CAPTION : MAX_TEXT;
  const length = visibleLength(text);
  return [
    ...htmlIssues(text),
    ...(length > limit ? [`O texto final tem ${length} caracteres e o limite ${hasMedia ? 'de uma legenda' : 'de uma mensagem'} é ${limit}.`] : []),
  ];
}

export const unknownVariables = (template: string, known: Iterable<string>): string[] => {
  const names = new Set(known);
  return [...new Set([...template.matchAll(/{{(\w+)}}/g)].map(([, name]) => name))].filter((name) => !names.has(name));
};

export function configuredButtons(items?: ResponseButton[]): InlineButton[][] {
  if (!Array.isArray(items)) return [];
  const rows = new Map<number, InlineButton[]>();
  items.forEach((item, index) => {
    const text = item?.text?.trim();
    const value = item?.value?.trim();
    // Cortar o valor faria o botão executar outra coisa: um botão grande demais não é mostrado.
    if (!text || !value || (item.type !== 'url' && Buffer.byteLength(value) > MAX_CALLBACK_BYTES)) return;
    const row = Number.isInteger(item.row) && item.row! >= 0 ? item.row! : index;
    rows.set(row, [...(rows.get(row) ?? []), {
      text, ...(item.type === 'url' ? { url: value } : { callback_data: value }), ...(item.color && item.color !== 'default' ? { style: item.color } : {}),
    }]);
  });
  return [...rows.entries()].sort(([a], [b]) => a - b).map(([, row]) => row);
}

export interface ComposedResponse {
  text: string;
  mediaUrl: string | null;
  buttons: InlineButton[][];
  /** Quem escreveu o texto enviado. */
  origin: 'group' | 'command' | 'default';
  issues: string[];
}

/** Do mais específico ao geral: texto do grupo, resposta do comando e padrão nativo. */
export function compose(
  { config, variant, defaultText, groupText, values, suffix = '' }:
  { config: ResponseConfig; variant: string | null; defaultText: string; groupText?: string | null; values: Values; suffix?: string },
): ComposedResponse {
  const configured = variant ? config.variants?.[variant] : config.text;
  const origin = groupText?.trim() ? 'group' : configured?.trim() ? 'command' : 'default';
  const mediaUrl = config.imageEnabled !== false && config.mediaUrl && (config.imageMode ?? 'fixed') === 'fixed' ? config.mediaUrl : null;
  const standard = fill(defaultText, values);
  const { text: template, buttons: inline } = extractButtons(origin === 'group' ? groupText! : origin === 'command' ? configured! : defaultText);
  const body = config.textEnabled === false && origin !== 'group' ? '' : fill(template, { ...values, default: standard });
  const text = body && suffix ? `${body}${suffix}` : body;
  const extra = configuredButtons(config.buttons);
  return {
    text, mediaUrl, origin,
    buttons: config.buttonsEnabled === false ? [] : config.buttonsMode === 'replace' && extra.length ? extra : [...inline, ...extra],
    issues: blockingIssues(text, Boolean(mediaUrl)),
  };
}
