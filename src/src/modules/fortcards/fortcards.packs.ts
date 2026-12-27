import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../../shared/http';
import { FORTCARDS_BOT } from './fortcards.config';

/** Pacotinhos que o site sabe desenhar (`fortcards-site`, `shared/packs`). Um novo precisa existir lá, aqui e no contrato. */
export const PACK_DESIGNS = ['classic', 'waves', 'diagonal', 'prism', 'orbit'] as const;
export type PackDesign = (typeof PACK_DESIGNS)[number];
type PackChoice = PackDesign | 'random';
/** Mínimo, máximo e padrão. Os limites são os do contrato. */
const TIMING = { enterMs: [300, 3000, 900], waitMs: [500, 10_000, 3000], shake: [0, 100, 60], sparks: [0, 100, 60], fallMs: [300, 3000, 900] } as const;
type Timing = Record<keyof typeof TIMING, number>;
export interface PackAnimation extends Timing { isEnabled: boolean; couponDesign: PackChoice; starDesign: PackChoice }
export interface PackPlay extends Timing { design: PackDesign }

/** Sem nada salvo, a animação padrão, ligada. Um valor ruim volta ao padrão, sem impedir a abertura. */
export function normalizePack(value: unknown): PackAnimation {
  const input = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  const design = (choice: unknown): PackChoice => PACK_DESIGNS.find((code) => code === choice) ?? 'random';
  const timing = Object.fromEntries(Object.entries(TIMING).map(([key, [min, max, usual]]) => {
    const saved = input[key];
    return [key, typeof saved === 'number' && Number.isInteger(saved) && saved >= min && saved <= max ? saved : usual];
  })) as Timing;
  return { isEnabled: input.isEnabled !== false, couponDesign: design(input.couponDesign), starDesign: design(input.starDesign), ...timing };
}

/** O que o site toca ao abrir com esta moeda. `undefined` com a animação desligada. */
export function packPlay({ isEnabled, couponDesign, starDesign, ...timing }: PackAnimation, coin: 'coupon' | 'star', random = Math.random): PackPlay | undefined {
  if (!isEnabled) return undefined;
  const choice = coin === 'coupon' ? couponDesign : starDesign;
  return { design: choice === 'random' ? PACK_DESIGNS[Math.floor(random() * PACK_DESIGNS.length)] : choice, ...timing };
}

class FortcardsPacks {
  async get(): Promise<PackAnimation> {
    return normalizePack((await pool.query(`SELECT config_data->'packAnimation' AS pack FROM bot_engine.tb_bot WHERE id_bot = $1`, [FORTCARDS_BOT])).rows[0]?.pack);
  }

  async save(input: PackAnimation): Promise<PackAnimation> {
    const saved = await pool.query(
      `UPDATE bot_engine.tb_bot SET config_data = config_data || jsonb_build_object('packAnimation', $2::jsonb), updated_at = NOW() WHERE id_bot = $1`, [FORTCARDS_BOT, JSON.stringify(normalizePack(input))]);
    if (!saved.rowCount) throw new HttpError(404, 'O FortCards não está cadastrado.');
    return this.get();
  }

  async play(coin: 'coupon' | 'star'): Promise<PackPlay | undefined> { return packPlay(await this.get(), coin); }
}

export const fortcardsPacks = new FortcardsPacks();
