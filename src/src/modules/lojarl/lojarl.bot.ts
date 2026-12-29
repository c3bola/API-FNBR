import { FortmeApiResponse, FortmeButton, FortmeTelegramContext } from '../../generated/fortme/models';
import { callGateway } from '../../shared/gateway-client';
import { HttpError } from '../../shared/http';
import { callbackRoute, CommandDispatcher, ID, OWNER } from '../fortme/command-dispatcher';
import { commandList } from '../fortme/command-list';
import { ElementalImages } from '../fortme/elementals/elemental.images';
import { FortmeError } from '../fortme/fortme.errors';
import { FortmeJobs } from '../fortme/fortme.jobs';
import { button, close, columns, html, Keyboard, Notice, Reply, Session, text, withAnswer } from '../fortme/fortme.session';
import { addUserAlert, listUserAlerts, removeUserAlert, removeUserAlertByTerm } from './lojarl.alerts';
import {
  attributionUrlOf, formatBrasiliaDate, formatItemPrice, formatShopDateLabel, itemShopClient, ItemShopData, ItemShopItem, ItemShopMeta, normalizeSearchTerm, resetTimeInBrasilia,
} from './itemshop.client';
import { paintLabel, rarityLabel, searchText, sectionLabel, typeLabel } from './lojarl.texts';
import { lojarlPanel } from './lojarl.panel';
import { buildItemCardPayload, buildShopMosaicPayload, LOJARL_ITEM_TEMPLATE, LOJARL_SHOP_TEMPLATE } from './lojarl.render';
import { LOJARL_RESPONSES, say } from './lojarl.responses';

const ITEMS_PER_PAGE = 8;
const DAYS_PER_PAGE = 10;
const MAX_LINES = 15;
const ITEM_KEY = '([\\w:.-]{1,40})';

const owner = (session: Session) => session.context.telegramUserId;
/** Exigido pelos termos da itemshop.gg onde os dados aparecem. Fica fora do texto do painel, para não sumir numa edição. */
const withSource = (content: string, meta?: ItemShopMeta | null) => `${content}\n\n📊 <a href="${html(attributionUrlOf(meta))}">Data from itemshop.gg</a>`;
const count = (amount: number) => `${amount} ${amount === 1 ? 'item' : 'itens'}`;
const label = (item: ItemShopItem) => item.paint ? `${item.name} (${paintLabel(item.paint.name)})` : item.name;
const line = (item: ItemShopItem) => `• <b>${html(item.name)}</b>${item.paint ? ` (${html(paintLabel(item.paint.name))})` : ''} — <code>${html(item.soldOut ? 'ESGOTADO' : formatItemPrice(item.price))}</code>`;

function parseDate(raw: string): string | null {
  const br = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(raw);
  const date = br ? `${br[3]}-${br[2]}-${br[1]}` : raw;
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null;
}

function until(iso: string | null | undefined): string {
  const left = iso ? Date.parse(iso) - Date.now() : NaN;
  if (Number.isNaN(left)) return '';
  const hours = Math.floor(left / 3_600_000);
  const minutes = Math.floor((left % 3_600_000) / 60_000);
  return `⏰ Até ${formatBrasiliaDate(iso)} (${left <= 0 ? 'atualizando' : hours ? `${hours}h ${minutes}min` : `${minutes}min`})`;
}

interface Entry { item: ItemShopItem; section: string }
const entriesOf = (shop: ItemShopData): Entry[] => shop.sections.flatMap((section) => section.items.map((item) => ({ item, section: section.title })));

/** O botão guarda a chave do item, e não a posição: depois de uma troca da loja a posição seria de outro item. */
function itemButton(item: ItemShopItem, uid: number): FortmeButton[] {
  const data = `rl_i_${item.itemKey}_${uid}`;
  return new RegExp(`^${ITEM_KEY}$`).test(item.itemKey) && Buffer.byteLength(data) <= 64 ? [button(label(item).slice(0, 28), data)] : [];
}

