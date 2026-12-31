import { ELEMENTAL_KEYS } from './engine';
import { COINS } from '../fortcards/fortcards.config';
import { CHARACTER_KEYS, GameConfig, DEFAULT_CONFIG } from './games.config';

/** Arquivos que vêm com a API (`public/games`), recortados por `scripts/pack-infinito-assets.py`. */
const BASE = '/uploads/games/infinito';
export const DEFAULT_COVER = `${BASE}/capa.jpg`;
/** Na medida que o BotFather exige. */
export const TELEGRAM_COVER = `${BASE}/capa-telegram.jpg`;

export type AssetKind = 'image' | 'audio';
/** Uma imagem ou um som que o painel pode trocar. Sem `defaultUrl`, o jogo desenha ou toca algo próprio. */
export interface AssetSlot { key: string; group: string; label: string; kind: AssetKind; hint: string; defaultUrl: string | null }

export const BIOME_NAMES: Record<string, string> = { floresta: 'Floresta', deserto: 'Deserto', gelo: 'Gelo', vazio: 'Vazio', tecnologia: 'Tecnologia' };
const PLATFORM = 'Fundo transparente. A linha em que se pisa fica a 44 px do topo.';
const SCENE: [slot: string, label: string, hint: string][] = [
  ['platform-s', 'Plataforma pequena', `104 × 156 px. ${PLATFORM} É a das escadas, das pedras soltas e da ponte que cai.`], ['platform-m', 'Plataforma média', `134 × 156 px. ${PLATFORM} É a das ilhas pequenas, do menu e das ilhas ao longe.`],
  ['platform-l', 'Plataforma', `241 × 156 px. ${PLATFORM} É a mais usada: o meio se repete espelhado até o comprimento da ilha.`],
  ['hazard-low', 'Obstáculo baixo', 'Cerca de 70 × 50 px, transparente, apoiado na borda de baixo.'], ['hazard-tall', 'Obstáculo alto', 'Cerca de 55 × 85 px, transparente, apoiado na borda de baixo.'],
  ['decor-1', 'Enfeite 1', 'Até 160 px de altura, transparente, apoiado na borda de baixo. Não machuca.'], ['decor-2', 'Enfeite 2', 'Até 160 px de altura, transparente, apoiado na borda de baixo. Não machuca.'],
];
/** O que o jogo desenha sozinho enquanto não tem arquivo, e cada cenário pode ter o seu. */
const EXTRAS: [slot: string, label: string, hint: string][] = [
  ['spring', 'Trampolim', 'Cerca de 110 × 60 px, transparente, apoiado na borda de baixo.'], ['pad', 'Esteira de turbo', 'Cerca de 150 × 26 px, transparente, apoiada na borda de baixo.'],
  ['mine', 'Perigo do alto', 'Cerca de 80 × 80 px, transparente, centralizado. Quem pula bate nele.'], ['drone', 'Perigo que sobe e desce', 'Cerca de 90 × 70 px, transparente, centralizado.'],
  ['roller', 'Perigo que rola', 'Cerca de 80 × 80 px, redondo e transparente: o jogo o gira.'], ['gate', 'Portal da fase', 'Cerca de 220 × 320 px, transparente, apoiado na borda de baixo.'],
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
  ...([['play', 'jogar'], ['pause', 'pausa'], ['sound', 'som'], ['close', 'fechar'], ['back', 'anterior'], ['next', 'próximo'], ['shop', 'loja'], ['trophy', 'elementais'], ['podium', 'ranking'], ['home', 'menu']] as const)
    .map(([key, label]): [string, string, string] => [`icon-${key}`, `Ícone: ${label}`, '88 × 88 px, com o quadro do botão.']),
];
/** Botões que o jogo desenha enquanto não têm arquivo. */
const EXTRA_ICONS: [key: string, label: string][] = [['guide', 'como jogar'], ['music', 'músicas'], ['support', 'apoiar']];
const SCREENS: [key: string, label: string, hint: string][] = [
  ['logo', 'Logotipo do jogo', 'Cerca de 900 × 400 px, em fundo transparente. Sem arquivo, aparece o título escrito.'], ['menu-background', 'Fundo do menu', 'Sem arquivo, aparece o cenário do jogo.'],
  ['shop-background', 'Fundo da loja', 'Sem arquivo, o jogo desenha a barraca.'], ['elementals-background', 'Fundo dos elementais', 'Sem arquivo, o jogo desenha o fundo.'], ['ranking-background', 'Fundo do ranking', 'Sem arquivo, o jogo desenha o fundo.'],
  ['guide-background', 'Fundo do guia', 'Sem arquivo, o jogo desenha o fundo.'], ['music-background', 'Fundo das músicas', 'Sem arquivo, o jogo desenha o fundo.'], ['support-background', 'Fundo dos apoiadores', 'Sem arquivo, o jogo desenha o fundo.'],
];
const SOUNDS: [key: string, label: string, file: string | null, hint: string][] = [
  ['menu', 'Música do menu', 'menu', 'Repete enquanto o menu está aberto.'], ['corrida', 'Música da corrida', null, 'Repete durante a partida. Sem arquivo, continua a do menu.'],
  ['elemental', 'Elemental capturado', 'elemental', 'Até 2 segundos.'], ['poder', 'Poder ativado', 'poder', 'Até 2 segundos.'], ['fim', 'Fim da partida', 'fim', 'Até 3 segundos.'],
  ['pulo', 'Pulo', null, 'Menos de meio segundo. Sem arquivo, o jogo toca um som simples.'], ['moeda', 'Moeda', null, 'Menos de meio segundo. Sem arquivo, o jogo toca um som simples.'],
  ['clique', 'Toque num botão', null, 'Menos de meio segundo. Sem arquivo, o jogo toca um som simples.'], ['compra', 'Compra na loja', null, 'Até 2 segundos. Sem arquivo, o jogo toca um som simples.'],
  ['recorde', 'Novo recorde', null, 'Até 3 segundos. Sem arquivo, o jogo toca um som simples.'],
  ['dano', 'Escudo quebrado', null, 'Até 1 segundo. Sem arquivo, o jogo toca um som simples.'],
  ['trampolim', 'Trampolim', null, 'Até 1 segundo. Sem arquivo, o jogo toca um som simples.'], ['turbo', 'Turbo', null, 'Até 1 segundo. Sem arquivo, o jogo toca um som simples.'],
  ['portal', 'Fase nova', null, 'Até 2 segundos. Sem arquivo, o jogo toca um som simples.'], ['premio', 'Prêmio achado', null, 'Até 2 segundos. Sem arquivo, o jogo toca um som simples.'],
];

