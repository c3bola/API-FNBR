import { nativeResponse, ResponseVariant } from './command-response';

/** Textos dos bots de sorteio e de moderação. Quem junta os dados é o gateway, com `respond`. */
const FIRST_NAME: Record<string, [string, string]> = { first_name: ['Primeiro nome', 'Ana'] };
const COMMANDS: Record<string, [string, string]> = {
  commands: ['Comandos que a pessoa pode usar', '📚 <b>Lista de Comandos</b>\n\n👥 <b>COMUNIDADE</b>\n/pix - Dados para pagamento\n/assinatura - Situação da assinatura'],
};
const HOW_TO_JOIN = '🎯 <b>Como participar:</b> toque em "Participar da ação" na mensagem do grupo e aguarde o resultado.';
const ACCOUNTS: Record<string, [string, string]> = {
  accounts: ['Contas já reconhecidas (vazio sem nenhuma)', '✅ <b>Contas já reconhecidas:</b>\n• Banco Exemplo · conta ••••1234'],
};
const SCHEDULE: Record<string, [string, string]> = { schedule: ['Planos em ordem, depois de um upgrade de parte dos meses (vazio com um só)', '🗓️ <b>Nos meses pagos:</b> Elite até 28/02/2027, depois Clubinho até 31/05/2027'] };
const QUOTAS: Record<string, [string, string]> = { quotas: ['Divulgações disponíveis (vazio sem o benefício)', '📣 <b>Divulgações nos grupos:</b> 2 de 3'] };
const TICKET: Record<string, [string, string]> = { type: ['Assunto', '❓ Dúvida'], ticket: ['Número do ticket', '#A1B2C3D4'] };
const TITLE: Record<string, [string, string]> = { title: ['Título escolhido', 'Pro Player'], result: ['Onde foi aplicado', '✅ Aplicado em 2 grupo(s).'] };

