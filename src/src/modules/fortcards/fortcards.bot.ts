import { FortmeApiResponse, FortmeDirectMessage, FortmeTelegramContext } from '../../generated/fortme/models';
import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../../shared/http';
import { callbackRoute, CommandDispatcher, ID, OWNER, repliedUser, UUID } from '../fortme/command-dispatcher';
import { ElementalImages } from '../fortme/elementals/elemental.images';
import { FortmeError } from '../fortme/fortme.errors';
import { FortmeJobs } from '../fortme/fortme.jobs';
import { button, close, html, Keyboard, markup, mediaSource, mention, Notice, Reply, self, Session, text, withAnswer } from '../fortme/fortme.session';
import { supportersService } from '../supporters/supporters.service';
import {
  Card, CARD_COLUMNS, CARD_FROM, CARD_TEMPLATE, cardCaption, cardLine, cardPayload, TRADE_TEMPLATE, tradePayload,
} from './fortcards.cards';
import { brasiliaDay, COINS, readSettings, TRADE_CHANNEL } from './fortcards.config';
import { acceptTrade, cancelTrade, openTrade, parseTrade, publishOffer, Trade, tradeChannel, Trader } from './fortcards.trades';
import { chooseCover, claimCrewCard, findPlayer, openAccount, openPack, Quest, reviewQuests } from './fortcards.wallet';

/** Com a capa do álbum, a lista é a legenda de uma foto, que tem limite de 1024 caracteres. */
const ALBUM_PAGE = 12;
const SILENT: Reply = { status: 'ok', response: { type: 'none' } };

const isPrivate = (session: Session) => session.context.chatType === 'private';
const owner = (session: Session) => session.context.telegramUserId;
const person = (trader: Trader) => mention(trader.telegramId, trader.name);
const reward = (quest: Quest) => `${COINS[quest.rewardCoin].icon} ${quest.rewardAmount.toLocaleString('pt-BR')} ${COINS[quest.rewardCoin].label}`;

const privateOnly = (run: (session: Session) => Reply | Promise<Reply>) => (session: Session) => {
  if (!isPrivate(session)) throw new Notice('💬 Este comando só funciona no privado do bot.');
  return run(session);
};

const HOW_TO: string[] = [
  '🃏 <b>Bem-vindo ao FortCards!</b>\n\nAqui você coleciona cards das skins do Fortnite, monta o seu álbum e troca as repetidas com a comunidade.',
  '📔 <b>O álbum</b>\n\nEnvie /capa para escolher a capa e criar o seu álbum. Depois, /album mostra todos os seus cards.\n\nPara rever um card, envie o número dele: <code>/album 123</code>.',
  '🎟 <b>Cupons de skin</b>\n\nCada cupom abre um pacotinho com uma skin da Loja: é só enviar /card.\n\n{{coupons}}',
  '⭐️ <b>Estrelas de batalha</b>\n\nAbra {{perStar}} pacotinhos no mesmo dia para ganhar uma estrela e use /estrela para receber uma skin do Passe de Batalha.',
  '💎 <b>Skins do Clube</b>\n\nQuem assina o Clubinho recebe todo mês uma skin do Clube do Fortnite com /clube. Ela é exclusiva: só pode ser trocada entre assinantes.',
  '🔁 <b>Trocas</b>\n\nNum grupo, responda à mensagem da pessoa com os seus cards, o sinal <b>&gt;</b> e os dela:\n<code>/trocar 123,321 &gt; 32,15</code>\n\nAqui no privado, <code>/trocar 12 &gt; 34</code> publica uma oferta na vitrine.',
  '📋 <b>Saldo e missões</b>\n\n/saldo mostra os seus cupons, estrelas e V-Bucks.\n/tarefas lista as missões que dão V-Bucks.\n\nBoa sorte e boa coleção! 🏆',
];

