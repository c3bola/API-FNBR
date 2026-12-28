import { html } from '../fortme/fortme.session';
import { blockingIssues, fill, unknownVariables, Values } from '../resources/command-response';
import { attributionUrlOf, formatBrasiliaDate, formatItemPrice, formatShopDateLabel, ItemShopData, ItemShopMeta } from './itemshop.client';
import { paintLabel, sectionLabel } from './lojarl.texts';

export const DEFAULT_CAPTION = [
  '🏎️ <b>Loja Rocket League — {{date}}</b>',
  '📦 <b>{{total}}</b> em {{section_count}} · {{pages}}',
  '⏰ Disponível até {{until}}',
  '',
  '{{sections}}',
].join('\n');

const VARIABLES: Record<string, [description: string, sample: string]> = {
  date: ['Data da loja', '28/12/2026'],
  total: ['Quantidade de itens', '61 itens'],
  section_count: ['Quantidade de seções', '11 seções'],
  pages: ['Quantidade de imagens da loja', '6 páginas'],
  until: ['Quando a loja muda', '29/12/2026, 17:00'],
  sections: ['Lista das primeiras seções', '• <b>Destaques</b> (11)\n• <b>RLCS</b> (17)'],
  highlights: ['Primeiros itens da loja, com o preço', '• <b>Marred Shard</b> (Branco-titânio) — 2.500 Credits\n• <b>Fennec</b> — 700 Credits'],
};
const MAX_SECTIONS = 6;
const MAX_HIGHLIGHTS = 5;

const amount = (value: number, one: string, many: string) => `${value} ${value === 1 ? one : many}`;

function valuesOf(shop: ItemShopData, pages: number): Values {
  const more = shop.sections.length - MAX_SECTIONS;
  const items = shop.sections.filter(({ upcoming }) => !upcoming).flatMap((section) => section.items).slice(0, MAX_HIGHLIGHTS);
  return {
    date: formatShopDateLabel(shop.shopDate),
    total: amount(shop.itemCount, 'item', 'itens'),
    section_count: amount(shop.sections.length, 'seção', 'seções'),
    pages: amount(pages, 'página', 'páginas'),
    until: shop.expiresAt ? formatBrasiliaDate(shop.expiresAt) : 'a próxima troca',
    sections: shop.sections.slice(0, MAX_SECTIONS).map(({ title, items: list }) => `• <b>${html(sectionLabel(title))}</b> (${list.length})`).join('\n')
      + (more > 0 ? `\n<i>+${amount(more, 'seção', 'seções')} — use /loja ou /secoes para ver tudo!</i>` : ''),
    highlights: items.map((item) => `• <b>${html(item.name)}</b>${item.paint ? ` (${html(paintLabel(item.paint.name))})` : ''} — ${html(item.soldOut ? 'ESGOTADO' : formatItemPrice(item.price))}`).join('\n'),
  };
}

const samples = (): Values => Object.fromEntries(Object.entries(VARIABLES).map(([name, [, sample]]) => [name, sample]));

/** O que o painel oferece no editor, com os valores da loja de agora. */
export function captionVariables(shop: ItemShopData | null, pages: number) {
  const values = shop ? valuesOf(shop, pages) : samples();
  return Object.entries(VARIABLES).map(([name, [description]]) => ({ name, description, sample: String(values[name]) }));
}

/** O link da fonte é exigido pela itemshop.gg: vai sempre, fora do texto que o painel edita. */
const render = (template: string, values: Values, meta?: ItemShopMeta) =>
  `${fill(template, values)}\n\n📊 <a href="${html(attributionUrlOf(meta))}">Data from itemshop.gg</a>`.trim();

/** Problemas que impediriam o envio, para o painel avisar antes de salvar. */
export function captionIssues(template: string, shop: ItemShopData | null = null, pages = 1): string[] {
  const unknown = unknownVariables(template, Object.keys(VARIABLES));
  return [
    ...(template.includes('{{button:') ? ['A postagem da loja não aceita botões: um álbum do Telegram não os mostra.'] : []),
    ...(unknown.length ? [`Variável desconhecida: ${unknown.map((name) => `{{${name}}}`).join(', ')}.`] : []),
    ...blockingIssues(render(template, shop ? valuesOf(shop, pages) : samples()), true),
  ];
}

/** Legenda da postagem. Um texto que o Telegram recusaria com a loja do dia dá lugar ao padrão, para a loja não deixar de sair. */
export function buildCaption(template: string | null, shop: ItemShopData, meta: ItemShopMeta | undefined, pages: number): string {
  if (template) {
    const issues = captionIssues(template, shop, pages);
    if (!issues.length) return render(template, valuesOf(shop, pages), meta);
    console.warn('[LojaRL] Legenda do painel não usada:', issues.join(' '));
  }
  return render(DEFAULT_CAPTION, valuesOf(shop, pages), meta);
}
