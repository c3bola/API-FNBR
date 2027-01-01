import { FortmeApiResponse, FortmeDirectMessage, FortmeTelegramContext } from '../../generated/fortme/models';
import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../../shared/http';
import { commandList } from '../fortme/command-list';
import { callbackRoute, CommandDispatcher, ID, OWNER, panelTexts, repliedUser, UUID } from '../fortme/command-dispatcher';
import { ElementalImages } from '../fortme/elementals/elemental.images';
import { FortmeError } from '../fortme/fortme.errors';
import { FortmeJobs } from '../fortme/fortme.jobs';
import { button, close, columns, html, Keyboard, markup, mediaSource, mention, Notice, Reply, Session, text, withAnswer } from '../fortme/fortme.session';
import { MAX_CAPTION, visibleLength } from '../resources/command-response';
import { supportersService } from '../supporters/supporters.service';
import {
  Card, CARD_COLUMNS, CARD_FROM, CARD_TEMPLATE, cardIcon, cardLine, cardPayload, cardValues, findCards, TRADE_TEMPLATE, tradePayload,
} from './fortcards.cards';
import { art, note, say, Art, FORTCARDS_RESPONSES, TUTORIAL } from './fortcards.responses';
import { brasiliaDay, coinName, COINS, readSettings, TRADE_CHANNEL } from './fortcards.config';
import { evolutionOf, evolutions, evolve } from './fortcards.evolution';
import { gameValues } from './fortcards.guide';
import { LockedCard, lockedCards, QuestStatus, reviewQuests } from './fortcards.membership';
import { firstText, rewardText } from './fortcards.quest-rewards';
import { repeatText } from './fortcards.quests';
import { quotaText, tradeQuota } from './fortcards.quota';
import { fortcardsShop } from './fortcards.shop';
import { acceptButton, CHOOSE_LINK, refuseButton, tradeTemplate } from './fortcards.trade-notice';
import { acceptTrade, cancelTrade, openTrade, parseTrade, publishOffer, Trade, tradeChannel, Trader } from './fortcards.trades';
import { cardsForTrade, clearForTrade, markRepeated, pickedCards, toggleForTrade, togglePick, tradeChoices } from './fortcards.wanted';
import { clearWishes, MAX_WISHES, toggleWishes, wishes } from './fortcards.wishes';
import { MAX_WIDGET_CARDS, packWidget } from './fortcards.widget';
import { chooseCover, claimCrewCard, findPlayer, openAccount, openPack, PackCard, Quest, visit } from './fortcards.wallet';

/** Com a capa do álbum, a lista é a legenda de uma foto, que tem limite de 1024 caracteres. */
const ALBUM_PAGE = 12;
/** Quantos cards bloqueados o /album cita pelo nome. */
const LOCKED_SHOWN = 5;
/** Quantos cards marcados o /paratroca lista, e quantos cabem em cada página da escolha. */
const MARKED_SHOWN = 25;
const CHOICES_PAGE = 10;
const MAX_MARKS = 50;
/** Skins em cada página do /loja. */
const SHOP_PAGE = 10;
const SITE = 'https://fortcards.me';
const SILENT: Reply = { status: 'ok', response: { type: 'none' } };

const isPrivate = (session: Session) => session.context.chatType === 'private';
const owner = (session: Session) => session.context.telegramUserId;
const person = (trader: Trader) => mention(trader.telegramId, trader.name);