export const SORTEIO_RESPONSES: Record<string, ResponseVariant[]> = {
  help: [
    nativeResponse('main', 'Ajuda', `{{commands}}\n\n${HOW_TO_JOIN}`, COMMANDS),
    nativeResponse('start', 'Início no privado', [
      '👋 Olá, <b>{{first_name}}</b>!', 'Eu sou o bot de <b>ações promocionais</b> e do <b>Clubinho</b> da comunidade Fortnite Brasil.',
      '🎁 <b>Ações promocionais:</b> quando houver uma nos grupos, toque em "Participar da ação" e aguarde o resultado.',
      '⭐ <b>Clubinho:</b> a assinatura que mantém a comunidade e dá benefícios a quem apoia.', '📦 <b>Planos</b>\n{{plans}}',
      '📅 Dá para pagar <b>3, 6 ou 12 meses</b> de uma vez (trimestral, semestral ou anual): é só enviar o valor total no PIX. Use /pix para ver a chave.',
      '{{automatic}}', '📝 <b>Não achou o ID?</b> Envie o comprovante com /comprovante e aguarde um administrador liberar.',
      'ℹ️ /help mostra todos os comandos.',
    ].join('\n\n'), {
      ...FIRST_NAME, plans: ['Planos e preços por período', '• <b>Clubinho</b>\n   mensal: R$ 5,00 · trimestral: R$ 15,00 · semestral: R$ 30,00 · anual: R$ 60,00'],
      automatic: ['Situação da liberação automática', '🤖 <b>Liberação automática:</b> depois de pagar, me envie aqui o <b>ID da transação</b> que aparece no comprovante. Só na primeira vez: depois eu reconheço a sua conta.'],
    }),
    nativeResponse('start_group', 'Início no grupo', `👋 Olá, <b>{{first_name}}</b>! Você já está registrado e pode participar das ações promocionais.\n\n{{commands}}\n\n${HOW_TO_JOIN}`, { ...FIRST_NAME, ...COMMANDS }),
  ],
  pix: [
    nativeResponse('main', 'Dados para pagamento', '💰 <b>Pagamento via PIX - Clubinho FNBR</b>\n\n💵 <b>Valor mínimo:</b> {{base_value}}/mês\n\n{{plans}}\n\n✨ Valores extras são muito bem-vindos e ajudam a manter o clubinho ativo!\n\n'
      + '📅 <b>Pagamento antecipado:</b>\nVocê pode pagar quantos meses quiser:\n{{months}}\n\n🔑 <b>Chave PIX:</b>\n<code>{{pix_key}}</code>\n<i>(Toque para copiar)</i>\n{{holder}}\n\n'
      + '🤖 <b>Ativação automática via Mercado Pago:</b>\nDepois de pagar, me envie no privado o <b>ID da transação</b> do comprovante (começa com E e tem 32 caracteres) e escolha o plano. Só na primeira vez: depois eu reconheço a sua conta.\n\n'
      + '📝 <b>Ou envio manual do comprovante:</b>\n1️⃣ Tire um print do comprovante\n2️⃣ Envie para um administrador\n3️⃣ Aguarde a confirmação da sua assinatura\n\n✅ Use /assinatura para ver a sua situação\n📋 Use /regulamento para ver o regulamento', {
      base_value: ['Valor base da assinatura', 'R$ 5,00'], plans: ['Planos com preço (vazio com um só)', '📦 <b>Planos</b>\n• Básico: R$ 5,00/mês\n• Elite: R$ 10,00/mês'],
      months: ['Valor de 3, 6 e 12 meses', '• 3 meses = R$ 15,00\n• 6 meses = R$ 30,00\n• 12 meses = R$ 60,00'], pix_key: ['Chave PIX', 'pix@exemplo.com'],
      holder: ['Titular da chave (pode ficar vazio)', '👤 <b>Titular:</b> Nome do titular'],
    }),
  ],
  assinatura: [
    nativeResponse('main', 'Com assinatura',
      '📋 <b>Sua Assinatura</b>\n\n{{status}}\n📦 <b>Plano:</b> {{plan}}\n📆 <b>Válida até:</b> {{expires}}\n⏰ <b>Dias restantes:</b> {{days}}\n💰 <b>Valor mensal:</b> {{monthly}}\n{{title}}\n{{schedule}}\n{{quotas}}\n\n{{upgrade}}', {
        status: ['Situação', '✅ <b>Status:</b> Ativa'], plan: ['Nome do plano', 'Clubinho'], expires: ['Validade', '31/12/2026'], days: ['Dias restantes', '30'], monthly: ['Valor mensal', 'R$ 5,00'],
        title: ['Título escolhido (pode ficar vazio)', '🏷️ <b>Título:</b> Pro Player'], ...QUOTAS, ...SCHEDULE,
        upgrade: ['Convite para o upgrade ou pedido esperando o PIX (vazio sem plano maior)', '⬆️ Quer um plano maior? Escolha por quantos meses com /upgrade.'],
      }),
    nativeResponse('none', 'Sem assinatura', '❌ <b>Você não possui assinatura ativa.</b>\n\n💡 Use /pix para ver como assinar.\n📱 Depois, envie o comprovante para um administrador.'),
    nativeResponse('admin', 'Super Admin', '🛡️ <b>Você é Super Admin</b>\n\nTem todos os benefícios do Clubinho sem precisar assinar, menos participar das ações promocionais exclusivas.\n\n{{quotas}}', QUOTAS),
  ],
  meuplano: [
    nativeResponse('main', 'Com plano', '⭐ <b>Seu plano: {{plan}}</b>\n{{expires}}\n\n{{benefits}}\n\n💡 Use /assinatura para ver a sua situação e o que ainda pode divulgar.', {
      plan: ['Nome do plano', 'Elite'], expires: ['Validade (vazio para um Super Admin sem assinatura)', '📆 Válido até 31/12/2026'],
      benefits: ['O que o plano dá', '📢 3 divulgações nos grupos a cada 30 dias (renovam em 12/01/2027)\n🎁 Sorteios especiais\n🏷 Tag personalizada nos grupos\n⚡️ Sem espera no modo lento\n🔓 Falar mesmo com o grupo fechado\n🗳 Opinar em decisões da comunidade\n🔨 Votar em banimentos\n🎨 Publicar combos no Elementário'],
    }),
    nativeResponse('suspended', 'Benefícios suspensos', '⏸️ <b>Seu plano: {{plan}}</b>\n\nOs benefícios estão suspensos por uma punição em vigor. Use /atendimento no bot de moderação para pedir revisão.', { plan: ['Nome do plano', 'Elite'] }),
    nativeResponse('none', 'Sem assinatura', '❌ <b>Você ainda não tem um plano do Clubinho.</b>\n\n💡 Use /pix para ver os planos e como assinar.'),
  ],
  upgrade: [
    nativeResponse('main', 'Planos maiores',
      '⬆️ <b>Upgrade de plano</b>\n\n📦 <b>Seu plano:</b> {{plan}}, até {{expires}}\n{{schedule}}\n\nVocê escolhe por quantos dos meses já pagos quer um plano maior e paga só a diferença. A validade não muda:\n{{upgrades}}\n\n👇 Toque no plano que você quer:', {
        plan: ['Plano de hoje', 'Clubinho'], expires: ['Validade', '31/12/2026'], days: ['Dias restantes', '18'], ...SCHEDULE,
        upgrades: ['Planos maiores e o menor valor', '• <b>Elite</b>: a partir de R$ 5,00 por 1 mês'],
      }),
    nativeResponse('months', 'Escolha dos meses', '⬆️ <b>Upgrade para {{new_plan}}</b>\n\n📅 Por quantos meses? O valor de cada opção é só a diferença entre os planos.', {
      new_plan: ['Plano escolhido', 'Elite'], monthly: ['Preço mensal do plano escolhido', 'R$ 10,00'] }),
    nativeResponse('confirm', 'Confirmação do valor', '⬆️ <b>Confirme o upgrade</b>\n\n📦 <b>Plano:</b> {{new_plan}}\n📅 <b>Período:</b> {{months}} ({{days}} dias), até {{until}}\n💰 <b>Valor:</b> {{price}}\n\n{{after}}', {
      new_plan: ['Plano escolhido', 'Elite'], months: ['Meses escolhidos', '2 meses'], days: ['Dias do upgrade', '60'], until: ['Último dia do plano maior', '28/02/2027'], price: ['Valor a pagar', 'R$ 10,00'],
      after: ['O que acontece depois', 'ℹ️ Depois disso, os meses que você já pagou continuam no plano de antes.'] }),
    nativeResponse('order', 'Pedido esperando o PIX',
      '⏳ <b>Falta só o PIX</b>\n\n📦 <b>Upgrade:</b> {{plan}} por {{months}}\n💰 <b>Valor exato:</b> <code>{{price}}</code>\n🔑 <b>Chave PIX:</b> <code>{{pix_key}}</code>\n{{holder}}\n⌛ <b>Valor garantido até:</b> {{expires}}\n\n'
      + 'Depois de pagar, me envie no privado o <b>ID da transação</b> do comprovante, e o plano muda sozinho. Se a sua conta já é reconhecida, nem isso é preciso.', {
        plan: ['Plano escolhido', 'Elite'], months: ['Meses escolhidos', '2 meses'], price: ['Valor a pagar', 'R$ 10,00'], pix_key: ['Chave PIX', 'pix@exemplo.com'],
        holder: ['Titular da chave (pode ficar vazio)', '👤 <b>Titular:</b> Ana Souza'], expires: ['Até quando o valor vale', '03/01/2027'],
      }),
    nativeResponse('cancelled', 'Pedido cancelado', '❌ <b>Pedido de upgrade cancelado.</b>\n\nO seu plano continua como está. Se já fez o PIX, ele aparece aqui para você escolher como usar.\n\n💡 Use /upgrade para escolher de novo.'),
    nativeResponse('top', 'Já está no maior plano', '👑 <b>Você já está no maior plano</b> ({{plan}}). Obrigado por apoiar a comunidade!', { plan: ['Plano de hoje', 'Elite'] }),
    nativeResponse('none', 'Sem assinatura', '❌ <b>O upgrade é para quem já assina o Clubinho.</b>\n\n💡 Use /pix para ver os planos e como assinar.'),
  ],
  settag: [
    nativeResponse('main', 'Título definido', '✅ <b>Tag definida!</b>\n\n🏷️ <b>Sua tag:</b> {{title}}\n\n{{result}}', TITLE),
    nativeResponse('usage', 'Como usar', '🏷️ <b>Escolha o seu título</b>\n\n<code>/settag SuaTag</code>\n\n<b>Exemplo:</b> <code>/settag Pro Player</code>'),
  ],
  cadastro: [
    nativeResponse('main', 'Como funciona', '🤖 <b>Liberação automática</b>\n\n1️⃣ Faça o PIX pela chave do /pix.\n2️⃣ Copie o <b>ID da transação</b> no comprovante: começa com E e tem 32 caracteres.\n'
      + '3️⃣ Cole o ID aqui e escolha o plano.\n\nÉ só na primeira vez: depois eu reconheço a conta de onde o PIX saiu.\n\n{{accounts}}', ACCOUNTS),
  ],
  comprovante: [
    nativeResponse('main', 'Pedido do arquivo', '🧾 <b>Envio do comprovante</b>\n\nEnvie agora a <b>foto</b> ou o <b>PDF</b> do comprovante do PIX. Eu passo para um administrador liberar a sua assinatura.'),
    nativeResponse('sent', 'Comprovante enviado', '✅ <b>Comprovante enviado!</b>\n\nUm administrador vai conferir e liberar a sua assinatura. Você recebe o aviso aqui.\n\n{{tip}}',
      { tip: ['Dica da liberação automática (vazia para quem já a usa)', '💡 <b>Dica:</b> envie o ID da transação do comprovante e a sua assinatura é liberada sem esperar um administrador.'] }),
  ],
};

