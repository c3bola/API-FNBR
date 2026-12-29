import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../../shared/http';
import { FORTCARDS_BOT } from './fortcards.config';
import { MAX_PACK_CARDS } from './fortcards.pack-cards';

/** Pacotinhos que o site sabe desenhar (`fortcards-site`, `shared/packs`). Um novo precisa existir lá, aqui e no contrato. */
export const PACK_DESIGNS = ['classic', 'waves', 'diagonal', 'prism', 'orbit'] as const;
export type PackDesign = (typeof PACK_DESIGNS)[number];
type PackChoice = PackDesign | 'random';
/** Mínimo, máximo e padrão. Os limites são os do contrato. */
const TIMING = { enterMs: [300, 3000, 900], waitMs: [500, 10_000, 3000], shake: [0, 100, 60], sparks: [0, 100, 60], riseMs: [0, 3000, 1200], fallMs: [300, 3000, 900],
  packSize: [40, 150, 100], packY: [-40, 40, 0], sinkY: [0, 60, 18], cardRise: [30, 100, 100], cardSpread: [0, 200, 100], leaveMs: [-3000, 5000, 0] } as const;
type Timing = Record<keyof typeof TIMING, number>;
/** Como o site mostra os cards quando o pacotinho traz mais de um. */
export const PACK_LAYOUTS = ['single', 'side', 'fan'] as const;
export type PackLayout = (typeof PACK_LAYOUTS)[number];
const TEXTS = { bonusText: 'Bônus de cards!', maxBonusText: 'MÁXIMO bônus!' } as const;
const MAX_TEXT = 40;
/** O pacotinho e o texto de algumas quantidades. `isMax` vale para o maior número que a pessoa poderia tirar, e o `design` `coin` é o da moeda. */
export interface PackTier { from: number; to: number; isMax: boolean; design: PackChoice | 'coin'; text: string }
export interface PackAnimation extends Timing { isEnabled: boolean; couponDesign: PackChoice; starDesign: PackChoice; layout: PackLayout; bonusText: string; maxBonusText: string; tiers: PackTier[] }
export interface PackPlay extends Timing { design: PackDesign }

const MAX_TIERS = MAX_PACK_CARDS + 1;
function tiersOf(value: unknown): PackTier[] {
  const isAmount = (item: unknown): item is number => typeof item === 'number' && Number.isInteger(item) && item >= 1 && item <= MAX_PACK_CARDS;
  return (Array.isArray(value) ? value : []).slice(0, MAX_TIERS).flatMap((item: Record<string, unknown> | null) => {
    if (typeof item !== 'object' || item === null || !isAmount(item.from) || !isAmount(item.to) || item.from > item.to) return [];
    const design = item.design === 'random' ? 'random' as const : PACK_DESIGNS.find((code) => code === item.design) ?? 'coin' as const;
    return [{ from: item.from, to: item.to, isMax: item.isMax === true, design, text: typeof item.text === 'string' ? item.text.trim().slice(0, MAX_TEXT) : '' }];
  });
}

/** Sem nada salvo, a animação padrão, ligada. Um valor ruim volta ao padrão, sem impedir a abertura. */
export function normalizePack(value: unknown): PackAnimation {
  const input = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  const design = (choice: unknown): PackChoice => PACK_DESIGNS.find((code) => code === choice) ?? 'random';
  const timing = Object.fromEntries(Object.entries(TIMING).map(([key, [min, max, usual]]) => {
    const saved = input[key];
    return [key, typeof saved === 'number' && Number.isInteger(saved) && saved >= min && saved <= max ? saved : usual];
  })) as Timing;
  // Vazio é uma escolha: nenhum texto.
  const text = (key: keyof typeof TEXTS) => { const saved = input[key]; return typeof saved === 'string' && saved.trim().length <= MAX_TEXT ? saved.trim() : TEXTS[key]; };
  return {
    isEnabled: input.isEnabled !== false, couponDesign: design(input.couponDesign), starDesign: design(input.starDesign), ...timing,
    layout: PACK_LAYOUTS.find((layout) => layout === input.layout) ?? 'side', bonusText: text('bonusText'), maxBonusText: text('maxBonusText'), tiers: tiersOf(input.tiers) };
}

