import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { RARITY_KEYS } from '../cosmetics/rarity-art';
import { Card, cardRarity } from './fortcards.cards';
import { RARITY_DEFAULTS, rarityStyle } from './fortcards.rarities';

/** Desenhos que o site sabe pintar (`fortcards-site`, `shared/effects`). Um novo precisa existir lá, aqui e no contrato. */
export const DESIGNS = ['sparks', 'confetti', 'starfall', 'blizzard', 'inferno', 'storm', 'portal', 'shockwave', 'rays', 'hologram', 'cubes', 'fireworks', 'supernova', 'vortex', 'goldrain'] as const;
export const ENTRANCES = ['none', 'flip', 'zoom', 'drop', 'spin', 'rise', 'glitch', 'burst'] as const;

export interface EffectInput {
  name: string; description: string; designs: string[]; colors: string[]; intensity: number; durationMs: number; entrance: string; hasShake: boolean; hasFlash: boolean; isActive: boolean;
  /** Tempo em que o card fica virado, carregando, antes de aparecer. */
  suspenseMs?: number;
}
export type Effect = Pick<EffectInput, 'name' | 'designs' | 'colors' | 'intensity' | 'durationMs' | 'entrance' | 'hasShake' | 'hasFlash' | 'suspenseMs'>;

/** Momentos em que um efeito toca, na ordem do painel. `evolve:4` vale também para os estágios seguintes. */
export const MOMENTS: { code: string; group: 'receive' | 'rarity' | 'evolution'; label: string; hint: string }[] = [
  { code: 'new', group: 'receive', label: 'Card novo', hint: 'Vale para toda raridade sem efeito próprio' },
  { code: 'repeated', group: 'receive', label: 'Card repetido', hint: 'Sem efeito, usa o da raridade' },
  { code: 'special', group: 'receive', label: 'Card especial', hint: 'Cards com modelo próprio. Sem efeito, usa o da raridade' },
  ...RARITY_KEYS.map((key) => ({ code: `rarity:${key}`, group: 'rarity' as const, label: RARITY_DEFAULTS[key].name, hint: 'Sem efeito, usa o de card novo' })),
  { code: 'ready', group: 'evolution', label: 'Pode evoluir', hint: 'Quando o card chega às cópias que faltavam' },
  { code: 'evolve:2', group: 'evolution', label: 'Primeira evolução', hint: 'Ao liberar o segundo estilo' },
  { code: 'evolve:3', group: 'evolution', label: 'Segunda evolução', hint: 'Sem efeito, usa o da anterior' },
  { code: 'evolve:4', group: 'evolution', label: 'Terceira evolução em diante', hint: 'Sem efeito, usa o da anterior' },
];
/** Com o nome que a raridade tem agora no painel. */
const RARITY_NAMES = new Map(RARITY_KEYS.map((key) => [`rarity:${key}`, () => rarityStyle(key).name]));
const MOMENT_CODES = new Set(MOMENTS.map((moment) => moment.code));

const PLAY = `e.name, e.designs, e.colors, e.intensity, e.duration_ms AS "durationMs", e.entrance, e.has_shake AS "hasShake", e.has_flash AS "hasFlash", e.suspense_ms AS "suspenseMs"`;
const COLUMNS = `e.id_effect AS id, ${PLAY}, e.description, e.is_active AS "isActive", e.code IS NOT NULL AS "isBuiltin"`;

/** Os momentos que servem para um card recebido, do mais específico ao mais geral. */
export function receiveMoments(card: Pick<Card, 'rarity' | 'series' | 'templateCode'>, amount: number): string[] {
  return [...(amount > 1 ? ['repeated'] : []), ...(card.templateCode ? ['special'] : []), `rarity:${cardRarity(card)}`, 'new'];
}
export const evolveMoments = (stage: number): string[] => Array.from({ length: Math.min(stage, 4) - 1 }, (_, index) => `evolve:${Math.min(stage, 4) - index}`);

const values = ({ name, description, designs, colors, intensity, durationMs, entrance, hasShake, hasFlash, isActive, suspenseMs }: EffectInput) => {
  if (!name.trim()) throw new HttpError(400, 'Informe o nome do efeito.');
  return [name.trim(), description.trim(), [...new Set(designs)], colors.map((color) => color.toLowerCase()), intensity, durationMs, entrance, hasShake, hasFlash, isActive, suspenseMs ?? null];
};

