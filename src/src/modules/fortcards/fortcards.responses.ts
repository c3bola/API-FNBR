import { nativeResponse } from '../resources/command-response';
import { Responses, responseWriter } from '../fortme/fortme.session';

const ANA = '<a href="tg://user?id=123456789">Ana</a>';
const LEO = '<a href="tg://user?id=987654321">Léo</a>';

const CARD: Record<string, [string, string]> = {
  card: ['Raridade, número e nome do card', '🟣 <code>2060</code> | <b>Bola Amarela</b>'],
  card_id: ['Número do card', '2060'],
  card_name: ['Nome da skin', 'Bola Amarela'],
  description: ['Descrição da skin', '<i>Acerte todas as caçapas.</i>'],
  season: ['Temporada de lançamento', '🗓 Capítulo 2: Temporada Remix'],
  origin: ['Origem ou preço no jogo', '⭐️ Passe de Batalha'],
  total: ['Quantos deste card a pessoa tem', '1'],
};
const SHEET = '{{card}}\n{{description}}\n\n{{season}}\n{{origin}}\n\n<b>Total:</b> {{total}}';
const REMAINING: Record<string, [string, string]> = { ...CARD, coin: ['Símbolo da moeda usada', '🎟'], remaining: ['Quantos pacotinhos ainda pode abrir', '2'] };
const PACK = `Parabéns, {{user}}!\nVocê rasgou um pacotinho e ganhou:\n\n${SHEET}\n{{coin}} Restam: {{remaining}}`;

const TRADE: Record<string, [string, string]> = {
  owner: ['Quem propôs a troca', ANA],
  give: ['Cards que ela oferece', '🟣 <code>12</code> | <b>Ninja</b>'],
  take: ['Cards que ela pede', '🔵 <code>34</code> | <b>Penny</b>'],
};
const PARTNER: Record<string, [string, string]> = { ...TRADE, partner: ['A outra pessoa', LEO] };
const OFFER = '🔁 <b>Oferta de troca</b>\n\n{{owner}} oferece:\n{{give}}\n\nE quer receber:\n{{take}}';

const LIMIT: Record<string, [string, string]> = {
  limit: ['Limite de cards de cada lado', 'até 3 cards'], more: ['Como entregar mais de um num pedido (vazio se o limite é 1)', 'Para deixar escolher até 3: <code>/trocar x3 &gt; 34</code>.'],
};
const QUOTA = '📊 <b>Você abriu neste mês:</b>\nTrocas com os cards definidos: 2 de 10\nPedidos em aberto: 1 de 5';

export type Art = 'sobre' | 'criaralbum' | 'card' | 'estrela' | 'clube' | 'evoluir' | 'trocas' | 'oferecer' | 'saldo' | 'tarefas' | 'apoie';
export const art = (name: Art) => `/uploads/fortcards/tutorial/${name}.webp`;

/** Passos do /ajuda, na ordem dos botões, e a arte de cada um. */
export const TUTORIAL = [
  ['main', 'sobre'], ['album', 'criaralbum'], ['coupons', 'card'], ['stars', 'estrela'], ['crew', 'clube'], ['evolution', 'evoluir'], ['trades', 'trocas'],
  ['balance', 'saldo'], ['quests', 'tarefas'], ['support', 'apoie'], ['commands', 'sobre'],
] as const satisfies readonly (readonly [string, Art])[];

