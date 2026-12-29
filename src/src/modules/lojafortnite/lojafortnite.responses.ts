import { nativeResponse } from '../resources/command-response';
import { Responses, responseWriter } from '../fortme/fortme.session';

const DATE: [string, string] = ['Data da loja', '29/12/2026'];
const UNTIL: [string, string] = ['Quando a loja muda', '29/12 às 21h'];
const PAGE: Record<string, [string, string]> = { page: ['Página mostrada', '1'], pages: ['Total de páginas', '9'] };
const QUERY: [string, string] = ['O que a pessoa procurou', 'hulk'];
const ITEMS: [string, string] = ['Lista de itens', '• <b>Hulk</b> — Traje\n• <b>Mulher-Hulk</b> — Traje'];
const SCORE: Record<string, [string, string]> = {
  period: ['Quantas noites entram na conta', '30 últimas noites'], nights_with_hit: ['Noites com pelo menos um acerto', '5 de 30'], night_rate: ['Palpites certos na própria noite', '3,0%'],
  night_chance: ['Acerto na noite escolhendo por sorteio', '0,6%'], weeks_with_hit: ['Listas com alguma volta em até 7 dias', '20 de 24'], week_rate: ['Palpites que voltaram em até 7 dias', '18%'],
  week_chance: ['O mesmo, escolhendo por sorteio', '4,2%'], note: ['Aviso enquanto o placar é uma simulação sobre o passado', ''],
};