class FortcardsBot {
  private readonly images = new ElementalImages(new FortmeJobs());
  private readonly dispatcher = new CommandDispatcher({
    commands: {
      start: (session) => this.start(session),
      ajuda: (session) => this.tutorial(session, 0),
      apoie: (session) => this.support(session),
      sobre: () => text('🃏 <b>FortCards</b>\n\nO bot de cards da comunidade Fortnite Brasil. As imagens e os nomes das skins pertencem à Epic Games; o bot não tem vínculo com ela.\n\n🌐 Sua coleção também está em https://fortcards.me'),
      card: privateOnly((session) => this.pack(session, 'coupon')),
      estrela: privateOnly((session) => this.pack(session, 'star')),
      clube: privateOnly((session) => this.crew(session)),
      capa: privateOnly((session) => this.covers(session, 0)),
      tarefas: privateOnly((session) => this.quests(session)),
      saldo: (session) => this.balance(session),
      album: (session) => /^\d{1,9}$/.test(session.argument) ? this.ownCard(session, Number(session.argument)) : this.album(session, 0),
      trocar: (session) => this.trade(session),
    },
    callbacks: [
      callbackRoute('noop', () => SILENT),
      callbackRoute(`fc_x${OWNER}`, () => close(), 'owner'),
      callbackRoute(`fc_tut_${ID}${OWNER}`, (session, [step]) => this.tutorial(session, Number(step)), 'owner'),
      callbackRoute(`fc_alb_${ID}${OWNER}`, (session, [page]) => this.album(session, Number(page)), 'owner'),
      callbackRoute(`fc_cov_${ID}${OWNER}`, (session, [index]) => this.covers(session, Number(index)), 'owner'),
      callbackRoute(`fc_set_${ID}${OWNER}`, (session, [cover]) => this.setCover(session, Number(cover)), 'owner'),
      callbackRoute(`fc_quest${OWNER}`, async (session) => withAnswer(await this.quests(session), 'Missões conferidas.'), 'owner'),
      callbackRoute(`fc_pub_${UUID}`, (session, [id]) => this.publish(session, id)),
      callbackRoute(`fc_ok_${UUID}`, (session, [id]) => this.accept(session, id)),
      callbackRoute(`fc_no_${UUID}`, (session, [id]) => this.cancel(session, id)),
    ],
    commandsOf: (data) => /^fc_(pub|ok|no)_/.test(data) ? ['trocar'] : data.startsWith('fc_alb_') ? ['album'] : /^fc_(cov|set)_/.test(data) ? ['capa']
      : data.startsWith('fc_quest_') ? ['tarefas'] : data.startsWith('fc_tut_') ? ['ajuda', 'start'] : [],
    publicCommands: ['trocar'],
  });

  command(command: string, context: FortmeTelegramContext): Promise<FortmeApiResponse> {
    return translated(() => this.dispatcher.command(command, context));
  }

  callback(context: FortmeTelegramContext): Promise<FortmeApiResponse> {
    return translated(() => this.dispatcher.callback(context));
  }

  // Início ------------------------------------------------------------------------------------------------------
  private async start(session: Session): Promise<Reply> {
    const { isNew, player, quests } = await openAccount(session.userId);
    const welcome = isNew
      ? `Olá, ${self(session)}! 👋\n\nEu sou o <b>FortCards</b>, o bot de coleção de cards do Fortnite.\n\n🎁 Você já começa com <b>${player.coupons}</b> cupom(ns) de skin.`
      : `Olá de novo, ${self(session)}! 👋\n\nVocê já iniciou o bot. Envie /card para abrir um pacotinho ou /album para ver a sua coleção.`;
    return text(welcome, [[button('🤖 Como jogar', `fc_tut_0_${owner(session)}`)]], { directMessages: this.announce(session, quests) });
  }

  private async tutorial(session: Session, step: number): Promise<Reply> {
    const settings = await readSettings();
    const index = Math.min(step, HOW_TO.length - 1);
    const content = HOW_TO[index]
      .replace('{{coupons}}', settings.freeCouponTimes.length
        ? `Você ganha um cupom grátis em cada horário: ${settings.freeCouponTimes.join(', ')} (Brasília), até juntar ${settings.couponLimit}.` : '')
      .replace('{{perStar}}', String(settings.couponsPerStar));
    const move = (label: string, to: number) => button(label, `fc_tut_${to}_${owner(session)}`);
    return text(content, [[...(index ? [move('⬅️', index - 1)] : []), index < HOW_TO.length - 1 ? move('➡️', index + 1) : button('✅ Entendi', `fc_x_${owner(session)}`)]]);
  }

