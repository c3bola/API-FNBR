import { FortmeApiResponse, FortmeButton, FortmeTelegramContext } from '../../generated/fortme/models';
import { callGateway } from '../../shared/gateway-client';
import { HttpError } from '../../shared/http';
import { callbackRoute, CommandDispatcher, ID, OWNER } from '../fortme/command-dispatcher';
import { commandList } from '../fortme/command-list';
import { ElementalImages } from '../fortme/elementals/elemental.images';
import { FortmeError } from '../fortme/fortme.errors';
import { FortmeJobs } from '../fortme/fortme.jobs';
import { answer, button, close, columns, html, Keyboard, markup, Notice, Reply, Session, text, withAnswer } from '../fortme/fortme.session';
import { CatalogItem, lojafortniteCatalog, plain, rarityName } from './lojafortnite.catalog';
import { lojafortnitePanel } from './lojafortnite.panel';
import { predictionValues, resultValues, scoreValues } from './lojafortnite.prediction-text';
import { daysLabel, ITEM_TEMPLATE, itemFacts, itemPayload, ItemStatus, PREDICTION_TEMPLATE, predictionPayload, SHOP_TEMPLATE, shopPayload, visibleOffers } from './lojafortnite.render';
import { LOJAFORTNITE_RESPONSES, say } from './lojafortnite.responses';
import { botSettings } from './lojafortnite.settings';
import { predictionService } from './prediction.service';
import { shopMirror, ShopDay } from './shop.mirror';
import { brDate, dateOf, dayOf, momentLabel, Offer, priceLabel, sectionsOf, turnOf } from './shop.offers';

const ITEMS_PER_PAGE = 10;
const MAX_STAYS = 5;
const MAX_NAMES = 30;

const owner = (session: Session) => session.context.telegramUserId;
/** O que a pessoa tem ou acompanha só aparece onde só ela vê. */
const isPrivateView = (session: Session) => session.context.chatType === 'private' || Boolean(session.isPersonal);
const itemLine = (item: CatalogItem) => `• <b>${html(item.name)}</b> — ${html(item.typeName)}`;
type List = 'a' | 'o';

class LojafortniteBot {
  private readonly images = new ElementalImages(new FortmeJobs());
  private readonly dispatcher = new CommandDispatcher({
    commands: {
      help: (session) => this.help(session),
      loja: (session) => this.shop(session, 0),
      secoes: (session) => this.sections(session),
      item: (session) => this.search(session),
      avisos: (session) => session.argument ? this.mark(session, 'a') : this.list(session, 'a', 0),
      tenho: (session) => session.argument ? this.mark(session, 'o') : this.list(session, 'o', 0),
      previsao: (session) => this.prediction(session),
      placar: (session) => this.score(session),
      postarloja: (session) => this.publish(session),
    },
    callbacks: [
      callbackRoute(`lf_x${OWNER}`, () => close(), 'owner'),
      callbackRoute(`lf_p_${ID}${OWNER}`, (session, [page]) => this.shop(session, Number(page)), 'owner'),
      callbackRoute(`lf_sec${OWNER}`, (session) => this.sections(session), 'owner'),
      callbackRoute(`lf_s_${ID}_${ID}${OWNER}`, (session, [section, page]) => this.section(session, Number(section), Number(page)), 'owner'),
      callbackRoute(`lf_i_${ID}${OWNER}`, (session, [id]) => this.item(session, Number(id)), 'owner'),
      callbackRoute(`lf_t_([ao])_${ID}_([01])${OWNER}`, (session, [kind, id, value]) => this.toggle(session, kind as List, Number(id), value === '1'), 'owner'),
      callbackRoute(`lf_c_([ao])_${ID}${OWNER}`, (session, [kind, id]) => this.add(session, kind as List, Number(id)), 'owner'),
      callbackRoute(`lf_r_([ao])_${ID}_${ID}${OWNER}`, (session, [kind, id, page]) => this.remove(session, kind as List, Number(id), Number(page)), 'owner'),
      callbackRoute(`lf_l_([ao])_${ID}${OWNER}`, (session, [kind, page]) => this.list(session, kind as List, Number(page)), 'owner'),
      callbackRoute(`lf_pr${OWNER}`, (session) => this.prediction(session), 'owner'),
      callbackRoute(`lf_ps${OWNER}`, (session) => this.score(session), 'owner'),
    ],
    commandsOf: (data) => {
      const [, screen, kind] = data.split('_');
      const commands: Record<string, string[]> = { p: ['loja'], sec: ['secoes'], s: ['secoes'], i: ['item'], pr: ['previsao'], ps: ['placar'] };
      // Marcar um item no card depende do comando da lista, e não do que abriu o card.
      return commands[screen] ?? (['t', 'c', 'r', 'l'].includes(screen) ? [kind === 'a' ? 'avisos' : 'tenho'] : []);
    },
    responses: LOJAFORTNITE_RESPONSES,
  });

