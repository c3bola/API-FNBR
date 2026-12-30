import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../../shared/http';
import { canReceive, receiverOf } from './fortcards.audiences';
import { FORTCARDS_BOT } from './fortcards.config';

/** `at`: cards diferentes que abrem o nível. */
export interface LevelStep { name: string; at: number }
/** `percent`: parte dos cards da temporada que abre o nível, porque elas têm tamanhos diferentes. */
export interface SeasonStep { name: string; percent: number }
/** Uma temporada fora da regra comum: sem nível ou com os próprios. `levels` vazio segue os de todas. */
export interface SeasonException { chapter: number; season: string; isHidden: boolean; levels: SeasonStep[] }
export interface AlbumLevels {
  isEnabled: boolean;
  showCollection: boolean;
  levels: LevelStep[];
  seasons: { isEnabled: boolean; levels: SeasonStep[]; exceptions: SeasonException[] };
}

/** Os originais. Contar cards, e não a parte da coleção, faz as skins novas do jogo não derrubarem o nível de ninguém. */
export const DEFAULT_LEVELS: AlbumLevels = {
  isEnabled: true, showCollection: true,
  levels: [
    { name: 'Novato', at: 0 }, { name: 'Iniciante', at: 10 }, { name: 'Explorador', at: 25 }, { name: 'Caçador de skins', at: 50 }, { name: 'Colecionador', at: 100 },
    { name: 'Especialista', at: 200 }, { name: 'Veterano', at: 350 }, { name: 'Elite', at: 600 }, { name: 'Mestre', at: 1000 }, { name: 'Grão-mestre', at: 1500 },
  ],
  seasons: { isEnabled: false, levels: [{ name: 'Começando', percent: 0 }, { name: 'Bronze', percent: 25 }, { name: 'Prata', percent: 50 }, { name: 'Ouro', percent: 75 }, { name: 'Completa', percent: 100 }], exceptions: [] },
};

/** O que há de errado numa lista de níveis, ou `null`. */
function problem(names: string[], values: number[], where: string): string | null {
  if (!names.length) return `${where}: crie pelo menos um nível.`;
  if (names.some((name) => !name.trim())) return `${where}: dê um nome a cada nível.`;
  if (values[0] !== 0) return `${where}: o primeiro nível precisa começar em zero.`;
  return values.some((value, index) => index > 0 && value <= values[index - 1]) ? `${where}: cada nível precisa pedir mais que o anterior.` : null;
}

function check({ levels, seasons }: AlbumLevels): string | null {
  const ofSeason = (steps: SeasonStep[], where: string) => problem(steps.map(({ name }) => name), steps.map(({ percent }) => percent), where);
  const own = seasons.exceptions.filter((item) => item.levels.length).map((item) => ofSeason(item.levels, `Capítulo ${item.chapter}, temporada ${item.season}`));
  const keys = seasons.exceptions.map(({ chapter, season }) => `${chapter}/${season}`);
  return problem(levels.map(({ name }) => name), levels.map(({ at }) => at), 'Níveis do álbum') ?? ofSeason(seasons.levels, 'Níveis por temporada') ?? own.find(Boolean)
    ?? (new Set(keys).size !== keys.length ? 'A mesma temporada apareceu duas vezes.' : null);
}

/** Nada salvo vale os originais. */
export async function readLevels(): Promise<AlbumLevels> {
  return (await pool.query(`SELECT config_data->'albumLevels' AS levels FROM bot_engine.tb_bot WHERE id_bot = $1`, [FORTCARDS_BOT])).rows[0]?.levels ?? DEFAULT_LEVELS;
}

export async function saveLevels(input: AlbumLevels): Promise<{ current: AlbumLevels; original: AlbumLevels }> {
  const wrong = check(input);
  if (wrong) throw new HttpError(400, wrong);
  const named = <T extends { name: string }>(steps: T[]) => steps.map((step) => ({ ...step, name: step.name.trim() }));
  const { seasons } = input;
  const levels: AlbumLevels = {
    ...input, levels: named(input.levels),
    // Uma exceção que não muda nada não precisa ficar guardada.
    seasons: { ...seasons, levels: named(seasons.levels), exceptions: seasons.exceptions.filter((item) => item.isHidden || item.levels.length).map((item) => ({ ...item, levels: named(item.levels) })) },
  };
  const saved = await pool.query(
    `UPDATE bot_engine.tb_bot SET config_data = config_data || jsonb_build_object('albumLevels', $2::jsonb), updated_at = NOW() WHERE id_bot = $1`, [FORTCARDS_BOT, JSON.stringify(levels)]);
  if (!saved.rowCount) throw new HttpError(404, 'O FortCards não está cadastrado.');
  return { current: levels, original: DEFAULT_LEVELS };
}

/** O nível de quem tem `cards` cards diferentes, contando os que já saíram dos pacotinhos. */
export function albumLevel(cards: number, levels: LevelStep[] = DEFAULT_LEVELS.levels) {
  const level = Math.max(1, levels.filter(({ at }) => cards >= at).length);
  const { name, at } = levels[level - 1];
  return { level, name, levels: levels.length, from: at, next: levels[level] ?? null };
}

/** Os níveis de uma temporada em número de cards. Numa temporada pequena, os que caem no mesmo número viram um só, o mais alto. */
export function seasonSteps(steps: SeasonStep[], available: number): LevelStep[] {
  const counted = steps.map(({ name, percent }) => ({ name, at: Math.ceil((percent * available) / 100) }));
  return counted.filter(({ at }, index) => counted[index + 1]?.at !== at);
}

/** O nível da pessoa em cada temporada. Só contam os cards que ela pode receber ou já tem: ninguém fica preso por uma skin do Clube. */
export async function seasonLevels(userId: string) {
  const { seasons } = await readLevels();
  if (!seasons.isEnabled) return [];
  const { isClub, plans } = await receiverOf(userId);
  const { rows } = await pool.query<{ chapter: number; season: string; owned: number; available: number }>(
    `SELECT c.intro_chapter AS chapter, c.intro_season AS season, COUNT(a.fk_id_card)::int AS owned, COUNT(*)::int AS available
     FROM gamification.tb_fortcards_card k JOIN cosmetics.tb_cosmetic c ON c.id_cosmetic = k.fk_id_cosmetic
     LEFT JOIN gamification.tb_fortcards_album a ON a.fk_id_card = k.id_card AND a.fk_id_user = $1::uuid
     WHERE k.status = 'available' AND c.intro_chapter > 0 AND c.intro_season IS NOT NULL AND (a.fk_id_card IS NOT NULL OR ${canReceive('$1::uuid', isClub ? 'TRUE' : 'FALSE', '$2::int[]')})
     GROUP BY 1, 2 ORDER BY 1 DESC, MIN(c.added_at) DESC NULLS LAST, 2`, [userId, plans]);
  return rows.flatMap((row) => {
    const own = seasons.exceptions.find((item) => item.chapter === row.chapter && item.season === row.season);
    return own?.isHidden ? [] : [{ ...row, ...albumLevel(row.owned, seasonSteps(own?.levels.length ? own.levels : seasons.levels, row.available)) }];
  });
}
