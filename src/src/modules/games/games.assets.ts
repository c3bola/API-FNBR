import { ELEMENTAL_KEYS } from './engine';
import { COINS } from '../fortcards/fortcards.config';
import { BIOME_KEYS, CHARACTER_KEYS, DEFAULT_CONFIG, FIXED, GameConfig, GameSprite, LayerMotion } from './games.config';

/** Arquivos que vêm com a API (`public/games`), recortados por `scripts/pack-infinito-assets.py`. */
const BASE = '/uploads/games/infinito';
export const DEFAULT_COVER = `${BASE}/capa.jpg`;
/** Na medida que o BotFather exige. */
export const TELEGRAM_COVER = `${BASE}/capa-telegram.jpg`;

export type AssetKind = 'image' | 'audio';
/** Uma imagem ou um som que o painel pode trocar. Sem `defaultUrl`, o jogo desenha ou toca algo próprio. */
export interface AssetSlot { key: string; group: string; label: string; kind: AssetKind; hint: string; defaultUrl: string | null;
  /** A imagem pode ser fixa ou animada: é assim que a original é desenhada. */ sprite: GameSprite | null; /** Medida recomendada da imagem fixa, ou de cada quadro. */ frame: { width: number; height: number } | null;
  /** Aceita um ajuste em `sizes`. */ canResize: boolean }
type Slot = Omit<AssetSlot, 'sprite' | 'frame' | 'canResize'>;
/** Uma peça que pode ser fixa ou animada. */
type Piece = [slot: string, label: string, width: number, height: number, hint: string];

export const BIOME_NAMES: Record<string, string> = { floresta: 'Floresta', deserto: 'Deserto', gelo: 'Gelo', vazio: 'Vazio', tecnologia: 'Tecnologia' };
const PLATFORM = 'Fundo transparente. A linha em que se pisa fica a 44 px do topo.';
const SCENE: [slot: string, label: string, hint: string][] = [
  ['platform-s', 'Plataforma pequena', `104 × 156 px. ${PLATFORM} É a das escadas, das pedras soltas e da ponte que cai.`], ['platform-m', 'Plataforma média', `134 × 156 px. ${PLATFORM} É a das ilhas pequenas, do menu e das ilhas ao longe.`],
  ['platform-l', 'Plataforma', `241 × 156 px. ${PLATFORM} É a mais usada: o meio se repete espelhado até o comprimento da ilha.`],
];
const GROUNDED = 'Transparente, apoiado na borda de baixo.';
const PIECES: Piece[] = [
  ['hazard-low', 'Obstáculo baixo', 256, 192, GROUNDED], ['hazard-tall', 'Obstáculo alto', 192, 256, GROUNDED], ['decor-1', 'Enfeite 1', 256, 256, `${GROUNDED} Não machuca.`], ['decor-2', 'Enfeite 2', 256, 256, `${GROUNDED} Não machuca.`],
];
/** O que o jogo desenha sozinho enquanto não tem arquivo, e cada cenário pode ter o seu. */
const EXTRAS: Piece[] = [
  ['spring', 'Trampolim', 256, 256, `${GROUNDED} Animado, fica parado no 1º quadro e passa os outros uma vez, quando alguém pula.`], ['pad', 'Esteira de turbo', 384, 128, 'Transparente, apoiada na borda de baixo, com setas para a direita.'],
  ['mine', 'Perigo do alto', 256, 256, 'Transparente, centralizado. Quem pula bate nele.'], ['drone', 'Perigo que sobe e desce', 256, 256, 'Transparente, centralizado.'],
  ['bar', 'Barra para deslizar', 320, 256, 'Transparente, centralizada. Fica na altura do peito: quem desliza passa por baixo.'],
  ['roller', 'Perigo que rola', 256, 256, 'Redondo e transparente: o jogo já o gira.'], ['gate', 'Portal da fase', 384, 512, 'Transparente, apoiado na borda de baixo, com o meio aberto.'],
];
const uiSlots = (): [key: string, label: string][] => [['coin', 'Moeda da corrida'], ['coupon', `${COINS.coupon.label}: na loja e na pista`], ['star', `${COINS.star.label}: na loja e na pista`], ['vbuck', `${COINS.vbuck.plural}: na loja`],
  ['card', 'Card: na pista'],
  ['medal-1', 'Medalha do 1º lugar'], ['medal-2', 'Medalha do 2º lugar'], ['medal-3', 'Medalha do 3º lugar'], ['points', 'Pontos da loja']];