class LojarlBot {
  private readonly images = new ElementalImages(new FortmeJobs());
  private readonly dispatcher = new CommandDispatcher({
    commands: {
      help: (session) => this.help(session),
      loja: (session) => this.shop(session, 0),
      secoes: (session) => this.sections(session),
      buscar: (session) => this.search(session),
      reset: (session) => this.reset(session),
      historico: (session) => this.history(session),
      aparicoes: (session) => this.appearances(session),
      alertas: (session) => this.alerts(session),
      postarloja: (session) => this.publish(session),
    },
    callbacks: [
      callbackRoute(`rl_x${OWNER}`, () => close(), 'owner'),
      callbackRoute(`rl_p_${ID}${OWNER}`, (session, [page]) => this.shop(session, Number(page)), 'owner'),
      callbackRoute(`rl_sec${OWNER}`, (session) => this.sections(session), 'owner'),
      callbackRoute(`rl_s_${ID}_${ID}${OWNER}`, (session, [section, page]) => this.sectionItems(session, Number(section), Number(page)), 'owner'),
      callbackRoute(`rl_i_${ITEM_KEY}${OWNER}`, (session, [key]) => this.item(session, key), 'owner'),
      callbackRoute(`rl_ih_${ITEM_KEY}${OWNER}`, (session, [key]) => this.stays(session, key), 'owner'),
      callbackRoute(`rl_h_${ID}${OWNER}`, (session, [page]) => this.days(session, Number(page)), 'owner'),
      callbackRoute(`rl_hd_(\\d{4}-\\d{2}-\\d{2})_${ID}${OWNER}`, (session, [date, section]) => this.day(session, date, Number(section)), 'owner'),
      callbackRoute(`rl_al${OWNER}`, (session) => this.alertList(session), 'owner'),
      callbackRoute(`rl_ad_${ID}${OWNER}`, (session, [id]) => this.removeAlert(session, Number(id)), 'owner'),
      callbackRoute(`rl_rst${OWNER}`, (session) => this.reset(session), 'owner'),
    ],
    commandsOf: (data) => {
      const [, screen] = data.split('_');
      const commands: Record<string, string[]> = {
        p: ['loja'], sec: ['secoes'], s: ['secoes'], i: ['buscar', 'secoes'], ih: ['aparicoes'], h: ['historico'], hd: ['historico'], al: ['alertas'], ad: ['alertas'], rst: ['reset'],
      };
      return commands[screen] ?? [];
    },
    responses: LOJARL_RESPONSES,
  });

  command(command: string, context: FortmeTelegramContext): Promise<FortmeApiResponse> {
    return translated(() => this.dispatcher.command(command, context));
  }

  callback(context: FortmeTelegramContext): Promise<FortmeApiResponse> {
    return translated(() => this.dispatcher.callback(context));
  }

  private async help(session: Session): Promise<Reply> {
    const uid = owner(session);
    return text(withSource(say(session, 'help', { commands: await commandList(session) })), [
      [button('🛒 Loja de hoje', `rl_p_0_${uid}`), button('📂 Seções', `rl_sec_${uid}`)],
      [button('📜 Histórico', `rl_h_0_${uid}`), button('⏰ Próxima troca', `rl_rst_${uid}`)],
      [button('🔔 Meus alertas', `rl_al_${uid}`), button('✖️ Fechar', `rl_x_${uid}`)],
    ]);
  }

  // Loja atual --------------------------------------------------------------------------------------------------
  private async shop(session: Session, pageIndex: number): Promise<Reply> {
    const uid = owner(session);
    const { data: shop, meta } = await itemShopClient.shop();
    const { page, pages, payload } = buildShopMosaicPayload(shop, meta, pageIndex);
    if (!payload.shopSections.length) return text(withSource(say(session, 'loja/empty'), meta), [[button('🔄 Atualizar', `rl_p_0_${uid}`)]]);

    const caption = withSource(say(session, 'loja', {
      date: formatShopDateLabel(shop.shopDate), items: shop.itemCount, page, pages, until: until(shop.expiresAt),
      sections: payload.shopSections.map((section) => `• <b>${html(section.title)}</b> (${section.items.length})`).join('\n'),
    }), meta);
    const move = [
      ...(page > 1 ? [button('⬅️ Anterior', `rl_p_${page - 2}_${uid}`)] : []),
      ...(page < pages ? [button('Próxima ➡️', `rl_p_${page}_${uid}`)] : []),
    ];
    const keyboard: Keyboard = [
      ...(move.length ? [move] : []),
      [button('📂 Ver por seções', `rl_sec_${uid}`), button('📜 Histórico', `rl_h_0_${uid}`)],
      [button('✖️ Fechar', `rl_x_${uid}`)],
    ];
    return await this.images.renderPublishedTemplate(session, LOJARL_SHOP_TEMPLATE, 'loja', payload, { caption, keyboard, kind: 'mosaic' }) ?? text(caption, keyboard);
  }