/** Tudo o que o FortCards escreve, por comando. O painel abre estes textos no editor. */
export const FORTCARDS_RESPONSES: Responses = {
  start: [
    nativeResponse('main', 'Primeira vez',
      'Olá, {{user}}! 👋\n\nEu sou o <b>FortCards</b>, o bot de coleção de cards do Fortnite.\n\n🎁 Você já começa com <b>{{coupons}}</b> cupom(ns) de skin.',
      { coupons: ['Cupons de boas-vindas', '3'] }, art('sobre')),
    nativeResponse('returning', 'Quem já iniciou',
      'Olá de novo, {{user}}! 👋\n\nVocê já iniciou o bot. Envie /card para abrir um pacotinho ou /album para ver a sua coleção.', {}, art('sobre')),
  ],
  ajuda: [
    nativeResponse('main', '1. Boas-vindas',
      '🃏 <b>Bem-vindo ao FortCards!</b>\n\nAqui você coleciona cards das skins do Fortnite, monta o seu álbum e troca as repetidas com a comunidade.', {}, art('sobre')),
    nativeResponse('album', '2. Álbum',
      '📔 <b>O álbum</b>\n\nEnvie /capa para escolher a capa e criar o seu álbum. Depois, /album mostra todos os seus cards.\n\nPara rever um card, envie o número dele: <code>/album 123</code>.', {}, art('criaralbum')),
    nativeResponse('coupons', '3. Cupons', '🎟 <b>Cupons de skin</b>\n\nCada cupom abre um pacotinho com skins {{origin}}: é só enviar /card. {{cards}}\n\n{{coupons}}', {
      coupons: ['Horários, limite e prazo dos cupons grátis (vazio sem horários)', 'De graça, chega 1 Cupom de skin em cada horário: 09:00, 15:00, 21:00 (Brasília), até você juntar 10. Ficou sem aparecer? Você recebe os das últimas 48 horas; os mais antigos se perdem.'],
      origin: ['De onde vêm as skins do cupom', 'da Loja de Itens'], cards: ['Quantos cards vêm no pacotinho', 'Ele traz 1 card; quem assina o Clubinho pode receber mais, conforme o plano.'],
    }, art('card')),
    nativeResponse('stars', '4. Estrelas',
      '⭐️ <b>Estrelas de batalha</b>\n\nAbra {{per_star}} pacotinhos de cupom no mesmo dia para ganhar uma estrela. {{rules}}\n\nUse /estrela para abrir um pacotinho com skins {{origin}}. {{cards}}', {
        per_star: ['Pacotinhos para ganhar uma estrela', '3'], rules: ['As outras condições da estrela', 'É no máximo 1 por dia (o dia vira à meia-noite, em Brasília), e só ganha quem não tem nenhuma guardada.'],
        origin: ['De onde vêm as skins da estrela', 'do Passe de Batalha'], cards: ['Quantos cards vêm no pacotinho', 'Ele traz 1 card.'],
      }, art('estrela')),
    nativeResponse('crew', '5. Clube',
      '💎 <b>Skins do Clube</b>\n\nQuem assina o Clubinho recebe skins do Clube do Fortnite com /clube. A quantidade por mês depende do plano.\n\nElas são exclusivas: só podem ser trocadas entre assinantes.', {}, art('clube')),
    nativeResponse('evolution', '6. Evolução',
      '🧬 <b>Evolução</b>\n\nJunte {{copies}} cópias da mesma skin e envie /evoluir para liberar o próximo estilo dela. Com {{copies}} cópias desse estilo, vem o seguinte.\n\nO card original continua no seu álbum.',
      { copies: ['Cópias por evolução', '4'] }, art('evoluir')),
    nativeResponse('trades', '7. Trocas',
      '🔁 <b>Trocas</b>\n\n<b>Com os cards definidos.</b> Num grupo, responda à mensagem da pessoa com os seus cards, o sinal <b>&gt;</b> e os dela, {{limit}} de cada lado:\n<code>/trocar 12 &gt; 34</code>\nAqui no privado, o mesmo comando publica na vitrine uma oferta de 1 card por 1 card. No site, também dá para usar {{limit}}.\n\n'
        + '🙋 <b>Pedido aberto.</b> Marque com /paratroca os cards que aceita entregar e peça só o que falta: <code>/trocar &gt; 34</code>. Quem aceitar escolhe um dos seus marcados. {{more}}\n\n💫 Guarde em /desejos os cards que você quer: eu aviso quando um deles entrar para troca.', {
        limit: ['Limite de cards de cada lado', 'até 3 cards'], more: ['Como entregar mais de um num pedido (vazio se o limite é 1)', 'Para deixar escolher até 3: <code>/trocar x3 &gt; 34</code>.'],
      }, art('trocas')),
    nativeResponse('balance', '8. Saldo',
      '💰 <b>Saldo</b>\n\n/saldo mostra os seus cupons, estrelas e V-Bucks.\n\nCom os V-Bucks da coleção você compra cards das skins que estão na Loja de hoje: envie /loja ou abra https://fortcards.me/loja', {}, art('saldo')),
    nativeResponse('quests', '9. Missões', '📋 <b>Missões</b>\n\n/tarefas lista as missões e mostra o que falta em cada uma. Algumas voltam de tempos em tempos.\n\nNas missões de trocar, repetir os mesmos cards com a mesma pessoa em 30 dias não conta de novo. Uma troca ou um pedido publicado conta depois de 1 hora aberto, ou quando alguém aceita.', {}, art('tarefas')),
    nativeResponse('support', '10. Apoie',
      '💜 <b>Apoie a comunidade</b>\n\n/apoie mostra os códigos de criador da comunidade. Use um deles na Loja de Itens do Fortnite: você não paga nada a mais.\n\nBoa sorte e boa coleção! 🏆', {}, art('apoie')),
    nativeResponse('commands', '11. Comandos', '📚 <b>Todos os comandos</b>\n\n{{commands}}\n\n🌐 Tudo isso também está em https://fortcards.me/como-jogar',
      { commands: ['Comandos que a pessoa pode usar, por módulo', '<b>Coleção de Cards</b>\n/card - Abre um pacotinho com um cupom\n/album - Mostra os seus cards'] }, art('sobre')),
  ],
  apoie: [
    nativeResponse('main', 'Com códigos', '💜 <b>Apoie a comunidade</b>\n\nUse um destes códigos de criador na Loja de Itens:\n{{codes}}',
      { codes: ['Lista de códigos', '• <code>FNBR</code>\n• <code>C3BOLA</code>'] }, art('apoie')),
    nativeResponse('empty', 'Sem códigos', '💜 Ainda não há códigos de apoiador cadastrados. Obrigado por querer ajudar!', {}, art('apoie')),
  ],
  sobre: [nativeResponse('main', 'Resposta',
    '🃏 <b>FortCards</b>\n\nO bot de cards da comunidade Fortnite Brasil. As imagens e os nomes das skins pertencem à Epic Games; o bot não tem vínculo com ela.\n\n🌐 Sua coleção também está em https://fortcards.me', {}, art('sobre'))],
  card: [
    nativeResponse('main', 'Pacotinho aberto', PACK, REMAINING, true),
    nativeResponse('star', 'Ganhou uma estrela', 'Ai sim, {{user}}!!! 🎉👏\n\nVocê ganhou uma <b>estrela de batalha</b>. Use o comando /estrela!', {}, art('estrela')),
    nativeResponse('extras', 'Mais cards no pacotinho', '🎁 Este pacotinho veio com <b>{{total}}</b> cards! Os outros:\n{{cards}}', {
      extra: ['Quantos vieram além do primeiro', '2'], total: ['Quantos vieram no pacotinho', '3'], cards: ['Lista dos outros cards', '🟣 <code>12</code> | <b>Ninja</b> (nova!)\n🔵 <code>34</code> | <b>Penny</b> (x2)'],
    }),
  ],
  estrela: [
    nativeResponse('main', 'Pacotinho aberto', PACK, { ...REMAINING, coin: ['Símbolo da moeda usada', '⭐️'], remaining: ['Estrelas que restam', '0'] }, true),
    nativeResponse('extras', 'Mais cards no pacotinho', '🎁 Este pacotinho veio com <b>{{total}}</b> cards! Os outros:\n{{cards}}', {
      extra: ['Quantos vieram além do primeiro', '2'], total: ['Quantos vieram no pacotinho', '3'], cards: ['Lista dos outros cards', '🟣 <code>12</code> | <b>Ninja</b> (nova!)\n🔵 <code>34</code> | <b>Penny</b> (x2)'],
    }),
  ],
  loja: [
    nativeResponse('main', 'Lista', '🛒 <b>Loja de hoje</b> ({{total}} skins)\n\n{{cards}}\n\n💰 Seu saldo: <b>{{vbucks}}</b> V-Bucks da coleção\nToque em uma skin para comprar o card.\n🌐 {{link}}', {
      cards: ['Skins da página, com o preço', '🟣 <code>12</code> | <b>Ninja</b> · 1.200 💰\n🔵 <code>34</code> | <b>Penny</b> · 800 💰 ✅'], total: ['Skins na loja', '24'], vbucks: ['Saldo da pessoa', '1.600'],
      page: ['Página', '1'], pages: ['Total de páginas', '3'], link: ['Endereço da loja no site', 'https://fortcards.me/loja'],
    }, art('saldo')),
    nativeResponse('card', 'Uma skin da loja', '🛒 <b>Comprar este card?</b>\n\n{{card}}\n{{description}}\n\n<b>Preço:</b> {{price}} 💰\n<b>Seu saldo:</b> {{vbucks}} 💰\n<b>Você tem:</b> {{total}}\n\n{{missing}}', {
      ...CARD, price: ['Preço em V-Bucks da coleção', '1.200'], vbucks: ['Saldo da pessoa', '1.600'], missing: ['O que falta para comprar (vazio quando o saldo basta)', ''],
    }, true),
    nativeResponse('bought', 'Compra feita', '🎉 {{user}}, o card é seu!\n\n{{card}}\n\n<b>Total:</b> {{total}}\n<b>Saldo:</b> {{vbucks}} 💰', { ...CARD, vbucks: ['Saldo depois da compra', '400'] }, true),
    nativeResponse('empty', 'Loja vazia', '🛒 A loja de hoje ainda não chegou. Tente de novo daqui a pouco!', {}, art('saldo')),
  ],
  clube: [nativeResponse('main', 'Skin recebida',
    `💎 {{user}}, esta é a sua skin do Clube:\n\n${SHEET}\n<i>{{next}} Ela só pode ser trocada com outros assinantes do Clubinho.</i>`,
    { ...CARD, next: ['Quantas ainda pode receber no mês', 'A próxima chega no dia 1º.'] }, true)],
  capa: [
    nativeResponse('main', 'Galeria', '🖼 <b>Escolha a capa do seu álbum</b>\n\n{{cover}} ({{page}}/{{pages}})',
      { cover: ['Nome da capa', 'Capítulo 1'], page: ['Posição na galeria', '1'], pages: ['Total de capas', '6'] }, true),
    nativeResponse('created', 'Álbum criado', '📔 <b>O seu álbum foi criado!</b>\n\nEnvie /card para abrir o primeiro pacotinho.', {}, true),
    nativeResponse('changed', 'Capa trocada', '✅ A capa do seu álbum foi trocada.', {}, true),
    nativeResponse('empty', 'Sem capas', '🖼 Ainda não há capas para escolher. Volte mais tarde!', {}, art('criaralbum')),
  ],
  tarefas: [
    nativeResponse('main', 'Lista', '📋 <b>Missões</b> ({{done}}/{{total}})\n\n{{quests}}', {
      done: ['Missões cumpridas', '1'], total: ['Missões do momento', '2'],
      quests: ['Lista de missões', '✅ <b>Primeiro pacotinho</b> · 💰 100 V-Bucks\n\n🔄 <b>Entre no grupo</b> · 💰 200 V-Bucks\n<i>Participe da comunidade.</i>'],
    }, art('tarefas')),
    nativeResponse('empty', 'Sem missões', '📋 Não há missões no momento. Volte mais tarde!', {}, art('tarefas')),
    nativeResponse('done', 'Missão concluída', '🎯 <b>Missão concluída:</b> {{quest}}\n\nVocê ganhou {{reward}}.',
      { quest: ['Nome da missão', 'Primeiro pacotinho'], reward: ['Recompensa', '💰 100 V-Bucks'] }, art('tarefas')),
  ],
  saldo: [nativeResponse('main', 'Resposta', '{{user}}, seu saldo em {{date}}:\n\n{{balance}}', {
    date: ['Dia de hoje', '26/12/2026'], balance: ['Todas as moedas', '🎟 Cupom de skin: <b>2</b>\n⭐️ Estrela de batalha: <b>1</b>\n💰 V-Bucks: <b>300</b>'],
    coupons: ['Cupons', '2'], stars: ['Estrelas', '1'], vbucks: ['V-Bucks', '300'],
  }, art('saldo'))],
  album: [
    nativeResponse('main', 'Lista', '📔 <b>Álbum de {{user}}</b>\n{{different}} cards diferentes · {{total}} no total\n\n{{cards}}\n\n{{link}}', {
      link: ['Endereço do álbum no site', '🌐 Compartilhe o seu álbum: https://fortcards.me/colecionador/ana'],
      different: ['Cards diferentes', '2'], total: ['Cards no total', '3'], cards: ['Cards da página', '🟣 <code>12</code> | <b>Ninja</b> (x2)\n🔵 <code>34</code> | <b>Penny</b>'],
      page: ['Página', '1'], pages: ['Total de páginas', '1'],
    }, true),
    nativeResponse('card', 'Um card do álbum', `📔 Do álbum de {{user}}:\n\n${SHEET}`, CARD, true),
    nativeResponse('locked', 'Cards bloqueados', '🔒 <b>Cards bloqueados</b> ({{total}})\n{{cards}}\n\nEles foram comprados com a recompensa de uma missão. Volte para {{chats}} e envie /tarefas para liberar.', {
      total: ['Quantos estão bloqueados', '1'], cards: ['Lista de cards', '🟣 <code>12</code> | <b>Ninja</b>'], chats: ['Canais e grupos para onde voltar', '<a href="https://t.me/BrasilFortnite">Brasil Fortnite</a>'],
    }),
    nativeResponse('empty', 'Álbum vazio', '📔 {{user}}, o seu álbum está vazio. Envie /card no privado para abrir o primeiro pacotinho!', {}, art('criaralbum')),
  ],
  evoluir: [
    nativeResponse('main', 'Card evoluído',
      '🧬 {{user}}, o seu card evoluiu!\n\n{{card}}\n<b>Novo estilo:</b> {{style}} (estágio {{stage}})\n\n{{next}}\n🌐 Veja a evolução em https://fortcards.me/conta/evolucoes', {
        card: CARD.card, card_id: CARD.card_id, card_name: CARD.card_name, style: ['Estilo liberado', 'Dourado'], stage: ['Número do estágio', '2'], spent: ['Cópias gastas', '4'],
        next: ['O que falta para o próximo estilo (vazio no último)', 'Faltam 3 cópias deste estilo para o próximo.'],
      }, true),
    nativeResponse('list', 'Cards prontos', '🧬 <b>Cards prontos para evoluir</b> ({{total}})\n\n{{cards}}\n\nEnvie <code>/evoluir número</code>. Cada evolução gasta {{copies}} cópias.', {
      total: ['Quantos estão prontos', '1'], cards: ['Lista de cards', '🟣 <code>12</code> | <b>Ninja</b>'], copies: ['Cópias por evolução', '4'],
    }, art('evoluir')),
    nativeResponse('empty', 'Nenhum pronto', '🧬 {{user}}, você ainda não tem um card pronto para evoluir. Junte {{copies}} cópias de uma skin que tenha estilos.', { copies: ['Cópias por evolução', '4'] }, art('evoluir')),
    nativeResponse('ready', 'Aviso: pode evoluir', '🧬 <b>{{card_name}} pode evoluir!</b>\n\nVocê já tem {{total}} cópias. Envie <code>/evoluir {{card_id}}</code> para liberar o estilo <b>{{style}}</b>. Isso gasta {{copies}} cópias.', {
      card_id: CARD.card_id, card_name: CARD.card_name, total: ['Cópias que a pessoa tem', '4'], copies: ['Cópias por evolução', '4'], style: ['Estilo que será liberado', 'Dourado'],
    }, art('evoluir')),
  ],
  trocar: [
    nativeResponse('main', 'Proposta no grupo',
      '🔁 <b>Proposta de troca</b>\n\n{{owner}} oferece:\n{{give}}\n\n{{partner}} entrega:\n{{take}}\n\n{{partner}}, você aceita? <i>A proposta vale por {{minutes}} minutos.</i>',
      { ...PARTNER, minutes: ['Validade, em minutos', '30'] }, true),
    nativeResponse('wanted', 'Pedido em aberto no grupo',
      '🙋 <b>Pedido de troca</b>\n\n{{owner}} quer receber de {{partner}}:\n{{take}}\n\n{{partner}}, veja os cards que {{owner}} marcou para troca e escolha {{pick}}. <i>O pedido vale por {{minutes}} minutos.</i>',
      { ...PARTNER, give: ['O que ela entrega', '❓ <b>Um card à escolha de quem aceitar</b>'], pick: ['Quantos dá para escolher', 'até 2 deles'], minutes: ['Validade, em minutos', '30'] }, true),
    nativeResponse('choose', 'Pedido: escolher o card', '🔎 <b>Escolha o que você quer receber</b>\n\n{{owner}} quer:\n{{take}}\n\nE marcou {{total}} card(s) para troca. Toque em um para ver.',
      { ...TRADE, total: ['Quantos cards há para escolher', '4'] }, art('trocas')),
    nativeResponse('choose_many', 'Pedido: escolher mais de um card', '🔎 <b>Escolha até {{limit}} cards</b>\n\n{{owner}} quer:\n{{take}}\n\nE marcou {{total}} card(s) para troca. Toque para escolher ou tirar.\n\n<b>Você recebe:</b>\n{{chosen}}',
      { ...TRADE, total: ['Quantos cards há para escolher', '4'], limit: ['Quantos dá para escolher', '3'], chosen: ['Cards já escolhidos', '🟣 <code>12</code> | <b>Ninja</b>'] }, art('trocas')),
    nativeResponse('choose_empty', 'Pedido: nada para escolher', '😕 {{owner}} não tem agora nenhum card marcado para troca que você possa receber.', TRADE, art('trocas')),
    nativeResponse('confirm', 'Pedido: confirmar a escolha', '🔁 <b>Confirme a troca</b>\n\nVocê recebe de {{owner}}:\n{{give}}\n\nVocê entrega:\n{{take}}', TRADE, true),
    nativeResponse('done', 'Troca feita',
      '🏆 <b>Troca Royale!!!</b>\n\nA troca entre {{owner}} e {{partner}} foi realizada com sucesso.\n\n{{owner}} recebeu:\n{{take}}\n\n{{partner}} recebeu:\n{{give}}', PARTNER, true),
    nativeResponse('refused', 'Recusada', '❌ {{user}} recusou a troca.', {}, art('trocas')),
    nativeResponse('cancelled', 'Cancelada', '❌ {{user}} cancelou a troca.', {}, art('trocas')),
    nativeResponse('offer', 'Prévia da oferta', `${OFFER}\n\n<i>Confira e publique a oferta na vitrine.</i>`, TRADE, true),
    nativeResponse('showcase', 'Oferta na vitrine', OFFER, TRADE, true),
    nativeResponse('published', 'Oferta publicada', `${OFFER}\n\n📣 <b>Oferta publicada na vitrine!</b>`, TRADE, true),
    nativeResponse('usage', 'Como usar no grupo', '🔁 Responda à mensagem da pessoa com os seus cards, o sinal <b>&gt;</b> e os dela:\n<code>/trocar 12 &gt; 32</code>\nVale {{limit}} de cada lado, separados por vírgula.\n\n🙋 Para dizer só o que você quer e deixar a pessoa escolher entre os seus cards marcados em /paratroca:\n<code>/trocar &gt; 32</code>\n{{more}}\n\n{{quota}}', { ...LIMIT, quota: ['Contador de trocas da pessoa (vazio sem limite)', QUOTA] }, art('trocas')),
    nativeResponse('usage_private', 'Como usar no privado', '🔁 Para publicar uma oferta, envie o número do seu card, o sinal <b>&gt;</b> e o que você quer:\n<code>/trocar 12 &gt; 34</code>\nAqui é 1 card de cada lado. Para usar {{limit}}, publique em https://fortcards.me/conta/trocas/nova\n\n🙋 Para dizer só o que você quer e deixar quem aceitar escolher entre os seus cards marcados em /paratroca:\n<code>/trocar &gt; 34</code>\n{{more}}\n\n{{quota}}', { ...LIMIT, quota: ['Contador de trocas da pessoa (vazio sem limite)', QUOTA] }, art('trocas')),
  ],
  paratroca: [
    nativeResponse('main', 'Cards marcados', '📌 <b>Seus cards para troca</b> ({{total}})\n\n{{cards}}\n\nQuem atender um pedido seu escolhe entre estes. Envie <code>/paratroca 12,34</code> para marcar ou desmarcar e <code>/paratroca limpar</code> para tirar todos.\n\n🙋 Para pedir um card: <code>/trocar &gt; 34</code>', {
      total: ['Quantos estão marcados', '1'], cards: ['Lista de cards', '🟣 <code>12</code> | <b>Ninja</b>'],
    }, art('trocas')),
    nativeResponse('empty', 'Nenhum marcado', '📌 {{user}}, você ainda não marcou cards para troca.\n\nMarque os que aceita entregar: <code>/paratroca 12,34</code>\nOu todas as repetidas: <code>/paratroca repetidas</code>\n\nDepois, peça só o que você quer com <code>/trocar &gt; 34</code>, e quem aceitar escolhe um dos seus marcados.', {}, art('trocas')),
  ],
  desejos: [
    nativeResponse('main', 'Lista de desejos', '💫 <b>Seus desejos</b> ({{total}} de {{limit}})\n\n{{cards}}\n\nEu aviso quando um deles entrar para troca. Envie <code>/desejos 12,34</code> para colocar ou tirar e <code>/desejos limpar</code> para tirar todos.\n\n🌐 {{link}}', {
      total: ['Quantos cards estão na lista', '1'], limit: ['Quantos cabem nela', '100'], cards: ['Lista de cards, com as trocas abertas de cada um', '🟣 <code>12</code> | <b>Ninja</b> · 🔁 1 na vitrine'], link: ['Endereço da lista no site', 'https://fortcards.me/conta/desejos'],
    }, art('trocas')),
    nativeResponse('empty', 'Lista vazia', '💫 {{user}}, a sua lista de desejos está vazia.\n\nColoque os cards que você quer: <code>/desejos 12,34</code>\nEu aviso quando um deles entrar para troca. Quando você receber o card, ele sai da lista sozinho.', {}, art('trocas')),
  ],
  html: [
    nativeResponse('main', 'Escolha da quantidade', '🧪 <b>Teste: o pacotinho dentro do Telegram</b>\n\nEscolha quantos cards saem dele. Nada é gasto e nenhum card entra no seu álbum.', {}),
    nativeResponse('pack', 'Legenda da animação', '🎁 <b>Pacotinho de teste</b> · {{total}} card(s)\n\n{{cards}}', { total: ['Quantos cards saíram', '3'], cards: ['Os cards sorteados, escondidos', '<tg-spoiler>🟣 <code>12</code> | <b>Ninja</b></tg-spoiler>'] }),
  ],
};

export const { say, note } = responseWriter(FORTCARDS_RESPONSES);
