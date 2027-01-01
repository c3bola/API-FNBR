/** Uma proporção do jogo que o painel pode mudar. Só muda o desenho: o que encosta no personagem é regra (`playerSize`, `hazardSize`). */
export interface LayoutSlot { key: string; group: string; label: string; hint: string; unit: '%' | 'px'; default: number; min: number; max: number; step: number }

const size = (group: string, key: string, label: string, hint = '', [min, max] = [50, 200]): LayoutSlot => ({ key, group, label, hint, unit: '%', default: 100, min, max, step: 5 });
const number = (group: string, key: string, label: string, unit: '%' | 'px', usual: number, [min, max]: [number, number], hint = ''): LayoutSlot => ({ key, group, label, hint, unit, default: usual, min, max, step: 1 });
const DRAWING = 'Só o desenho: o alcance continua o mesmo.';

/** Na ordem do painel. Uma proporção nova entra aqui e em `elementario/src/games`, que a lê pela chave: o painel a mostra sozinho. */
export const LAYOUT_SLOTS: LayoutSlot[] = [
  size('Menu', 'menu-title', 'Título ou logo'),
  size('Menu', 'menu-hero', 'Personagem', 'Com a ilha embaixo dele.', [50, 180]),
  size('Menu', 'menu-purse', 'Pontos da pessoa', 'No alto, à esquerda.', [60, 180]),
  size('Menu', 'menu-cards', 'Cartões do ranking', '', [60, 160]),
  size('Menu', 'menu-play', 'Botão de jogar', '', [60, 180]),
  size('Menu', 'menu-playWidth', 'Largura do botão de jogar', 'Sem mudar a altura nem a letra.', [60, 200]),
  size('Rodapé do menu', 'foot-icon', 'Ícones dos botões', 'Loja, elementais, ranking e os outros.', [60, 160]),
  size('Rodapé do menu', 'foot-name', 'Nome dos botões', '', [60, 180]),
  number('Rodapé do menu', 'foot-gap', 'Espaço a mais entre os botões', 'px', 0, [0, 30]),
  size('Rodapé do menu', 'foot-code', 'Código de apoiador', '', [60, 200]),
  number('Rodapé do menu', 'foot-bottom', 'Distância do fim da tela', 'px', 0, [0, 80], 'Em zero, o bloco encosta no pé da tela.'),
  number('Rodapé do menu', 'foot-shade', 'Fundo escuro', '%', 70, [0, 100], 'Em zero, os botões ficam direto sobre o cenário.'),
  size('Placar e avisos', 'race-hud', 'Placar e poderes', '', [50, 180]),
  size('Placar e avisos', 'race-combo', 'Sequência', '', [50, 180]),
  size('Placar e avisos', 'race-notice', 'Avisos no meio da tela', 'Elemental, fase, prêmio e recorde.', [50, 160]),
  size('Placar e avisos', 'race-count', 'Contagem 3, 2, 1', '', [40, 160]),
  size('Placar e avisos', 'race-icons', 'Botões do alto', 'Pausa, som, ajustes e tela cheia.', [70, 170]),
  size('Tela da derrota', 'end-title', 'Faixa do título', 'Fim da corrida, ou novo recorde.', [50, 170]),
  size('Tela da derrota', 'end-score', 'Placar da corrida', '', [50, 180]),
  size('Tela da derrota', 'end-facts', 'Metros, moedas e elementais', 'A linha embaixo do placar.', [70, 180]),
  size('Tela da derrota', 'end-sum', 'De onde veio o placar', 'Distância, coleta e estilo.', [60, 170]),
  size('Tela da derrota', 'end-badges', 'Prêmios, missões e feitos', '', [60, 170]),
  size('Tela da derrota', 'end-gain', 'Pontos ganhos', '', [60, 180]),
  size('Tela da derrota', 'end-actions', 'Botões', 'Jogar de novo, ver o ranking e compartilhar.', [60, 160]),
  number('Tela da derrota', 'end-gap', 'Espaço entre as partes', 'px', 10, [0, 40]),
  size('Botões de pular e deslizar', 'pad-size', 'Tamanho', 'É o ponto de partida: cada pessoa ainda muda o tamanho, a transparência e o lugar em Ajustes, no jogo.', [60, 200]),
  number('Botões de pular e deslizar', 'pad-opacity', 'Visibilidade', '%', 100, [20, 100], 'Quanto menor, mais transparente.'),
  number('Botões de pular e deslizar', 'pad-side', 'Distância da lateral', 'px', 18, [0, 140]),
  number('Botões de pular e deslizar', 'pad-bottom', 'Distância do pé da tela', 'px', 18, [0, 260]),
  size('Câmera', 'view-camera', 'Distância da câmera', 'Maior, mostra mais pista e deixa tudo menor.', [70, 160]),
  number('Câmera', 'view-playerTall', 'Personagem na largura, com o celular em pé', '%', 27, [14, 45], 'Quanto menor, mais pista à frente.'),
  number('Câmera', 'view-playerWide', 'Personagem na largura, na tela deitada', '%', 31, [14, 50]),
  number('Câmera', 'view-groundTall', 'Altura do chão, com o celular em pé', '%', 67, [50, 85], 'Medida a partir do alto: quanto maior, mais embaixo.'),
  number('Câmera', 'view-groundWide', 'Altura do chão, na tela deitada', '%', 76, [55, 90]),
  size('Peças da pista', 'draw-coin', 'Moedas', DRAWING),
  size('Peças da pista', 'draw-elemental', 'Elementais', `${DRAWING} O tamanho de cada um fica em Elementais.`, [50, 170]),
  size('Peças da pista', 'draw-letter', 'Letras de FORTCARDS', DRAWING),
  size('Peças da pista', 'draw-gear', 'Itens de velocidade', DRAWING),
  size('Peças da pista', 'draw-prize', 'Prêmios', DRAWING),
  size('Peças da pista', 'draw-prop', 'Trampolins e esteiras', DRAWING, [60, 160]),
  size('Peças da pista', 'draw-gate', 'Portais', DRAWING, [60, 150]),
  size('Peças da pista', 'draw-decor', 'Enfeites do chão', 'Árvores, pedras e o que mais fica sobre as ilhas.'),
  size('Peças da pista', 'draw-parachute', 'Paraquedas', ''),
  size('Peças da pista', 'draw-card', 'Card do voo', DRAWING),
  size('Subida do segredo', 'climb-view', 'Distância da câmera', 'Maior, mostra mais altura e deixa tudo menor.', [70, 160]),
  number('Subida do segredo', 'climb-feetTall', 'Altura do personagem, com o celular em pé', '%', 68, [45, 88], 'Medida a partir do alto: quanto maior, mais embaixo.'),
  number('Subida do segredo', 'climb-feetWide', 'Altura do personagem, na tela deitada', '%', 74, [45, 90]),
  size('Subida do segredo', 'climb-player', 'Personagem da pessoa', DRAWING),
  size('Subida do segredo', 'climb-owner', 'Personagem do segredo', DRAWING, [50, 220]),
  size('Subida do segredo', 'climb-thrown', 'O que ele joga', DRAWING, [60, 160]),
  size('Subida do segredo', 'climb-marks', 'Números da altura', 'As marcas a cada 10 metros.', [50, 180]),
];
const BY_KEY = new Map(LAYOUT_SLOTS.map((slot) => [slot.key, slot]));

/** Só o que é diferente do original, e dentro do limite: uma proporção que deixou de existir sai sozinha. */
export const changedLayout = (layout: unknown): Record<string, number> => Object.fromEntries(Object.entries(layout && typeof layout === 'object' ? layout : {}).filter((entry): entry is [string, number] => {
  const slot = BY_KEY.get(entry[0]);
  return !!slot && Number.isFinite(entry[1]) && entry[1] !== slot.default && entry[1] >= slot.min && entry[1] <= slot.max;
}));
/** Todas, com as trocas do painel: o site não repete os números originais. */
export const layoutOf = (changes: Record<string, number>): Record<string, number> => Object.fromEntries(LAYOUT_SLOTS.map((slot) => [slot.key, changes[slot.key] ?? slot.default]));
export function layoutProblem(layout: Record<string, number>): string | null {
  for (const [key, value] of Object.entries(layout)) {
    const slot = BY_KEY.get(key);
    if (!slot) return `A proporção ${key} não existe neste jogo.`;
    if (!(value >= slot.min && value <= slot.max)) return `${slot.label}: vai de ${slot.min} a ${slot.max} ${slot.unit}.`;
  }
  return null;
}