  private async sections(session: Session): Promise<Reply> {
    const uid = owner(session);
    const { data: shop, meta } = await itemShopClient.shop();
    if (!shop.sections.length) return text(withSource(say(session, 'loja/empty'), meta));
    const content = say(session, 'secoes', {
      date: formatShopDateLabel(shop.shopDate),
      sections: shop.sections.map((section, index) => `${index + 1}. <b>${html(sectionLabel(section.title))}</b> — ${count(section.items.length)}${section.upcoming ? ' ⏳ <i>(em breve)</i>' : ''}`).join('\n'),
    });
    return text(withSource(content, meta), [
      ...columns(shop.sections.map((section, index) => button(`${section.upcoming ? '⏳ ' : ''}${sectionLabel(section.title).slice(0, 22)} (${section.items.length})`, `rl_s_${index}_0_${uid}`))),
      [button('🖼️ Loja em imagem', `rl_p_0_${uid}`), button('✖️ Fechar', `rl_x_${uid}`)],
    ]);
  }

  private async sectionItems(session: Session, index: number, page: number): Promise<Reply> {
    const uid = owner(session);
    const { data: shop, meta } = await itemShopClient.shop();
    const section = shop.sections[index];
    if (!section) throw new Notice('Esta seção não está mais na loja.');
    const pages = Math.max(1, Math.ceil(section.items.length / ITEMS_PER_PAGE));
    const current = Math.min(page, pages - 1);
    const items = section.items.slice(current * ITEMS_PER_PAGE, (current + 1) * ITEMS_PER_PAGE);
    const content = say(session, 'secoes/items', {
      section: `${html(sectionLabel(section.title))}${section.upcoming ? ' · em breve' : ''}`, until: until(section.endsAt), page: current + 1, pages, items: items.map(line).join('\n'),
    });
    const move = [
      ...(current ? [button('⬅️ Anterior', `rl_s_${index}_${current - 1}_${uid}`)] : []),
      ...(current < pages - 1 ? [button('Próxima ➡️', `rl_s_${index}_${current + 1}_${uid}`)] : []),
    ];
    return text(withSource(content, meta), [
      ...columns(items.flatMap((item) => itemButton(item, uid))),
      ...(move.length ? [move] : []),
      [button('⬅️ Todas as seções', `rl_sec_${uid}`), button('✖️ Fechar', `rl_x_${uid}`)],
    ]);
  }

  private async search(session: Session): Promise<Reply> {
    const query = normalizeSearchTerm(session.argument);
    if (!query) return text(say(session, 'buscar/usage'));
    const uid = owner(session);
    const { data: shop, meta } = await itemShopClient.shop();
    const found = entriesOf(shop).filter(({ item, section }) => normalizeSearchTerm(
      searchText(item, section)).includes(query));
    const asked = html(session.argument.slice(0, 60));
    if (!found.length) {
      return text(withSource(say(session, 'buscar/empty', { query: asked }), meta), [[button('📂 Ver seções', `rl_sec_${uid}`), button('🔔 Meus alertas', `rl_al_${uid}`)]]);
    }
    if (found.length === 1) return this.card(session, found[0], meta);
    const shown = found.slice(0, 12);
    return text(withSource(say(session, 'buscar/results', { query: asked, total: found.length, items: shown.map(({ item }) => line(item)).join('\n') }), meta), [
      ...columns(shown.flatMap(({ item }) => itemButton(item, uid))), [button('✖️ Fechar', `rl_x_${uid}`)]]);
  }

  private async item(session: Session, key: string): Promise<Reply> {
    const { data: shop, meta } = await itemShopClient.shop();
    const entry = entriesOf(shop).find(({ item }) => item.itemKey === key);
    if (!entry) throw new Notice('Este item não está mais na loja.');
    return this.card(session, entry, meta);
  }

  private async card(session: Session, { item, section }: Entry, meta: ItemShopMeta): Promise<Reply> {
    const uid = owner(session);
    const contents = item.contents ?? [];
    const caption = withSource(say(session, 'buscar', {
      item: html(item.name), price: html(item.soldOut ? 'ESGOTADO' : formatItemPrice(item.price)),
      details: [
        typeLabel(item) ? `📦 ${html(typeLabel(item) ?? '')}` : '', `📂 Seção: <b>${html(sectionLabel(section))}</b>`,
        item.rarity ? `✨ Raridade: <b>${html(rarityLabel(item.rarity.name))}</b>` : '', item.paint ? `🎨 Pintura: <b>${html(paintLabel(item.paint.name))}</b>` : '',
      ].filter(Boolean).join('\n'),
      until: until(item.availability?.until) || (item.availability?.untilLabel ? `⏰ ${html(item.availability.untilLabel)}` : ''),
      contents: contents.length ? `🎁 <b>No pacote (${contents.length}):</b>\n${contents.slice(0, 6).map((part) => `• ${html(part.name ?? 'Item')}${part.paint?.name ? ` (${html(paintLabel(part.paint.name))})` : ''}`).join('\n')}${
        contents.length > 6 ? `\n<i>+${contents.length - 6}</i>` : ''}` : '',
    }), meta);
    const [open] = itemButton(item, uid);
    const keyboard: Keyboard = [
      ...(open ? [[button('📊 Aparições na loja', `rl_ih_${item.itemKey}_${uid}`.slice(0, 64))]] : []),
      [button('📂 Seções', `rl_sec_${uid}`), button('✖️ Fechar', `rl_x_${uid}`)],
    ];
    return await this.images.renderPublishedTemplate(session, LOJARL_ITEM_TEMPLATE, 'buscar', buildItemCardPayload(item, section, meta), { caption, keyboard }) ?? text(caption, keyboard);
  }