  private async support(session: Session): Promise<Reply> {
    const codes = await supportersService.cardCodes(session.communityId, { mode: 'all' });
    if (!codes.length) return text('💜 Ainda não há códigos de apoiador cadastrados. Obrigado por querer ajudar!');
    return text(`💜 <b>Apoie a comunidade</b>\n\nUse um destes códigos de criador na Loja de Itens:\n${codes.map((code) => `• <code>${html(code)}</code>`).join('\n')}`);
  }

  // Pacotinhos --------------------------------------------------------------------------------------------------
  private async pack(session: Session, coin: 'coupon' | 'star'): Promise<Reply> {
    const { card, amount, gainedStar, quests, player } = await openPack(session.userId, coin);
    const { column, icon } = COINS[coin];
    const caption = `${cardCaption(card, `Parabéns, ${self(session)}!\nVocê rasgou um pacotinho e ganhou:`, amount)}\n${icon} Restam: ${player[column]}`;
    const messages = [
      ...(gainedStar ? [this.message(session, `Ai sim, ${self(session)}!!! 🎉👏\n\nVocê ganhou uma <b>estrela de batalha</b>. Use o comando /estrela!`)] : []),
      ...this.announce(session, quests),
    ];
    return this.withMessages(await this.showCard(session, card, coin === 'star' ? 'estrela' : 'card', caption), messages);
  }

  /** Só para quem assina o Clubinho agora: administrar o bot não basta. */
  private async crew(session: Session): Promise<Reply> {
    const { card, amount, remaining, quests } = await claimCrewCard(session.userId);
    const left = remaining ? `Você ainda pode receber ${remaining} neste mês.` : 'A próxima chega no dia 1º.';
    const caption = `${cardCaption(card, `💎 ${self(session)}, esta é a sua skin do Clube:`, amount)}\n<i>${left} Ela só pode ser trocada com outros assinantes do Clubinho.</i>`;
    return this.withMessages(await this.showCard(session, card, 'clube', caption), this.announce(session, quests));
  }

  private async showCard(session: Session, card: Card, command: string, caption: string): Promise<Reply> {
    const image = await this.images.renderPublishedTemplate(session, CARD_TEMPLATE, command, cardPayload(card), { caption });
    if (image) return image;
    // Sem modelo publicado, a arte da skin ainda vale.
    const media = mediaSource(null, card.imageUrl);
    return media ? { status: 'ok', response: { type: 'photo', ...media, caption, parseMode: 'HTML' } } : text(caption);
  }

  // Álbum e saldo -----------------------------------------------------------------------------------------------
  private async balance(session: Session): Promise<Reply> {
    const { player, quests } = await openAccount(session.userId);
    const [year, month, day] = brasiliaDay(new Date()).split('-');
    const lines = Object.values(COINS).map(({ icon, label, column }) => `${icon} ${label}: <b>${player[column].toLocaleString('pt-BR')}</b>`);
    return text(`${self(session)}, seu saldo em ${day}/${month}/${year}:\n\n${lines.join('\n')}`, undefined, { directMessages: this.announce(session, quests) });
  }

