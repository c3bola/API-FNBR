import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../../shared/http';
import { fill, Values } from '../resources/command-response';
import { Coin, coinName, COINS, FORTCARDS_BOT, FREE_LOOKBACK_MS, originOf, readSettings } from './fortcards.config';
import { PackCoin, readPackCards } from './fortcards.pack-cards';
import { art } from './fortcards.responses';
import { LINK } from './fortcards.site-options';

export interface GuideItem { title: string; text: string; command: string; link: string; imageUrl: string | null }
export interface GuideSection { id: string; isVisible: boolean; heading: string; text: string; items: GuideItem[] }
export interface Guide { heading: string; text: string; sections: GuideSection[] }

/** Partes que o site conhece: cada uma tem o seu treino, tabela ou desenho. As outras são escritas no painel e só têm texto e itens. */
export const GUIDE_PARTS = ['pacotinhos', 'moedas', 'evolucao', 'trocas', 'chances', 'mais', 'jogo-limpo'] as const;
export const MAX_SECTIONS = 20;
const ID = /^[a-z0-9-]{1,40}$/;
const IMAGE = /^(\/uploads\/|https:\/\/)\S+$/;
const LIMITS = { heading: 100, text: 2000, title: 100, command: 60, link: 300, items: 12 } as const;

const item = (title: string, text: string, more: Partial<GuideItem> = {}): GuideItem => ({ title, text, command: '', link: '', imageUrl: null, ...more });
const section = (id: (typeof GUIDE_PARTS)[number], heading: string, text: string[], items: GuideItem[] = []): GuideSection => ({ id, isVisible: true, heading, text: text.join('\n'), items });

/** Os textos originais. Os números ficam em variáveis: mudar um ajuste no painel muda a página sozinho. */
export const DEFAULT_GUIDE: Guide = {
  heading: 'Aprenda jogando',
  text: 'Abra um pacotinho, evolua uma skin e faça uma troca aqui mesmo, sem entrar e sem gastar nada.',
  sections: [
    section('pacotinhos', 'Abra pacotinhos', [
      'Com 1 {{coupon}} você abre um pacotinho com skins {{coupon_origin}}. {{pack_cards}}',
      '{{free_coupons}}',
      'Abra {{per_star}} pacotinhos de {{coupon}} no mesmo dia para ganhar 1 {{star}}, que abre um pacotinho com skins {{star_origin}}. {{star_rules}}',
      'No bot: `/card` e `/estrela`',
    ]),
    section('moedas', 'Para que serve cada moeda', ['Tudo se ganha jogando. Toque no saldo, no alto do site, para ir direto aonde ele é usado.']),
    section('evolucao', 'Evolua as suas skins', ['Tirou repetida? Ótimo. {{copies}} cópias do mesmo card viram o próximo estilo da skin.', 'No bot: `/evoluir`'], [
      item('O que você gasta', '{{copies}} cópias do estilo atual. As que sobrarem continuam com você.'),
      item('O que fica no álbum', 'O card original e todos os estilos que você já liberou, para sempre.'),
      item('O que pode ser trocado', 'Só as cópias do card original. Estilo evoluído não entra em troca.'),
      item('Quais skins evoluem', 'As que têm estilos no jogo. A página de cada card mostra os dela.'),
    ]),
    section('trocas', 'Troque as repetidas', [
      '**Oferta definida:** você diz o que entrega e o que quer, com {{trade_cards}} de cada lado. Ela fica aberta por {{offer_days}} e, quando alguém aceita, os cards mudam de álbum na hora.',
      '**Pedido aberto:** só sabe o que quer? Marque em Meu álbum os cards que aceita entregar e peça um. Você diz quantos entrega por ele, e quem aceitar escolhe entre os marcados.',
      'Para trocar é preciso ligar uma conta do Telegram. As skins do Clube só podem ser trocadas entre assinantes do Clubinho. Para ser avisado quando um card entrar para troca, use a Lista de desejos.',
      'No bot: `/trocar 12 > 34`, com 1 card de cada lado no privado e {{trade_cards}} nos grupos, ou `/trocar > 34` para pedir.',
    ]),
    section('chances', 'Qual é a chance de cada card?', [
      'Estes são os números que valem agora para quem não assina o Clubinho. As suas chances podem ser um pouco diferentes se o seu plano, ou um grupo de que você participa, libera outras skins.',
      'Um card que você já tem pode sair de novo: ele vira cópia para evoluir ou trocar. A skin do Clube é diferente: primeiro saem as que você ainda não tem.',
    ]),
    section('mais', 'Outras formas de crescer a coleção', [], [
      item('Cumpra missões', 'Elas pagam {{vbucks}}, {{coupons}} e {{stars}}. Algumas voltam de tempos em tempos.', { command: '/tarefas', link: '/conta/missoes', imageUrl: art('tarefas') }),
      item('Compre na loja', 'As skins de hoje na loja do jogo, pagas em {{vbucks}} da coleção. Não há compra com dinheiro.', { command: '/loja', link: '/loja', imageUrl: art('saldo') }),
      item('Receba skins do Clube', 'Assinantes do Clubinho recebem skins exclusivas todo mês, na quantidade do plano.', { command: '/clube', link: '/clubinho', imageUrl: art('clube') }),
      item('Apoie a comunidade', 'Use um dos nossos códigos na Loja de Itens do Fortnite. Você não paga nada a mais.', { command: '/apoie', link: '/apoiadores', imageUrl: art('apoie') }),
    ]),
    section('jogo-limpo', 'Jogue limpo', ['Trapaças e exploração de falhas estragam a coleção de todo mundo. Quando detectadas, os cards são retirados da pessoa.'], [
      item('O que não pode', 'Aproveitar um erro do site ou do bot para ganhar cards ou moedas.\nCriar várias contas para juntar recompensas ou passar cards para uma só.\nUsar programas ou robôs para jogar no seu lugar.\nVender ou comprar cards e contas por dinheiro.'),
      item('O que acontece', 'Os cards são retirados da coleção da pessoa.\nContas criadas para acumular moedas ou passar cards podem ser bloqueadas.'),
    ]),
  ],
};