  private async reset(session: Session): Promise<Reply> {
    const uid = owner(session);
    const [{ data: shop, meta }, { game }] = await Promise.all([itemShopClient.shop(), itemShopClient.rocketLeagueGame()]);
    const upcoming = shop.sections.filter((section) => section.upcoming);
    const content = say(session, 'reset', {
      date: formatShopDateLabel(shop.shopDate), until: until(shop.expiresAt), time: resetTimeInBrasilia(game?.reset ?? null) ?? 'horário não informado',
      upcoming: upcoming.length ? `🚀 <b>Em breve:</b>\n${upcoming.map((section) => `• ${html(sectionLabel(section.title))} (${section.items.length})`).join('\n')}` : '',
    });
    return text(withSource(content, meta), [[button('🖼️ Ver a loja', `rl_p_0_${uid}`), button('✖️ Fechar', `rl_x_${uid}`)]]);
  }

  // Histórico ---------------------------------------------------------------------------------------------------
  private history(session: Session): Promise<Reply> {
    if (!session.argument) return this.days(session, 0);
    const date = parseDate(session.argument);
    if (!date) throw new Notice('📅 Escreva a data assim: /historico 25/12/2026');
    return this.day(session, date, 0);
  }

  private async days(session: Session, page: number): Promise<Reply> {
    const uid = owner(session);
    const { data: days, meta } = await itemShopClient.historyDays();
    if (!days.length) return text(withSource(say(session, 'historico/empty'), meta));
    const pages = Math.ceil(days.length / DAYS_PER_PAGE);
    const current = Math.min(page, pages - 1);
    const move = [
      ...(current ? [button('⬅️ Mais recentes', `rl_h_${current - 1}_${uid}`)] : []),
      ...(current < pages - 1 ? [button('Mais antigos ➡️', `rl_h_${current + 1}_${uid}`)] : []),
    ];
    return text(withSource(say(session, 'historico', { total: days.length, page: current + 1, pages }), meta), [
      ...columns(days.slice(current * DAYS_PER_PAGE, (current + 1) * DAYS_PER_PAGE).map((day) => button(`📅 ${formatShopDateLabel(day)}`, `rl_hd_${day}_0_${uid}`))),
      ...(move.length ? [move] : []),
      [button('🖼️ Loja atual', `rl_p_0_${uid}`), button('✖️ Fechar', `rl_x_${uid}`)],
    ]);
  }

  private async day(session: Session, date: string, index: number): Promise<Reply> {
    const uid = owner(session);
    const { data: shop, meta } = await itemShopClient.historyDay(date);
    const back = [button('📅 Outros dias', `rl_h_0_${uid}`), button('✖️ Fechar', `rl_x_${uid}`)];
    const { sections } = shop;
    if (!sections.length) return text(withSource(say(session, 'historico/empty'), meta), [back]);
    const current = Math.min(index, sections.length - 1);
    const section = sections[current];
    const rest = section.items.length - MAX_LINES;
    const content = say(session, 'historico/day', {
      date: formatShopDateLabel(shop.shopDate), total: shop.itemCount, page: current + 1, pages: sections.length, section: html(sectionLabel(section.title)),
      note: shop.exact === false ? `<i>A loja não mudou em ${formatShopDateLabel(date)}: esta é a que estava no ar.</i>` : '',
      items: `${section.items.slice(0, MAX_LINES).map(line).join('\n')}${rest > 0 ? `\n<i>+${rest}</i>` : ''}`,
    });
    const move = [
      ...(current ? [button('⬅️ Seção anterior', `rl_hd_${date}_${current - 1}_${uid}`)] : []),
      ...(current < sections.length - 1 ? [button('Próxima seção ➡️', `rl_hd_${date}_${current + 1}_${uid}`)] : []),
    ];
    return text(withSource(content, meta), [...(move.length ? [move] : []), back]);
  }