  private async album(session: Session, page: number): Promise<Reply> {
    const player = await this.withAlbum(session);
    const [totals, cover] = await Promise.all([
      pool.query('SELECT COUNT(*)::int AS cards, COALESCE(SUM(amount), 0)::int AS total FROM gamification.tb_fortcards_album WHERE fk_id_user = $1', [session.userId]),
      pool.query('SELECT image_url AS url FROM gamification.tb_fortcards_cover WHERE id_cover = $1', [player.coverId]),
    ]);
    const { cards, total } = totals.rows[0];
    if (!cards) return text(`📔 ${self(session)}, o seu álbum está vazio. Envie /card no privado para abrir o primeiro pacotinho!`);
    const pages = Math.ceil(cards / ALBUM_PAGE);
    const current = Math.min(page, pages - 1);
    const rows = (await pool.query<Card & { amount: number }>(
      `SELECT ${CARD_COLUMNS}, a.amount ${CARD_FROM} JOIN gamification.tb_fortcards_album a ON a.fk_id_card = k.id_card
       WHERE a.fk_id_user = $1 ORDER BY k.id_card LIMIT $2 OFFSET $3`, [session.userId, ALBUM_PAGE, current * ALBUM_PAGE])).rows;
    const content = [
      `📔 <b>Álbum de ${self(session)}</b>`, `${cards} cards diferentes · ${total} no total`, '',
      ...rows.map((card) => `${cardLine(card)}${card.amount > 1 ? ` (x${card.amount})` : ''}`),
    ].join('\n');
    const move = (label: string, to: number) => button(label, `fc_alb_${to}_${owner(session)}`);
    const keyboard: Keyboard = pages > 1 ? [[move('⬅️', (current + pages - 1) % pages), button(`${current + 1}/${pages}`, 'noop'), move('➡️', (current + 1) % pages)]] : [];
    const media = mediaSource(null, cover.rows[0]?.url);
    return media ? { status: 'ok', response: { type: 'photo', ...media, caption: content, parseMode: 'HTML', replyMarkup: markup(keyboard) } } : text(content, keyboard);
  }

  private async ownCard(session: Session, cardId: number): Promise<Reply> {
    await this.withAlbum(session);
    const card = (await pool.query<Card & { amount: number }>(
      `SELECT ${CARD_COLUMNS}, a.amount ${CARD_FROM} JOIN gamification.tb_fortcards_album a ON a.fk_id_card = k.id_card WHERE a.fk_id_user = $1 AND k.id_card = $2`,
      [session.userId, cardId])).rows[0];
    if (!card) throw new Notice(`🔎 Você não tem o card ${cardId}. Use /album para ver os seus números.`);
    return this.showCard(session, card, 'album', cardCaption(card, `📔 Do álbum de ${self(session)}:`, card.amount));
  }

  private async withAlbum(session: Session) {
    const player = await findPlayer(session.userId);
    if (!player?.hasAlbum) throw new Notice('📔 Você ainda não tem um álbum. Envie /capa no privado do bot para criar o seu!');
    return player;
  }

  private async covers(session: Session, index: number): Promise<Reply> {
    const covers = (await pool.query(
      'SELECT id_cover AS id, name, image_url AS url FROM gamification.tb_fortcards_cover WHERE is_active ORDER BY display_order, id_cover')).rows as { id: number; name: string; url: string }[];
    if (!covers.length) {
      const { isNewAlbum, quests } = await chooseCover(session.userId, null);
      return text(isNewAlbum ? '📔 O seu álbum foi criado! Envie /card para abrir o primeiro pacotinho.' : '🖼 Ainda não há capas para escolher. Volte mais tarde!', undefined,
        { directMessages: this.announce(session, quests) });
    }
    const current = index % covers.length;
    const cover = covers[current];
    const move = (label: string, to: number) => button(label, `fc_cov_${to}_${owner(session)}`);
    const choose = button('🆗 Usar esta', `fc_set_${cover.id}_${owner(session)}`);
    const keyboard: Keyboard = [covers.length > 1 ? [move('⬅️', (current + covers.length - 1) % covers.length), choose, move('➡️', (current + 1) % covers.length)] : [choose]];
    return {
      status: 'ok', response: {
        type: 'photo', ...mediaSource(null, cover.url)!, parseMode: 'HTML', replyMarkup: markup(keyboard),
        caption: `🖼 <b>Escolha a capa do seu álbum</b>\n\n${html(cover.name)} (${current + 1}/${covers.length})`,
      },
    };
  }