/** As molduras e os botões são cortados em nove partes: os cantos ficam do tamanho certo e o meio estica. */
const FRAMES: [key: string, label: string, hint: string][] = [
  ['button-green', 'Botão principal', '270 × 92 px, com cantos de até 24 px.'], ['button-blue', 'Botão azul', '270 × 92 px, com cantos de até 24 px.'], ['button-gold', 'Botão de compra', '270 × 92 px, com cantos de até 24 px.'],
  ['button-purple', 'Botão secundário', '270 × 92 px, com cantos de até 24 px.'],
  ['panel', 'Moldura dos quadros', '250 × 440 px, com cantos de até 24 px.'], ['card-gold', 'Carta à venda', '166 × 220 px, com o botão do preço embaixo.'], ['card-blue', 'Carta comum', '166 × 220 px, com o botão embaixo.'],
  ['ribbon', 'Faixa de título', '374 × 94 px.'], ['ribbon-gold', 'Faixa dourada', '316 × 72 px.'],
  ...([['play', 'jogar'], ['pause', 'pausa'], ['sound', 'som'], ['close', 'fechar'], ['back', 'anterior'], ['next', 'próximo'], ['shop', 'loja'], ['trophy', 'troféu do ranking vazio'], ['podium', 'ranking'], ['home', 'menu']] as const)
    .map(([key, label]): [string, string, string] => [`icon-${key}`, `Ícone: ${label}`, '88 × 88 px, com o quadro do botão.']),
];
/** Botões que o jogo desenha enquanto não têm arquivo. */
const EXTRA_ICONS: [key: string, label: string][] = [['elementals', 'elementais'], ['guide', 'como jogar'], ['music', 'músicas'], ['gliders', 'paraquedas'], ['support', 'apoiar'], ['settings', 'ajustes']];
const SCREENS: [key: string, label: string, hint: string][] = [
  ['logo', 'Logotipo do jogo', 'Cerca de 900 × 400 px, em fundo transparente. Sem arquivo, aparece o título escrito.'], ['menu-background', 'Fundo do menu', 'Sem arquivo, aparece o cenário do jogo.'],
  ['shop-background', 'Fundo da loja', 'Sem arquivo, o jogo desenha a barraca.'], ['elementals-background', 'Fundo dos elementais', 'Sem arquivo, o jogo desenha o fundo.'], ['ranking-background', 'Fundo do ranking', 'Sem arquivo, o jogo desenha o fundo.'],
  ['guide-background', 'Fundo do guia', 'Sem arquivo, o jogo desenha o fundo.'], ['music-background', 'Fundo das músicas', 'Sem arquivo, o jogo desenha o fundo.'], ['gliders-background', 'Fundo dos paraquedas', 'Sem arquivo, o jogo desenha o fundo.'], ['support-background', 'Fundo dos apoiadores', 'Sem arquivo, o jogo desenha o fundo.'], ['settings-background', 'Fundo dos ajustes', 'Sem arquivo, o jogo desenha o fundo.'],
];
const SOUNDS: [key: string, label: string, file: string | null, hint: string][] = [
  ['menu', 'Música do menu', 'menu', 'Repete enquanto o menu está aberto.'], ['corrida', 'Música da corrida', null, 'Repete durante a partida. Sem arquivo, continua a do menu.'],
  ['elemental', 'Elemental capturado', 'elemental', 'Até 2 segundos.'], ['poder', 'Poder ativado', 'poder', 'Até 2 segundos.'], ['fim', 'Fim da partida', 'fim', 'Até 3 segundos.'],
  ['pulo', 'Pulo', null, 'Menos de meio segundo. Sem arquivo, o jogo toca um som simples.'], ['moeda', 'Moeda', null, 'Menos de meio segundo. Sem arquivo, o jogo toca um som simples.'],
  ['clique', 'Toque num botão', null, 'Menos de meio segundo. Sem arquivo, o jogo toca um som simples.'], ['compra', 'Compra na loja', null, 'Até 2 segundos. Sem arquivo, o jogo toca um som simples.'],
  ['recorde', 'Novo recorde', null, 'Até 3 segundos. Sem arquivo, o jogo toca um som simples.'],
  ['dano', 'Escudo quebrado', null, 'Até 1 segundo. Sem arquivo, o jogo toca um som simples.'],
  ['trampolim', 'Trampolim', null, 'Até 1 segundo. Sem arquivo, o jogo toca um som simples.'], ['turbo', 'Turbo', null, 'Até 1 segundo. Sem arquivo, o jogo toca um som simples.'], ['deslize', 'Deslize', null, 'Menos de meio segundo. Sem arquivo, o jogo toca um som simples.'],
  ['letra', 'Letra da palavra', null, 'Menos de meio segundo. Sem arquivo, o jogo toca um som simples, mais agudo a cada letra.'], ['palavra', 'Palavra completa', null, 'Até 3 segundos. Sem arquivo, o jogo toca um som simples.'],
  ['invasao', 'Invasão', null, 'Até 2 segundos. Sem arquivo, o jogo toca um som simples.'], ['passou', 'Passou o rival', null, 'Até 2 segundos. Sem arquivo, o jogo toca um som simples.'],
  ['contagem', 'Contagem da invasão', null, 'Menos de meio segundo. Sem arquivo, o jogo toca um som simples.'], ['vitoria', 'Venceu a invasão', null, 'Até 3 segundos. Sem arquivo, o jogo toca um som simples.'],
  ['acelera', 'Item que acelera', null, 'Até 1 segundo. Sem arquivo, o jogo toca um som simples.'], ['atrasa', 'Item que atrasa', null, 'Até 1 segundo. Sem arquivo, o jogo toca um som simples.'],
  ['portal', 'Fase nova', null, 'Até 2 segundos. Sem arquivo, o jogo toca um som simples.'], ['premio', 'Prêmio achado', null, 'Até 2 segundos. Sem arquivo, o jogo toca um som simples.'],
];