class FortcardsBot {
  private readonly images = new ElementalImages(new FortmeJobs());
  private readonly dispatcher = new CommandDispatcher({
    commands: {
      start: (session) => this.start(session),
      ajuda: (session) => this.tutorial(session, /^comandos?$/i.test(session.argument) ? TUTORIAL.length - 1 : 0),
      apoie: (session) => this.support(session),
      sobre: (session) => picture(art('sobre'), say(session, 'sobre')),
      card: (session) => this.pack(session, 'coupon'),
      estrela: (session) => this.pack(session, 'star'),
      clube: (session) => this.crew(session),
      loja: (session) => /^#?\d{1,9}$/.test(session.argument) ? this.shopCard(session, Number(session.argument.replace('#', ''))) : this.shop(session, 0),
      capa: (session) => this.covers(session, 0),
      tarefas: (session) => this.quests(session),
      saldo: (session) => this.balance(session),
      album: (session) => /^\d{1,9}$/.test(session.argument) ? this.ownCard(session, Number(session.argument)) : this.album(session, 0),
      evoluir: (session) => this.evolve(session),
      trocar: (session) => this.trade(session),
      paratroca: (session) => this.forTrade(session),
      desejos: (session) => this.wishList(session),
      html: (session) => this.widgetMenu(session),
    },
    callbacks: [
      callbackRoute('noop', () => SILENT),
      callbackRoute(`fc_x${OWNER}`, () => close(), 'owner'),
      callbackRoute(`fc_tut_${ID}${OWNER}`, (session, [step]) => this.tutorial(session, Number(step)), 'owner'),
      callbackRoute(`fc_alb_${ID}${OWNER}`, (session, [page]) => this.album(session, Number(page)), 'owner'),
      callbackRoute(`fc_cov_${ID}${OWNER}`, (session, [index]) => this.covers(session, Number(index)), 'owner'),
      callbackRoute(`fc_set_${ID}${OWNER}`, (session, [cover]) => this.setCover(session, Number(cover)), 'owner'),
      callbackRoute(`fc_ls_${ID}${OWNER}`, (session, [page]) => this.shop(session, Number(page)), 'owner'),
      callbackRoute(`fc_lc_${ID}${OWNER}`, (session, [card]) => this.shopCard(session, Number(card)), 'owner'),
      callbackRoute(`fc_lb_${ID}${OWNER}`, (session, [card]) => this.buy(session, Number(card)), 'owner'),
      callbackRoute(`fc_quest${OWNER}`, async (session) => withAnswer(await this.quests(session), 'Missões conferidas.'), 'owner'),
      callbackRoute(`fc_h_${ID}${OWNER}`, (session, [amount]) => this.widget(session, Number(amount)), 'owner'),
      callbackRoute(`fc_pub_${UUID}`, (session, [id]) => this.publish(session, id)),
      callbackRoute(`fc_ok_${UUID}`, (session, [id]) => this.accept(session, id)),
      callbackRoute(`fc_no_${UUID}`, (session, [id]) => this.cancel(session, id)),
      callbackRoute(`fc_pk_${UUID}_${ID}`, (session, [id, page]) => this.choices(session, id, Number(page))),
      callbackRoute(`fc_pc_${UUID}_${ID}`, (session, [id, card]) => this.confirmChoice(session, id, Number(card))),
      callbackRoute(`fc_py_${UUID}_${ID}`, (session, [id, card]) => this.accept(session, id, [Number(card)])),
      callbackRoute(`fc_pt_${UUID}_${ID}_${ID}`, (session, [id, card, page]) => this.pick(session, id, Number(card), Number(page))),
      callbackRoute(`fc_pr_${UUID}`, (session, [id]) => this.confirmPicks(session, id)),
      callbackRoute(`fc_pz_${UUID}`, async (session, [id]) => this.accept(session, id, (await pickedCards(id, session.userId)).map((card) => card.id))),
    ],
    commandsOf: (data) => /^fc_(pub|ok|no|pk|pc|py|pt|pr|pz)_/.test(data) ? ['trocar'] : data.startsWith('fc_alb_') ? ['album'] : /^fc_(cov|set)_/.test(data) ? ['capa'] : /^fc_l[scb]_/.test(data) ? ['loja']
      : data.startsWith('fc_quest_') ? ['tarefas'] : data.startsWith('fc_h_') ? ['html'] : data.startsWith('fc_tut_') ? ['ajuda', 'start'] : [],
    responses: FORTCARDS_RESPONSES,
  });

  command(command: string, context: FortmeTelegramContext): Promise<FortmeApiResponse> {
    return translated(() => this.dispatcher.command(command, context));
  }

  callback(context: FortmeTelegramContext): Promise<FortmeApiResponse> {
    return translated(() => this.dispatcher.callback(context));
  }

  // Início ------------------------------------------------------------------------------------------------------
  private async start(session: Session): Promise<Reply> {
    const request = new RegExp(`^${CHOOSE_LINK}${UUID}$`).exec(session.argument)?.[1];
    if (request) {
      // A tela é do /trocar: a imagem e os botões do /start não entram nela.
      session.responseConfig = {};
      session.texts = await panelTexts(session.context.botId);
      await visit(session.userId);
      return this.choices(session, request, 0);
    }
    const { isNew, player, quests } = await openAccount(session.userId);
    const welcome = isNew ? say(session, 'start', { coupons: player.coupons }) : say(session, 'start/returning');
    return picture(art('sobre'), welcome, [[button('🤖 Como jogar', `fc_tut_0_${owner(session)}`)]], { directMessages: this.announce(session, quests) });
  }

  private async tutorial(session: Session, step: number): Promise<Reply> {
    const [values, { tradeCards }] = await Promise.all([gameValues(), readSettings()]);
    const last = TUTORIAL.length - 1;
    const index = Math.min(step, last);
    const [code, image] = TUTORIAL[index];
    // A lista de comandos precisa caber na legenda da foto; com muitos comandos criados no painel, ficam só os nomes.
    const list = code === 'commands' ? await commandList(session) : '';
    const content = say(session, `ajuda/${code}`, {
      coupons: values.free_coupons, per_star: values.per_star, rules: values.star_rules, copies: values.copies, ...tradeTips(tradeCards),
      ...(code === 'stars' ? { origin: values.star_origin, cards: values.star_cards } : { origin: values.coupon_origin, cards: values.pack_cards }),
      commands: visibleLength(list) > MAX_CAPTION - 150 ? await commandList(session, true) : list,
    });
    const move = (label: string, to: number) => button(label, `fc_tut_${to}_${owner(session)}`);
    return picture(art(image), content, [...(index ? [] : [[move('📚 Ver só os comandos', last)]]), [...(index ? [move('⬅️', index - 1)] : []), index < TUTORIAL.length - 1 ? move('➡️', index + 1) : button('✅ Entendi', `fc_x_${owner(session)}`)]]);
  }

  private async support(session: Session): Promise<Reply> {
    const codes = await supportersService.cardCodes(session.communityId, { mode: 'all' });
    if (!codes.length) return picture(art('apoie'), say(session, 'apoie/empty'));
    return picture(art('apoie'), say(session, 'apoie', { codes: codes.map((code) => `• <code>${html(code)}</code>`).join('\n') }));
  }