/** O que cada variável mostra, para o painel. */
const VARIABLES: Record<string, string> = {
  coupon: 'Nome do cupom', coupons: 'Nome do cupom, no plural', star: 'Nome da estrela', stars: 'Nome da estrela, no plural', vbucks: 'Nome da moeda da loja',
  coupon_origin: 'De onde vêm as skins do cupom', star_origin: 'De onde vêm as skins da estrela', pack_cards: 'Quantos cards vêm no pacotinho do cupom', star_cards: 'Quantos cards vêm no pacotinho da estrela',
  free_coupons: 'Horários, limite e prazo dos cupons grátis (vazio sem horários)', start_coupons: 'Cupons de boas-vindas', per_star: 'Pacotinhos no mesmo dia para ganhar uma estrela', star_rules: 'As outras condições da estrela',
  copies: 'Cópias para evoluir', trade_cards: 'Limite de cards de cada lado', offer_days: 'Prazo de uma oferta',
};

const plural = (amount: number, one: string, many: string) => `${amount} ${amount === 1 ? one : many}`;

/** No meio da frase, "Cupom de skin" perde a maiúscula e "V-Bucks" não, como no site. */
const inText = (coin: Coin, amount: number): string => coinName(coin, amount).replace(/^\p{Lu}(?=\p{Ll})/u, (letter) => letter.toLowerCase());

/** Os números de agora, em frases prontas. O tutorial do bot usa os mesmos, para os dois dizerem sempre a mesma coisa. */
export async function gameValues(name: (coin: Coin, amount: number) => string = coinName): Promise<Record<string, string>> {
  const [settings, packs] = await Promise.all([readSettings(), readPackCards()]);
  const cardsOf = (coin: PackCoin) => {
    const { min, max } = packs.members[coin];
    const usual = min === max ? plural(min, 'card', 'cards') : `de ${min} a ${max} cards`;
    const hasMore = Object.values(packs.plans).some((plan) => plan[coin].min + plan[coin].max > min + max);
    return `Ele traz ${usual}${hasMore ? '; quem assina o Clubinho pode receber mais, conforme o plano' : ''}.`;
  };
  const hours = FREE_LOOKBACK_MS / 3_600_000;
  return {
    coupon: name('coupon', 1), coupons: name('coupon', 2), star: name('star', 1), stars: name('star', 2), vbucks: name('vbuck', 2),
    coupon_origin: originOf(COINS.coupon.sources), star_origin: originOf(COINS.star.sources), pack_cards: cardsOf('coupon'), star_cards: cardsOf('star'),
    free_coupons: settings.freeCouponTimes.length
      ? `De graça, chega 1 ${name('coupon', 1)} em cada horário: ${settings.freeCouponTimes.join(', ')} (Brasília), até você juntar ${settings.couponLimit}. Ficou sem aparecer? Você recebe os das últimas ${hours} horas; os mais antigos se perdem.` : '',
    start_coupons: String(settings.startCoupons), per_star: String(settings.couponsPerStar),
    star_rules: `É no máximo 1 por dia (o dia vira à meia-noite, em Brasília), e só ganha quem ${settings.starLimit === 1 ? 'não tem nenhuma guardada' : `tem menos de ${settings.starLimit} guardadas`}.`,
    copies: String(settings.evolutionCopies), trade_cards: settings.tradeCards === 1 ? '1 card' : `até ${settings.tradeCards} cards`, offer_days: plural(settings.offerDays, 'dia', 'dias'),
  };
}

const textOf = (value: unknown, max: number, usual = '') => typeof value === 'string' ? value.trim().slice(0, max) : usual;
function itemsOf(value: unknown): GuideItem[] {
  return (Array.isArray(value) ? value : []).slice(0, LIMITS.items).filter((entry) => typeof entry?.title === 'string' && entry.title.trim()).map((entry) => ({
    title: textOf(entry.title, LIMITS.title), text: textOf(entry.text, LIMITS.text), command: textOf(entry.command, LIMITS.command),
    link: typeof entry.link === 'string' && LINK.test(entry.link) ? entry.link : '', imageUrl: typeof entry.imageUrl === 'string' && IMAGE.test(entry.imageUrl) ? entry.imageUrl : null,
  }));
}