const GLIDER = 'Transparente, com o ponto em que o personagem segura no meio da borda de baixo.';
/** As imagens dos cosméticos do Fortnite, como estão no catálogo. */
const CATALOGUE = 'https://fortnite-api.com/images/';
/** Peças que já vêm animadas, com o mesmo desenho nos cinco cenários. */
const ANIMATED: Record<string, { url: string; sprite: GameSprite }> = { spring: { url: `${BASE}/pieces/spring.webp`, sprite: { frames: 6, fps: 12, size: 120 } } };
/** Personagens que já vêm com a folha de movimentos extras. */
const WITH_MOVES = ['jonesy', 'embananado-sol'];
const isBuiltIn = (key: string) => (CHARACTER_KEYS as readonly string[]).includes(key);
const elementalName = ({ rules }: Pick<GameConfig, 'rules'>, key: string) => rules.elementals.find((item) => item.key === key)!.name;

/** Botões, molduras e fundos seguem o tamanho do que envolvem: esticar um deles tiraria o texto do lugar. */
const FITTED = /^(scenes\/|ui\/(button-|panel$|card-(gold|blue)$|.*-background$))/;
/** As vagas do jogo com os personagens e as músicas de agora, e com os nomes que as moedas têm no FortCards. */
export const slotsOf = (config: Pick<GameConfig, 'characters' | 'tracks' | 'gliders' | 'rules'> = DEFAULT_CONFIG): AssetSlot[] => [
  ...plainSlots(config).map((slot): AssetSlot => ({ ...slot, sprite: null, frame: null, canResize: !FITTED.test(slot.key) })),
  { key: 'ui/parachute', group: 'Paraquedas', label: 'O original do jogo', kind: 'image', defaultUrl: null, sprite: FIXED, frame: { width: 512, height: 512 }, canResize: false, hint: `Opcional. ${GLIDER} Sem arquivo, o jogo desenha o dele.` },
  { key: 'ui/letter', group: 'Palavra FORTCARDS', label: 'Moldura das letras', kind: 'image', defaultUrl: null, sprite: FIXED, frame: { width: 176, height: 224 }, canResize: false, hint: 'Opcional. O fundo de cada letra da pista, em fundo transparente e sem letra: o jogo escreve por cima. Sem arquivo, o jogo desenha o dele.' },
  { key: 'ui/ride', group: 'Palavra FORTCARDS', label: 'Card em que se sobe', kind: 'image', defaultUrl: null, sprite: FIXED, frame: { width: 680, height: 200 }, canResize: false, hint: 'Opcional. O card deitado, visto de lado, em fundo transparente, com o personagem em pé no meio. Sem arquivo, o jogo desenha o dele.' },
  { key: 'ui/infinity', group: 'Invasão', label: 'O infinito', kind: 'image', defaultUrl: `${BASE}/ui/infinity.webp`, sprite: FIXED, frame: { width: 960, height: 336 }, canResize: false, hint: 'De onde a pessoa sai quando cai na corrida de um rival. Fundo transparente, centralizado.' },
  { key: 'ui/fast', group: 'Invasão', label: 'Item que acelera', kind: 'image', defaultUrl: null, sprite: FIXED, frame: { width: 256, height: 256 }, canResize: false, hint: 'Opcional. Fundo transparente, centralizado. Sem arquivo, o jogo desenha o dele.' },
  { key: 'ui/slow', group: 'Invasão', label: 'Item que atrasa', kind: 'image', defaultUrl: null, sprite: FIXED, frame: { width: 256, height: 256 }, canResize: false, hint: 'Opcional. Fundo transparente, centralizado. Sem arquivo, o jogo desenha o dele.' },
  ...config.gliders.map(({ key, name }): AssetSlot => ({ key: `gliders/${key}`, group: 'Paraquedas', label: name, kind: 'image', defaultUrl: null, sprite: FIXED, frame: { width: 512, height: 512 }, canResize: false, hint: GLIDER })),
  ...BIOME_KEYS.flatMap((biome) => [...PIECES, ...EXTRAS].map(([slot, label, width, height, hint]): AssetSlot => {
    const isDrawn = EXTRAS.some(([key]) => key === slot);
    const own = ANIMATED[slot];
    return { key: `scenes/${biome}/${slot}`, group: `Cenário: ${BIOME_NAMES[biome]}`, label, kind: 'image', defaultUrl: own?.url ?? (isDrawn ? null : `${BASE}/scenes/${biome}/${slot}.webp`), sprite: own?.sprite ?? FIXED, frame: { width, height }, canResize: false,
      hint: isDrawn && !own ? `Opcional. ${hint} Sem arquivo, o jogo desenha o dele.` : hint };
  })),
];
const plainSlots = (config: Pick<GameConfig, 'characters' | 'tracks' | 'gliders' | 'rules'>): Slot[] => [
  ...config.characters.map(({ key, name }): Slot => ({
    key: `players/${key}`, group: 'Personagens', label: name, kind: 'image', defaultUrl: isBuiltIn(key) ? `${BASE}/players/${key}.webp` : null,
    hint: 'Folha de 1200 × 750 px, 6 colunas por 3 linhas: corrida, pulo e queda. Cada quadro tem 200 × 250 px, com os pés a 4 px da borda de baixo, virado para a direita.' })),
  ...config.characters.map(({ key, name }): Slot => ({
    key: `moves/${key}`, group: 'Movimentos extras', label: name, kind: 'image', defaultUrl: WITH_MOVES.includes(key) ? `${BASE}/moves/${key}.webp` : null,
    hint: 'Opcional. Folha de 1200 × 1500 px, 6 colunas por 6 linhas de 200 × 250 px: parado, pulo duplo, comemoração, turbo, dano e deslize. A de 1200 × 1250 px, sem o deslize, também serve. Sem ela, o jogo usa a corrida, o pulo e a queda.' })),
  ...config.tracks.map(({ key, name }): Slot => ({ key: `music/${key}`, group: 'Músicas', label: name, kind: 'audio', defaultUrl: null, hint: 'M4A, MP3 ou OGG de 1 a 3 minutos, que recomece sem emenda. Até 10 MB.' })),
  ...ELEMENTAL_KEYS.map((key): Slot => ({
    key: `elementals/${key}`, group: 'Elementais', label: elementalName(config, key), kind: 'image', defaultUrl: `${BASE}/elementals/${key}.webp`,
    hint: 'Tira de 672 × 144 px com 6 quadros de 112 × 144 px, em fundo transparente.' })),
  ...ELEMENTAL_KEYS.map((key): Slot => ({
    key: `effects/${key}`, group: 'Animação ao pegar o elemental', label: elementalName(config, key), kind: 'image', defaultUrl: null,
    hint: 'Opcional. Tira de 3072 × 512 px com 6 quadros de 512 × 512 px, em fundo transparente, do começo ao fim da explosão. Sem ela, o jogo desenha a dele.' })),
  ...Object.entries(BIOME_NAMES).flatMap(([biome, name]) => SCENE.map(([slot, label, hint]): Slot => ({ key: `scenes/${biome}/${slot}`, group: `Cenário: ${name}`, label, kind: 'image', hint, defaultUrl: `${BASE}/scenes/${biome}/${slot}.webp` }))),
  ...uiSlots().map(([key, label]): Slot => ({ key: `ui/${key}`, group: 'Interface', label, kind: 'image', hint: '128 × 128 px ou mais, em fundo transparente.', defaultUrl: key === 'card' ? null : `${BASE}/ui/${key}.webp` })),
  ...FRAMES.map(([key, label, hint]): Slot => ({ key: `ui/${key}`, group: 'Botões e molduras', label, kind: 'image', hint: `${hint} Em fundo transparente.`, defaultUrl: `${BASE}/ui/${key}.webp` })),
  ...EXTRA_ICONS.map(([key, label]): Slot => ({ key: `ui/icon-${key}`, group: 'Botões e molduras', label: `Ícone: ${label}`, kind: 'image', hint: 'Opcional. 88 × 88 px, com o quadro do botão. Sem arquivo, o jogo desenha o dele.', defaultUrl: null })),
  ...SCREENS.map(([key, label, hint]): Slot => ({ key: `ui/${key}`, group: 'Telas', label, kind: 'image', hint: key === 'logo' ? hint : `1080 × 1920 px, com o assunto no centro: no computador as laterais aparecem e o alto é cortado. ${hint}`, defaultUrl: null })),
  ...SOUNDS.map(([key, label, file, hint]): Slot => ({ key: `audio/${key}`, group: 'Sons', label, kind: 'audio', hint, defaultUrl: file && `${BASE}/audio/${file}.m4a` })),
  ...ELEMENTAL_KEYS.map((key): Slot => ({ key: `audio/elemental-${key}`, group: 'Sons dos elementais', label: elementalName(config, key), kind: 'audio', defaultUrl: null, hint: 'Até 2 segundos. Sem arquivo, o jogo toca a melodia deste elemental.' })),
];

