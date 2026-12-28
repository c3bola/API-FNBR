import { nativeResponse } from '../resources/command-response';
import { Responses, responseWriter } from '../fortme/fortme.session';

const DATE: [string, string] = ['Data da loja', '28/12/2026'];
const PAGE: Record<string, [string, string]> = { page: ['Página mostrada', '1'], pages: ['Total de páginas', '4'] };
const UNTIL: [string, string] = ['Até quando vale e quanto falta (vazio sem prazo)', '⏰ Até 28/12/2026, 17:00 (3h 20min)'];
const ITEM: Record<string, [string, string]> = {
  item: ['Nome do item', 'Fennec'],
  details: ['Tipo, seção, raridade e pintura', '📦 Body\n📂 Seção: <b>Featured Shop</b>\n✨ Raridade: <b>Import</b>\n🎨 Pintura: <b>Titanium White</b>'],
  price: ['Preço', '700 Credits'],
  until: UNTIL,
  contents: ['O que vem no pacote (vazio se não for um pacote)', ''],
};
const QUERY: [string, string] = ['O que a pessoa procurou', 'fennec'];
const ITEMS: [string, string] = ['Lista de itens com o preço', '• <b>Fennec</b> (Titanium White) — <code>700 Credits</code>\n• <b>Cristiano</b> (Black) — <code>300 Credits</code>'];