  private async setCover(session: Session, coverId: number): Promise<Reply> {
    const { isNewAlbum, quests } = await chooseCover(session.userId, coverId);
    return text(isNewAlbum ? '📔 <b>O seu álbum foi criado!</b>\n\nEnvie /card para abrir o primeiro pacotinho.' : '✅ A capa do seu álbum foi trocada.', [],
      { action: 'replace', directMessages: this.announce(session, quests) });
  }

  // Missões -----------------------------------------------------------------------------------------------------
  private async quests(session: Session): Promise<Reply> {
    const { quests, completed } = await reviewQuests(session.context.botId, owner(session), session.userId);
    if (!quests.length) return text('📋 Não há missões no momento. Volte mais tarde!');
    const lines = quests.map((quest) => `${quest.isDone ? '✅' : '🔄'} <b>${html(quest.title)}</b> · ${reward(quest)}${quest.isDone || !quest.description ? '' : `\n<i>${html(quest.description)}</i>`}${
      quest.isDone || !quest.chatUrl ? '' : `\n👉 <a href="${html(quest.chatUrl)}">${html(quest.chatName!)}</a>`}`);
    const done = quests.filter((quest) => quest.isDone).length;
    return text(`📋 <b>Missões</b> (${done}/${quests.length})\n\n${lines.join('\n\n')}`,
      done < quests.length ? [[button('🔄 Conferir de novo', `fc_quest_${owner(session)}`)]] : [], { directMessages: this.announce(session, completed) });
  }

  // Trocas ------------------------------------------------------------------------------------------------------
  private async trade(session: Session): Promise<Reply> {
    const { tradeCards, tradeMinutes } = await readSettings();
    const wanted = parseTrade(session.argument, isPrivate(session) ? 1 : tradeCards);
    if (!wanted) {
      return text(isPrivate(session)
        ? '🔁 Para publicar uma oferta, envie o número do seu card, o sinal <b>&gt;</b> e o que você quer:\n<code>/trocar 12 &gt; 34</code>'
        : '🔁 Responda à mensagem da pessoa com os seus cards, o sinal <b>&gt;</b> e os dela:\n<code>/trocar 123,321 &gt; 32,15</code>');
    }
    if (isPrivate(session)) return this.offer(session, wanted);
    const partner = await repliedUser(session);
    if (!partner) throw new Notice('🔁 Responda à mensagem de quem você quer trocar.');
    if (partner.userId === session.userId) throw new Notice('🔁 Você não pode trocar consigo mesmo.');
    const trade = await openTrade({ userId: session.userId, partner, communityId: session.communityId, ...wanted });
    return text([
      `🔁 <b>Proposta de troca</b>`, '', `${person(trade.owner)} oferece:`, ...trade.give.map(cardLine), '', `${person(trade.partner!)} entrega:`, ...trade.take.map(cardLine), '',
      `${person(trade.partner!)}, você aceita? <i>A proposta vale por ${tradeMinutes} minutos.</i>`,
    ].join('\n'), [[button('✅ Aceitar', `fc_ok_${trade.id}`), button('❌ Recusar', `fc_no_${trade.id}`)]]);
  }

  /** A imagem sai primeiro no privado, como prévia. Publicar reaproveita o arquivo que já está no Telegram. */
  private async offer(session: Session, wanted: { give: number[]; take: number[] }): Promise<Reply> {
    if (!await tradeChannel(session.context.botId, TRADE_CHANNEL)) throw new Notice('📣 A vitrine de trocas ainda não foi aberta. Por enquanto, troque respondendo a alguém num grupo.');
    const trade = await openTrade({ userId: session.userId, partner: null, communityId: null, ...wanted });
    const caption = `${offerText(trade)}\n\n<i>Confira e publique a oferta na vitrine.</i>`;
    const keyboard: Keyboard = [[button('📣 Publicar', `fc_pub_${trade.id}`), button('❌ Cancelar', `fc_no_${trade.id}`)]];
    return await this.images.renderPublishedTemplate(session, TRADE_TEMPLATE, 'trocar', tradePayload(trade.give[0], trade.take[0]), { caption, keyboard }) ?? text(caption, keyboard);
  }