  // Pacotinhos --------------------------------------------------------------------------------------------------
  private async pack(session: Session, coin: 'coupon' | 'star'): Promise<Reply> {
    const { card, amount, extras, gainedStar, quests, player } = await openPack(session.userId, coin);
    const { column, icon } = COINS[coin];
    const command = coin === 'star' ? 'estrela' : 'card';
    const caption = say(session, command, { ...cardValues(card, amount), coin: icon, remaining: player[column] })
      + (extras.length ? `\n\n${note(session, `${command}/extras`, { extra: extras.length, total: extras.length + 1, cards: extras.map(packLine).join('\n') })}` : '');
    const messages = [
      ...extras.map((extra) => this.extraCard(session, extra)),
      ...(gainedStar ? [this.message(session, 'estrela', note(session, 'card/star'))] : []),
      ...(await Promise.all([{ card, amount }, ...extras].map((item) => this.readyNotice(session, item.card, item.amount)))).flat(), ...this.announce(session, quests),
    ];
    return this.withMessages(await this.showCard(session, card, command, caption), messages);
  }

  /** A resposta leva a imagem do primeiro card; a dos outros do mesmo pacotinho chega no privado. */
  private extraCard(session: Session, { card, amount }: PackCard): FortmeDirectMessage {
    return { chatId: session.context.telegramUserId, ...pictured(null, card.siteImageUrl ?? card.imageUrl ?? art('card'), packLine({ card, amount })) };
  }

  // Loja --------------------------------------------------------------------------------------------------------
  /** As skins da Loja de hoje que existem como card, com o preço em V-Bucks da coleção. */
  private async shop(session: Session, page: number): Promise<Reply> {
    const player = await visit(session.userId);
    const [{ items }, owned] = await Promise.all([fortcardsShop.list(), fortcardsShop.owned(session.userId)]);
    if (!items.length) return picture(art('saldo'), say(session, 'loja/empty'));
    const pages = Math.ceil(items.length / SHOP_PAGE);
    const current = Math.min(page, pages - 1);
    const shown = items.slice(current * SHOP_PAGE, (current + 1) * SHOP_PAGE);
    const mine = new Set(owned.map(({ id }) => id));
    const lines = shown.map((card) => `${cardLine(card)} · ${card.shopPrice ? `${card.shopPrice.toLocaleString('pt-BR')} ${COINS.vbuck.icon}` : 'só em pacote'}${mine.has(card.id) ? ' ✅' : ''}`);
    const move = (label: string, to: number) => button(label, `fc_ls_${to}_${owner(session)}`);
    const keyboard: Keyboard = [
      ...columns(shown.filter((card) => card.shopPrice).map((card) => button(`${cardIcon(card)} ${card.name}`, `fc_lc_${card.id}_${owner(session)}`))),
      ...(pages > 1 ? [[move('⬅️', (current + pages - 1) % pages), button(`${current + 1}/${pages}`, 'noop'), move('➡️', (current + 1) % pages)]] : []),
    ];
    return picture(art('saldo'), say(session, 'loja', {
      cards: lines.join('\n'), total: items.length, vbucks: player.vbucks.toLocaleString('pt-BR'), page: current + 1, pages, link: `${SITE}/loja`,
    }), keyboard);
  }

  private async shopCard(session: Session, cardId: number): Promise<Reply> {
    const player = await visit(session.userId);
    const card = (await fortcardsShop.list()).items.find((item) => item.id === cardId);
    if (!card) throw new Notice('🛒 Esta skin não está na loja de hoje. Envie /loja para ver as atuais.');
    if (!card.shopPrice) throw new Notice('🛒 No jogo, esta skin só é vendida em pacote, então o card não tem preço.');
    const own = (await fortcardsShop.owned(session.userId)).find(({ id }) => id === cardId);
    const caption = say(session, 'loja/card', {
      ...cardValues(card, own?.amount ?? 0), price: card.shopPrice.toLocaleString('pt-BR'), vbucks: player.vbucks.toLocaleString('pt-BR'),
      missing: player.vbucks < card.shopPrice ? `Faltam ${(card.shopPrice - player.vbucks).toLocaleString('pt-BR')} ${COINS.vbuck.plural}. Conclua missões em /tarefas para ganhar mais.` : '',
    });
    const back = button('⬅️ Loja', `fc_ls_0_${owner(session)}`);
    return picture(card.siteImageUrl ?? card.imageUrl ?? art('saldo'), caption, [player.vbucks < card.shopPrice ? [back] : [button('✅ Comprar', `fc_lb_${cardId}_${owner(session)}`), back]]);
  }

  private async buy(session: Session, cardId: number): Promise<Reply> {
    await this.withAlbum(session);
    // A loja responde ao site com erros HTTP; aqui eles viram o aviso do botão.
    const { card, amount, player, quests } = await fortcardsShop.buy(session.userId, cardId).catch((error) => { throw error instanceof HttpError ? new Notice(`🛒 ${error.message}`) : error; });
    const caption = say(session, 'loja/bought', { ...cardValues(card, amount), vbucks: player.vbucks.toLocaleString('pt-BR') });
    return this.withMessages(picture(card.siteImageUrl ?? card.imageUrl ?? art('saldo'), caption, [[button('⬅️ Loja', `fc_ls_0_${owner(session)}`)]]),
      [...await this.readyNotice(session, card, amount), ...this.announce(session, quests)]);
  }