  command(command: string, context: FortmeTelegramContext): Promise<FortmeApiResponse> {
    return translated(() => this.dispatcher.command(command, context));
  }

  callback(context: FortmeTelegramContext): Promise<FortmeApiResponse> {
    return translated(() => this.dispatcher.callback(context));
  }

  private async help(session: Session): Promise<Reply> {
    const uid = owner(session);
    return text(say(session, 'help', { commands: await commandList(session) }), [
      [button('🖼️ Loja de hoje', `lf_p_0_${uid}`), button('📂 Seções', `lf_sec_${uid}`)],
      [button('🔔 Meus avisos', `lf_l_a_0_${uid}`), button('✅ Minhas skins', `lf_l_o_0_${uid}`)],
      [button('🔮 Previsão', `lf_pr_${uid}`), button('✖️ Fechar', `lf_x_${uid}`)],
    ]);
  }

  // Loja de hoje ------------------------------------------------------------------------------------------------
  /** Nulo enquanto a loja do dia não foi lida: a de ontem não vale depois da virada. */
  private async today(session: Session): Promise<(ShopDay & { visible: Offer[] }) | null> {
    const [shop, { settings }] = await Promise.all([shopMirror.current(), botSettings(session.context.botId)]);
    return shop && dayOf(shop.shopDate) >= dayOf(new Date()) ? { ...shop, visible: visibleOffers(shop.offers, settings.hiddenTypes) } : null;
  }

  private async shop(session: Session, pageIndex: number): Promise<Reply> {
    const uid = owner(session);
    const shop = await this.today(session);
    if (!shop?.visible.length) return text(say(session, 'loja/empty'), [[button('🔄 Tentar de novo', `lf_p_0_${uid}`)]]);
    const { page, pages, payload } = shopPayload({ shopDate: shop.shopDate, offers: shop.visible }, pageIndex);
    const owned = isPrivateView(session) ? (await lojafortniteCatalog.ownedAmong(session.userId, shop.offers.flatMap(({ gameIds }) => gameIds))).size : 0;
    const caption = say(session, 'loja', {
      date: brDate(shop.shopDate), total: shop.visible.length, page, pages, until: momentLabel(turnOf(shop.shopDate)),
      owned: owned ? `✅ Você já tem ${owned} ${owned === 1 ? 'item' : 'itens'} desta loja` : '',
      sections: payload.shopSections.map(({ title, items }) => `• <b>${html(title)}</b> (${items.length})`).join('\n'),
    });
    const move = [...(page > 1 ? [button('⬅️ Anterior', `lf_p_${page - 2}_${uid}`)] : []), ...(page < pages ? [button('Próxima ➡️', `lf_p_${page}_${uid}`)] : [])];
    const keyboard: Keyboard = [...(move.length ? [move] : []), [button('📂 Ver por seções', `lf_sec_${uid}`), button('✖️ Fechar', `lf_x_${uid}`)]];
    return await this.images.renderPublishedTemplate(session, SHOP_TEMPLATE, 'loja', payload, { caption, keyboard, kind: 'mosaic' }) ?? text(caption, keyboard);
  }

  private async sections(session: Session): Promise<Reply> {
    const uid = owner(session);
    const shop = await this.today(session);
    if (!shop) return text(say(session, 'loja/empty'));
    return text(say(session, 'secoes', { date: brDate(shop.shopDate), until: momentLabel(turnOf(shop.shopDate)) }), [
      ...columns(sectionsOf(shop.offers).slice(0, 90).map(({ title, offers }, index) => button(`${title.slice(0, 24)} (${offers.length})`, `lf_s_${index}_0_${uid}`))),
      [button('🖼️ Loja em imagem', `lf_p_0_${uid}`), button('✖️ Fechar', `lf_x_${uid}`)],
    ]);
  }