export const GUARDAOI_RESPONSES: Record<string, ResponseVariant[]> = {
  help: [
    nativeResponse('main', 'Ajuda', '{{commands}}\n\n{{vote}}', { ...COMMANDS, vote: ['Votação do Clubinho (vazio para quem não vota)', '🗳️ <b>VOTAÇÃO DO CLUBINHO</b>\nResponda a uma mensagem com /ban para pedir que o Clubinho vote o banimento da pessoa.'] }),
    nativeResponse('start', 'Início', 'Bem-vindo ao bot! Use /help para ver os comandos disponíveis.'),
  ],
  myid: [nativeResponse('main', 'Resposta', '👤 <b>Suas Informações</b>\n\n<b>Nome:</b> {{full_name}}\n<b>Username:</b> {{handle}}\n<b>ID:</b> <code>{{userid}}</code>',
    { full_name: ['Nome completo', 'Ana Souza'], handle: ['@usuário, ou aviso de que não possui', '@ana'] })],
  atendimento: [
    nativeResponse('main', 'Início', '🎫 <b>Sistema de Atendimento</b>\n\nSelecione uma das opções abaixo para abrir um ticket:'),
    nativeResponse('open', 'Já tem um ticket', '⚠️ Você já possui um ticket em aberto.\n\n📋 Tipo: {{type}}\n🆔 Ticket: {{ticket}}\n\nAguarde o atendimento dos administradores.', TICKET),
    nativeResponse('created', 'Ticket criado',
      '✅ <b>Ticket criado com sucesso!</b>\n\n🆔 Ticket: {{ticket}}\n📋 Tipo: {{type}}\n\n💬 Descreva sua solicitação aqui: suas mensagens serão enviadas à equipe.\n\nℹ️ Você será notificado quando o atendimento começar.', TICKET),
    nativeResponse('created_group', 'Ticket criado num grupo',
      '✅ <b>Ticket criado com sucesso!</b>\n\n🆔 Ticket: {{ticket}}\n📋 Tipo: {{type}}\n\n💬 Abra o meu privado e descreva a sua solicitação lá: o que você escreve no grupo fica visível para todos.', TICKET),
  ],
  tag: [
    nativeResponse('main', 'Título atual', '⭐ <b>Informações do Clubinho</b>\n\n<b>🏷️ Cargo atual:</b> {{title}}\n{{expires}}\n\n<b>💡 Para alterar:</b>\n<code>/tag novo_cargo</code>\n\n<b>⚠️ Limite:</b> {{limit}} caracteres',
      { title: ['Título atual', 'Pro Player'], expires: ['Validade (pode ficar vazia)', '<b>📅 Válido até:</b> 31/12/2026'], limit: ['Limite de caracteres', '16'] }),
    nativeResponse('done', 'Título trocado', '✅ <b>Cargo Atualizado!</b>\n\n<b>🏷️ Novo Cargo:</b> {{title}}\n\n{{result}}', TITLE),
  ],
};
