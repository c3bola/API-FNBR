import { html } from '../fortme/fortme.session';
import { blockingIssues, fill, unknownVariables, Values } from '../resources/command-response';
import { lojafortniteCatalog } from './lojafortnite.catalog';
import { brDate, dayOf, momentLabel, Offer, priceLabel, sectionsOf, turnOf } from './shop.offers';

export const DEFAULT_CAPTION = [
  '🛒 <b>Loja do Fortnite — {{date}}</b>',
  '📦 {{total}} em {{section_count}}',
  '⏰ Vale até {{until}}',
  '',
  '{{returning}}',
  '',
  '{{support}}',
  '',
  '🔍 /item consulta um item · 🔔 /avisos conta quando ele voltar',
].join('\n');
const CHANGES_CAPTION = '🆕 <b>Entrou agora na loja do Fortnite</b>\n📅 {{date}} · {{total}}\n\n{{highlights}}\n\n{{support}}';

const VARIABLES: Record<string, [description: string, sample: string]> = {
  date: ['Data da loja', '29/12/2026'],
  total: ['Quantidade de ofertas na imagem', '344 ofertas'],
  section_count: ['Quantidade de seções', '32 seções'],
  pages: ['Quantidade de imagens da loja', '9 páginas'],
  until: ['Quando a loja muda', '29/12 às 21h'],
  returning: ['Skins que voltaram depois de mais tempo fora (vazio se nenhuma)', '🔥 <b>Voltaram hoje:</b>\n• <b>Cavaleiro Negro</b> — após 412 dias\n• <b>Rubi</b> — após 36 dias'],
  new_items: ['Skins que nunca tinham vindo à loja (vazio se nenhuma)', '✨ <b>Estreias:</b> Hulk, Sam'],
  sections: ['Lista das primeiras seções', '• <b>Marvel</b> (21)\n• <b>Street Fighter</b> (21)'],
  highlights: ['Primeiras ofertas, com o preço', '• <b>Pacotão Hulk</b> — 1.800 V-Bucks'],
  support: ['Mensagem do código de apoiador deste bot', '💜 Use o código de apoiador <code>C3BOLA</code> na loja e ajude a comunidade!'],
  source: ['De onde vêm os dados', '<a href="https://fortnite-api.com">Fortnite-API.com</a>'],
};
const [MAX_SECTIONS, MAX_LIST] = [8, 6];
/** Voltar em poucos dias não é novidade. */
const LONG_AWAY = 30;

const amount = (value: number, one: string, many: string) => `${value} ${value === 1 ? one : many}`;
export interface CaptionShop { shopDate: string; offers: Offer[] }

/** Tudo o que preenche a legenda de uma postagem. */
export async function captionValues({ shopDate, offers }: CaptionShop, pages: number, support: string): Promise<Values> {
  const sections = sectionsOf(offers);
  const today = dayOf(shopDate);
  const outfits = new Map(offers.filter(({ type, inAt }) => type === 'outfit' && dayOf(inAt) === today).map((offer) => [offer.gameIds[0], offer]));
  const seen = await lojafortniteCatalog.lastSeen([...outfits.keys()], shopDate);
  const back = [...outfits].filter(([id]) => seen.has(id)).map(([id, { name }]) => ({ name, days: today - seen.get(id)! })).filter(({ days }) => days >= LONG_AWAY).sort((a, b) => b.days - a.days);
  const first = [...outfits].filter(([id]) => !seen.has(id)).map(([, { name }]) => html(name));
  const rest = sections.length - MAX_SECTIONS;
  return {
    date: brDate(shopDate), total: amount(offers.length, 'oferta', 'ofertas'), section_count: amount(sections.length, 'seção', 'seções'), pages: amount(pages, 'página', 'páginas'),
    until: momentLabel(turnOf(shopDate)),
    returning: back.length ? `🔥 <b>Voltaram hoje:</b>\n${back.slice(0, MAX_LIST).map(({ name, days }) => `• <b>${html(name)}</b> — após ${days} dias`).join('\n')}` : '',
    new_items: first.length ? `✨ <b>Estreias:</b> ${first.slice(0, MAX_LIST).join(', ')}${first.length > MAX_LIST ? ` e mais ${first.length - MAX_LIST}` : ''}` : '',
    sections: sections.slice(0, MAX_SECTIONS).map(({ title, offers: list }) => `• <b>${html(title)}</b> (${list.length})`).join('\n') + (rest > 0 ? `\n<i>+${amount(rest, 'seção', 'seções')}: veja em /secoes</i>` : ''),
    highlights: offers.slice(0, MAX_LIST).map(({ name, price }) => `• <b>${html(name)}</b> — ${priceLabel(price)} V-Bucks`).join('\n'),
    support, source: VARIABLES.source[1],
  };
}

const samples = (): Values => Object.fromEntries(Object.entries(VARIABLES).map(([name, [, sample]]) => [name, sample]));

/** O que o painel oferece no editor, com os valores da loja de agora. */
export const captionVariables = (values: Values | null) =>
  Object.entries(VARIABLES).map(([name, [description, sample]]) => ({ name, description, sample: String((values ?? {})[name] ?? sample) }));

/** Problemas que impediriam o envio, para o painel avisar antes de salvar. */
export function captionIssues(template: string, values: Values = samples()): string[] {
  const unknown = unknownVariables(template, Object.keys(VARIABLES));
  return [
    ...(template.includes('{{button:') ? ['A postagem da loja não aceita botões: um álbum do Telegram não os mostra.'] : []),
    ...(unknown.length ? [`Variável desconhecida: ${unknown.map((name) => `{{${name}}}`).join(', ')}.`] : []),
    ...blockingIssues(fill(template, values), true),
  ];
}

/** Um texto que o Telegram recusaria com a loja do dia dá lugar ao padrão, para a loja não deixar de sair. */
export function buildCaption(template: string | null, values: Values, isChange = false): string {
  if (isChange) return fill(CHANGES_CAPTION, values);
  if (template) {
    const issues = captionIssues(template, values);
    if (!issues.length) return fill(template, values);
    console.warn('[Loja Fortnite] Legenda do painel não usada:', issues.join(' '));
  }
  return fill(DEFAULT_CAPTION, values);
}
