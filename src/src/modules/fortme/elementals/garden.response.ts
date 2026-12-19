import { html } from '../fortme.session';
import { fill, ResponseVariant, Values } from '../../resources/command-response';

export interface GardenSeason { code: string; name?: string; available: number; owned: number; dominated: number }
export interface GardenData {
  /** Já escapado para HTML, como `mention`. */
  name: string;
  seasons: GardenSeason[];
  current: { code: string; name: string };
  helps: number;
  isVip: boolean;
}

export const GARDEN_ROW = '{{medal}} {{season_code}}: {{bar}} {{owned}}/{{total}}';
export const GARDEN_TEXT = 'Jardim dos elementais de <b>{{name}}</b>\n\n{{season_rows}}\n\n'
  + '<b>{{name}}</b> dominou {{dominated}} elementais e ajudou {{helps}} vez(es) na temporada {{season_name}}.\n\n{{club_invite}}';
const CLUB_INVITE = '<blockquote>Quer personalizar a capa do seu Jardim? Entre no Clubinho Fortnite Brasil!</blockquote>';

export function seasonMedal({ available, owned, dominated }: GardenSeason): string {
  if (!available) return '🏅';
  if (owned === available) return dominated === available ? '🏆' : '🥇';
  const percentage = (owned / available) * 100;
  return percentage >= 80 ? '🥈' : percentage >= 70 ? '🥉' : '🏅';
}

function rowValues(season: GardenSeason): Values {
  const filled = season.available ? Math.round((season.owned / season.available) * 10) : 0;
  const bar = '█'.repeat(filled) + '░'.repeat(10 - filled);
  const code = html(season.code);
  return {
    medal: seasonMedal(season), season_code: code, season_name: html(season.name ?? season.code), bar,
    owned: season.owned, total: season.available, dominated: season.dominated,
    // Nomes usados no bot antigo.
    short_sesson: code, loadbar: bar, min_value: season.owned, max_value: season.available,
  };
}

/** Valores da legenda. Coletados e dominados são contagens diferentes e têm variáveis próprias. */
export function gardenValues({ name, seasons, current, helps, isVip }: GardenData, rowText?: string | null): Values {
  const season = seasons.find((row) => row.code === current.code);
  const dominated = season?.dominated ?? 0;
  const seasonName = html(current.name);
  return {
    name, season_rows: seasons.map((row) => fill(rowText?.trim() || GARDEN_ROW, rowValues(row))).join('\n') || 'Nenhuma temporada cadastrada.',
    season_name: seasonName, dominated, helps, owned: season?.owned ?? 0, total: season?.available ?? 0, club_invite: isVip ? '' : CLUB_INVITE,
    sesson_name: seasonName, current_sesson_king: dominated,
  };
}

const seasons = (owned: number, dominated = 0, available = 100): GardenSeason[] => [
  { code: 'C6T4', name: 'Capítulo 6 · Temporada 4', available: 30, owned: 30, dominated: 30 }, { code: 'C7T1', name: 'Capítulo 7 · Temporada 1', available, owned, dominated },
];
const SCENARIOS: Record<string, { seasons: GardenSeason[]; isVip: boolean }> = {
  member: { seasons: seasons(72, 20), isVip: false }, club: { seasons: seasons(72, 20), isVip: true }, low: { seasons: seasons(69), isVip: false },
  silver: { seasons: seasons(80, 41), isVip: false }, complete: { seasons: seasons(100, 60), isVip: true }, dominated: { seasons: seasons(100, 100), isVip: true },
  empty: { seasons: seasons(0, 0, 0), isVip: false }, none: { seasons: [], isVip: false },
};
const SCENARIO_NAMES: Record<string, string> = {
  member: 'Membro comum', club: 'Assinante ou administrador', low: '69% coletado', silver: '80% coletado', complete: 'Tudo coletado', dominated: 'Tudo dominado',
  empty: 'Temporada sem elementais', none: 'Nenhuma temporada',
};

/** Amostra anônima. As linhas usam o texto do rascunho. */
export const gardenScenario = (code: string, rowText?: string | null): Values => {
  const { seasons: rows, isVip } = SCENARIOS[code] ?? SCENARIOS.member;
  return gardenValues({ name: 'Ana', seasons: rows, current: { code: 'C7T1', name: 'Capítulo 7 · Temporada 1' }, helps: 4, isVip }, rowText);
};

export const GARDEN_VARIANT: ResponseVariant = {
  code: 'main', name: 'Resposta', defaultText: GARDEN_TEXT,
  variables: [
    { tag: 'name', name: 'Nome da pessoa, sem link', example: 'Ana' },
    { tag: 'season_rows', name: 'Progresso de cada temporada', example: '🥉 C7T1: ███████░░░ 72/100' },
    { tag: 'season_name', name: 'Temporada ativa', example: 'Capítulo 7 · Temporada 1' },
    { tag: 'owned', name: 'Coletados na temporada ativa', example: '72' },
    { tag: 'total', name: 'Total da temporada ativa', example: '100' },
    { tag: 'dominated', name: 'Dominados na temporada ativa', example: '20' },
    { tag: 'helps', name: 'Ajudas dadas na temporada ativa', example: '4' },
    { tag: 'club_invite', name: 'Convite do Clubinho (vazio para assinantes)', example: 'Entre no Clubinho' },
  ],
  scenarios: Object.keys(SCENARIOS).map((code) => ({ code, name: SCENARIO_NAMES[code], values: gardenScenario(code) })),
};