  /** Só para quem assina o Clubinho agora: administrar o bot não basta. */
  private async crew(session: Session): Promise<Reply> {
    const { card, amount, remaining, quests } = await claimCrewCard(session.userId);
    const next = remaining ? `Você ainda pode receber ${remaining} neste mês.` : 'A próxima chega no dia 1º.';
    const caption = say(session, 'clube', { ...cardValues(card, amount), next });
    return this.withMessages(await this.showCard(session, card, 'clube', caption), [...await this.readyNotice(session, card, amount), ...this.announce(session, quests)]);
  }

  // Evolução ----------------------------------------------------------------------------------------------------
  /** Com o número, evolui; sem ele, mostra os cards que já podem. */
  private async evolve(session: Session): Promise<Reply> {
    await this.withAlbum(session);
    const wanted = session.argument.replace(/^#/, '');
    if (!/^\d{1,9}$/.test(wanted)) {
      const [{ evolutionCopies }, { items, total }] = await Promise.all([readSettings(), evolutions(session.userId, { ready: true, page: 1, pageSize: 20 })]);
      return picture(art('evoluir'), total ? say(session, 'evoluir/list', { total, copies: evolutionCopies, cards: items.map(({ card }) => cardLine(card)).join('\n') })
        : say(session, 'evoluir/empty', { copies: evolutionCopies }));
    }
    const { card, stage, evolution, quests } = await evolve(session.userId, Number(wanted));
    const missing = evolution.copies - stage.amount;
    const isLast = stage.stage === evolution.stages.length;
    const caption = say(session, 'evoluir', {
      card: cardLine(card), card_id: card.id, card_name: html(card.name), style: html(stage.name), stage: stage.stage, spent: evolution.copies,
      next: isLast ? '🏁 Este é o último estilo desta skin!' : missing > 0 ? `Falta${missing > 1 ? 'm' : ''} ${missing} ${missing > 1 ? 'cópias' : 'cópia'} deste estilo para o próximo.` : '✨ Ele já pode evoluir de novo!',
    });
    return this.withMessages(picture(stage.imageUrl ?? card.imageUrl, caption), this.announce(session, quests));
  }

  /** Avisa quando o card recebido chega às cópias que faltavam, e de novo a cada lote completo. */
  private async readyNotice(session: Session, card: Card, amount: number): Promise<FortmeDirectMessage[]> {
    const evolution = await evolutionOf(session.userId, card.id);
    if (!evolution || amount % evolution.copies) return [];
    return [this.message(session, 'evoluir', note(session, 'evoluir/ready', { card_id: card.id, card_name: html(card.name), total: amount, copies: evolution.copies, style: html(evolution.stages[1].name) }))];
  }

  private async showCard(session: Session, card: Card, command: string, caption: string): Promise<Reply> {
    const { signature } = await readSettings();
    const image = await this.images.renderPublishedTemplate(session, CARD_TEMPLATE, command, cardPayload(card, signature), { caption, ownTemplateCode: card.templateCode });
    if (image) return image;
    // Sem modelo publicado, a arte da skin ainda vale.
    return picture(card.imageUrl, caption);
  }

  // Álbum e saldo -----------------------------------------------------------------------------------------------
  private async balance(session: Session): Promise<Reply> {
    const { player, quests } = await openAccount(session.userId);
    const [year, month, day] = brasiliaDay(new Date()).split('-');
    const lines = Object.values(COINS).map(({ icon, label, column }) => `${icon} ${label}: <b>${player[column].toLocaleString('pt-BR')}</b>`);
    const amount = (coin: keyof typeof COINS) => player[COINS[coin].column].toLocaleString('pt-BR');
    return picture(art('saldo'), say(session, 'saldo', {
      date: `${day}/${month}/${year}`, balance: lines.join('\n'), coupons: amount('coupon'), stars: amount('star'), vbucks: amount('vbuck'),
    }), undefined, { directMessages: this.announce(session, quests) });
  }

  private async album(session: Session, page: number): Promise<Reply> {
    const player = await this.withAlbum(session);
    const [locked, totals, cover] = await Promise.all([
      page ? '' : this.lockedNote(session),
      pool.query('SELECT COUNT(*)::int AS cards, COALESCE(SUM(amount), 0)::int AS total FROM gamification.tb_fortcards_album WHERE fk_id_user = $1', [session.userId]),
      pool.query('SELECT image_url AS url FROM gamification.tb_fortcards_cover WHERE id_cover = $1', [player.coverId]),
    ]);
    const { cards, total } = totals.rows[0];
    if (!cards) return picture(art('criaralbum'), `${say(session, 'album/empty')}${locked}`);
    const link = await albumLink(session.userId);
    const pages = Math.ceil(cards / ALBUM_PAGE);
    const current = Math.min(page, pages - 1);
    const rows = (await pool.query<Card & { amount: number }>(
      `SELECT ${CARD_COLUMNS}, a.amount ${CARD_FROM} JOIN gamification.tb_fortcards_album a ON a.fk_id_card = k.id_card
       WHERE a.fk_id_user = $1 ORDER BY k.id_card LIMIT $2 OFFSET $3`, [session.userId, ALBUM_PAGE, current * ALBUM_PAGE])).rows;
    const content = say(session, 'album', {
      link,
      different: cards, total, page: current + 1, pages, cards: rows.map((card) => `${cardLine(card)}${card.amount > 1 ? ` (x${card.amount})` : ''}`).join('\n'),
    });
    const move = (label: string, to: number) => button(label, `fc_alb_${to}_${owner(session)}`);
    const keyboard: Keyboard = pages > 1 ? [[move('⬅️', (current + pages - 1) % pages), button(`${current + 1}/${pages}`, 'noop'), move('➡️', (current + 1) % pages)]] : [];
    return picture(cover.rows[0]?.url ?? art('criaralbum'), `${content}${locked}`, keyboard);
  }

  /** Os cards bloqueados, no fim da primeira página do álbum. */
  private async lockedNote(session: Session): Promise<string> {
    const locked = await lockedCards(session.userId);
    if (!locked.length) return '';
    const shown = locked.slice(0, LOCKED_SHOWN).map(cardLine);
    const more = locked.length > LOCKED_SHOWN ? [`e mais ${locked.length - LOCKED_SHOWN}`] : [];
    return `\n\n${note(session, 'album/locked', { total: locked.length, cards: [...shown, ...more].join('\n'), chats: chatLinks(locked) })}`;
  }

  private async ownCard(session: Session, cardId: number): Promise<Reply> {
    await this.withAlbum(session);
    const card = (await pool.query<Card & { amount: number }>(
      `SELECT ${CARD_COLUMNS}, a.amount ${CARD_FROM} JOIN gamification.tb_fortcards_album a ON a.fk_id_card = k.id_card WHERE a.fk_id_user = $1 AND k.id_card = $2`,
      [session.userId, cardId])).rows[0];
    if (!card) {
      const locked = (await lockedCards(session.userId)).filter((item) => item.id === cardId);
      if (locked.length) return text(note(session, 'album/locked', { total: 1, cards: cardLine(locked[0]), chats: chatLinks(locked) }));
      throw new Notice(`🔎 Você não tem o card ${cardId}. Use /album para ver os seus números.`);
    }
    return this.showCard(session, card, 'album', say(session, 'album/card', cardValues(card, card.amount)));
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
      return picture(art('criaralbum'), say(session, isNewAlbum ? 'capa/created' : 'capa/empty'), undefined,
        { directMessages: this.announce(session, quests) });
    }
    const current = index % covers.length;
    const cover = covers[current];
    const move = (label: string, to: number) => button(label, `fc_cov_${to}_${owner(session)}`);
    const choose = button('🆗 Usar esta', `fc_set_${cover.id}_${owner(session)}`);
    const keyboard: Keyboard = [covers.length > 1 ? [move('⬅️', (current + covers.length - 1) % covers.length), choose, move('➡️', (current + 1) % covers.length)] : [choose]];
    return picture(cover.url, say(session, 'capa', { cover: html(cover.name), page: current + 1, pages: covers.length }), keyboard);
  }