/** A vaga de uma camada do fundo, em `assets` do site. */
const layerSlot = (biome: string, key: string) => `scenes/${biome}/layer-${key}`;
/** Endereço de cada vaga preenchida, com as trocas do painel, e o de cada camada ligada. */
export function assetUrls(changes: Record<string, string>, config?: GameConfig): Record<string, string> {
  return Object.fromEntries([...slotsOf(config).flatMap(({ key, defaultUrl }) => { const url = changes[key] ?? defaultUrl; return url ? [[key, url]] : []; }),
    ...Object.entries(config?.scenes ?? {}).flatMap(([biome, layers]) => layers.filter(({ isEnabled }) => isEnabled).map(({ key, imageUrl }) => [layerSlot(biome, key), imageUrl]))]);
}
export const siteLayers = ({ scenes }: GameConfig): Record<string, (LayerMotion & { asset: string })[]> => Object.fromEntries(Object.entries(scenes).map(([biome, layers]) =>
  [biome, layers.filter(({ isEnabled }) => isEnabled).map(({ key, name: _name, imageUrl: _url, isEnabled: _on, ...motion }) => ({ asset: layerSlot(biome, key), ...motion }))]));
/** Como cada peça é desenhada. Uma imagem trocada é fixa enquanto ninguém disser que é animada. */
export const siteSprites = (config: GameConfig): Record<string, GameSprite> =>
  Object.fromEntries(slotsOf(config).flatMap(({ key, sprite }) => (sprite ? [[key, config.sprites[key] ?? (config.assets[key] ? FIXED : sprite)]] : [])));

