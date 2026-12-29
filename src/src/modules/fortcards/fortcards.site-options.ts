import { pool } from '../../infra/database/postgres.config';
import { Queryable } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { Card, findCards } from './fortcards.cards';
import { FORTCARDS_BOT } from './fortcards.config';

/** Ícones que o site sabe mostrar (`fortcards-site`, `layout/navigation.ts`). Um novo precisa existir lá, aqui, no contrato e no painel. */
const ICONS = ['home', 'cards', 'book', 'album', 'shop', 'trades', 'repeat', 'users', 'trophy', 'help', 'package', 'evolution', 'quests', 'bell', 'settings', 'heart', 'star', 'ticket', 'gem', 'gift', 'crown', 'info', 'send', 'link'];
export interface MenuItem { label: string; path: string; icon: string }
export interface SiteMenu { bottom: MenuItem[]; isDrawerEnabled: boolean; drawer: MenuItem[] }

const LINK = /^(\/(?!\/)[A-Za-z0-9/_-]*|https:\/\/\S+)$/;
const MAX_BOTTOM = 5;
const MAX_DRAWER = 20;
const MAX_HOME_CARDS = 3;

const DEFAULT_BOTTOM: MenuItem[] = [
  { label: 'Início', path: '/', icon: 'home' }, { label: 'Loja', path: '/loja', icon: 'shop' }, { label: 'Trocas', path: '/trocas', icon: 'trades' },
  { label: 'Como jogar', path: '/como-jogar', icon: 'help' }, { label: 'Álbum', path: '/conta/album', icon: 'album' }];
export const DEFAULT_MENU: SiteMenu = { bottom: DEFAULT_BOTTOM, isDrawerEnabled: false, drawer: [] };

function itemsOf(value: unknown, max: number): MenuItem[] {
  return (Array.isArray(value) ? value : []).filter((item): item is MenuItem => typeof item?.label === 'string' && item.label.trim() && typeof item.path === 'string' && LINK.test(item.path) && ICONS.includes(item.icon))
    .map(({ label, path, icon }) => ({ label: label.trim().slice(0, 24), path, icon })).slice(0, max);
}

/** Um menu salvo que não sirva volta ao padrão: o celular nunca fica sem navegação. */
export function normalizeMenu(value: unknown): SiteMenu {
  const input = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  const drawer = itemsOf(input.drawer, MAX_DRAWER);
  const isDrawerEnabled = input.isDrawerEnabled === true && drawer.length > 0;
  const bottom = itemsOf(input.bottom, isDrawerEnabled ? MAX_BOTTOM - 1 : MAX_BOTTOM);
  return { bottom: bottom.length >= 2 ? bottom : DEFAULT_BOTTOM.slice(0, isDrawerEnabled ? MAX_BOTTOM - 1 : MAX_BOTTOM), isDrawerEnabled, drawer };
}

const ORDERS = ['position', 'created'] as const;
export interface QuestOrder { by: (typeof ORDERS)[number]; direction: 'asc' | 'desc' }
export function normalizeQuestOrder(value: unknown): QuestOrder {
  const input = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  return { by: ORDERS.find((by) => by === input.by) ?? 'position', direction: input.direction === 'desc' ? 'desc' : 'asc' };
}
/** O `ORDER BY` das missões. `alias` é o da tabela, com o ponto. Os valores só escolhem entre textos fixos. */
export function questOrderSql({ by, direction }: QuestOrder, alias = ''): string {
  const way = direction === 'desc' ? 'DESC' : 'ASC';
  return by === 'created' ? `${alias}id_quest ${way}` : `${alias}display_order ${way}, ${alias}id_quest ${way}`;
}

const read = async (key: 'siteMenu' | 'homeCards' | 'questOrder', db: Queryable = pool): Promise<unknown> =>
  (await db.query('SELECT config_data->$2 AS value FROM bot_engine.tb_bot WHERE id_bot = $1', [FORTCARDS_BOT, key])).rows[0]?.value;
async function write(changes: object): Promise<void> {
  const saved = await pool.query('UPDATE bot_engine.tb_bot SET config_data = config_data || $2::jsonb, updated_at = NOW() WHERE id_bot = $1', [FORTCARDS_BOT, JSON.stringify(changes)]);
  if (!saved.rowCount) throw new HttpError(404, 'O FortCards não está cadastrado.');
}

export const readQuestOrder = async (db: Queryable = pool): Promise<QuestOrder> => normalizeQuestOrder(await read('questOrder', db));

/** O que o painel decide sobre o site: os cards da página inicial, os menus do celular e a ordem das missões. */
class FortcardsSiteOptions {
  readonly menu = async (): Promise<SiteMenu> => normalizeMenu(await read('siteMenu'));

  /** Na ordem escolhida. Um card apagado some da lista. */
  private async chosen(): Promise<Card[]> {
    const saved = await read('homeCards');
    const ids = (Array.isArray(saved) ? saved : []).filter((id): id is number => Number.isInteger(id)).slice(0, MAX_HOME_CARDS);
    const cards = await findCards(ids);
    return ids.flatMap((id) => cards.get(id) ?? []);
  }

  /** Um card que saiu dos pacotinhos depois de escolhido não aparece na página inicial. */
  async homeCards(): Promise<Card[]> { return (await this.chosen()).filter((card) => card.status === 'available'); }

  async get() {
    const [cards, menu] = await Promise.all([this.chosen(), this.menu()]);
    return { homeCards: cards.map(({ id, name, imageUrl, status }) => ({ id, name, imageUrl, isAvailable: status === 'available' })), menu };
  }

  async save({ homeCards, menu }: { homeCards: number[]; menu: SiteMenu }) {
    if ((await findCards(homeCards)).size !== homeCards.length) throw new HttpError(400, 'Um dos cards não existe mais. Atualize a página.');
    if ([...menu.bottom, ...menu.drawer].some(({ label, path }) => !label.trim() || !LINK.test(path))) throw new HttpError(400, 'Cada link precisa de um nome e de um endereço: /pagina ou https://...');
    if (menu.isDrawerEnabled && !menu.drawer.length) throw new HttpError(400, 'Escolha pelo menos um link para o menu lateral, ou desligue-o.');
    if (menu.isDrawerEnabled && menu.bottom.length === MAX_BOTTOM) throw new HttpError(400, `Com o menu lateral ligado, a barra de baixo tem lugar para ${MAX_BOTTOM - 1} links: o último é o botão dele.`);
    // Desligado, os links do menu lateral continuam guardados para quando ele voltar.
    await write({ homeCards, siteMenu: menu });
    return { ...await this.get(), menu: { ...normalizeMenu(menu), isDrawerEnabled: menu.isDrawerEnabled } };
  }

  readonly questOrder = () => readQuestOrder();
  async saveQuestOrder(order: QuestOrder): Promise<QuestOrder> {
    await write({ questOrder: normalizeQuestOrder(order) });
    return this.questOrder();
  }
}

export const fortcardsSiteOptions = new FortcardsSiteOptions();