  private async appearances(session: Session): Promise<Reply> {
    if (!session.argument) return text(say(session, 'aparicoes/usage'));
    if (/^rl:[\w:.-]+$/i.test(session.argument)) return this.stays(session, session.argument);
    const { data: shop } = await itemShopClient.shop();
    const query = normalizeSearchTerm(session.argument);
    const entry = entriesOf(shop).find(({ item }) => normalizeSearchTerm(label(item)).includes(query));
    if (!entry) throw new Notice(`🔎 Não encontrei "${session.argument.slice(0, 60)}" na loja atual. Só dá para consultar itens que estão nela.`);
    return this.stays(session, entry.item.itemKey);
  }

  private async stays(session: Session, key: string): Promise<Reply> {
    const uid = owner(session);
    const { data: { item, stays }, meta } = await itemShopClient.itemHistory(key);
    const day = (iso: string) => formatBrasiliaDate(iso, false);
    const lines = stays.slice(0, 12).map((stay) => `• ${day(stay.start)} → ${stay.end ? day(stay.end) : stay.state === 'now' ? 'na loja agora' : '—'}${
      stay.price === null ? '' : ` · ${html(formatItemPrice({ amount: stay.price, label: null, currency: stay.currency ?? 'Credits' }))}`}`);
    const rest = stays.length - lines.length;
    return text(withSource(say(session, 'aparicoes', { item: html(item.name), total: stays.length, stays: `${lines.join('\n')}${rest > 0 ? `\n<i>+${rest}</i>` : ''}` }), meta),
      [[button('📂 Seções', `rl_sec_${uid}`), button('✖️ Fechar', `rl_x_${uid}`)]]);
  }

  // Alertas -----------------------------------------------------------------------------------------------------
  private async alerts(session: Session): Promise<Reply> {
    const { context: { botId }, userId, communityId, argument } = session;
    const [, action = '', rest = ''] = /^(\S+)\s*([\s\S]*)$/.exec(argument) ?? [];
    if (/^(del|remover|-)$/i.test(action)) {
      if (!await removeUserAlertByTerm(botId, userId, rest)) throw new Notice('Não encontrei esse alerta na sua lista.');
    } else if (argument && !/^(list|listar)$/i.test(argument)) {
      // `/alertas fennec` também adiciona.
      await addUserAlert(botId, userId, communityId, /^(add|adicionar|\+)$/i.test(action) ? rest : argument);
    }
    return this.alertList(session);
  }

  private async alertList(session: Session): Promise<Reply> {
    const uid = owner(session);
    const alerts = await listUserAlerts(session.context.botId, session.userId);
    const content = alerts.length ? say(session, 'alertas', { alerts: alerts.map(({ term }, index) => `${index + 1}. <b>${html(term)}</b>`).join('\n') }) : say(session, 'alertas/none');
    return text(content, [
      ...columns(alerts.map(({ id, term }) => button(`🗑️ ${term.slice(0, 22)}`, `rl_ad_${id}_${uid}`))),
      [button('🖼️ Loja atual', `rl_p_0_${uid}`), button('✖️ Fechar', `rl_x_${uid}`)],
    ]);
  }

  private async removeAlert(session: Session, id: number): Promise<Reply> {
    await removeUserAlert(session.context.botId, session.userId, id);
    return withAnswer(await this.alertList(session), 'Alerta removido.');
  }

  /** Desenhar e publicar passa do tempo que o gateway espera por um comando: segue em segundo plano e o resultado vai para o privado. */
  private async publish(session: Session): Promise<Reply> {
    // O comando já exige administrar o bot, mas isso vale por grupo, e a publicação vai para todos.
    if (!session.isAdmin) throw new Notice('🔒 Só quem administra o bot em todos os grupos pode publicar a loja.');
    const { botId, telegramUserId } = session.context;
    const targets = await lojarlPanel.targets(botId);
    if (!targets.length) throw new Notice('Nenhum destino configurado. Escolha o canal no painel ou ative o bot em um grupo.');
    void lojarlPanel.postNow(botId)
      .then(({ delivered, failed }) => `📢 Loja publicada em <b>${delivered}</b> destino(s).${failed ? ` Falhou em <b>${failed}</b>.` : ''}`,
        (error: Error) => `❌ A loja não foi publicada: ${html(error instanceof HttpError ? error.message : 'erro inesperado.')}`)
      .then((content) => callGateway(`/internal/bots/${encodeURIComponent(botId)}/message`, { userId: telegramUserId, text: content }))
      .catch((error: Error) => console.warn('[LojaRL] Resultado da publicação não avisado:', error.message));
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

export const lojarlBot = new LojarlBot();