/** Tudo o que o bot da Loja Fortnite escreve, por comando. */
export const LOJAFORTNITE_RESPONSES: Responses = {
  help: [nativeResponse('main', 'Menu inicial',
    '🛒 <b>Loja do Fortnite</b>\n\nVeja a loja sem abrir o jogo e saiba quando uma skin voltar:\n\n'
    + '🖼️ <code>/loja</code> — Loja de hoje em imagem\n📂 <code>/secoes</code> — Itens por seção\n🔍 <code>/item hulk</code> — Preço, última vez e aparições\n'
    + '🔔 <code>/avisos hulk</code> — Aviso no privado quando voltar\n✅ <code>/tenho hulk</code> — Marca as skins que você tem\n'
    + '🔮 <code>/previsao</code> — Palpites da próxima loja\n🎯 <code>/placar</code> — Quanto a previsão acerta')],
  loja: [
    nativeResponse('main', 'Legenda da imagem', '🛒 <b>Loja do Fortnite — {{date}}</b>\n📦 {{total}} ofertas · Página {{page}}/{{pages}}\n⏰ Vale até {{until}}\n{{owned}}\n\n{{sections}}', {
      date: DATE, total: ['Ofertas na imagem', '344'], ...PAGE, until: UNTIL, sections: ['Seções desta página', '• <b>Marvel</b> (21)'],
      owned: ['Quantas skins desta loja a pessoa tem (vazio em resposta pública ou sem nenhuma)', '✅ Você já tem 3 itens desta loja'],
    }, true),
    nativeResponse('empty', 'Loja ainda não lida', '🛒 Ainda não tenho a loja de hoje. Tente de novo em alguns minutos.'),
  ],
  secoes: [
    nativeResponse('main', 'Lista de seções', '📂 <b>Seções da loja ({{date}})</b>\n⏰ Vale até {{until}}\n\nToque em uma seção para ver os itens:', { date: DATE, until: UNTIL }),
    nativeResponse('items', 'Itens de uma seção', '📂 <b>{{section}}</b>\nPágina {{page}}/{{pages}}\n\n{{items}}\n\n<i>Toque em um item para ver o card.</i>',
      { section: ['Nome da seção', 'Marvel'], ...PAGE, items: ['Itens com o preço', '• <b>Pacotão Hulk</b> — <code>1.800</code>\n• <b>Hulk</b> — <code>1.500</code> ✅'] }),
  ],
  item: [
    nativeResponse('main', 'Card do item', '🎮 <b>{{item}}</b>\n{{details}}\n\n{{status}}\n📊 Passagens pela loja: <b>{{times}}</b>\n{{history}}', {
      item: ['Nome do item', 'Hulk'], details: ['Tipo, raridade, conjunto e lançamento', '📦 Traje · Série Marvel\n🧩 Conjunto Hulk'],
      status: ['Preço e prazo, ou há quanto tempo está fora', '✅ <b>Na loja agora</b> por <b>1.500 V-Bucks</b>\n⏰ Até 01/01 às 21h'], times: ['Quantas vezes veio à loja', '14'],
      history: ['As passagens mais recentes', '• 26/12/2026 → hoje\n• 01/07/2026 → 08/07/2026'],
    }, true),
    nativeResponse('results', 'Vários resultados', '🔍 <b>Resultados para "{{query}}"</b> ({{total}})\n\n{{items}}', { query: QUERY, total: ['Resultados encontrados', '2'], items: ITEMS }),
    nativeResponse('empty', 'Nada encontrado', '🔍 Não encontrei <b>{{query}}</b>. Confira o nome em português, como aparece no jogo.', { query: QUERY }),
    nativeResponse('usage', 'Como usar', '🔍 Envie o nome do item junto com o comando.\n\n• <code>/item hulk</code>\n• <code>/item cavaleiro negro</code>'),
  ],
  avisos: [
    nativeResponse('main', 'Lista de avisos', '🔔 <b>Seus avisos</b> ({{total}})\nQuando um destes itens voltar à loja, eu aviso no privado.\n\n{{items}}\n\n💡 Para adicionar: <code>/avisos hulk</code>\n<i>Para receber, abra a conversa comigo e envie /start.</i>',
      { total: ['Quantos avisos a pessoa tem', '2'], items: ITEMS }),
    nativeResponse('none', 'Sem avisos', '🔔 <b>Seus avisos</b>\nVocê ainda não tem nenhum.\n\n💡 Para adicionar: <code>/avisos hulk</code>\n<i>Para receber, abra a conversa comigo e envie /start.</i>'),
    nativeResponse('choose', 'Escolher o item', '🔔 Qual destes você quer acompanhar?\n\n{{items}}', { items: ITEMS }),
  ],
  tenho: [
    nativeResponse('main', 'Lista de skins', '✅ <b>Suas skins</b> ({{total}})\nPágina {{page}}/{{pages}}\n\n{{items}}\n\n💡 Para marcar: <code>/tenho hulk</code> ou várias de uma vez: <code>/tenho hulk, rubi</code>',
      { total: ['Quantos itens a pessoa marcou', '2'], ...PAGE, items: ITEMS }),
    nativeResponse('none', 'Nenhuma marcada', '✅ <b>Suas skins</b>\nVocê ainda não marcou nenhuma.\n\n💡 Marque com <code>/tenho hulk</code> ou várias de uma vez: <code>/tenho hulk, rubi</code>'),
    nativeResponse('choose', 'Escolher o item', '✅ Qual destes você tem?\n\n{{items}}', { items: ITEMS }),
    nativeResponse('many', 'Várias de uma vez', '✅ <b>Marcadas:</b> {{added}}\n{{missing}}', { added: ['Nomes marcados', 'Hulk, Rubi'], missing: ['Nomes não encontrados (vazio se todos foram)', '🔍 Não encontrei: hulkk'] }),
  ],
  previsao: [
    nativeResponse('main', 'Palpites da próxima loja', '🔮 <b>Previsão da loja de {{date}}</b>\nSkins com o ritmo de quem costuma voltar por agora:\n\n{{items}}\n\n📈 {{accuracy}}\n<i>É um palpite feito com o histórico, e não informação oficial. A maioria não volta na mesma noite.</i>', {
      date: DATE, items: ['Palpites, do mais provável ao menos', '1. <b>Rubi</b> — fora há 36 dias\n2. <b>Pseudônimo</b> — fora há 45 dias'],
      accuracy: ['Quanto a previsão tem acertado', '18% dos palpites voltaram em até 7 dias (por sorteio seriam 4,2%).'],
    }, true),
    nativeResponse('checked', 'Palpites já conferidos', '🎯 <b>Previsão da loja de {{date}}, conferida</b>\n{{hits}}\n\n{{items}}\n\n📈 {{accuracy}}\n<i>A próxima previsão sai por volta das {{hour}}h.</i>', {
      date: DATE, hits: ['Resultado da noite', 'Acertei 1 de 10 na noite.'], items: ['Palpites com o resultado de cada um', '✅ <b>Rubi</b> — voltou na noite\n▫️ <b>Pseudônimo</b>'],
      accuracy: ['Quanto a previsão tem acertado', '18% dos palpites voltaram em até 7 dias (por sorteio seriam 4,2%).'], hour: ['Hora da próxima previsão', '17'],
    }, true),
    nativeResponse('empty', 'Sem previsão', '🔮 Ainda não fiz nenhuma previsão. A próxima sai por volta das {{hour}}h, no horário de Brasília.', { hour: ['Hora da previsão', '17'] }),
  ],
  placar: [
    nativeResponse('main', 'Placar da previsão', '🎯 <b>Placar da previsão</b>\n{{period}}\n\n<b>Na própria noite</b>\n• Noites com acerto: <b>{{nights_with_hit}}</b>\n• Palpites certos: <b>{{night_rate}}</b> (por sorteio: {{night_chance}})\n\n'
      + '<b>Em até 7 dias</b>\n• Listas com acerto: <b>{{weeks_with_hit}}</b>\n• Palpites que voltaram: <b>{{week_rate}}</b> (por sorteio: {{week_chance}})\n\n{{note}}\n🧠 <i>Toda noite eu confiro o que voltou e ajusto os meus pesos.</i>', SCORE),
    nativeResponse('empty', 'Sem placar', '🎯 Ainda não há previsões conferidas.'),
  ],
  postarloja: [nativeResponse('main', 'Publicação iniciada', '📢 Publicando a loja em <b>{{targets}}</b> destino(s). O resultado chega no seu privado.', { targets: ['Destinos configurados', '3'] })],
};

export const { say } = responseWriter(LOJAFORTNITE_RESPONSES);
