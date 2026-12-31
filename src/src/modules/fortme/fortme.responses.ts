import { nativeResponse } from '../resources/command-response';
import { GARDEN_VARIANT } from './elementals/garden.response';
import { Responses, responseWriter } from './fortme.session';

type Variables = Record<string, [string, string]>;

const LEO = '<a href="tg://user?id=987654321">Léo</a>';
const BIA = '<a href="tg://user?id=555555555">Bia</a>';
const NAME: Variables = { name: ['Nome da pessoa, sem link', 'Ana'] };
const SEARCH: Variables = { search: ['O que a pessoa digitou', 'Duck'] };
const HELPER: Variables = { helper: ['Quem ajudou', 'Léo'] };

const ELEMENTAL: Variables = {
  elemental_name: ['Nome do elemental', 'Duck'], category: ['Categoria', 'Galáxia'],
  elemental: ['Ficha completa', '🌌 <b>Duck</b>\n📁 <i>Categoria: Galáxia</i>\n📍 Local: Lago Preguiça\n💰 Custo de invocação: 500\n🎲 Chance de obtenção: 5%'],
};
const CATEGORY: Variables = { category: ['Categoria, com símbolo', '🌌 <b>Galáxia</b>'], total: ['Elementais da categoria', '12'], owned: ['Quantos a pessoa tem', '7'] };
const SPRITE: Variables = { elemental_name: ['Nome do elemental', 'Duck'], owned: ['Quantas cartas a pessoa tem', '2'], total: ['Cartas do elemental', '5'] };
const PROGRESS: Variables = {
  bar: ['Barra de progresso', '●●●●●●●○○○'], percent: ['Porcentagem da coleção', '72'], owned: ['Coletados', '72'], total: ['Total de elementais', '100'],
};
const NO_GAME = '⚖️ <b>Comparar Coleções</b>\n\nPara comparar sua coleção com a de um amigo, você pode:\n'
  + '1. Responder a uma mensagem dele com <code>/comparar</code>\n2. Digitar <code>/comparar @username_dele</code>';

const DAILY: Variables = { phrase: ['Frase cadastrada na skin, em Conteúdos', `Hoje o ${LEO} está de Ninja!`], skin: ['Nome da skin', 'Ninja'] };
const DAILY_AGAIN: Variables = { hearts: ['Votos de coração', '3'], hats: ['Votos de raiva', '1'] };
const daily = () => [
  nativeResponse('main', 'Skin do dia', '{{phrase}}', DAILY, true),
  nativeResponse('repeated', 'Já usou hoje', '🎯 Ei {{user}}, sua skin tá aqui! Dá uma olhada e arrasa no lobby! 🕹️\n\nVotos: ❤️ {{hearts}} | 😡 {{hats}}', DAILY_AGAIN),
];

const TYPES = '• /ranking x1 - Top X1\n• /ranking fortme - Mais amado/odiado\n• /ranking fortgirl - Mais amada/odiada\n'
  + '• /ranking jonesyme - Jonesy favorito/menos favorito\n• /ranking tryhard - Mais tryhard/banana\n• /ranking elementais - Top Colecionadores';
const RESETS = '\n\n💡 <i>Ranking reseta todo dia!</i>';
const DUELISTS: Variables = { player1: ['Quem desafiou', LEO], player2: ['Quem foi desafiado', BIA] };
const EVENT: Variables = { event: ['Nome do evento', 'FNBR Awards 2026'] };

