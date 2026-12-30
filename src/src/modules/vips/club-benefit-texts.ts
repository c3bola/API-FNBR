import { HttpError } from '../../shared/http';
import type { BenefitKey, ClubPlan } from './club-plans.service';

/** `id` é o benefício ou, com um ponto, a frase da quantidade dele. */
export interface BenefitText { id: string; name: string; /** Para a quantidade 1. Só nas frases com quantidade. */ singular: string | null; icon: string }
export type BenefitTexts = ReadonlyMap<string, BenefitText>;
/** O que não está no plano e decide se um benefício ligado tem mesmo algo a mostrar. */
export interface PerkContext {
  texts: BenefitTexts;
  /** Planos em que o pacotinho e os limites de trocas são melhores que os de quem não assina. */
  moreCards: ReadonlySet<number>; moreTrades: ReadonlySet<number>;
  /** Algum álbum no ar tem páginas só do Clubinho. */
  hasClubPages: boolean;
}

export const AMOUNT = '{{quantidade}}';
const text = (id: string, icon: string, name: string, singular: string | null = null): BenefitText => ({ id, icon, name, singular });

/** Os originais, na ordem em que aparecem nos sites e no bot. */
export const DEFAULT_TEXTS: readonly BenefitText[] = [
  text('divulgacao', '📢', 'Divulgações'),
  text('divulgacao.grupos', '📢', `${AMOUNT} divulgações nos grupos`, `${AMOUNT} divulgação nos grupos`),
  text('divulgacao.canal', '📰', `${AMOUNT} divulgações no canal de notícias`, `${AMOUNT} divulgação no canal de notícias`),
  text('acoesPromocionais', '🎁', 'Sorteios especiais'),
  text('tagCustomizada', '🏷', 'Tag personalizada nos grupos'),
  text('bypassSlowMode', '⚡️', 'Sem espera no modo lento'),
  text('falarGrupoFechado', '🔓', 'Falar mesmo com o grupo fechado'),
  text('opinarDecisoes', '🗳', 'Opinar em decisões da comunidade'),
  text('votarBan', '🔨', 'Votar em banimentos'),
  text('publicarCombos', '🎨', 'Publicar combos no Elementário'),
  text('capaJardim', '🌻', 'Capa personalizada no Jardim'),
  text('receberCards', '🃏', 'Skins do Clube no FortCards'),
  text('receberCards.mes', '🃏', `${AMOUNT} skins do Clube por mês no FortCards`, `${AMOUNT} skin do Clube por mês no FortCards`),
  text('maisCards', '🎴', 'Mais cards por pacotinho no FortCards'),
  text('maisTrocas', '🔁', 'Mais trocas no FortCards'),
  text('paginasAlbum', '📖', 'Páginas exclusivas nos álbuns do FortCards'),
  text('cardsLive', '📺', 'Pacotinhos do FortCards para dar na sua live'),
  text('cardsLive.cupom', '📺', `${AMOUNT} pacotinhos de cupom para dar na live da Twitch`, `${AMOUNT} pacotinho de cupom para dar na live da Twitch`),
  text('cardsLive.estrela', '🌟', `${AMOUNT} pacotinhos de estrela para dar na live da Twitch`, `${AMOUNT} pacotinho de estrela para dar na live da Twitch`),
  text('seloPerfil', '🏅', 'Selo do plano no perfil dos sites'),
];
const ORIGINAL = new Map(DEFAULT_TEXTS.map((item) => [item.id, item]));
export const DEFAULT_CONTEXT: PerkContext = { texts: ORIGINAL, moreCards: new Set(), moreTrades: new Set(), hasClubPages: false };

type Input = { id: string; name?: string | null; singular?: string | null; icon?: string | null };
const clean = (value: unknown, usual: string): string => (typeof value === 'string' && value.trim()) || usual;