  private async publish(session: Session, id: string): Promise<Reply> {
    const { botId } = session.context;
    const channel = await tradeChannel(botId, TRADE_CHANNEL);
    if (!channel) throw new Notice('📣 A vitrine de trocas ainda não foi aberta.');
    const trade = await publishOffer(id, session.userId);
    const fileId = await this.images.sentTemplate(botId, await tradeTemplate(botId), tradePayload(trade.give[0], trade.take[0]));
    const message: FortmeDirectMessage = {
      chatId: channel.chatId, ...(channel.threadId ? { threadId: channel.threadId } : {}), type: fileId ? 'photo' : 'text', ...(fileId ? { fileId } : {}), text: offerText(trade),
      parseMode: 'HTML', replyMarkup: markup([[button('🔁 Trocar', `fc_ok_${trade.id}`), button('❌ Cancelar', `fc_no_${trade.id}`)]]),
    };
    return text(`${offerText(trade)}\n\n📣 <b>Oferta publicada na vitrine!</b>`, [[button('❌ Cancelar oferta', `fc_no_${trade.id}`)]], { directMessages: [message] });
  }

  private async accept(session: Session, id: string): Promise<Reply> {
    const trade = await acceptTrade(id, session.userId);
    const { owner: first, partner, give, take } = trade;
    const content = [
      '🏆 <b>Troca Royale!!!</b>', '', `A troca entre ${person(first)} e ${person(partner!)} foi realizada com sucesso.`, '',
      `${person(first)} recebeu:`, ...take.map(cardLine), '', `${person(partner!)} recebeu:`, ...give.map(cardLine),
    ].join('\n');
    // Quem ofereceu na vitrine pode não estar olhando o grupo.
    const notice: FortmeDirectMessage[] = trade.kind === 'offer' && first.telegramId ? [{ chatId: first.telegramId, type: 'text', parseMode: 'HTML', text: content }] : [];
    return text(content, [], { directMessages: notice });
  }

  private async cancel(session: Session, id: string): Promise<Reply> {
    const trade = await cancelTrade(id, session.userId);
    const isRefusal = trade.kind === 'direct' && trade.partner?.userId === session.userId;
    return text(`❌ ${self(session)} ${isRefusal ? 'recusou' : 'cancelou'} a troca.`, []);
  }

  // Avisos ------------------------------------------------------------------------------------------------------
  private message(session: Session, content: string): FortmeDirectMessage {
    return { chatId: session.context.telegramUserId, type: 'text', text: content, parseMode: 'HTML' };
  }

  private announce(session: Session, quests: Quest[]): FortmeDirectMessage[] {
    return quests.map((quest) => this.message(session, `🎯 <b>Missão concluída:</b> ${html(quest.title)}\n\nVocê ganhou ${reward(quest)}.`));
  }

  private withMessages(reply: Reply, directMessages: FortmeDirectMessage[]): Reply {
    return directMessages.length ? { ...reply, response: { ...reply.response!, directMessages } } : reply;
  }
}

const offerText = (trade: Trade): string =>
  [`🔁 <b>Oferta de troca</b>`, '', `${person(trade.owner)} oferece:`, ...trade.give.map(cardLine), '', 'E quer receber:', ...trade.take.map(cardLine)].join('\n');

/** O modelo escolhido no painel para o /trocar, ou o padrão. */
async function tradeTemplate(botId: string): Promise<string> {
  const result = await pool.query(
    `SELECT c.response_config->>'fabricTemplateCode' AS code FROM bot_engine.tb_command c JOIN bot_engine.tb_module m ON m.id_module = c.fk_id_module
     WHERE m.fk_id_bot = $1 AND c.command_trigger = '/trocar' AND c.response_config->>'imageMode' = 'fabric'`, [botId]);
  return result.rows[0]?.code || TRADE_TEMPLATE;
}

/** A entrada comum usa o erro das rotas do FortMe; aqui a resposta sai pelo Express. */
async function translated<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof FortmeError) throw new HttpError(error.statusCode, error.message);
    throw error;
  }
}

export const fortcardsBot = new FortcardsBot();
