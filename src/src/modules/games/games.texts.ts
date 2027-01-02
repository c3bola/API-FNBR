import { Coin, COINS } from '../fortcards/fortcards.config';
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

/** Os nomes que as moedas têm no FortCards, para usar em qualquer texto do jogo. */
const COIN_NAMES: Record<string, () => string> = {
  cupom: () => COINS.coupon.label, cupons: () => COINS.coupon.plural, estrela: () => COINS.star.label, estrelas: () => COINS.star.plural, vbuck: () => COINS.vbuck.label, vbucks: () => COINS.vbuck.plural,
};
export const withCoins = (text: string): string => text.replace(/\{\{\s*(\w+)\s*\}\}/g, (whole, name: string) => COIN_NAMES[name.toLowerCase()]?.() ?? whole);
const coinSlot = (coin: Coin) => ({ key: `shop.${coin}`, label: `Nome de: ${COINS[coin].plural}` });

const GUIDE: [key: string, title: string, text: string][] = [
  ['jump', 'Pular', 'Toque na tela para pular, ou use a barra de espaço. Segure para ir mais alto e solte cedo para um pulo curto. No ar, toque de novo: é o pulo duplo.'],
  ['stages', 'Fases', 'A cada {{fase}} metros um portal abre outra fase, com cenário, velocidade e perigos diferentes. Atravessar vale {{bonus}} pontos no placar.'],
  ['spring', 'Trampolim e turbo', 'Passe correndo por cima. O trampolim joga você longe, e as moedas mostram o caminho. A esteira acelera por um instante.'],
  ['ground', 'Chão que se mexe', 'Algumas ilhas sobem e descem, e as pontes rachadas caem logo depois de você pisar. Não pare para pensar.'],
  ['letters', 'A palavra FORTCARDS', 'Junte as nove letras, em qualquer ordem: a que você perder volta mais à frente. Completa, você voa num card até a corrida de outra pessoa: segure para subir e solte para descer. A cada palavra, as letras ficam mais longe umas das outras.'],
  ['invasion', 'Invasão', 'O infinito se abre e você cai ao lado do rival. Depois do 3, 2, 1, os dois correm igual: pegue o que acelera, pule o que atrasa e passe na frente. Quem continuar de pé vence. Vale até alguém cair ou você completar a palavra de novo.'],
  ['combo', 'Sequência', 'Pegar uma coisa atrás da outra faz tudo o que você coleta valer mais. Passar raspando num perigo também conta. Se demorar ou se machucar, a sequência cai.'],
  ['routes', 'Dois caminhos', 'Quando a pista se divide, o caminho de cima tem mais moedas e prêmios, e o de baixo, mais obstáculos.'],
  ['dangers', 'Perigos', 'O que está no chão se pula. O que está no alto só pega quem pula: passe por baixo. O que sobe e desce pede calma, e o que rola chega antes do que parece.'],
  ['slide', 'Deslizar', 'A barra na altura do peito pede o deslize: use o botão Deslizar, ou a seta para baixo. Ele também dá um impulso, e no ar segura a queda. Depois de usar, espere o anel do botão encher. Quem preferir passa por cima, com o pulo duplo.'],
  ['void', 'Vazio', 'No Vazio você cai devagar e voa mais longe. Solte o pulo cedo para não passar do ponto.'],
  ['elementals', 'Elementais', 'Cada um dá um poder por alguns segundos. Quanto mais raro, mais alto ele aparece.'],
  ['prizes', 'Prêmios na pista', 'De vez em quando aparece um prêmio do FortCards bem no alto. Pegue com o pulo duplo, e ele vai para a sua conta no fim da corrida.'],
  ['points', 'Pontos e loja', 'O placar vira pontos, com um limite por dia. Troque por personagens, músicas e moedas do FortCards.'],
];