/** Personagens que já vêm com a folha de movimentos extras. */
const WITH_MOVES = ['jonesy'];
const isBuiltIn = (key: string) => (CHARACTER_KEYS as readonly string[]).includes(key);
const elementalName = ({ rules }: Pick<GameConfig, 'rules'>, key: string) => rules.elementals.find((item) => item.key === key)!.name;

/** As vagas do jogo com os personagens e as músicas de agora, e com os nomes que as moedas têm no FortCards. */
export const slotsOf = (config: Pick<GameConfig, 'characters' | 'tracks' | 'rules'> = DEFAULT_CONFIG): AssetSlot[] => [
  ...config.characters.map(({ key, name }): AssetSlot => ({
    key: `players/${key}`, group: 'Personagens', label: name, kind: 'image', defaultUrl: isBuiltIn(key) ? `${BASE}/players/${key}.webp` : null,
    hint: 'Folha de 1200 × 750 px, 6 colunas por 3 linhas: corrida, pulo e queda. Cada quadro tem 200 × 250 px, com os pés a 4 px da borda de baixo, virado para a direita.' })),
  ...config.characters.map(({ key, name }): AssetSlot => ({
    key: `moves/${key}`, group: 'Movimentos extras', label: name, kind: 'image', defaultUrl: WITH_MOVES.includes(key) ? `${BASE}/moves/${key}.webp` : null,
    hint: 'Opcional. Folha de 1200 × 1250 px, 6 colunas por 5 linhas de 200 × 250 px: parado, pulo duplo, comemoração, turbo e dano. Sem ela, o jogo usa a corrida e o pulo.' })),
  ...config.tracks.map(({ key, name }): AssetSlot => ({ key: `music/${key}`, group: 'Músicas', label: name, kind: 'audio', defaultUrl: null, hint: 'M4A, MP3 ou OGG de 1 a 3 minutos, que recomece sem emenda. Até 10 MB.' })),
  ...ELEMENTAL_KEYS.map((key): AssetSlot => ({
    key: `elementals/${key}`, group: 'Elementais', label: elementalName(config, key), kind: 'image', defaultUrl: `${BASE}/elementals/${key}.webp`,
    hint: 'Tira de 672 × 144 px com 6 quadros de 112 × 144 px, em fundo transparente.' })),
  ...ELEMENTAL_KEYS.map((key): AssetSlot => ({
    key: `effects/${key}`, group: 'Animação ao pegar o elemental', label: elementalName(config, key), kind: 'image', defaultUrl: null,
    hint: 'Opcional. Tira de 3072 × 512 px com 6 quadros de 512 × 512 px, em fundo transparente, do começo ao fim da explosão. Sem ela, o jogo desenha a dele.' })),
  ...Object.entries(BIOME_NAMES).flatMap(([biome, name]) => [
    { key: `scenes/${biome}/background`, group: `Cenário: ${name}`, label: 'Fundo', kind: 'image' as const, defaultUrl: null, hint: 'JPEG ou WebP de 1920 × 1080 px, com as laterais que se encaixam, porque ele se repete. Sem arquivo, o jogo desenha um céu com montanhas.' },
    ...SCENE.map(([slot, label, hint]): AssetSlot => ({ key: `scenes/${biome}/${slot}`, group: `Cenário: ${name}`, label, kind: 'image', hint, defaultUrl: `${BASE}/scenes/${biome}/${slot}.webp` })),
    ...EXTRAS.map(([slot, label, hint]): AssetSlot => ({ key: `scenes/${biome}/${slot}`, group: `Cenário: ${name}`, label, kind: 'image', hint: `Opcional. ${hint} Sem arquivo, o jogo desenha o dele.`, defaultUrl: null }))]),
  ...uiSlots().map(([key, label]): AssetSlot => ({ key: `ui/${key}`, group: 'Interface', label, kind: 'image', hint: '128 × 128 px ou mais, em fundo transparente.', defaultUrl: key === 'card' ? null : `${BASE}/ui/${key}.webp` })),
  ...FRAMES.map(([key, label, hint]): AssetSlot => ({ key: `ui/${key}`, group: 'Botões e molduras', label, kind: 'image', hint: `${hint} Em fundo transparente.`, defaultUrl: `${BASE}/ui/${key}.webp` })),
  ...EXTRA_ICONS.map(([key, label]): AssetSlot => ({ key: `ui/icon-${key}`, group: 'Botões e molduras', label: `Ícone: ${label}`, kind: 'image', hint: 'Opcional. 88 × 88 px, com o quadro do botão. Sem arquivo, o jogo desenha o dele.', defaultUrl: null })),
  ...SCREENS.map(([key, label, hint]): AssetSlot => ({ key: `ui/${key}`, group: 'Telas', label, kind: 'image', hint: key === 'logo' ? hint : `1080 × 1920 px, com o assunto no centro: no computador as laterais aparecem e o alto é cortado. ${hint}`, defaultUrl: null })),
  ...SOUNDS.map(([key, label, file, hint]): AssetSlot => ({ key: `audio/${key}`, group: 'Sons', label, kind: 'audio', hint, defaultUrl: file && `${BASE}/audio/${file}.m4a` })),
  ...ELEMENTAL_KEYS.map((key): AssetSlot => ({ key: `audio/elemental-${key}`, group: 'Sons dos elementais', label: elementalName(config, key), kind: 'audio', defaultUrl: null, hint: 'Até 2 segundos. Sem arquivo, o jogo toca a melodia deste elemental.' })),
];

/** Endereço de cada vaga preenchida, com as trocas do painel. */
export function assetUrls(changes: Record<string, string>, config?: GameConfig): Record<string, string> {
  return Object.fromEntries(slotsOf(config).flatMap(({ key, defaultUrl }) => { const url = changes[key] ?? defaultUrl; return url ? [[key, url]] : []; }));
}

/** Nulo quando todas as trocas são de vagas que existem, com arquivos da própria biblioteca. */
export function assetProblem(changes: Record<string, string>, config?: GameConfig): string | null {
  const slots = slotsOf(config);
  for (const [key, url] of Object.entries(changes)) {
    const slot = slots.find((item) => item.key === key);
    if (!slot) return `A vaga ${key} não existe neste jogo.`;
    if (slot.kind === 'audio' ? !url.startsWith('/uploads/audio/') : !url.startsWith('/uploads/')) return `${slot.label}: envie o arquivo pelo painel.`;
  }
  return null;
}