  private async section(session: Session, index: number, page: number): Promise<Reply> {
    const uid = owner(session);
    const section = sectionsOf((await this.today(session))?.offers ?? [])[index];
    if (!section) throw new Notice('Esta seção não está mais na loja. Abra /secoes de novo.');
    const pages = Math.ceil(section.offers.length / ITEMS_PER_PAGE);
    const current = Math.min(page, pages - 1);
    const offers = section.offers.slice(current * ITEMS_PER_PAGE, (current + 1) * ITEMS_PER_PAGE);
    const gameIds = offers.map(({ gameIds: [main] }) => main);
    const [ids, owned] = await Promise.all([
      lojafortniteCatalog.idsOf(gameIds), isPrivateView(session) ? lojafortniteCatalog.ownedAmong(session.userId, gameIds) : new Set<string>()]);
    const content = say(session, 'secoes/items', {
      section: html(section.title), page: current + 1, pages,
      items: offers.map(({ name, price, type, gameIds: [main] }) => `• <b>${html(name)}</b> — <code>${priceLabel(price)}</code>${type !== 'bundle' && owned.has(main) ? ' ✅' : ''}`).join('\n'),
    });
    const move = [
      ...(current ? [button('⬅️ Anterior', `lf_s_${index}_${current - 1}_${uid}`)] : []), ...(current < pages - 1 ? [button('Próxima ➡️', `lf_s_${index}_${current + 1}_${uid}`)] : [])];
    return text(content, [
      // Um pacote não é um item do catálogo: abre a skin principal dele.
      ...columns(offers.flatMap(({ name, gameIds: [main] }): FortmeButton[] => ids.has(main) ? [button(name.slice(0, 28), `lf_i_${ids.get(main)}_${uid}`)] : [])),
      ...(move.length ? [move] : []), [button('⬅️ Todas as seções', `lf_sec_${uid}`), button('✖️ Fechar', `lf_x_${uid}`)],
    ]);
  }

  // Consulta ----------------------------------------------------------------------------------------------------
  private async search(session: Session): Promise<Reply> {
    if (plain(session.argument).length < 2) return text(say(session, 'item/usage'));
    const uid = owner(session);
    const { items, total } = await lojafortniteCatalog.search(session.argument);
    const query = html(session.argument.slice(0, 60));
    if (!items.length) return text(say(session, 'item/empty', { query }));
    if (total === 1) return this.card(session, items[0]);
    return text(say(session, 'item/results', { query, total, items: items.map(itemLine).join('\n') }), [
      ...columns(items.map(({ id, name }) => button(name.slice(0, 28), `lf_i_${id}_${uid}`))), [button('✖️ Fechar', `lf_x_${uid}`)]]);
  }

  private async item(session: Session, id: number): Promise<Reply> {
    const item = await lojafortniteCatalog.item(id);
    if (!item) throw new Notice('Este item não está mais no catálogo.');
    return this.card(session, item);
  }

  private async status(item: CatalogItem): Promise<ItemStatus> {
    const [shop, record] = await Promise.all([shopMirror.current(), lojafortniteCatalog.record(item.id)]);
    const today = dateOf(dayOf(new Date()));
    const offers = shop?.shopDate === today ? shop.offers.filter(({ gameIds }) => gameIds.includes(item.gameId)) : [];
    const [best] = [...offers].sort((a, b) => Number(a.type === 'bundle') - Number(b.type === 'bundle') || a.price - b.price);
    return { offer: best ?? null, price: best?.price ?? null, record, shopDate: today };
  }

  private async card(session: Session, item: CatalogItem): Promise<Reply> {
    const status = await this.status(item);
    const { offer, record: { stays }, shopDate } = status;
    const facts = itemFacts(status);
    const day = (value: number) => brDate(dateOf(value));
    const caption = say(session, 'item', {
      item: html(item.name), times: stays.length,
      details: [`📦 ${html(item.typeName)} · ${html(rarityName(item))}`, item.setName ? `🧩 Conjunto ${html(item.setName)}` : '',
        item.chapter ? `📅 Lançado no Capítulo ${item.chapter}${item.season ? `, Temporada ${html(item.season)}` : ''}` : ''].filter(Boolean).join('\n'),
      status: offer ? `✅ <b>Na loja agora</b> por <b>${priceLabel(offer.price)} V-Bucks</b>${offer.type === 'bundle' ? ` no pacote ${html(offer.name)}` : ''}${offer.outAt ? `\n⏰ Até ${momentLabel(offer.outAt)}` : ''}`
        : facts.daysAway === null ? '🚫 Nunca apareceu na loja, até onde eu sei.' : `💤 Fora da loja há <b>${daysLabel(facts.daysAway)}</b>`,
      history: stays.slice(-MAX_STAYS).reverse().map(([first, last]) => last >= dayOf(shopDate) ? `• ${day(first)} → hoje` : first === last ? `• ${day(first)}` : `• ${day(first)} → ${day(last)}`).join('\n'),
    });
    const keyboard = await this.cardKeyboard(session, item.id);
    return await this.images.renderPublishedTemplate(session, ITEM_TEMPLATE, 'item', itemPayload(item, status), { caption, keyboard }) ?? text(caption, keyboard);
  }