/** Efeitos do site ao receber e ao evoluir um card. O painel escolhe; o site só toca. */
class FortcardsEffects {
  async list() {
    const [effects, rules] = await Promise.all([
      pool.query(`SELECT ${COLUMNS} FROM gamification.tb_fortcards_effect e ORDER BY e.id_effect`),
      pool.query<{ moment: string; effectId: number }>('SELECT moment, fk_id_effect AS "effectId" FROM gamification.tb_fortcards_effect_rule')]);
    const chosen = new Map(rules.rows.map((rule) => [rule.moment, rule.effectId]));
    return { effects: effects.rows, moments: MOMENTS.map((moment) => ({ ...moment, label: RARITY_NAMES.get(moment.code)?.() ?? moment.label, effectId: chosen.get(moment.code) ?? null })) };
  }

  async save(effectId: number | null, input: EffectInput) {
    const columns = 'name, description, designs, colors, intensity, duration_ms, entrance, has_shake, has_flash, is_active, suspense_ms';
    const result = await (effectId === null
      ? pool.query(`INSERT INTO gamification.tb_fortcards_effect AS e (${columns}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, COALESCE($11::int, 0)) RETURNING ${COLUMNS}`, values(input))
      : pool.query(`UPDATE gamification.tb_fortcards_effect e SET (${columns}) = ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, COALESCE($11::int, suspense_ms)), updated_at = NOW() WHERE id_effect = $12 RETURNING ${COLUMNS}`, [...values(input), effectId]));
    if (!result.rows[0]) throw new HttpError(404, 'Efeito não encontrado.');
    return result.rows[0];
  }

  async remove(effectId: number): Promise<void> {
    const found = (await pool.query(
      `SELECT code, EXISTS (SELECT 1 FROM gamification.tb_fortcards_effect_rule WHERE fk_id_effect = id_effect) AS "isUsed" FROM gamification.tb_fortcards_effect WHERE id_effect = $1`, [effectId])).rows[0];
    if (!found) throw new HttpError(404, 'Efeito não encontrado.');
    if (found.code) throw new HttpError(409, 'Este efeito vem com o sistema. Em vez de excluir, desligue-o.');
    if (found.isUsed) throw new HttpError(409, 'Este efeito está em uso. Escolha antes outro para os momentos dele.');
    await pool.query('DELETE FROM gamification.tb_fortcards_effect WHERE id_effect = $1', [effectId]);
  }

  /** Só mexe nos momentos enviados. Nulo volta à regra mais geral. */
  async setRules(rules: { moment: string; effectId: number | null }[]) {
    const unknown = rules.find(({ moment }) => !MOMENT_CODES.has(moment));
    if (unknown) throw new HttpError(400, `Momento desconhecido: ${unknown.moment}.`);
    await transaction(async (client) => {
      const ids = [...new Set(rules.flatMap(({ effectId }) => effectId ?? []))];
      const known = await client.query('SELECT 1 FROM gamification.tb_fortcards_effect WHERE id_effect = ANY($1::int[]) FOR SHARE', [ids]);
      if (known.rowCount !== ids.length) throw new HttpError(404, 'Efeito não encontrado.');
      for (const { moment, effectId } of rules) {
        await (effectId === null
          ? client.query('DELETE FROM gamification.tb_fortcards_effect_rule WHERE moment = $1', [moment])
          : client.query('INSERT INTO gamification.tb_fortcards_effect_rule (moment, fk_id_effect) VALUES ($1, $2) ON CONFLICT (moment) DO UPDATE SET fk_id_effect = EXCLUDED.fk_id_effect', [moment, effectId]));
      }
    });
    return this.list();
  }

  /** O efeito do primeiro destes momentos que tiver um ligado. */
  async pick(moments: string[]): Promise<Effect | undefined> {
    return (await pool.query<Effect>(
      `SELECT ${PLAY} FROM UNNEST($1::text[]) WITH ORDINALITY AS wanted(moment, position) JOIN gamification.tb_fortcards_effect_rule r ON r.moment = wanted.moment
       JOIN gamification.tb_fortcards_effect e ON e.id_effect = r.fk_id_effect AND e.is_active ORDER BY wanted.position LIMIT 1`, [moments])).rows[0];
  }
}

export const fortcardsEffects = new FortcardsEffects();
