import { ELEMENTAL_KEYS } from './engine';
import { CHARACTER_KEYS, DEFAULT_CONFIG } from './games.config';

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
  ['platform-s', 'Plataforma pequena', `104 × 156 px. ${PLATFORM} Só aparece quando a velocidade é baixa.`], ['platform-m', 'Plataforma média', `134 × 156 px. ${PLATFORM} Só aparece quando a velocidade é baixa.`],
  ['platform-l', 'Plataforma', `241 × 156 px. ${PLATFORM} É a mais usada: o meio se repete espelhado até o comprimento da ilha.`],
  ['hazard-low', 'Obstáculo baixo', 'Cerca de 70 × 50 px, transparente, apoiado na borda de baixo.'], ['hazard-tall', 'Obstáculo alto', 'Cerca de 55 × 85 px, transparente, apoiado na borda de baixo.'],
  ['decor-1', 'Enfeite 1', 'Até 160 px de altura, transparente, apoiado na borda de baixo. Não machuca.'], ['decor-2', 'Enfeite 2', 'Até 160 px de altura, transparente, apoiado na borda de baixo. Não machuca.'],
];
const UI: [key: string, label: string][] = [['coin', 'Moeda da corrida'], ['coupon', 'Cupom na loja'], ['star', 'Estrela na loja'], ['vbuck', 'V-Bucks na loja'],
  ['medal-1', 'Medalha do 1º lugar'], ['medal-2', 'Medalha do 2º lugar'], ['medal-3', 'Medalha do 3º lugar']];
const SOUNDS: [key: string, label: string, file: string | null, hint: string][] = [
  ['menu', 'Música do menu', 'menu', 'Repete enquanto o menu está aberto.'], ['corrida', 'Música da corrida', null, 'Repete durante a partida. Sem arquivo, continua a do menu.'],
  ['elemental', 'Elemental capturado', 'elemental', 'Até 2 segundos.'], ['poder', 'Poder ativado', 'poder', 'Até 2 segundos.'], ['fim', 'Fim da partida', 'fim', 'Até 3 segundos.'],
  ['pulo', 'Pulo', null, 'Menos de meio segundo. Sem arquivo, o jogo toca um som simples.'], ['moeda', 'Moeda', null, 'Menos de meio segundo. Sem arquivo, o jogo toca um som simples.'],
  ['dano', 'Escudo quebrado', null, 'Até 1 segundo. Sem arquivo, o jogo toca um som simples.'],
];

export const ASSET_SLOTS: AssetSlot[] = [
  ...CHARACTER_KEYS.map((key): AssetSlot => ({
    key: `players/${key}`, group: 'Personagens', label: DEFAULT_CONFIG.characters.find((item) => item.key === key)!.name, kind: 'image', defaultUrl: `${BASE}/players/${key}.webp`,
    hint: 'Folha de 1200 × 750 px, 6 colunas por 3 linhas: corrida, pulo e queda. Cada quadro tem 200 × 250 px, com os pés a 4 px da borda de baixo, virado para a direita.' })),
  ...ELEMENTAL_KEYS.map((key): AssetSlot => ({
    key: `elementals/${key}`, group: 'Elementais', label: DEFAULT_CONFIG.rules.elementals.find((item) => item.key === key)!.name, kind: 'image', defaultUrl: `${BASE}/elementals/${key}.webp`,
    hint: 'Tira de 672 × 144 px com 6 quadros de 112 × 144 px, em fundo transparente.' })),
  ...Object.entries(BIOME_NAMES).flatMap(([biome, name]) => [
    { key: `scenes/${biome}/background`, group: `Cenário: ${name}`, label: 'Fundo', kind: 'image' as const, defaultUrl: null, hint: 'JPEG ou WebP de 1920 × 1080 px, com as laterais que se encaixam, porque ele se repete. Sem arquivo, o jogo desenha um céu com montanhas.' },
    ...SCENE.map(([slot, label, hint]): AssetSlot => ({ key: `scenes/${biome}/${slot}`, group: `Cenário: ${name}`, label, kind: 'image', hint, defaultUrl: `${BASE}/scenes/${biome}/${slot}.webp` }))]),
  ...UI.map(([key, label]): AssetSlot => ({ key: `ui/${key}`, group: 'Interface', label, kind: 'image', hint: '128 × 128 px ou mais, em fundo transparente.', defaultUrl: `${BASE}/ui/${key}.webp` })),
  ...SOUNDS.map(([key, label, file, hint]): AssetSlot => ({ key: `audio/${key}`, group: 'Sons', label, kind: 'audio', hint, defaultUrl: file && `${BASE}/audio/${file}.m4a` })),
];

/** Endereço de cada vaga preenchida, com as trocas do painel. */
export function assetUrls(changes: Record<string, string>): Record<string, string> {
  return Object.fromEntries(ASSET_SLOTS.flatMap(({ key, defaultUrl }) => { const url = changes[key] ?? defaultUrl; return url ? [[key, url]] : []; }));
}

/** Nulo quando todas as trocas são de vagas que existem, com arquivos da própria biblioteca. */
export function assetProblem(changes: Record<string, string>): string | null {
  for (const [key, url] of Object.entries(changes)) {
    const slot = ASSET_SLOTS.find((item) => item.key === key);
    if (!slot) return `A vaga ${key} não existe neste jogo.`;
    if (slot.kind === 'audio' ? !url.startsWith('/uploads/audio/') : !url.startsWith('/uploads/')) return `${slot.label}: envie o arquivo pelo painel.`;
  }
  return null;
}