  private async cardKeyboard(session: Session, id: number): Promise<Keyboard> {
    const uid = owner(session);
    // Numa resposta pública os botões não contam o que a pessoa já marcou.
    const { hasIt, hasAlert } = isPrivateView(session) ? await lojafortniteCatalog.marks(session.userId, id) : { hasIt: false, hasAlert: false };
    return [
      [button(hasIt ? '✅ Eu tenho (desmarcar)' : '➕ Eu tenho', `lf_t_o_${id}_${hasIt ? 0 : 1}_${uid}`), button(hasAlert ? '🔕 Tirar aviso' : '🔔 Avisar quando voltar', `lf_t_a_${id}_${hasAlert ? 0 : 1}_${uid}`)],
      [button('📂 Seções da loja', `lf_sec_${uid}`), button('✖️ Fechar', `lf_x_${uid}`)],
    ];
  }

  private setMark(session: Session, kind: List, id: number, isOn: boolean): Promise<void> {
    return kind === 'a' ? lojafortniteCatalog.setAlert(session.userId, id, isOn) : lojafortniteCatalog.setOwned(session.userId, id, isOn);
  }

  private async toggle(session: Session, kind: List, id: number, isOn: boolean): Promise<Reply> {
    await this.setMark(session, kind, id, isOn);
    const message = kind === 'a' ? (isOn ? '🔔 Combinado! Aviso no privado quando voltar à loja.' : '🔕 Aviso retirado.') : isOn ? '✅ Marcada como sua.' : 'Desmarcada.';
    return answer(message, false, isPrivateView(session) ? { replyMarkup: markup(await this.cardKeyboard(session, id)) } : {});
  }

  // Minhas skins e avisos ---------------------------------------------------------------------------------------
  private async list(session: Session, kind: List, page: number): Promise<Reply> {
    const uid = owner(session);
    const command = kind === 'a' ? 'avisos' : 'tenho';
    const read = (offset: number) => lojafortniteCatalog[kind === 'a' ? 'alerts' : 'owned'](session.userId, ITEMS_PER_PAGE, offset);
    let { items, total } = await read(page * ITEMS_PER_PAGE);
    const pages = Math.max(1, Math.ceil(total / ITEMS_PER_PAGE));
    const current = Math.min(page, pages - 1);
    if (current !== page) ({ items, total } = await read(current * ITEMS_PER_PAGE));
    if (!total) return text(say(session, `${command}/none`), [[button('🖼️ Loja de hoje', `lf_p_0_${uid}`), button('✖️ Fechar', `lf_x_${uid}`)]]);
    const move = [...(current ? [button('⬅️ Anterior', `lf_l_${kind}_${current - 1}_${uid}`)] : []), ...(current < pages - 1 ? [button('Próxima ➡️', `lf_l_${kind}_${current + 1}_${uid}`)] : [])];
    return text(say(session, command, { total, page: current + 1, pages, items: items.map(itemLine).join('\n') }), [
      ...columns(items.map(({ id, name }) => button(`🗑️ ${name.slice(0, 24)}`, `lf_r_${kind}_${id}_${current}_${uid}`))), ...(move.length ? [move] : []), [button('✖️ Fechar', `lf_x_${uid}`)]]);
  }