/** O que o site toca ao abrir com esta moeda. `undefined` com a animação desligada. */
export function packPlay({ isEnabled, couponDesign, starDesign, layout: _layout, bonusText: _bonus, maxBonusText: _max, tiers: _tiers, ...timing }: PackAnimation, coin: 'coupon' | 'star', tier?: PackTier, random = Math.random): PackPlay | undefined {
  if (!isEnabled) return undefined;
  const choice = tier && tier.design !== 'coin' ? tier.design : coin === 'coupon' ? couponDesign : starDesign;
  return { design: choice === 'random' ? PACK_DESIGNS[Math.floor(random() * PACK_DESIGNS.length)] : choice, ...timing };
}

type Range = { min: number; max: number };
/** Uma quantidade fixa não é sorte, então nunca é o máximo. */
const isTop = (amount: number, { min, max }: Range) => max > min && amount >= max;

/** A regra desta quantidade: primeiro a do máximo, depois a primeira em que ela cabe. */
export function packTier({ tiers }: PackAnimation, amount: number, range: Range): PackTier | undefined {
  return (isTop(amount, range) ? tiers.find((tier) => tier.isMax) : undefined) ?? tiers.find((tier) => !tier.isMax && amount >= tier.from && amount <= tier.to);
}

/** O texto da regra desta quantidade. Sem regra, o de bônus para quem recebeu mais de um card, ou o de bônus máximo. */
export function packBonus(animation: PackAnimation, amount: number, range: Range): { text: string; isMax: boolean } | undefined {
  const { bonusText, maxBonusText } = animation;
  const isMax = isTop(amount, range);
  const tier = packTier(animation, amount, range);
  if (tier) return tier.text ? { text: tier.text, isMax: tier.isMax } : undefined;
  if (amount < 2) return undefined;
  const text = isMax ? maxBonusText : bonusText;
  return text ? { text, isMax } : undefined;
}

/** Duas regras para a mesma quantidade esconderiam uma delas. */
function checkTiers(tiers: PackTier[]): void {
  if (tiers.some(({ from, to, isMax }) => !isMax && from > to)) throw new HttpError(400, 'Numa das faixas, o mínimo de cards passa do máximo.');
  const ranges = tiers.filter(({ isMax }) => !isMax).sort((a, b) => a.from - b.from);
  if (tiers.length - ranges.length > 1 || ranges.some((tier, index) => index > 0 && tier.from <= ranges[index - 1].to)) throw new HttpError(400, 'Duas faixas valem para a mesma quantidade de cards.');
}

class FortcardsPacks {
  async get(): Promise<PackAnimation> {
    return normalizePack((await pool.query(`SELECT config_data->'packAnimation' AS pack FROM bot_engine.tb_bot WHERE id_bot = $1`, [FORTCARDS_BOT])).rows[0]?.pack);
  }

  /** O que não vier fica como está: um painel anterior não conhece os ajustes novos. */
  async save(changes: Partial<PackAnimation>): Promise<PackAnimation> {
    checkTiers(changes.tiers ?? []);
    const input = { ...await this.get(), ...changes };
    const saved = await pool.query(
      `UPDATE bot_engine.tb_bot SET config_data = config_data || jsonb_build_object('packAnimation', $2::jsonb), updated_at = NOW() WHERE id_bot = $1`, [FORTCARDS_BOT, JSON.stringify(normalizePack(input))]);
    if (!saved.rowCount) throw new HttpError(404, 'O FortCards não está cadastrado.');
    return this.get();
  }

  /** Tudo o que o site precisa para mostrar este pacotinho. */
  async opening(coin: 'coupon' | 'star', amount: number, range: { min: number; max: number }) {
    const animation = await this.get();
    return { pack: packPlay(animation, coin, packTier(animation, amount, range)), layout: animation.layout, bonus: packBonus(animation, amount, range) };
  }
}

export const fortcardsPacks = new FortcardsPacks();
