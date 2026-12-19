/**
 * Formatos prontos (Fabric.js 7.4.0) para cada saída de imagem do FortMe.
 * Garantidos automaticamente no banco e carregáveis no editor visual do painel.
 */
export interface DefaultRenderTemplate {
  code: string;
  name: string;
  width: number;
  height: number;
  canvas: Record<string, unknown>;
}

const FABRIC_VERSION = '7.4.0';

const rect = (
  name: string,
  left: number,
  top: number,
  width: number,
  height: number,
  fill: string,
  extra: Record<string, unknown> = {},
) => ({
  type: 'Rect',
  version: FABRIC_VERSION,
  originX: 'center',
  originY: 'center',
  left,
  top,
  width,
  height,
  fill,
  stroke: null,
  strokeWidth: 0,
  rx: 0,
  ry: 0,
  opacity: 1,
  visible: true,
  customName: name,
  customType: 'static_shape',
  bindField: null,
  ...extra,
});

const textbox = (
  name: string,
  bindField: string | null,
  text: string,
  left: number,
  top: number,
  width: number,
  fontSize: number,
  fill: string,
  extra: Record<string, unknown> = {},
) => ({
  type: 'Textbox',
  version: FABRIC_VERSION,
  originX: 'center',
  originY: 'center',
  left,
  top,
  width,
  text,
  fontFamily: 'Lilita One',
  fontSize,
  lineHeight: 1.16,
  textAlign: 'center',
  fill,
  stroke: '#0b0716',
  strokeWidth: 2,
  opacity: 1,
  visible: true,
  customName: name,
  customType: bindField ? 'dynamic_text' : 'static_text',
  bindField,
  ...extra,
});

const boundImage = (
  name: string,
  bindField: string,
  left: number,
  top: number,
  width: number,
  height: number,
  customType: 'background_layer' | 'dynamic_image',
  imageFit: 'livre' | 'cover' | 'contain' = customType === 'background_layer' ? 'cover' : 'livre',
) => ({
  type: 'Image',
  version: FABRIC_VERSION,
  originX: 'center',
  originY: 'center',
  left,
  top,
  width,
  height,
  scaleX: 1,
  scaleY: 1,
  src: '',
  opacity: 1,
  visible: true,
  customName: name,
  customType,
  bindField,
  imageFit,
});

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
  {
    code: 'fortme_skin',
    name: 'Skin do Dia (/fortme, /fortgirl, /jonesyme)',
    width: 600,
    height: 900,
    canvas: {
      version: FABRIC_VERSION,
      objects: [
        rect('Fundo base', 300, 450, 600, 900, '#120826', { customType: 'background_layer' }),
        rect('Moldura', 300, 450, 560, 860, 'transparent', { stroke: '#8b5cf6', strokeWidth: 6, rx: 28, ry: 28 }),
        rect('Faixa do comando', 300, 74, 460, 64, 'rgba(139, 92, 246, 0.25)', { stroke: '#a78bfa', strokeWidth: 2, rx: 16, ry: 16 }),
        textbox('Comando', 'skin.command', 'FORTME DO DIA', 300, 74, 430, 30, '#e9d5ff'),
        boundImage('Arte da skin', 'skin.image', 300, 430, 500, 560, 'dynamic_image', 'livre'),
        rect('Rodapé', 300, 790, 512, 130, 'rgba(11, 7, 22, 0.88)', { stroke: '#6d28d9', strokeWidth: 2, rx: 20, ry: 20 }),
        textbox('Nome da skin', 'skin.name', 'Cavaleiro Negro', 300, 765, 470, 36, '#ffffff'),
        textbox('Legenda', 'skin.text', 'Sua skin do dia na comunidade FNBR!', 300, 818, 470, 20, '#c4b5fd', { strokeWidth: 0 }),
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

export function defaultTemplateByCode(code: string): DefaultRenderTemplate | undefined {
  return FORTME_DEFAULT_TEMPLATES.find((template) => template.code === code);
}