/** O que não foi mudado não é salvo, então acompanha as correções dos textos originais. Uma parte do site que falte na lista volta para o fim. */
export function normalizeGuide(value: unknown): Guide {
  const input = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  const usual = new Map(DEFAULT_GUIDE.sections.map((entry) => [entry.id, entry]));
  const seen = new Set<string>();
  const saved = (Array.isArray(input.sections) ? input.sections : []).slice(0, MAX_SECTIONS).flatMap((entry): GuideSection[] => {
    if (typeof entry?.id !== 'string' || !ID.test(entry.id) || seen.has(entry.id)) return [];
    const original = usual.get(entry.id);
    const heading = textOf(entry.heading, LIMITS.heading, original?.heading);
    if (!heading) return [];
    seen.add(entry.id);
    return [{ id: entry.id, isVisible: entry.isVisible !== false, heading, text: textOf(entry.text, LIMITS.text, original?.text), items: entry.items === undefined ? original?.items ?? [] : itemsOf(entry.items) }];
  });
  return {
    heading: textOf(input.heading, LIMITS.heading) || DEFAULT_GUIDE.heading, text: textOf(input.text, LIMITS.text, DEFAULT_GUIDE.text),
    sections: [...saved, ...DEFAULT_GUIDE.sections.filter(({ id }) => !seen.has(id))],
  };
}

/** Só o que difere do original. */
export function guideChanges(guide: Guide): Record<string, unknown> {
  const usual = new Map(DEFAULT_GUIDE.sections.map((entry) => [entry.id, entry]));
  const isSame = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  return {
    ...(guide.heading === DEFAULT_GUIDE.heading ? {} : { heading: guide.heading }), ...(guide.text === DEFAULT_GUIDE.text ? {} : { text: guide.text }),
    sections: guide.sections.map(({ id, isVisible, heading, text, items }) => {
      const original = usual.get(id);
      return { id, isVisible, ...(heading === original?.heading ? {} : { heading }), ...(text === original?.text ? {} : { text }), ...(original && isSame(items, original.items) ? {} : { items }) };
    }),
  };
}

/** A página "Como jogar" do site, escrita no painel. */
class FortcardsGuide {
  private async read(): Promise<Guide> {
    return normalizeGuide((await pool.query(`SELECT config_data->'guide' AS guide FROM bot_engine.tb_bot WHERE id_bot = $1`, [FORTCARDS_BOT])).rows[0]?.guide);
  }

  async get() {
    const [guide, values] = await Promise.all([this.read(), gameValues(inText)]);
    return { ...guide, defaults: DEFAULT_GUIDE, parts: [...GUIDE_PARTS], variables: Object.entries(VARIABLES).map(([tag, name]) => ({ tag, name, value: values[tag] })) };
  }

  async save(guide: Guide) {
    if (!guide.heading.trim()) throw new HttpError(400, 'Escreva o título da página.');
    if (new Set(guide.sections.map(({ id }) => id)).size !== guide.sections.length) throw new HttpError(400, 'A mesma parte apareceu duas vezes. Atualize a página.');
    for (const { heading, items } of guide.sections) {
      if (!heading.trim()) throw new HttpError(400, 'Cada parte precisa de um título.');
      if (items.some(({ title }) => !title.trim())) throw new HttpError(400, `Em “${heading.trim()}”, cada item precisa de um título.`);
      if (items.some(({ link }) => link && !LINK.test(link))) throw new HttpError(400, `Em “${heading.trim()}”, use um link como /pagina ou https://...`);
      if (items.some(({ imageUrl }) => imageUrl && !IMAGE.test(imageUrl))) throw new HttpError(400, `Em “${heading.trim()}”, a imagem precisa ser da biblioteca ou um endereço https.`);
    }
    const saved = await pool.query(
      `UPDATE bot_engine.tb_bot SET config_data = config_data || jsonb_build_object('guide', $2::jsonb), updated_at = NOW() WHERE id_bot = $1`, [FORTCARDS_BOT, JSON.stringify(guideChanges(normalizeGuide(guide)))]);
    if (!saved.rowCount) throw new HttpError(404, 'O FortCards não está cadastrado.');
    return this.get();
  }

  /** Para o site: só o que aparece, já com os números. */
  async forSite(): Promise<Guide> {
    const [guide, values] = await Promise.all([this.read(), gameValues(inText)]);
    const write = (text: string) => fill(text, values as Values);
    return {
      heading: write(guide.heading), text: write(guide.text),
      sections: guide.sections.filter(({ isVisible }) => isVisible).map((entry) => ({
        ...entry, heading: write(entry.heading), text: write(entry.text), items: entry.items.map((one) => ({ ...one, title: write(one.title), text: write(one.text) })),
      })),
    };
  }
}

export const fortcardsGuide = new FortcardsGuide();