/** Nulo quando as camadas e as peças animadas estão certas. Os limites de cada número estão no contrato. */
export function sceneProblem(config: GameConfig): string | null {
  const known = slotsOf(config);
  const stray = Object.keys(config.sprites).find((key) => !known.some((slot) => slot.key === key && slot.sprite));
  if (stray) return `A imagem ${stray} não pode ser animada.`;
  for (const [biome, layers] of Object.entries(config.scenes)) {
    if (!(biome in BIOME_NAMES)) return `O cenário ${biome} não existe neste jogo.`;
    if (new Set(layers.map(({ key }) => key)).size !== layers.length) return `Há uma camada repetida no fundo do cenário ${BIOME_NAMES[biome]}.`;
    const wrong = layers.find(({ name, imageUrl }) => !name.trim() || !imageUrl.startsWith('/uploads/'));
    if (wrong) return `Envie a imagem e dê um nome a cada camada do cenário ${BIOME_NAMES[biome]}.`;
  }
  return null;
}

/** Nulo quando cada tamanho e cada volume é de uma vaga que aceita um, dentro do limite dela. */
export function sizeProblem(config: GameConfig): string | null {
  const slots = slotsOf(config);
  for (const [key, size] of Object.entries(config.sizes)) {
    const slot = slots.find((item) => item.key === key);
    if (!slot?.canResize) return `A vaga ${key} não aceita outro tamanho.`;
    const [min, max, what] = slot.kind === 'audio' ? [0, 200, 'o volume'] : [30, 300, 'o tamanho'];
    if (size < min || size > max) return `${slot.label}: ${what} vai de ${min}% a ${max}%.`;
  }
  return null;
}

/** Nulo quando cada posição é de uma animação de captura. Os limites são do contrato. */
export function offsetProblem(config: GameConfig): string | null {
  const slots = slotsOf(config);
  const stray = Object.keys(config.offsets).find((key) => !key.startsWith('effects/') || !slots.some((slot) => slot.key === key));
  return stray ? `A vaga ${stray} não aceita outra posição.` : null;
}

/** Nulo quando todas as trocas são de vagas que existem, com arquivos da própria biblioteca. */
export function assetProblem(changes: Record<string, string>, config?: GameConfig): string | null {
  const slots = slotsOf(config);
  for (const [key, url] of Object.entries(changes)) {
    const slot = slots.find((item) => item.key === key);
    if (!slot) return `A vaga ${key} não existe neste jogo.`;
    if (slot.kind === 'audio' ? !url.startsWith('/uploads/audio/') : !url.startsWith('/uploads/') && !(key.startsWith('gliders/') && url.startsWith(CATALOGUE))) return `${slot.label}: envie o arquivo pelo painel.`;
  }
  return null;
}