/** O que está salvo sobre os originais. Um campo em branco volta ao original. */
export function benefitTexts(saved: unknown): Map<string, BenefitText> {
  const input = (typeof saved === 'object' && saved !== null ? saved : {}) as Record<string, Partial<BenefitText> | undefined>;
  return new Map(DEFAULT_TEXTS.map((item) => [item.id, {
    id: item.id, name: clean(input[item.id]?.name, item.name), singular: item.singular && clean(input[item.id]?.singular, item.singular), icon: clean(input[item.id]?.icon, item.icon),
  }]));
}

/** Só o que difere, para uma mudança nos originais chegar ao que ninguém editou. */
export function textChanges(items: Input[]): Record<string, Partial<BenefitText>> {
  const unknown = items.find(({ id }) => !ORIGINAL.has(id));
  if (unknown) throw new HttpError(400, 'Um dos benefícios não existe mais. Atualize a página.');
  const texts = benefitTexts(Object.fromEntries(items.map((item) => [item.id, item])));
  return Object.fromEntries(DEFAULT_TEXTS.flatMap((usual) => {
    const now = texts.get(usual.id)!;
    if (usual.singular && [now.name, now.singular!].some((value) => !value.includes(AMOUNT))) throw new HttpError(400, `Em “${now.name}”, mantenha ${AMOUNT}: é onde entra o número do plano.`);
    const changed = (['name', 'singular', 'icon'] as const).filter((field) => now[field] !== usual[field]);
    return changed.length ? [[usual.id, Object.fromEntries(changed.map((field) => [field, now[field]]))]] : [];
  }));
}

type PlanPart = Pick<ClubPlan, 'groupQuota' | 'channelQuota' | 'cardQuota'> & Partial<Pick<ClubPlan, 'streamCouponQuota' | 'streamStarQuota'>> & { benefits?: Partial<ClubPlan['benefits']>; badgeImageUrl?: string | null; badgeIcon?: string | null };
interface PerkPlan extends PlanPart { /** Mais de um para o Super Admin, que tem todos. */ planIds: number[] }

/**
 * O que o plano dá, uma linha por benefício ligado que tenha algo a entregar. É a única lista: vale nos sites, no bot e na descrição do Pix.
 * `cycle` completa as cotas de divulgação e da live, que são contadas em dias desde o início da assinatura.
 */
export function perksOf(plan: PerkPlan, cycle: string, { texts, moreCards, moreTrades, hasClubPages }: PerkContext): BenefitText[] {
  const { benefits = {} } = plan;
  const amounts: Record<string, [number, string]> = {
    'divulgacao.grupos': [plan.groupQuota, ` ${cycle}`], 'divulgacao.canal': [plan.channelQuota, ` ${cycle}`], 'receberCards.mes': [plan.cardQuota, ''],
    'cardsLive.cupom': [plan.streamCouponQuota ?? 0, ` ${cycle}`], 'cardsLive.estrela': [plan.streamStarQuota ?? 0, ` ${cycle}`],
  };
  const hasContent: Partial<Record<BenefitKey, boolean>> = {
    maisCards: plan.planIds.some((id) => moreCards.has(id)), maisTrocas: plan.planIds.some((id) => moreTrades.has(id)),
    paginasAlbum: hasClubPages, seloPerfil: Boolean(plan.badgeImageUrl || plan.badgeIcon),
    // Com quantidade, quem aparece é a frase dela.
    divulgacao: false, receberCards: false, cardsLive: false,
  };
  return [...texts.values()].flatMap((item) => {
    const key = item.id.split('.')[0] as BenefitKey;
    if (!benefits[key]) return [];
    if (!item.singular) return hasContent[key] === false ? [] : [item];
    const [amount, suffix] = amounts[item.id];
    return amount > 0 ? [{ ...item, name: (amount === 1 ? item.singular : item.name).replaceAll(AMOUNT, String(amount)) + suffix }] : [];
  });
}