  private async setCover(session: Session, coverId: number): Promise<Reply> {
    const { isNewAlbum, quests } = await chooseCover(session.userId, coverId);
    const chosen = await pool.query('SELECT image_url AS url FROM gamification.tb_fortcards_cover WHERE id_cover = $1', [coverId]);
    return picture(chosen.rows[0]?.url ?? art('criaralbum'), say(session, isNewAlbum ? 'capa/created' : 'capa/changed'), [],
      { action: 'replace', directMessages: this.announce(session, quests) });
  }

  // Missões -----------------------------------------------------------------------------------------------------
  private async quests(session: Session): Promise<Reply> {
    const { quests, completed } = await reviewQuests(session.context.botId, owner(session), session.userId);
    if (!quests.length) return picture(art('tarefas'), say(session, 'tarefas/empty'));
    const detail = (quest: QuestStatus) => quest.hasLeft ? `Você ${quest.kind === 'follow' ? 'deixou de seguir' : 'saiu'} e a recompensa foi bloqueada. Volte para liberar tudo de novo.`
      : quest.isDone ? (quest.renewsAt ? `Volta a valer em ${moment(quest.renewsAt)}.` : '') : quest.description;
    /** `2/5 · todo dia · até 31/12, 21:00` */
    const extra = (quest: QuestStatus) => [
      !quest.isDone && !quest.hasLeft && quest.target > 1 ? `${quest.progress}/${quest.target}` : '', repeatText(quest), !quest.isDone && quest.endsAt ? `até ${moment(quest.endsAt)}` : ''].filter(Boolean).join(' · ');
    const lines = quests.map((quest) => `${quest.isDone ? '✅' : quest.hasLeft ? '🔒' : '🔄'} <b>${html(quest.title)}</b> · ${rewardText(quest)}${extra(quest) && ` · ${extra(quest)}`}${detail(quest) && `\n<i>${html(detail(quest))}</i>`}${
      quest.isDone || !quest.chatUrl ? '' : `\n👉 <a href="${html(quest.chatUrl)}">${html(quest.chatName!)}</a>`}${
      quest.channels?.length ? `\n👉 ${quest.channels.slice(0, 5).map(({ name, url }) => `<a href="${html(url)}">${html(name)}</a>`).join(' · ')}` : ''}`);
    const done = quests.filter((quest) => quest.isDone).length;
    return picture(art('tarefas'), say(session, 'tarefas', { done, total: quests.length, quests: lines.join('\n\n') }),
      done < quests.length ? [[button('🔄 Conferir de novo', `fc_quest_${owner(session)}`)]] : [], { directMessages: this.announce(session, completed) });
  }