  /** Um nome marca direto quando só há um item igual a ele; senão, a pessoa escolhe. Vários nomes, separados por vírgula, vão de uma vez. */
  private async mark(session: Session, kind: List): Promise<Reply> {
    const command = kind === 'a' ? 'avisos' : 'tenho';
    const names = session.argument.split(/[,;\n]/).map((name) => name.trim()).filter(Boolean);
    const exact = (name: string, items: CatalogItem[]) => {
      const same = items.filter((item) => plain(item.name) === plain(name));
      const outfits = same.filter(({ type }) => type === 'outfit');
      return items.length === 1 ? items[0] : same.length === 1 ? same[0] : outfits.length === 1 ? outfits[0] : null;
    };
    if (kind === 'o' && names.length > 1) {
      const [added, missing]: [string[], string[]] = [[], []];
      for (const name of names.slice(0, MAX_NAMES)) {
        const item = exact(name, (await lojafortniteCatalog.search(name)).items);
        if (item) await this.setMark(session, kind, item.id, true);
        (item ? added : missing).push(item?.name ?? name.slice(0, 40));
      }
      return text(say(session, 'tenho/many', { added: added.length ? html(added.join(', ')) : 'nenhuma', missing: missing.length ? `🔍 Não encontrei, ou há mais de uma com o nome: ${html(missing.join(', '))}` : '' }),
        [[button('✅ Minhas skins', `lf_l_o_0_${owner(session)}`), button('✖️ Fechar', `lf_x_${owner(session)}`)]]);
    }
    const { items } = await lojafortniteCatalog.search(session.argument);
    if (!items.length) return text(say(session, 'item/empty', { query: html(session.argument.slice(0, 60)) }));
    const found = exact(session.argument, items);
    if (found) return this.add(session, kind, found.id);
    const uid = owner(session);
    return text(say(session, `${command}/choose`, { items: items.map(itemLine).join('\n') }), [
      ...columns(items.map(({ id, name }) => button(name.slice(0, 28), `lf_c_${kind}_${id}_${uid}`))), [button('✖️ Fechar', `lf_x_${uid}`)]]);
  }

  private async add(session: Session, kind: List, id: number): Promise<Reply> {
    await this.setMark(session, kind, id, true);
    return withAnswer(await this.list(session, kind, 0), kind === 'a' ? '🔔 Aviso adicionado.' : '✅ Marcada como sua.');
  }

  private async remove(session: Session, kind: List, id: number, page: number): Promise<Reply> {
    await this.setMark(session, kind, id, false);
    return withAnswer(await this.list(session, kind, page), kind === 'a' ? '🔕 Aviso retirado.' : 'Desmarcada.');
  }

  // Previsão ----------------------------------------------------------------------------------------------------
  private async prediction(session: Session): Promise<Reply> {
    const uid = owner(session);
    const [[prediction], score, { settings }] = await Promise.all([predictionService.list(), predictionService.score(), botSettings(session.context.botId)]);
    if (!prediction) return text(say(session, 'previsao/empty', { hour: settings.predictionHour }));
    const isChecked = prediction.hitsNight !== null;
    const caption = isChecked ? say(session, 'previsao/checked', resultValues(prediction, score, settings.predictionHour)) : say(session, 'previsao', predictionValues(prediction, score));
    const keyboard: Keyboard = [[button('🎯 Placar', `lf_ps_${uid}`), button('✖️ Fechar', `lf_x_${uid}`)]];
    return await this.images.renderPublishedTemplate(session, PREDICTION_TEMPLATE, 'previsao', predictionPayload(prediction, isChecked ? 'O QUE EU ACERTEI' : undefined), { caption, keyboard, kind: 'mosaic' })
      ?? text(caption, keyboard);
  }

  private async score(session: Session): Promise<Reply> {
    const uid = owner(session);
    const score = await predictionService.score();
    return text(score ? say(session, 'placar', scoreValues(score)) : say(session, 'placar/empty'), [[button('🔮 Previsão', `lf_pr_${uid}`), button('✖️ Fechar', `lf_x_${uid}`)]]);
  }

  /** Desenhar e publicar passa do tempo que o gateway espera por um comando: segue em segundo plano e o resultado vai para o privado. */
  private async publish(session: Session): Promise<Reply> {
    // O comando já exige administrar o bot, mas isso vale por grupo, e a publicação vai para todos.
    if (!session.isAdmin) throw new Notice('🔒 Só quem administra o bot em todos os grupos pode publicar a loja.');
    const { botId, telegramUserId } = session.context;
    const targets = await lojafortnitePanel.targets(botId);
    if (!targets.length) throw new Notice('Nenhum destino configurado. Escolha o canal no painel ou ative o bot em um grupo.');
    void lojafortnitePanel.postNow(botId)
      .then(({ delivered, failed }) => `📢 Loja publicada em <b>${delivered}</b> destino(s).${failed ? ` Falhou em <b>${failed}</b>.` : ''}`,
        (error: Error) => `❌ A loja não foi publicada: ${html(error instanceof HttpError ? error.message : 'erro inesperado.')}`)
      .then((content) => callGateway(`/internal/bots/${encodeURIComponent(botId)}/message`, { userId: telegramUserId, text: content }))
      .catch((error: Error) => console.warn('[Loja Fortnite] Resultado da publicação não avisado:', error.message));
    return text(say(session, 'postarloja', { targets: targets.length }));
  }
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

export const lojafortniteBot = new LojafortniteBot();
