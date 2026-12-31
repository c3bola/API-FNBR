import { ELEMENTAL_KEYS, ElementalKey } from './engine';

/** Um texto do jogo que o painel pode trocar. `isOptional`: em branco, vale o que `hint` diz. */
export interface TextSlot { key: string; group: string; label: string; hint: string; defaultText: string; maxLength: number; isOptional: boolean }

const POWERS: Record<ElementalKey, [name: string, rarity: string, power: string]> = {
  seta: ['Setinha', 'Muito comum', 'Pulos mais altos, e um terceiro pulo no ar.'],
  galaxia: ['Galáxia', 'Comum', 'Puxa as moedas de longe até você.'],
  pimentao: ['Pimentão', 'Incomum', 'Você corre em chamas: os obstáculos queimam e viram pontos.'],
  doutor: ['Doutor', 'Raro', 'Um escudo, que salva de uma batida ou de uma queda. Dá para guardar dois.'],
  banana: ['Embananado', 'Muito raro', 'Tudo o que você pontua vale em dobro.'],
  rocha: ['Rocha do Vazio', 'Lendário', 'Abre uma fenda: você não cai, nada machuca, as moedas vêm até você e os pontos triplicam.'],
};

const slot = (group: string, key: string, label: string, defaultText: string, maxLength = 40, hint = '', isOptional = false): TextSlot => ({ key, group, label, hint, defaultText, maxLength, isOptional });
const COIN_HINT = 'Em branco, vale o nome da moeda no FortCards.';

export const TEXT_SLOTS: TextSlot[] = [
  slot('Menu', 'menu.howto', 'Como jogar', 'Toque para pular. No ar, toque de novo. Segure para ir mais alto.', 160),
  slot('Menu', 'menu.play', 'Botão de jogar', 'Jogar', 20), slot('Menu', 'menu.again', 'Botão depois da corrida', 'Jogar de novo', 24), slot('Menu', 'menu.practice', 'Botão de treino', 'Treinar', 20),
  slot('Menu', 'menu.shop', 'Botão da loja', 'Loja', 14), slot('Menu', 'menu.elementals', 'Botão dos elementais', 'Elementais', 14), slot('Menu', 'menu.ranking', 'Botão do ranking', 'Ranking', 14),
  slot('Menu', 'menu.share', 'Botão de compartilhar', 'Compartilhar', 20),
  slot('Menu', 'points.one', 'Um ponto', 'ponto', 16, 'O nome dos pontos que a corrida rende, no singular.'), slot('Menu', 'points.many', 'Vários pontos', 'pontos', 16, 'O mesmo nome, no plural.'),
  slot('Corrida', 'run.record', 'Passou do próprio recorde', 'Novo recorde!'), slot('Corrida', 'run.distance', 'A cada 500 metros', '{{metros}} metros!', 40, '{{metros}} vira a distância.'),
  slot('Corrida', 'run.shield', 'O escudo foi usado', 'O escudo salvou você!'),
  slot('Corrida', 'biome.floresta', '1º cenário', 'Floresta', 30, 'Aparece quando a pessoa chega ao cenário.'), slot('Corrida', 'biome.deserto', '2º cenário', 'Deserto', 30), slot('Corrida', 'biome.gelo', '3º cenário', 'Gelo', 30),
  slot('Corrida', 'biome.vazio', '4º cenário', 'Vazio', 30), slot('Corrida', 'biome.tecnologia', '5º cenário', 'Tecnologia', 30),
  slot('Fim da corrida', 'result.title', 'Título', 'Fim da corrida!'), slot('Fim da corrida', 'result.record', 'Título com recorde', 'Novo recorde!'),
  slot('Loja', 'shop.title', 'Título', 'Loja', 24), slot('Loja', 'shop.greeting', 'Fala de quem atende', 'Oi! O que vai levar hoje?', 80), slot('Loja', 'shop.thanks', 'Fala depois da compra', 'Boa escolha! Volte sempre.', 80),
  slot('Loja', 'shop.coins', 'Prateleira das moedas', 'Moedas do FortCards'), slot('Loja', 'shop.characters', 'Prateleira dos personagens', 'Personagens'),
  slot('Loja', 'shop.coupon', 'Nome do cupom', '', 24, COIN_HINT, true), slot('Loja', 'shop.star', 'Nome da estrela', '', 24, COIN_HINT, true), slot('Loja', 'shop.vbuck', 'Nome dos V-Bucks', '', 24, COIN_HINT, true),
  slot('Ranking', 'ranking.title', 'Título', 'Ranking geral'), slot('Ranking', 'ranking.group', 'No grupo', 'Ranking do grupo'), slot('Ranking', 'ranking.chat', 'Em outra conversa', 'Ranking desta conversa'), slot('Ranking', 'ranking.week', 'No site', 'Ranking da semana'),
  slot('Ranking', 'ranking.join', 'Ainda sem placar', 'Jogue para entrar no ranking.', 80), slot('Ranking', 'ranking.empty', 'Ranking vazio', 'Ninguém pontuou ainda. Seja a primeira pessoa!', 80),
  slot('Elementais', 'elementals.title', 'Título da tela', 'Elementais', 24),
  ...ELEMENTAL_KEYS.flatMap((key) => [slot('Elementais', `rarity.${key}`, `${POWERS[key][0]}: raridade`, POWERS[key][1], 24), slot('Elementais', `power.${key}`, `${POWERS[key][0]}: poder`, POWERS[key][2], 160)]),
];

/** Todos os textos, com as trocas do painel. */
export const textsOf = (changes: Record<string, string>): Record<string, string> => Object.fromEntries(TEXT_SLOTS.map(({ key, defaultText }) => [key, changes[key] ?? defaultText]));

/** Só o que difere do original: um texto original que mude no código chega a quem nunca o trocou. */
export function changedTexts(texts: Record<string, string>): Record<string, string> {
  return Object.fromEntries(TEXT_SLOTS.flatMap(({ key, defaultText }) => { const text = texts[key]?.trim(); return text && text !== defaultText ? [[key, text]] : []; }));
}

export function textProblem(texts: Record<string, string>): string | null {
  for (const [key, text] of Object.entries(texts)) {
    const item = TEXT_SLOTS.find((option) => option.key === key);
    if (!item) return `O texto ${key} não existe neste jogo.`;
    if (text.trim().length > item.maxLength) return `${item.group}, ${item.label}: use até ${item.maxLength} letras.`;
  }
  return null;
}
