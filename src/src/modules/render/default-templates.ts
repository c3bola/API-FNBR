import { AWARDS_SKIN } from './awards-card.template';
import { ELEMENTARIO_COLLECTION } from './elementario-collection.template';
import { FORTCARDS_DEFAULT_TEMPLATES } from './fortcards.templates';
import { LOJAFORTNITE_DEFAULT_TEMPLATES } from './lojafortnite.templates';
import { LOJARL_DEFAULT_TEMPLATES } from './lojarl.templates';
import { SKIN_COMBO } from './skin-combo.template';
import { SKIN_COMBO_SET } from './skin-combo-set.template';
import { boundImage, FABRIC_VERSION, rect, textbox } from './template-parts';

/**
 * Formatos prontos (Fabric.js 7.4.0) para cada saída de imagem do FortMe.
 * Garantidos automaticamente no banco e carregáveis no editor visual do painel.
 */
export interface DefaultRenderTemplate {
  code: string;
  name: string;
  /** Variação de outro modelo: recebe os mesmos dados dele e aparece nos mesmos comandos. */
  baseCode?: string;
  /** Mudou o padrão: a versão publicada que ainda é um padrão anterior, sem edição, é trocada por este. */
  revision?: number;
  /** Só no bot original: as cópias não recebem este modelo. */
  originalOnly?: boolean;
  width: number;
  height: number;
  canvas: Record<string, unknown>;
}