/** Tudo o que o bot do Rocket League escreve, por comando. O link da itemshop.gg, exigido pelos termos, entra sempre depois do texto e não é editável. */
export const LOJARL_RESPONSES: Responses = {
  help: [nativeResponse('main', 'Menu inicial',
    '🏎️ <b>Loja Rocket League</b>\n\n'
    + 'Veja a loja do Rocket League sem abrir o jogo:\n\n'
    + '🛒 <code>/loja</code> — Loja atual em imagem\n'
    + '📂 <code>/secoes</code> — Seções, pacotes e itens em breve\n'
    + '🔍 <code>/buscar fennec</code> — Procura por nome, raridade ou cor\n'
    + '⏰ <code>/reset</code> — Quando a loja troca\n'
    + '📜 <code>/historico 25/12/2026</code> — Lojas de dias anteriores\n'
    + '📊 <code>/aparicoes fennec</code> — Quando um item já apareceu\n'
    + '🔔 <code>/alertas</code> — Avisos dos itens que você quer')],
  loja: [
    nativeResponse('main', 'Legenda da imagem',
      '🏎️ <b>Loja Rocket League — {{date}}</b>\n📦 {{items}} itens · Página {{page}}/{{pages}}\n{{until}}\n\n{{sections}}',
      { date: DATE, items: ['Itens na loja', '61'], ...PAGE, until: UNTIL, sections: ['Seções desta página', '• <b>Featured Shop</b> (11)'] }, true),
    nativeResponse('empty', 'Loja vazia', '🛒 A loja do Rocket League está vazia ou sendo atualizada. Tente de novo em alguns minutos.'),
  ],
  secoes: [
    nativeResponse('main', 'Lista de seções', '📂 <b>Seções da loja ({{date}})</b>\nToque em uma seção para ver os itens:\n\n{{sections}}',
      { date: DATE, sections: ['Seções com a quantidade de itens', '1. <b>Featured Shop</b> — 11 itens\n2. <b>RLCS</b> — 17 itens'] }),
    nativeResponse('items', 'Itens de uma seção', '📂 <b>{{section}}</b>\n{{until}}\nPágina {{page}}/{{pages}}\n\n{{items}}\n\n<i>Toque em um item para ver o card.</i>',
      { section: ['Nome da seção', 'Featured Shop'], until: UNTIL, ...PAGE, items: ITEMS }),
  ],
  buscar: [
    nativeResponse('main', 'Card do item', '🏎️ <b>{{item}}</b>\n{{details}}\n💰 Preço: <b>{{price}}</b>\n{{until}}\n\n{{contents}}', ITEM, true),
    nativeResponse('results', 'Vários resultados', '🔍 <b>Resultados para "{{query}}"</b> ({{total}})\n\n{{items}}', { query: QUERY, total: ['Resultados encontrados', '2'], items: ITEMS }),
    nativeResponse('empty', 'Nada encontrado', '🔍 Nada encontrado para <b>{{query}}</b> na loja atual.\n\n💡 Envie <code>/alertas add {{query}}</code> para ser avisado quando aparecer!', { query: QUERY }),
    nativeResponse('usage', 'Como usar', '🔍 Envie o que procurar junto com o comando.\n\n• <code>/buscar fennec</code>\n• <code>/buscar titanium white</code>\n• <code>/buscar black market</code>'),
  ],
  reset: [nativeResponse('main', 'Próxima troca', '⏰ <b>Troca da loja do Rocket League</b>\n📅 Loja atual: <b>{{date}}</b>\n{{until}}\n🕒 A loja troca todo dia às <b>{{time}}</b> (Brasília)\n\n{{upcoming}}', {
    date: DATE, until: UNTIL, time: ['Horário da troca, em Brasília', '17:00'], upcoming: ['Seções anunciadas (vazio sem nenhuma)', '🚀 <b>Em breve:</b>\n• LIGHTNING MCQUEEN (3)'],
  })],
  historico: [
    nativeResponse('main', 'Lista de dias', '📜 <b>Histórico da loja</b>\n{{total}} dias registrados · Página {{page}}/{{pages}}\n\nEscolha uma data ou envie <code>/historico 25/12/2026</code>.',
      { total: ['Dias registrados', '96'], ...PAGE }),
    nativeResponse('day', 'Loja de um dia', '📜 <b>Loja de {{date}}</b>\n📦 {{total}} itens · Seção {{page}}/{{pages}}: <b>{{section}}</b>\n{{note}}\n\n{{items}}', {
      date: DATE, total: ['Itens na loja', '61'], page: ['Seção mostrada', '1'], pages: ['Total de seções', '11'], section: ['Nome da seção', 'Featured Shop'],
      note: ['Aviso quando a loja não mudou no dia pedido', ''], items: ITEMS,
    }),
    nativeResponse('empty', 'Sem registro', '📜 Não há itens registrados.'),
  ],
  aparicoes: [
    nativeResponse('main', 'Aparições do item', '📊 <b>{{item}}</b>\n📌 Aparições registradas: <b>{{total}}</b>\n\n{{stays}}', {
      item: ['Nome do item', 'Fennec'], total: ['Quantas vezes apareceu', '2'], stays: ['As mais recentes', '• 27/12/2026 → na loja agora · 700 Credits\n• 25/12/2026 → 27/12/2026 · 700 Credits'],
    }),
    nativeResponse('usage', 'Como usar', '📊 Envie o nome de um item da loja atual.\n\nExemplo: <code>/aparicoes fennec</code>'),
  ],
  alertas: [
    nativeResponse('main', 'Lista de alertas',
      '🔔 <b>Seus alertas</b>\nQuando um item que combina com eles entrar na loja, eu aviso aqui no privado.\n\n{{alerts}}\n\n💡 Para adicionar: <code>/alertas add fennec</code>\n<i>Para receber, abra a conversa comigo no privado e envie /start.</i>',
      { alerts: ['Os alertas da pessoa', '1. <b>fennec</b>\n2. <b>titanium white</b>'] }),
    nativeResponse('none', 'Sem alertas',
      '🔔 <b>Seus alertas</b>\nVocê ainda não tem nenhum.\n\n💡 Para adicionar: <code>/alertas add fennec</code>\n<i>Para receber, abra a conversa comigo no privado e envie /start.</i>'),
  ],
  postarloja: [nativeResponse('main', 'Publicação iniciada', '📢 Publicando a loja em <b>{{targets}}</b> destino(s). O resultado chega no seu privado.', { targets: ['Destinos configurados', '3'] })],
};

export const { say } = responseWriter(LOJARL_RESPONSES);