/** Tudo o que o FortMe escreve, por comando. O painel abre estes textos no editor. */
export const FORTME_RESPONSES: Responses = {
  help: [nativeResponse('main', 'Resposta', '🎮 <b>Comandos do FortMe</b>\n\n{{commands}}\n\n<i>💎 Exclusivo do Clubinho Fortnite Brasil</i>',
    { commands: ['Comandos que a pessoa pode usar, por módulo', '<b>Skins</b>\n/fortme - Sua skin do dia\n/combo - Monte o seu combo'] })],
  ranking: [
    nativeResponse('main', 'X1', `🏆 <b>Top 10 X1 do Grupo:</b>\n\n{{ranking}}\n\n{{title}}\n\n💡 <i>Use /ranking [tipo] para outros rankings:</i>\n${TYPES}`, {
      ranking: ['Lista de posições', `🥇 <b>1.</b> ${LEO} – 6 vitória(s) (75.0%)\n🥈 <b>2.</b> ${BIA} – 3 vitória(s) (50.0%)`],
      title: ['Título de quem lidera (pode ficar vazio)', '🔥 <b>DOMINANDO OS DUELOS!</b> 🔥'],
    }),
    nativeResponse('duels_empty', 'X1 sem duelos', '🏆 <b>Ranking de X1s:</b>\n\n🤷‍♂️ Ninguém venceu um duelo ainda!\n💥 Use /x1 em resposta à mensagem de alguém para começar!'),
    nativeResponse('skins', 'Skins do dia', `💖 <b>Ranking {{ranking_name}} do Dia:</b>\n\n{{ranking}}${RESETS}`, {
      ranking_name: ['Nome do ranking', 'FortMe'], ranking: ['Mais amado e mais odiado', `💖 <b>MAIS AMADO:</b> ${LEO}\n   5 voto(s) ❤️\n\n😡 <b>MAIS ODIADO:</b> ${BIA}\n   2 voto(s) 😡`],
    }),
    nativeResponse('skins_empty', 'Skins sem votos', '💖 <b>Ranking {{ranking_name}}:</b>\n\n🤷‍♂️ Ninguém votou ainda hoje!\nUse {{command}} para começar!',
      { ranking_name: ['Nome do ranking', 'FortMe'], command: ['Comando da skin', '/fortme'] }),
    nativeResponse('tryhard', 'Try Hard',
      `⛏️ <b>Ranking Tryhard do Dia:</b>\n\n🌟 <b>MAIS TRYHARD:</b> {{most}}\n   {{most_value}}% tryhard!\n\n🍌 <b>MAIS EMBANANADO:</b> {{least}}\n   {{least_value}}% banana!${RESETS}`, {
        most: ['Mais Try Hard', LEO], most_value: ['Porcentagem de Try Hard', '96'], least: ['Mais embananado', BIA], least_value: ['Porcentagem de banana', '88'],
      }),
    nativeResponse('tryhard_empty', 'Try Hard sem uso', '⛏️ <b>Ranking Tryhard:</b>\n\n🤷‍♂️ Ninguém usou /tryhardme hoje!\nUse /tryhardme para começar!'),
    nativeResponse('collectors', 'Colecionadores',
      '📦 <b>Top 10 Colecionadores (Global):</b>\n\n{{ranking}}\n\n💡 <i>Este ranking soma os colecionadores do bot inteiro na temporada atual.</i>',
      { ranking: ['Lista de posições', `🥇 <b>1.</b> ${LEO} – 98 elemental(is)\n🥈 <b>2.</b> ${BIA} – 72 elemental(is)`] }),
    nativeResponse('collectors_empty', 'Sem colecionadores', '📦 <b>Ranking de Colecionadores:</b>\n\n🤷‍♂️ Ninguém começou uma coleção ainda!\nUse /elementais para começar a coletar!'),
    nativeResponse('invalid', 'Tipo inválido', `❌ <b>Tipo de ranking inválido!</b>\n\n<i>Rankings disponíveis:</i>\n${TYPES}`),
  ],
  elementais: [
    nativeResponse('main', 'Início', '👤 {{user}}\n\n<b>Como você quer explorar seus Elementais?</b>'),
    nativeResponse('list', 'Modo lista', '🌟 <b>Modo Lista</b>\n\nEscolha uma categoria para explorar:'),
    nativeResponse('gallery', 'Modo galeria', '🖼️ <b>Modo Galeria</b>\n\nEscolha uma categoria para ver as cartas:'),
    nativeResponse('category', 'Categoria',
      '{{category}}\n<i>{{total}} elemental(is) — {{owned}} na sua coleção</i>\n\nToque no nome para ver a ficha, no ✅ para colecionar, ou na 👑 para dominar:', CATEGORY),
    nativeResponse('card', 'Ficha do elemental', '{{elemental}}', ELEMENTAL, true),
    nativeResponse('sprites', 'Por elemental', '🌟 <b>Visualização por Elemental</b>\n\nEscolha um elemental para gerir as suas cartas de forma rápida:'),
    nativeResponse('sprite', 'Cartas de um elemental', '👾 <b>{{elemental_name}}</b>\n\nMarque no ✅ o que você tem e na 👑 o que já dominou:', SPRITE),
    nativeResponse('mosaic', 'Imagem de um elemental', '👾 <b>{{elemental_name}}</b>\n<i>{{owned}} de {{total}} na sua coleção</i>', SPRITE, true),
  ],
  sprite: [
    nativeResponse('main', 'Ficha', '{{elemental}}', ELEMENTAL, true),
    nativeResponse('usage', 'Como usar', '🔍 <b>Busca de Elemental</b>\n\nInforme o nome do elemental que deseja buscar:\n<code>/sprite Duck</code>'),
    nativeResponse('notfound', 'Não encontrado', '🔍 Nenhum elemental encontrado para <b>{{search}}</b> na temporada atual.\n\nVerifique o nome e tente novamente.', SEARCH),
  ],
  colecao: [
    nativeResponse('main', 'Coleção', '📦 <b>Coleção de {{name}}{{filter}}</b>\n\n{{categories}}\n\n<i>Total: {{total}} elemental(is).</i>\n{{ignored}}', {
      ...NAME, filter: ['Filtro usado (vazio sem filtro)', ' (Galáxia)'], categories: ['Progresso por categoria', '🌌 <b>Galáxia</b>  ●●●○○  <i>7/12</i>'],
      total: ['Total da pessoa', '7'], ignored: ['Palavras ignoradas no filtro', ''],
    }, true),
    nativeResponse('empty', 'Coleção vazia', '📦 <b>Coleção de {{name}}</b>\n\nVocê ainda não marcou nenhum elemental. Use /elementais para explorar!', NAME),
  ],
  faltam: [
    nativeResponse('main', 'O que falta', '🎯 <b>O que falta para {{name}}{{filter}}</b>\n\n{{categories}}\n\n<i>Total: ainda faltam {{total}} elemental(is).</i>\n{{ignored}}', {
      ...NAME, filter: ['Filtro usado (vazio sem filtro)', ' (Galáxia)'], categories: ['Quantos faltam por categoria', '🌌 <b>Galáxia</b>: <i>Faltam 5</i>'],
      total: ['Total que falta', '5'], ignored: ['Palavras ignoradas no filtro', ''],
    }, true),
    nativeResponse('complete', 'Coleção completa',
      '🏆 <b>Incrível, {{name}}! Parabéns!</b>\n\nVocê já obteve 100% dos elementais ativos no momento!\n\nAjude os demais membros da comunidade a completarem as suas coleções! 🤝', NAME),
    nativeResponse('complete_filter', 'Filtro completo', '🏆 <b>Incrível, {{name}}!</b> Você já possui todos os elementais do filtro: <b>{{filter}}</b>!', { ...NAME, filter: ['Filtro usado', 'Galáxia'] }),
  ],
  estatisticas: [nativeResponse('main', 'Resposta',
    '📊 <b>Estatísticas da Coleção</b>\n\n🃏 Progresso geral: {{bar}} <b>{{percent}}%</b>\n📦 {{owned}} de {{total}} elemental(is) coletado(s)\n\n<b>Por categoria:</b>\n{{categories}}',
    { ...PROGRESS, categories: ['Progresso por categoria', '🌌 Galáxia: 7/12 (58%)'] })],
  perfil: [nativeResponse('main', 'Resposta',
    '👤 <b>{{name}}</b>{{handle}}\n\n🃏 <b>Coleção</b>\n{{bar}} <b>{{percent}}%</b>\n{{owned}} de {{total}} elementais coletados\n\n'
      + '⚙️ <b>Configurações</b>\nPedidos de ajuda: {{help}}\nMensagens privadas: {{dm}}\nMarcação no grupo: {{mentions}}', {
      ...NAME, handle: ['Usuário do Telegram (vazio sem um)', ' · @ana'], ...PROGRESS,
      help: ['Aceita pedidos de ajuda', '✅ Aceita'], dm: ['Aceita mensagens privadas', '❌ Recusa'], mentions: ['Aceita marcação', '✅ Aceita'],
    })],
  configsprites: [nativeResponse('main', 'Resposta', '⚙️ <b>Configurações — Elementais</b>\n\nToque em uma opção para alternar:\n\n{{options}}',
    { options: ['Estado de cada opção', '• Pedidos de ajuda: <b>Ativado</b>\n• Mensagens privadas: <b>Desativado</b>'] })],
  comparar: [
    nativeResponse('main', 'Comparação',
      '⚖️ <b>Comparação de Coleções</b>\n\n👤 <b>{{name}}</b>: {{mine}}/{{total}} ({{mine_percent}}%)\n👤 <b>{{other}}</b>: {{theirs}}/{{total}} ({{theirs_percent}}%)\n\n'
        + '🤝 <b>Em comum:</b> {{common}} elemental(is)\n📈 <b>Só você tem:</b> {{only_mine}} elemental(is)\n📉 <b>Só {{other}} tem:</b> {{only_theirs}} elemental(is)\n\n'
        + '<i>Dica: use /ajuda caso {{other}} tenha elementais de que você precisa!</i>', {
        ...NAME, other: ['A outra pessoa', 'Léo'], mine: ['Quantos você tem', '72'], theirs: ['Quantos a outra pessoa tem', '60'], total: ['Total de elementais', '100'],
        mine_percent: ['Sua porcentagem', '72'], theirs_percent: ['Porcentagem da outra pessoa', '60'],
        common: ['Em comum', '50'], only_mine: ['Só você tem', '22'], only_theirs: ['Só a outra pessoa tem', '10'],
      }),
    nativeResponse('usage', 'Como usar', NO_GAME),
    nativeResponse('notfound', 'Pessoa não encontrada', '⚠️ O usuário <b>@{{search}}</b> não foi encontrado. Ele precisa já ter interagido com o bot antes.', { search: ['Usuário procurado', 'leo'] }),
  ],
  guardioes: [
    nativeResponse('main', 'Ranking', '🛡️ <b>Guardiões dos Elementais - Top Ajudantes</b>\n\n{{ranking}}', { ranking: ['Lista de posições', '🥇 <b>Léo</b> — 12 ajuda(s)\n🥈 <b>Bia</b> — 8 ajuda(s)'] }),
    nativeResponse('empty', 'Sem ajudas', '🛡️ <b>Guardiões dos Elementais</b>\n\nAinda não há registros de ajudas neste grupo.\nResponda a quem te ajudou com /agradecer para começar a movimentar a comunidade!'),
  ],
  diario: [
    nativeResponse('main', 'Últimas marcações', '📰 <b>Diário da Comunidade - Últimas Marcações</b>\n\n{{activity}}', { activity: ['Lista de marcações', '• [14:32] <b>Léo</b> obteve <b>Duck</b> (<i>Galáxia</i>)'] }),
    nativeResponse('empty', 'Sem atividade', '📰 <b>Diário da Comunidade</b>\n\nNenhuma atividade recente encontrada.\nAs marcações dos membros do grupo aparecerão aqui!'),
  ],
  agradecer: [
    nativeResponse('main', 'Escolher categoria', '🤝 <b>Agradecimento para {{helper}}</b>\n\nEscolha a categoria dos elementais que você recebeu:', HELPER),
    nativeResponse('elementals', 'Marcar elementais', '{{category}}\n\nMarque quais elementais <b>{{helper}}</b> te ajudou a conseguir:', { ...HELPER, category: ['Categoria, com símbolo', '🌌 <b>Galáxia</b>'] }),
    nativeResponse('done', 'Registrado',
      '🎉 <b>Agradecimento Registrado!</b>\n\n{{name}} conseguiu <b>{{total}} elemental(is)</b> com a ajuda de <b>{{helper}}</b>.\n\n{{result}}\n\nObrigado por fortalecer a comunidade! 🛡️', {
        ...NAME, ...HELPER, total: ['Elementais marcados', '2'], result: ['O que entrou na coleção', '🌟 <b>2 novo(s) elemental(is)</b> entraram na coleção de Ana!'],
      }),
  ],
  ajuda: [
    nativeResponse('main', 'Confirmar elemental', '❓ <i>É este o elemental que você está procurando?</i>\n\n{{elemental}}', ELEMENTAL, true),
    nativeResponse('helpers', 'Quem pode ajudar',
      '🆘 <b>Buscando Ajuda</b>\n\n{{user}} procura: {{elemental}}\n\nEstes colecionadores possuem o elemental e aceitam pedidos de ajuda:\n\n{{helpers}}\n\n'
        + '<blockquote>⚠️ <b>Não chame os membros no privado</b> para pedir um elemental, a menos que a pessoa autorize aqui no grupo.</blockquote>\n\n'
        + '<i>Responda uma mensagem de quem te ajudar com /agradecer para registrar o ato!</i>',
      { elemental: ['Elemental procurado', '🌌 <b>Duck</b> (<i>Galáxia</i>)'], helpers: ['Quem tem o elemental', '• @leo\n• <b>Bia</b>'] }),
    nativeResponse('nobody', 'Ninguém tem',
      '🆘 <b>Buscando Ajuda</b>\n\n{{user}} procura: {{elemental}}\n\nNenhum colecionador possui este elemental com pedidos de ajuda ativos. 😔', { elemental: ['Elemental procurado', '🌌 <b>Duck</b> (<i>Galáxia</i>)'] }),
    nativeResponse('usage', 'Como usar',
      '🔍 <b>Buscar Ajudantes</b>\n\nInforme o nome do elemental que você precisa encontrar:\n<code>/ajuda Duck</code>\n<i>Ou pesquise a categoria diretamente:</i>\n<code>/ajuda Duck Galáxia</code>'),
    nativeResponse('notfound', 'Não encontrado', '🔍 Nenhum elemental encontrado para "<b>{{search}}</b>" na temporada atual.\nVerifique o nome e tente novamente.', SEARCH),
    nativeResponse('choose', 'Mais de um elemental', '🔍 Encontrei <b>{{total}}</b> elementais para "{{search}}". Escolha um:', { ...SEARCH, total: ['Quantos foram encontrados', '3'] }),
    nativeResponse('categories', 'Escolher categoria', '🔍 Escolha a categoria de <b>{{elemental_name}}</b> que você procura:', { elemental_name: ['Nome do elemental', 'Duck'] }),
    nativeResponse('no_category', 'Categoria inexistente', '⚠️ <b>{{elemental_name}}</b> não existe na categoria <b>{{category}}</b>.', { elemental_name: ['Nome do elemental', 'Duck'], category: ['Categoria', 'Galáxia'] }),
  ],
  jardim: [GARDEN_VARIANT],
  addcapa: [
    nativeResponse('main', 'Galeria', '🖼️ <b>Galeria de Capas</b>\n\n<b>Nome:</b> {{cover}}\n{{is_default}}\n\n<blockquote>Para usar uma imagem sua, responda a ela com /addcapa.</blockquote>',
      { cover: ['Nome da capa', 'Praia'], is_default: ['Aviso de capa padrão (vazio nas demais)', '<i>(Capa padrão do bot)</i>'] }, true),
    nativeResponse('saved', 'Capa salva', '✅ <b>Capa personalizada salva!</b>\n\nUse /jardim para ver como ficou.'),
  ],
  fortme: daily(), fortgirl: daily(), jonesyme: daily(),
  tryhardme: [
    nativeResponse('main', 'Resultado', '⛏️ Hoje o {{user}} está {{tryhard}}% Try Hard 🌟 e {{banana}}% Embananado 🍌', { tryhard: ['Porcentagem de Try Hard', '64'], banana: ['Porcentagem de banana', '36'] }, true),
    nativeResponse('repeated', 'Já usou hoje', '⛏️ {{user}}, você já usou o comando hoje! Você está {{tryhard}}% Try Hard 🌟\nAmanhã tem mais!', { tryhard: ['Porcentagem de Try Hard', '64'] }),
  ],
  combo: [
    nativeResponse('main', 'Combo', '🎨 <b>{{combo}}</b> · combo de {{user}}\n\n{{items}}',
      { combo: ['Nome do combo', 'Ninja'], items: ['Itens do combo', '▪️ Acessório: <b>Lâminas do Ninja</b>\n▪️ Picareta: <b>Katanas Duplas</b>'] }, true),
    nativeResponse('usage', 'Como usar', [
      '🎨 <b>Monte o seu combo</b>', '', 'Envie a skin e os itens que quiser, separados por <code>|</code>:',
      '<code>/combo Ninja | Lâminas do Ninja | Katanas Duplas</code>', '',
      'O que faltar entre acessório, picareta, asa-delta e envelopamento eu completo. O mascote só entra se você pedir.',
      '💎 Membros do Clubinho podem publicar o combo no site do Elementário.',
    ].join('\n')),
  ],
  x1: [
    nativeResponse('main', 'Duelo aberto', '🔥 <b>DUELO INICIADO!</b> 🔥\n\n{{user}} desafiou {{rival}} para um X1!\n\n⚡ Escolham suas ações:', { rival: ['Quem foi desafiado', LEO] }),
    nativeResponse('result', 'Resultado', '🏁 <b>RESULTADO DO DUELO!</b> 🏁\n\n{{result}}', { ...DUELISTS, result: ['Frase sorteada com quem venceu', `${LEO} atacou enquanto ${BIA} fugia!`] }),
    nativeResponse('active', 'Duelo já aberto', '⚡ Já existe um duelo rolando entre {{user}} e {{rival}}! Aguardem o resultado!', { rival: ['Quem foi desafiado', LEO] }),
    nativeResponse('usage', 'Desafio por menção',
      '⚠️ Para desafiar alguém, você precisa <b>responder à mensagem</b> da pessoa!\n\n💡 Menções com @usuario não funcionam porque não consigo identificar quem você quer desafiar.\n\n'
        + '✅ <b>Como usar:</b> responda uma mensagem da pessoa e digite /x1'),
    nativeResponse('solo', 'Sem adversário', '{{phrase}}', { phrase: ['Frase sorteada', 'Ana quer brigar com o espelho! 🪞'] }),
    nativeResponse('bot', 'Desafiou um bot', '{{phrase}}', { phrase: ['Frase sorteada', 'Ana, eu não brigo com humanos. 🤖'] }),
  ],
  x1stats: [
    nativeResponse('main', 'Com duelos', [
      '📊 <b>Estatísticas de X1 do dia:</b>',
      '🎯 <b>Números Gerais:</b>\n• Duelos iniciados: <b>{{total}}</b>\n• Concluídos: <b>{{completed}}</b> ({{completed_percent}}%)\n• Abandonados: <b>{{abandoned}}</b> ({{abandoned_percent}}%)',
      '{{champion}}', '{{runaway}}', '⚡ <b>Mais ativos:</b>\n{{active}}',
      '👥 <b>Participação:</b>\n• Jogadores únicos: <b>{{players}}</b>\n• Média de duelos por jogador: <b>{{average}}</b>',
      '{{tip}}', '🔄 <i>As estatísticas resetam todo dia à meia-noite!</i>',
    ].join('\n\n'), {
      total: ['Duelos iniciados', '10'], completed: ['Concluídos', '8'], completed_percent: ['Concluídos, em %', '80.0'], abandoned: ['Abandonados', '2'], abandoned_percent: ['Abandonados, em %', '20.0'],
      champion: ['Campeão do dia (pode ficar vazio)', `🏆 <b>Campeão do dia:</b>\n${LEO} – 4 vitória(s)`], runaway: ['Quem mais fugiu (pode ficar vazio)', `🏃‍♂️ <b>Rei da fuga:</b>\n${BIA} – 2 fuga(s)`],
      active: ['Mais ativos', `🥇 ${LEO} – 6 duelo(s)\n🥈 ${BIA} – 4 duelo(s)`], players: ['Jogadores únicos', '5'], average: ['Média de duelos', '4.0'],
      tip: ['Dica conforme a participação (pode ficar vazia)', '💡 <b>Dica:</b> Excelente! 80% dos duelos foram concluídos! 🎉'],
    }),
    nativeResponse('empty', 'Sem duelos', '📊 <b>Estatísticas de X1 do dia:</b>\n\n🤷‍♂️ Nenhum duelo foi iniciado hoje ainda!\n💥 Use /x1 em resposta à mensagem de alguém para começar as estatísticas!'),
  ],
  votacao: [
    nativeResponse('main', 'Categorias',
      '🏆 <b>{{event}}</b>\n{{subtitle}}\n\nEscolha seus favoritos em cada categoria e envie no final. <b>Os votos só podem ser enviados uma vez.</b>\n\n{{categories}}\n\n{{ends}}', {
        ...EVENT, subtitle: ['Subtítulo do evento (pode ficar vazio)', '<i>Os melhores do ano</i>'], categories: ['Categorias e o que já foi escolhido', '✅ Melhor skin\n⬜ Melhor mapa'],
        ends: ['Fim da votação (pode ficar vazio)', '⏳ Votação até 31/12, 23:59.'],
      }),
    nativeResponse('category', 'Uma categoria', '🏆 <b>{{category}}</b>\n{{description}}\n\n{{rule}}\n\n{{choices}}', {
      category: ['Nome da categoria', 'Melhor skin'], description: ['Descrição (pode ficar vazia)', '<i>A favorita da comunidade</i>'], rule: ['Quantos podem ser escolhidos', 'Escolha um.'],
      choices: ['Escolhas da pessoa (vazio sem nenhuma)', '<b>Suas escolhas:</b> Ninja'],
    }),
    nativeResponse('review', 'Conferência', '📨 <b>Confira seus votos no {{event}}</b>\n\n{{choices}}\n\n⚠️ Depois de enviar não dá para mudar.', { ...EVENT, choices: ['Escolhas por categoria', '<b>Melhor skin</b>: Ninja'] }),
    nativeResponse('sent', 'Votos enviados', '🗳️ <b>Votos enviados!</b>\n\nObrigado por votar no <b>{{event}}</b>, {{name}}. Agora é torcer! 🏆', { ...EVENT, ...NAME }),
    nativeResponse('already', 'Já votou', '✅ Você já votou no <b>{{event}}</b>. Os votos só podem ser enviados uma vez.', EVENT),
    nativeResponse('closed', 'Sem votação', 'Não há votação aberta ou foi encerrada, até ano que vem.'),
  ],
  games: [
    nativeResponse('main', 'Um jogo', '🎮 <b>{{title}}</b>\n\n{{description}}\n\n{{notice}}', {
      title: ['Nome do jogo', 'Corrida Infinita'], description: ['Descrição escrita no painel', 'Corra, desvie dos obstáculos e capture os elementais!'], notice: ['Aviso de jogo em teste (vazio nos abertos)', ''],
    }, true),
    nativeResponse('empty', 'Sem jogos', '🎮 Nenhum jogo está aberto agora. Volte em breve!'),
  ],
};

export const { say, note } = responseWriter(FORTME_RESPONSES);