  // Trocas ------------------------------------------------------------------------------------------------------
  private async trade(session: Session): Promise<Reply> {
    const { tradeCards, tradeMinutes } = await readSettings();
    const { botId } = session.context;
    const wanted = parseTrade(session.argument, isPrivate(session) ? 1 : tradeCards, tradeCards);
    if (!wanted) return picture(art('trocas'), say(session, isPrivate(session) ? 'trocar/usage_private' : 'trocar/usage', { ...tradeTips(tradeCards), quota: quotaText(await tradeQuota(session.userId)) }), undefined, { ephemeral: true });
    if (isPrivate(session)) return this.offer(session, wanted);
    const partner = await repliedUser(session);
    if (!partner) throw new Notice('🔁 Responda à mensagem de quem você quer trocar.');
    if (partner.userId === session.userId) throw new Notice('🔁 Você não pode trocar consigo mesmo.');
    const trade = await openTrade({ userId: session.userId, partner, communityId: session.communityId, ...wanted });
    const caption = say(session, trade.isWanted ? 'trocar/wanted' : 'trocar', { ...tradeValues(trade), minutes: tradeMinutes, pick: trade.giveLimit > 1 ? `até ${trade.giveLimit} deles` : 'o que você quer' });
    const keyboard: Keyboard = [[await acceptButton(botId, trade, '✅ Aceitar'), refuseButton(trade)]];
    return await this.images.renderPublishedTemplate(session, TRADE_TEMPLATE, 'trocar', tradePayload(trade.give, trade.take, trade.giveLimit), { caption, keyboard }) ?? picture(art('trocas'), caption, keyboard);
  }

  /** A imagem sai primeiro no privado, como prévia. Publicar reaproveita o arquivo que já está no Telegram. */
  private async offer(session: Session, wanted: { give: number[]; take: number[]; giveLimit: number }): Promise<Reply> {
    if (!await tradeChannel(session.context.botId, TRADE_CHANNEL)) throw new Notice('📣 A vitrine de trocas ainda não foi aberta. Por enquanto, troque respondendo a alguém num grupo.');
    const trade = await openTrade({ userId: session.userId, partner: null, communityId: null, ...wanted });
    const caption = say(session, 'trocar/offer', tradeValues(trade));
    const keyboard: Keyboard = [[button('📣 Publicar', `fc_pub_${trade.id}`, 'success'), refuseButton(trade, '❌ Cancelar')]];
    return await this.images.renderPublishedTemplate(session, TRADE_TEMPLATE, 'trocar', tradePayload(trade.give, trade.take, trade.giveLimit), { caption, keyboard }) ?? picture(art('oferecer'), caption, keyboard);
  }

  private async publish(session: Session, id: string): Promise<Reply> {
    const { botId } = session.context;
    const channel = await tradeChannel(botId, TRADE_CHANNEL);
    if (!channel) throw new Notice('📣 A vitrine de trocas ainda não foi aberta.');
    const trade = await publishOffer(id, session.userId);
    const fileId = await this.sentArt(session, trade);
    const message: FortmeDirectMessage = {
      chatId: channel.chatId, ...(channel.threadId ? { threadId: channel.threadId } : {}), ...pictured(fileId, art('oferecer'), note(session, 'trocar/showcase', tradeValues(trade))),
      replyMarkup: markup([[await acceptButton(botId, trade, '🔁 Trocar'), refuseButton(trade, '❌ Cancelar')]]),
    };
    return picture(art('oferecer'), say(session, 'trocar/published', tradeValues(trade)), [[refuseButton(trade, '❌ Cancelar oferta')]], { directMessages: [message] }, fileId);
  }

  private async accept(session: Session, id: string, cardIds?: number[]): Promise<Reply> {
    const trade = await acceptTrade(id, session.userId, cardIds);
    // Quem ofereceu na vitrine é avisado por `acceptTrade`, também quando a troca é aceita no site.
    const [received] = trade.give;
    return picture(received.siteImageUrl ?? received.imageUrl ?? art('trocas'), say(session, 'trocar/done', tradeValues(trade)), [], {}, await this.sentArt(session, trade));
  }

  /** A arte com os cards desta troca, se ela já saiu em alguma mensagem do bot. */
  private async sentArt({ context: { botId } }: Session, trade: Trade): Promise<string | null> {
    return this.images.sentTemplate(botId, await tradeTemplate(botId), tradePayload(trade.give, trade.take, trade.giveLimit));
  }

  /** Os cards que quem fez o pedido marcou para troca. Abre no privado, para não encher o grupo. */
  private async choices(session: Session, id: string, page: number): Promise<Reply> {
    const { trade, items, total } = await tradeChoices(id, session.userId, { page: page + 1, pageSize: CHOICES_PAGE });
    if (!total) return picture(art('trocas'), say(session, 'trocar/choose_empty', tradeValues(trade)), []);
    if (!items.length) return this.choices(session, id, 0);
    const pages = Math.ceil(total / CHOICES_PAGE);
    const move = (label: string, to: number) => button(label, `fc_pk_${id}_${to}`);
    const turn: Keyboard = pages > 1 ? [[move('⬅️', (page + pages - 1) % pages), button(`${page + 1}/${pages}`, 'noop'), move('➡️', (page + 1) % pages)]] : [];
    if (trade.giveLimit === 1) {
      return picture(art('trocas'), say(session, 'trocar/choose', { ...tradeValues(trade), total }), [...columns(items.map((card) => button(`${cardIcon(card)} ${card.id} · ${card.name}`, `fc_pc_${id}_${card.id}`))), ...turn]);
    }
    const picked = await pickedCards(id, session.userId);
    const isPicked = (card: Card) => picked.some((item) => item.id === card.id);
    return picture(art('trocas'), say(session, 'trocar/choose_many', { ...tradeValues(trade), total, limit: trade.giveLimit, chosen: picked.map(cardLine).join('\n') || 'Nenhum ainda.' }), [
      ...columns(items.map((card) => button(`${isPicked(card) ? '✅' : cardIcon(card)} ${card.id} · ${card.name}`, `fc_pt_${id}_${card.id}_${page}`))), ...turn,
      ...(picked.length ? [[button(`🔁 Continuar com ${picked.length} de ${trade.giveLimit}`, `fc_pr_${id}`, 'success')]] : []),
    ]);
  }

