import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { resolveImageField } from '../../shared/storage/image-store';
import { RARITY_KEYS, RarityKey } from '../cosmetics/rarity-art';
import { CARD_FROM, cardRarity, cardScope, CardScope, RARITY_CODE, SERIES_CODE } from './fortcards.cards';
import { describeScope, recordChange } from './fortcards.changes';
import { checkRarity, COLOR_FIELDS, isCustomized, loadRarities, RARITY_DEFAULTS, rarityStyle, RarityStyle } from './fortcards.rarities';
import { fortcardsSiteImages } from './fortcards.site-images';

const COLUMNS: Record<keyof RarityStyle, string> = {
  name: 'name', seal: 'seal', icon: 'icon', glow: 'glow', base: 'base', deep: 'deep', line: 'line', backgroundUrl: 'background_url', frameUrl: 'frame_url', gradientUrl: 'gradient_url',
};
const FIELDS = Object.keys(COLUMNS) as (keyof RarityStyle)[];
const TEXT_FIELDS = { name: 'o nome', seal: 'o texto do selo', icon: 'o ícone' } as const;

/** As raridades são as do jogo e não se criam outras: os modelos do Fabric e as artes dependem da chave de cada uma. */
class FortcardsRarities {
  async list() {
    const { rows } = await pool.query(
      `SELECT ${RARITY_CODE} AS rarity, ${SERIES_CODE} AS series, COUNT(*)::int AS cards, (COUNT(*) FILTER (WHERE k.status = 'available'))::int AS available,
              COUNT(k.rarity_key)::int AS custom ${CARD_FROM} GROUP BY 1, 2`);
    return RARITY_KEYS.map((key) => {
      const own = rows.filter((row) => cardRarity(row) === key);
      const total = (column: string) => own.reduce((sum, row) => sum + row[column], 0);
      return { key, style: rarityStyle(key), defaults: RARITY_DEFAULTS[key], isCustomized: isCustomized(key), cards: total('cards'), availableCards: total('available'), customCards: total('custom') };
    });
  }

  private async get(key: RarityKey) {
    return (await this.list()).find((rarity) => rarity.key === key)!;
  }

  async save(rarity: string, input: RarityStyle, userId: string | null) {
    const key = checkRarity(rarity)!;
    const style = { ...input };
    for (const [field, label] of Object.entries(TEXT_FIELDS) as [keyof typeof TEXT_FIELDS, string][]) {
      style[field] = input[field].trim();
      if (!style[field]) throw new HttpError(400, `Informe ${label} da raridade.`);
    }
    for (const field of COLOR_FIELDS) style[field] = input[field].toLowerCase();
    for (const field of ['backgroundUrl', 'frameUrl', 'gradientUrl'] as const) style[field] = await resolveImageField(input[field], userId) ?? RARITY_DEFAULTS[key][field];
    await pool.query(
      `INSERT INTO gamification.tb_fortcards_rarity (rarity_key, ${FIELDS.map((field) => COLUMNS[field]).join(', ')}) VALUES ($1, ${FIELDS.map((_, index) => `$${index + 2}`).join(', ')})
       ON CONFLICT (rarity_key) DO UPDATE SET ${FIELDS.map((field) => `${COLUMNS[field]} = EXCLUDED.${COLUMNS[field]}`).join(', ')}, updated_at = NOW()`,
      [key, ...FIELDS.map((field) => style[field] === RARITY_DEFAULTS[key][field] ? null : style[field])]);
    return this.changed(key);
  }

  /** Volta ao original. Os cards continuam na raridade. */
  async reset(rarity: string) {
    const key = checkRarity(rarity)!;
    await pool.query('DELETE FROM gamification.tb_fortcards_rarity WHERE rarity_key = $1', [key]);
    return this.changed(key);
  }

  private async changed(key: RarityKey) {
    await loadRarities();
    fortcardsSiteImages.wake();
    return this.get(key);
  }

  /** Só a raridade muda: um card que ainda segue o catálogo continua sendo liberado por ele. */
  async setCards({ rarity, ...scope }: CardScope & { rarity: string | null }, userId: string | null) {
    const key = checkRarity(rarity);
    const { ids, values } = cardScope(scope);
    const cards = { ids, values: [...values] };
    const chosen = `$${values.push(key)}::text`;
    const summary = `${key ? `Raridade para “${rarityStyle(key).name}”` : 'Raridade do catálogo'}: ${describeScope(scope)}`;
    const { result, changeId } = await transaction((client) => recordChange(client, { action: 'rarity', summary, userId }, cards, () => client.query(
      `UPDATE gamification.tb_fortcards_card SET rarity_key = ${chosen}, updated_at = NOW() WHERE id_card IN (${ids}) AND rarity_key IS DISTINCT FROM ${chosen}`, values)));
    if (result.rowCount) fortcardsSiteImages.wake();
    return { updated: result.rowCount ?? 0, changeId };
  }

  /** O que o site precisa para os nomes, os filtros e o desenho dos cards. */
  forSite() {
    return RARITY_KEYS.map((key) => {
      const { name, glow, base, deep, line } = rarityStyle(key);
      return { key, name, glow, base, deep, line };
    });
  }
}

export const fortcardsRarities = new FortcardsRarities();