export const textSlots = (): TextSlot[] => [
  slot('Menu', 'menu.howto', 'Como jogar', 'Toque para pular e, no ar, toque de novo. Deslize por baixo das barras.', 160),
  slot('Menu', 'menu.play', 'Botão de jogar', 'Jogar', 20), slot('Menu', 'menu.again', 'Botão depois da corrida', 'Jogar de novo', 24), slot('Menu', 'menu.practice', 'Botão de treino', 'Treinar', 20),
  slot('Menu', 'menu.shop', 'Botão da loja', 'Loja', 14), slot('Menu', 'menu.elementals', 'Botão dos elementais', 'Elementais', 14), slot('Menu', 'menu.ranking', 'Botão do ranking', 'Ranking', 14),
  slot('Menu', 'menu.guide', 'Botão do guia', 'Como jogar', 14), slot('Menu', 'menu.music', 'Botão das músicas', 'Músicas', 14), slot('Menu', 'menu.gliders', 'Botão dos paraquedas', 'Paraquedas', 14), slot('Menu', 'menu.settings', 'Tela de ajustes', 'Ajustes', 14),
  slot('Menu', 'menu.share', 'Botão de compartilhar', 'Compartilhar', 20),
  slot('Menu', 'points.one', 'Um ponto', 'ponto', 16, 'O nome dos pontos que a corrida rende, no singular.'), slot('Menu', 'points.many', 'Vários pontos', 'pontos', 16, 'O mesmo nome, no plural.'),
  slot('Corrida', 'run.record', 'Passou do próprio recorde', 'Novo recorde!'), slot('Corrida', 'run.distance', 'A cada 500 metros', '{{metros}} metros!', 40, '{{metros}} vira a distância.'),
  slot('Corrida', 'run.stage', 'Fase nova', 'Fase {{fase}}', 40, '{{fase}} vira o número. O nome do cenário aparece embaixo.'), slot('Corrida', 'run.prize', 'Achou um prêmio', 'Prêmio!', 40),
  slot('Corrida', 'run.turn', 'Celular deitado', 'Vire o celular', 40, 'Aparece no lugar da corrida, com o bloqueio ligado em Telegram.'), slot('Corrida', 'run.turnHow', 'Celular deitado: explicação', 'A corrida só vale com a tela em pé, para todos verem a mesma pista.', 120),
  slot('Corrida', 'run.shield', 'O escudo foi usado', 'O escudo salvou você!'),
  slot('Corrida', 'run.word', 'Palavra completa', 'FORTCARDS!'), slot('Corrida', 'run.flight', 'Explicação da subida', 'Segure para subir e solte para descer, enquanto procuramos outra corrida.', 80), slot('Corrida', 'run.slideButton', 'Botão de deslizar', 'Deslizar', 10), slot('Corrida', 'run.jumpButton', 'Botão de pular', 'Pular', 10),
  slot('Corrida', 'run.invasion', 'Invasão', 'Invasão!'), slot('Corrida', 'run.chase', 'Explicação da invasão', 'Você caiu na corrida de {{nome}}. Passe na frente!', 80, '{{nome}} vira quem está sendo perseguido.'),
  slot('Corrida', 'run.training', 'Explicação do treino', 'Corrida de treino. Passe na frente!', 80, 'No lugar da anterior, quando o rival é do sistema, e não uma pessoa.'), slot('Corrida', 'run.entry', 'Caiu mais à frente', '{{metros}} m à frente: +{{pontos}}', 40, '{{metros}} é o quanto a pista pulou, e {{pontos}}, o que isso vale no placar.'),
  slot('Corrida', 'run.go', 'Fim da contagem', 'Já!', 20), slot('Corrida', 'run.overtake', 'Passou o rival', 'Passou {{nome}}!', 40, '{{nome}} vira quem ficou para trás.'),
  slot('Corrida', 'run.victory', 'Venceu a invasão', 'Você venceu {{nome}}!', 40, '{{nome}} vira quem caiu.'), slot('Corrida', 'run.escape', 'O rival saiu da pista', '{{nome}} escapou!', 40, '{{nome}} vira o rival.'),
  slot('Corrida', 'run.fast', 'Item que acelera', 'Acelerou!', 20), slot('Corrida', 'run.slow', 'Item que atrasa', 'Freou!', 20),
  slot('Corrida', 'biome.floresta', '1º cenário', 'Floresta', 30, 'Aparece quando a pessoa chega ao cenário.'), slot('Corrida', 'biome.deserto', '2º cenário', 'Deserto', 30), slot('Corrida', 'biome.gelo', '3º cenário', 'Gelo', 30),
  slot('Corrida', 'biome.vazio', '4º cenário', 'Vazio', 30), slot('Corrida', 'biome.tecnologia', '5º cenário', 'Tecnologia', 30),
  slot('Segredo', 'secret.name', 'Nome antes de descobrir', '???', 24, 'No lugar do nome do personagem secreto. A dica dele fica em Personagens.'),
  slot('Segredo', 'secret.label', 'Selo antes de descobrir', 'Segredo', 20), slot('Segredo', 'run.climb', 'Começou a subida', 'O que está acontecendo?'),
  slot('Segredo', 'run.climbHow', 'Como se mover', 'Segure para ir à direita e solte para ir à esquerda.', 80), slot('Segredo', 'run.meet', 'Ele apareceu', 'Quem é aquele?'), slot('Segredo', 'run.throw', 'Ele começou a jogar', 'Desvie!'),
  slot('Segredo', 'run.secret', 'Chegou ao alto', 'Você descobriu o segredo!'), slot('Segredo', 'run.secretText', 'Chegou ao alto: explicação', 'Ele vai com você no fim da corrida.', 80),
  slot('Segredo', 'run.trap', 'Voltou ao alto', 'Você de novo?', 40, 'Para quem já tem o personagem. Logo depois vem a chuva que elimina.'),
  slot('Segredo', 'result.secret', 'No fim da corrida', 'Personagem secreto: {{nome}}!', 60, '{{nome}} é o personagem.'), slot('Segredo', 'result.secretReview', 'Com a corrida em conferência', '{{nome}} chega quando a equipe conferir a corrida.', 80, '{{nome}} é o personagem.'),
  slot('Fim da corrida', 'result.title', 'Título', 'Fim da corrida!'), slot('Fim da corrida', 'result.record', 'Título com recorde', 'Novo recorde!'),
  slot('Fim da corrida', 'result.unranked', 'Jogada no computador, pelo Telegram', 'No computador, a corrida vale pontos e missões, mas não entra no ranking do grupo.', 140),
  slot('Loja', 'shop.title', 'Título', 'Loja', 24), slot('Loja', 'shop.greeting', 'Fala de quem atende', 'Oi! O que vai levar hoje?', 80), slot('Loja', 'shop.thanks', 'Fala depois da compra', 'Boa escolha! Volte sempre.', 80),
  slot('Loja', 'shop.coins', 'Prateleira das moedas', 'Moedas do FortCards'), slot('Loja', 'shop.characters', 'Prateleira dos personagens', 'Personagens'),
  ...(['coupon', 'star', 'vbuck'] as const).map((coin) => slot('Loja', coinSlot(coin).key, coinSlot(coin).label, '', 24, COIN_HINT, true)), slot('Loja', 'shop.tracks', 'Prateleira das músicas', 'Músicas'), slot('Loja', 'shop.gliders', 'Prateleira dos paraquedas', 'Paraquedas'),
  slot('Ranking', 'ranking.title', 'Título', 'Ranking geral'), slot('Ranking', 'ranking.group', 'No grupo', 'Ranking do grupo'), slot('Ranking', 'ranking.chat', 'Em outra conversa', 'Ranking desta conversa'), slot('Ranking', 'ranking.week', 'No site', 'Ranking da semana'), slot('Ranking', 'ranking.all', 'Todas as conversas do Telegram', 'Todos os grupos', 24),
  slot('Ranking', 'ranking.phoneOnly', 'Aviso para quem está no computador', 'O ranking dos grupos é de quem joga no celular. No computador, a corrida vale pontos e missões.', 140, 'Só aparece no Telegram, com “Quem entra nos rankings dos grupos” em Só celular.'),
  slot('Ranking', 'ranking.join', 'Ainda sem placar', 'Jogue para entrar no ranking.', 80), slot('Ranking', 'ranking.empty', 'Ranking vazio', 'Ninguém pontuou ainda. Seja a primeira pessoa!', 80),
  slot('Como jogar', 'guide.title', 'Título', 'Como jogar', 24),
  ...GUIDE.flatMap(([key, title, text]) => [slot('Como jogar', `guide.${key}.title`, `${title}: título`, title), slot('Como jogar', `guide.${key}.text`, `${title}: texto`, text, 300, key === 'stages' ? '{{fase}} são os metros de cada fase, e {{bonus}}, os pontos do portal.' : '')]),
  slot('Apoiadores', 'menu.support', 'Botão da tela', 'Apoiar', 14), slot('Apoiadores', 'support.title', 'Título da tela', 'Apoie a comunidade', 24),
  slot('Apoiadores', 'support.text', 'Explicação', 'Escreva um destes códigos na loja do Fortnite antes de comprar. Não custa nada a mais e ajuda muito.', 160),
  slot('Apoiadores', 'support.message', 'Fala do personagem', 'Use o código {{codigo}} e apoie {{nome}}!', 160, '{{codigo}} é o código, e {{nome}}, de quem ele é. Vale para os códigos sem uma fala própria.'),
  slot('Apoiadores', 'support.footer', 'Rodapé dos menus', 'Código de apoiador: {{codigo}}', 60, '{{codigo}} é o código.'), slot('Apoiadores', 'support.copied', 'Depois de copiar', 'Código copiado!', 40),
  slot('Elementais', 'elementals.title', 'Título da tela', 'Elementais', 24),
  ...ELEMENTAL_KEYS.flatMap((key) => [slot('Elementais', `rarity.${key}`, `${POWERS[key][0]}: raridade`, POWERS[key][1], 24), slot('Elementais', `power.${key}`, `${POWERS[key][0]}: poder`, POWERS[key][2], 160)]),
];

/** Todos os textos, com as trocas do painel. */
export const textsOf = (changes: Record<string, string>): Record<string, string> => Object.fromEntries(textSlots().map(({ key, defaultText }) => [key, withCoins(changes[key] ?? defaultText)]));

/** Só o que difere do original: um texto original que mude no código chega a quem nunca o trocou. */
export function changedTexts(texts: Record<string, string>): Record<string, string> {
  return Object.fromEntries(textSlots().flatMap(({ key, defaultText }) => { const text = texts[key]?.trim(); return text && text !== defaultText ? [[key, text]] : []; }));
}

export function textProblem(texts: Record<string, string>): string | null {
  const slots = textSlots();
  for (const [key, text] of Object.entries(texts)) {
    const item = slots.find((option) => option.key === key);
    if (!item) return `O texto ${key} não existe neste jogo.`;
    if (text.trim().length > item.maxLength) return `${item.group}, ${item.label}: use até ${item.maxLength} letras.`;
  }
  return null;
}