  /** Marca ou desmarca um card num pedido que aceita entregar mais de um. */
  private async pick(session: Session, id: string, cardId: number, page: number): Promise<Reply> {
    const { trade } = await tradeChoices(id, session.userId, { page: 1, pageSize: 1 });
    await togglePick(trade, session.userId, cardId);
    return this.choices(session, id, page);
  }

  private async confirmPicks(session: Session, id: string): Promise<Reply> {
    const [{ trade }, picked] = await Promise.all([tradeChoices(id, session.userId, { page: 1, pageSize: 1 }), pickedCards(id, session.userId)]);
    if (!picked.length) return this.choices(session, id, 0);
    return picture(picked[0].siteImageUrl ?? picked[0].imageUrl, say(session, 'trocar/confirm', { ...tradeValues(trade), give: picked.map(cardLine).join('\n') }),
      [[button('✅ Trocar', `fc_pz_${id}`, 'success'), button('⬅️ Voltar', `fc_pk_${id}_0`)]]);
  }

  private async confirmChoice(session: Session, id: string, cardId: number): Promise<Reply> {
    const [{ trade }, cards] = await Promise.all([tradeChoices(id, session.userId, { page: 1, pageSize: 1 }), findCards([cardId])]);
    const card = cards.get(cardId);
    if (!card) throw new Notice('🔎 Este card não existe mais.');
    return picture(card.siteImageUrl ?? card.imageUrl, say(session, 'trocar/confirm', { ...tradeValues(trade), give: cardLine(card) }),
      [[button('✅ Trocar', `fc_py_${id}_${cardId}`, 'success'), button('⬅️ Voltar', `fc_pk_${id}_0`)]]);
  }