export const FORTME_DEFAULT_TEMPLATES: DefaultRenderTemplate[] = [
  {
    code: 'elemental_card',
    name: 'Card do Elemental (/sprite, /elementais, /ajuda)',
    width: 600,
    height: 900,
    canvas: {
      version: FABRIC_VERSION,
      objects: [
        boundImage('Fundo da categoria', 'elemental.background', 300, 450, 600, 900, 'background_layer', 'cover'),
        rect('Moldura externa', 300, 450, 560, 860, 'transparent', { stroke: '#a855f7', strokeWidth: 6, rx: 28, ry: 28 }),
        rect('Painel superior', 300, 82, 512, 92, 'rgba(11, 7, 22, 0.82)', { stroke: '#7c3aed', strokeWidth: 2, rx: 18, ry: 18 }),
        textbox('Nome do elemental', 'elemental.name', 'Sparky', 300, 68, 480, 44, '#ffffff'),
        textbox('Categoria', 'elemental.category', 'Lendário', 300, 108, 460, 22, '#facc15', { strokeWidth: 1 }),
        boundImage('Arte do elemental', 'elemental.sprite', 300, 385, 440, 440, 'dynamic_image', 'livre'),
        rect('Painel de informações', 300, 742, 512, 232, 'rgba(11, 7, 22, 0.86)', { stroke: '#4c1d95', strokeWidth: 2, rx: 22, ry: 22 }),
        textbox('Local', 'elemental.location', 'Fazenda Frenética', 300, 662, 468, 22, '#e9d5ff', { strokeWidth: 1 }),
        textbox('Custo', 'elemental.cost', '1.500', 175, 706, 210, 22, '#fde047', { strokeWidth: 1 }),
        textbox('Chance', 'elemental.chance', '2,5%', 425, 706, 210, 22, '#86efac', { strokeWidth: 1 }),
        textbox('Descrição', 'elemental.description', 'Um elemental que aparece quando a tempestade fecha.', 300, 785, 468, 20, '#d1d5db', { strokeWidth: 0 }),
      ],
    },
  },
  SKIN_COMBO,
  SKIN_COMBO_SET,
  { ...AWARDS_SKIN, originalOnly: true },
  ELEMENTARIO_COLLECTION,
  {
    // A mesma montagem dos cards antigos: fundo, skin, degradê e moldura da raridade.
    code: 'fortme_skin',
    name: 'Skin do Dia (/fortme, /fortgirl, /jonesyme)',
    width: 822,
    height: 1122,
    canvas: {
      version: FABRIC_VERSION,
      objects: [
        boundImage('Fundo da raridade', 'skin.background', 411, 561, 822, 1122, 'background_layer', 'cover'),
        boundImage('Arte da skin', 'skin.image', 411, 590, 822, 1000, 'dynamic_image'),
        boundImage('Degradê da raridade', 'skin.gradient', 411, 561, 822, 1122, 'dynamic_image', 'stretch'),
        boundImage('Moldura da raridade', 'skin.frame', 411, 561, 822, 1122, 'dynamic_image', 'stretch'),
        textbox('Comando', 'skin.command', 'FORTME DO DIA', 411, 52, 440, 36, '#ffffff', { strokeWidth: 0 }),
        textbox('Capítulo e temporada', 'skin.season', 'C1\nT6', 90, 92, 130, 54, '#ffffff', { strokeWidth: 0, lineHeight: 0.9 }),
        textbox('Nome da skin', 'skin.name', 'Cavaleiro Negro', 411, 925, 740, 76, '#ffffff', { strokeWidth: 0 }),
        textbox('Legenda', 'skin.text', 'Sua skin do dia na comunidade FNBR!', 411, 1006, 700, 28, '#ffffff', { strokeWidth: 0, opacity: 0.9 }),
      ],
    },
  },
  {
    code: 'tryhardme_card',
    name: 'Nível TryHard (/tryhardme)',
    width: 600,
    height: 900,
    canvas: {
      version: FABRIC_VERSION,
      objects: [
        rect('Fundo base', 300, 450, 600, 900, '#140924', { customType: 'background_layer' }),
        rect('Moldura', 300, 450, 560, 860, 'transparent', { stroke: '#f59e0b', strokeWidth: 6, rx: 28, ry: 28 }),
        textbox('Título', null, 'NÍVEL TRY HARD', 300, 78, 500, 42, '#fde047'),
        boundImage('Arte TryHard / Banana', 'tryhard.image', 300, 385, 440, 440, 'dynamic_image', 'livre'),
        rect('Painel resultado', 300, 735, 512, 210, 'rgba(11, 7, 22, 0.88)', { stroke: '#f59e0b', strokeWidth: 2, rx: 22, ry: 22 }),
        textbox('Porcentagem TryHard', 'tryhard.percentage', '87% Try Hard', 300, 685, 470, 48, '#facc15'),
        textbox('Porcentagem Embananado', 'tryhard.banana', '13% Embananado', 300, 745, 470, 28, '#fef08a', { strokeWidth: 1 }),
        textbox('Jogador', 'tryhard.user', 'Colecionador', 300, 800, 470, 24, '#e5e7eb', { strokeWidth: 0 }),
      ],
    },
  },
  {
    code: 'garden_cover',
    name: 'Capa do Jardim (/jardim)',
    width: 900,
    height: 600,
    canvas: {
      version: FABRIC_VERSION,
      objects: [
        boundImage('Capa do Jardim', 'garden.cover', 450, 300, 900, 600, 'background_layer', 'cover'),
        rect('Moldura', 450, 300, 864, 564, 'transparent', { stroke: '#22c55e', strokeWidth: 5, rx: 24, ry: 24 }),
        rect('Faixa inferior', 450, 475, 824, 175, 'rgba(9, 13, 24, 0.86)', { stroke: '#4ade80', strokeWidth: 2, rx: 20, ry: 20 }),
        textbox('Título', null, 'JARDIM DOS ELEMENTAIS', 450, 422, 780, 34, '#86efac'),
        textbox('Colecionador', 'garden.user', 'C3bola', 450, 466, 780, 32, '#ffffff'),
        textbox('Temporada', 'garden.season', 'Temporada Atual', 240, 520, 360, 22, '#fde047', { strokeWidth: 1 }),
        textbox('Resumo', 'garden.stats', '18/18 · 10 dominados · 12 ajudas', 650, 520, 420, 22, '#e5e7eb', { strokeWidth: 1 }),
      ],
    },
  },
  {
    code: 'elemental_mosaic',
    name: 'Mosaico da Coleção (/colecao, /faltam)',
    width: 1200,
    height: 900,
    canvas: {
      version: FABRIC_VERSION,
      objects: [
        rect('Fundo do mosaico', 600, 450, 1200, 900, '#0f071f', { customType: 'background_layer' }),
        rect('Moldura externa', 600, 450, 1160, 860, 'transparent', { stroke: '#8b5cf6', strokeWidth: 6, rx: 28, ry: 28 }),
        rect('Painel do cabeçalho', 600, 96, 1100, 118, 'rgba(17, 10, 38, 0.82)', { stroke: '#6d28d9', strokeWidth: 2, rx: 20, ry: 20 }),
        textbox('Cabeçalho', 'mosaic.title', 'COLEÇÃO DE ELEMENTAIS', 430, 76, 700, 42, '#ffffff', { textAlign: 'left' }),
        textbox('Subtítulo', 'mosaic.subtitle', 'Temporada ativa · FortMeBot', 430, 122, 700, 22, '#c4b5fd', { strokeWidth: 1, textAlign: 'left' }),
        textbox('Progresso', 'mosaic.progress', '12/24 · 50%', 980, 96, 260, 34, '#fde047', { textAlign: 'right' }),
        rect('Área dos Elementais', 600, 514, 1100, 676, 'rgba(139, 92, 246, 0.12)', {
          stroke: '#a855f7',
          strokeWidth: 2,
          rx: 18,
          ry: 18,
          customType: 'mosaic_grid',
          bindField: 'mosaic.grid',
        }),
      ],
    },
  },
];

/** Modelos padrão de cada bot original. As cópias recebem os do bot de origem. */
export const DEFAULT_TEMPLATES: Record<string, DefaultRenderTemplate[]> = {
  fortme: FORTME_DEFAULT_TEMPLATES,
  fortcards: FORTCARDS_DEFAULT_TEMPLATES,
  lojarl: LOJARL_DEFAULT_TEMPLATES,
  lojafortnite: LOJAFORTNITE_DEFAULT_TEMPLATES,
};

export function defaultTemplateByCode(code: string): DefaultRenderTemplate | undefined {
  return Object.values(DEFAULT_TEMPLATES).flat().find((template) => template.code === code);
}