  /** Os cards que a pessoa aceita entregar a quem atender um pedido dela. */
  private async forTrade(session: Session): Promise<Reply> {
    await this.withAlbum(session);
    const wanted = session.argument.toLowerCase();
    if (wanted === 'repetidas') await markRepeated(session.userId);
    else if (wanted === 'limpar') await clearForTrade(session.userId);
    else if (wanted) {
      const ids = [...new Set(wanted.split(/[\s,;#]+/).filter(Boolean))];
      if (!ids.length || !ids.every((id) => /^\d{1,9}$/.test(id))) throw new Notice('📌 Envie os números dos cards. Exemplo: /paratroca 12,34');
      if (ids.length > MAX_MARKS) throw new Notice(`📌 Marque até ${MAX_MARKS} cards de cada vez.`);
      await toggleForTrade(session.userId, ids.map(Number));
    }
    const { items, total } = await cardsForTrade(session.userId, { page: 1, pageSize: MARKED_SHOWN });
    if (!total) return picture(art('trocas'), say(session, 'paratroca/empty'));
    const more = total > items.length ? [`e mais ${total - items.length}`] : [];
    return picture(art('trocas'), say(session, 'paratroca', { total, cards: [...items.map((card) => `${cardLine(card)}${card.forTradeAmount > 1 ? ` (×${card.forTradeAmount})` : ''}`), ...more].join('\n') }));
  }

  /** Os cards que a pessoa quer. Ela é avisada quando um deles entra para troca na vitrine. */
  private async wishList(session: Session): Promise<Reply> {
    await visit(session.userId);
    const wanted = session.argument.toLowerCase();
    if (wanted === 'limpar') await clearWishes(session.userId);
    else if (wanted) {
      const ids = [...new Set(wanted.split(/[\s,;#]+/).filter(Boolean))];
      if (!ids.length || !ids.every((id) => /^\d{1,9}$/.test(id))) throw new Notice('💫 Envie os números dos cards. Exemplo: /desejos 12,34');
      if (ids.length > MAX_MARKS) throw new Notice(`💫 Envie até ${MAX_MARKS} cards de cada vez.`);
      await toggleWishes(session.userId, ids.map(Number));
    }
    const { items, total } = await wishes(session.userId, { page: 1, pageSize: MARKED_SHOWN });
    if (!total) return picture(art('trocas'), say(session, 'desejos/empty'));
    const more = total > items.length ? [`e mais ${total - items.length}`] : [];
    return picture(art('trocas'), say(session, 'desejos', {
      total, limit: MAX_WISHES, link: `${SITE}/conta/desejos`, cards: [...items.map((card) => `${cardLine(card)}${card.offers ? ` · 🔁 ${card.offers} na vitrine` : ''}`), ...more].join('\n') }));
  }

  private async cancel(session: Session, id: string): Promise<Reply> {
    const trade = await cancelTrade(id, session.userId);
    const isRefusal = trade.kind === 'direct' && trade.partner?.userId === session.userId;
    return picture(art('trocas'), say(session, isRefusal ? 'trocar/refused' : 'trocar/cancelled'), [], {}, await this.sentArt(session, trade));
  }

  // Teste do widget ---------------------------------------------------------------------------------------------
  /** Só administradores, e só no privado: o Telegram não aceita widgets em grupos. */
  private widgetMenu(session: Session): Reply {
    if (!isPrivate(session)) throw new Notice('🧪 O Telegram só mostra esta animação no privado. Envie /html lá.');
    return text(say(session, 'html'), columns(Array.from({ length: MAX_WIDGET_CARDS }, (_, index) => button(`🎴 ${index + 1} card${index ? 's' : ''}`, `fc_h_${index + 1}_${owner(session)}`)), 3));
  }

  /** Um pacotinho de mentira: os cards são sorteados como os de verdade, mas nada é gasto nem entra no álbum. */
  private async widget(session: Session, amount: number): Promise<Reply> {
    if (!session.isAdmin) throw new Notice('🧪 Este teste é só para administradores.');
    if (!isPrivate(session)) throw new Notice('🧪 O Telegram só mostra esta animação no privado.');
    if (amount < 1 || amount > MAX_WIDGET_CARDS) throw new Notice(`🧪 Escolha de 1 a ${MAX_WIDGET_CARDS} cards.`);
    const { code, height, cards } = await packWidget(session.userId, amount);
    return { status: 'ok', response: { type: 'widget', text: code, height, parseMode: 'HTML', caption: note(session, 'html/pack', { total: amount, cards: `<tg-spoiler>${cards.map(cardLine).join('\n')}</tg-spoiler>` }) } };
  }

  // Avisos ------------------------------------------------------------------------------------------------------
  private message(session: Session, image: Art, content: string): FortmeDirectMessage {
    return { chatId: session.context.telegramUserId, ...pictured(null, art(image), content) };
  }

  private announce(session: Session, quests: Quest[]): FortmeDirectMessage[] {
    return quests.map((quest) => this.message(session, 'tarefas', note(session, 'tarefas/done', { quest: html(quest.title), reward: `${COINS[quest.rewardCoin].icon} ${quest.rewardAmount.toLocaleString('pt-BR')} ${coinName(quest.rewardCoin, quest.rewardAmount)}${quest.isFirst ? `. ${firstText(quest)}` : ''}` })));
  }

  private withMessages(reply: Reply, directMessages: FortmeDirectMessage[]): Reply {
    return directMessages.length ? { ...reply, response: { ...reply.response!, directMessages } } : reply;
  }
}

/** `🟣 12 | Ninja (nova!)`, para os cards que vieram a mais no pacotinho. */
const packLine = ({ card, amount }: PackCard) => `${cardLine(card)} ${amount > 1 ? `(x${amount})` : '<i>(nova!)</i>'}`;

const MOMENT = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const moment = (date: Date) => MOMENT.format(date);

/** O endereço do álbum no site. Só o de um perfil público abre para outras pessoas. */
async function albumLink(userId: string): Promise<string> {
  const handle = (await pool.query('SELECT handle FROM gamification.tb_elemental_user_config WHERE fk_id_user = $1 AND is_public', [userId])).rows[0]?.handle;
  return handle ? `🌐 Compartilhe o seu álbum: ${SITE}/colecionador/${handle}` : `🌐 Veja o seu álbum em ${SITE}/conta/album\n🔗 Para compartilhar, deixe o perfil público nas configurações do site.`;
}

/** Para onde voltar, sem repetir o canal que segura vários cards. */
const chatLinks = (locked: LockedCard[]) => [...new Set(locked.flatMap((card) => card.chats).map(({ chatName, chatUrl }) => chatUrl ? `<a href="${html(chatUrl)}">${html(chatName)}</a>` : html(chatName)))].join(', ');

const tradeValues = ({ owner: first, partner, give, take, giveLimit }: Trade) =>
  ({ owner: person(first), partner: partner ? person(partner) : '', give: give.map(cardLine).join('\n') || `❓ <b>${giveLimit > 1 ? `Até ${giveLimit} cards` : 'Um card'} à escolha de quem aceitar</b>`, take: take.map(cardLine).join('\n') });

/** Imagem com o texto na legenda. Um texto que não cabe nela sai como mensagem comum, inteiro, em vez de cortado. */
/** O limite vigente e o exemplo do pedido que entrega mais de um card, que some quando só se pode entregar um. */
const tradeTips = (max: number) => ({
  limit: max === 1 ? '1 card' : `até ${max} cards`, more: max === 1 ? '' : `Para deixar escolher até ${max}: <code>/trocar x${max} &gt; 34</code>.` });

function picture(url: string | null | undefined, caption: string, keyboard?: Keyboard, fields: Partial<NonNullable<Reply['response']>> = {}, fileId?: string | null): Reply {
  const media = mediaSource(fileId, url);
  if (!media || visibleLength(caption) > MAX_CAPTION) return text(caption, keyboard, fields);
  return { status: 'ok', response: { type: 'photo', ...media, caption, parseMode: 'HTML', ...(keyboard ? { replyMarkup: markup(keyboard) } : {}), ...fields } };
}

/** O mesmo, para uma mensagem que sai à parte. */
function pictured(fileId: string | null, url: string, content: string): Pick<FortmeDirectMessage, 'type' | 'text' | 'parseMode'> {
  const media = visibleLength(content) > MAX_CAPTION ? null : mediaSource(fileId, url);
  return { type: media ? 'photo' : 'text', ...media, text: content, parseMode: 'HTML' };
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
