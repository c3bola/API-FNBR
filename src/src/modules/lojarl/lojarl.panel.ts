import { pool } from '../../infra/database/postgres.config';
import { callGateway } from '../../shared/gateway-client';
import { HttpError } from '../../shared/http';
import { supportersService } from '../supporters/supporters.service';
import { PostTarget, shopTargets } from '../bots/shop-targets';
import { AlertMatch, AlertNotification, markAlerts, newAlerts } from './lojarl.alerts';
import {
  attributionUrlOf,
  formatBrasiliaDate,
  formatItemPrice,
  itemArtUrl,
  itemShopClient,
  ItemShopData,
  ItemShopMeta,
} from './itemshop.client';
import { buildCaption, captionIssues, captionVariables, DEFAULT_CAPTION } from './lojarl.caption';
import { paintLabel, rarityLabel, sectionLabel, typeLabel } from './lojarl.texts';
import { paginateShopSections, renderShopPageImage } from './lojarl.render';

export const LOJARL_BOT_ID = 'lojarl';
const CATEGORY = 'Loja Rocket League';
/** Vários grupos, com a espera que o Telegram pedir. */
const POST_TIMEOUT_MS = 120_000;

export interface LojarlSettings {
  autoPostChannel: boolean;
  autoPostGroups: boolean;
  postAllPages: boolean;
  /** Destinos ligados ou desligados um a um. Os que não estão aqui seguem `autoPostChannel` ou `autoPostGroups`. */
  targets: Record<string, boolean>;
  /** Legenda da postagem; nula usa a padrão. */
  caption: string | null;
}

/** O que muda só em uma publicação feita pelo painel. */
export interface PostOptions { targets?: string[]; caption?: string | null; postAllPages?: boolean }

const DEFAULT_SETTINGS: LojarlSettings = {
  autoPostChannel: true,
  autoPostGroups: true,
  postAllPages: false,
  targets: {},
  caption: null,
};

function readSettingsFromConfig(raw: Record<string, unknown> | null | undefined): LojarlSettings {
  return {
    autoPostChannel: raw?.autoPostChannel !== false,
    autoPostGroups: raw?.autoPostGroups !== false,
    postAllPages: raw?.postAllPages === true,
    targets: (raw?.postTargets as Record<string, boolean> | undefined) ?? {},
    caption: typeof raw?.postCaption === 'string' && raw.postCaption.trim() ? raw.postCaption : null,
  };
}

/** Só o texto que difere do padrão é guardado: assim uma melhoria do padrão chega a quem não o mudou. */
function cleanCaption(caption: string | null | undefined): string | null {
  const text = caption?.trim();
  if (!text || text === DEFAULT_CAPTION) return null;
  const issues = captionIssues(text);
  if (issues.length) throw new HttpError(400, issues.join(' '));
  return text;
}

async function resolveBotRecord(botId: string) {
  const { rows } = await pool.query<{ id_bot: string; status: string; config_data: Record<string, unknown> }>(
    `SELECT id_bot, status, config_data FROM bot_engine.tb_bot WHERE id_bot = $1 AND category = $2`,
    [botId, CATEGORY],
  );
  if (!rows[0]) throw new HttpError(404, 'Bot Rocket League não encontrado.');
  return rows[0];
}

/** A mesma legenda vai para todos os destinos: só entram os códigos liberados para todos os grupos. */
const supportOf = async (botId: string) => (await supportersService.botSupport(botId, null))?.text ?? '';

const itemKeysOf = (shop: ItemShopData): string[] => [...new Set(shop.sections.flatMap(({ items }) => items.map(({ itemKey }) => itemKey)))];

class LojarlPanelService {
  /** Itens da última loja oferecida ao gateway, para gravar com a entrega exatamente o que foi publicado. */
  private offered: { fingerprint: string; itemKeys: string[] } | null = null;

  async summary(botId = LOJARL_BOT_ID) {
    const bot = await resolveBotRecord(botId);
    const settings = readSettingsFromConfig(bot.config_data);
    const targets = await shopTargets(botId, settings);

    const [{ rows: [alertStats] }, { rows: [lastPost] }, shopResult, rotationResult, support] = await Promise.all([
      pool.query<{ total: number; users: number }>(
        `SELECT COUNT(*)::int AS total, COUNT(DISTINCT fk_id_user)::int AS users
           FROM bot_engine.tb_lojarl_alert WHERE fk_id_bot = $1`,
        [botId],
      ),
      pool.query<{ fingerprint: string; shop_date: string | null; posted_at: Date }>(
        `SELECT fingerprint, shop_date, posted_at
           FROM bot_engine.tb_lojarl_post_log
          WHERE fk_id_bot = $1
          ORDER BY posted_at DESC LIMIT 1`,
        [botId],
      ),
      itemShopClient.shop().catch(() => null),
      itemShopClient.rotation().catch(() => null),
      supportOf(botId),
    ]);

    const shop = shopResult?.data ?? null;
    const pages = shop ? paginateShopSections(shop.sections) : [];

    return {
      botId: bot.id_bot,
      botStatus: bot.status,
      settings,
      apiStatus: {
        ...itemShopClient.cacheStats(),
        rotationFingerprint: rotationResult?.entry?.fingerprint ?? null,
        rotationChangedAt: rotationResult?.entry?.changedAt ?? null,
        attributionUrl: attributionUrlOf(shopResult?.meta),
      },
      alertsCount: alertStats?.total ?? 0,
      alertUsersCount: alertStats?.users ?? 0,
      targetsCount: targets.filter(({ enabled }) => enabled).length,
      targets: targets.map((t) => ({ key: t.key, label: t.label, chatId: t.chatId, threadId: t.threadId ?? null, enabled: t.enabled })),
      defaultCaption: DEFAULT_CAPTION,
      captionVariables: captionVariables(shop && { shop, meta: shopResult?.meta, pages: Math.max(1, pages.length), support }),
      lastPost: lastPost ? {
        fingerprint: lastPost.fingerprint,
        shopDate: lastPost.shop_date,
        postedAt: lastPost.posted_at.toISOString(),
      } : null,
      shop: shop ? {
        shopDate: shop.shopDate,
        updatedAt: shop.updatedAt,
        expiresAt: shop.expiresAt,
        stale: shop.stale,
        itemCount: shop.itemCount,
        totalPages: Math.max(1, pages.length),
        sections: shop.sections.map((section) => ({
          title: sectionLabel(section.title),
          upcoming: section.upcoming,
          endsAt: section.endsAt,
          items: section.items.map((item) => ({
            itemKey: item.itemKey,
            name: item.name,
            type: typeLabel(item),
            rarityName: item.rarity ? rarityLabel(item.rarity.name) : null,
            rarityColor: item.rarity?.color ?? null,
            paintName: item.paint ? paintLabel(item.paint.name) : null,
            paintColor: item.paint?.color ?? null,
            priceLabel: item.soldOut ? 'ESGOTADO' : formatItemPrice(item.price),
            imageUrl: itemArtUrl(item),
          })),
        })),
      } : null,
    };
  }

  async updateSettings(botId: string, patch: Partial<LojarlSettings>): Promise<LojarlSettings> {
    const bot = await resolveBotRecord(botId);
    const current = readSettingsFromConfig(bot.config_data);
    const next: LojarlSettings = {
      autoPostChannel: patch.autoPostChannel ?? current.autoPostChannel,
      autoPostGroups: patch.autoPostGroups ?? current.autoPostGroups,
      postAllPages: patch.postAllPages ?? current.postAllPages,
      targets: { ...current.targets, ...patch.targets },
      caption: patch.caption === undefined ? current.caption : cleanCaption(patch.caption),
    };
    const { targets: postTargets, caption: postCaption, ...flags } = next;
    await pool.query(
      `UPDATE bot_engine.tb_bot
          SET config_data = config_data || $2::jsonb, updated_at = CURRENT_TIMESTAMP
        WHERE id_bot = $1`,
      [botId, JSON.stringify({ ...flags, postTargets, postCaption })],
    );
    return next;
  }

  async preview(botId = LOJARL_BOT_ID, page = 1) {
    await resolveBotRecord(botId);
    const { data: shop, meta } = await itemShopClient.shop();
    const rendered = await renderShopPageImage(botId, shop, meta, Math.max(0, page - 1));
    return {
      image: `data:image/${rendered.image[0] === 0x89 ? 'png' : 'jpeg'};base64,${rendered.image.toString('base64')}`,
      page: rendered.page,
      totalPages: rendered.totalPages,
      width: rendered.width,
      height: rendered.height,
      shopDate: shop.shopDate,
      attributionUrl: attributionUrlOf(meta),
    };
  }

  private async allTargets(botId: string): Promise<PostTarget[]> {
    const bot = await resolveBotRecord(botId);
    return shopTargets(botId, readSettingsFromConfig(bot.config_data));
  }

  /** Os que recebem a postagem automática e a do comando. */
  async targets(botId: string): Promise<PostTarget[]> {
    return (await this.allTargets(botId)).filter(({ enabled }) => enabled);
  }

  /**
   * Publica nos destinos pedidos, ou em todos os ligados, mesmo nos que já receberam esta loja. A rotina não repete o que saiu por aqui.
   * As escolhas valem só para esta publicação.
   */
  async postNow(botId: string, options: PostOptions = {}) {
    const all = await this.allTargets(botId);
    const targets = all.filter(({ key, enabled }) => options.targets ? options.targets.includes(key) : enabled);
    if (!targets.length) throw new HttpError(409, 'Nenhum destino escolhido. Marque pelo menos um canal ou grupo.');
    if (options.targets?.some((key) => !all.some((target) => target.key === key))) throw new HttpError(409, 'Um dos destinos não está mais disponível. Atualize a página e escolha de novo.');
    const caption = options.caption === undefined ? undefined : cleanCaption(options.caption);
    const [{ data: shop, meta }, { entry }] = await Promise.all([itemShopClient.shop(), itemShopClient.rotation()]);
    const fingerprint = entry?.fingerprint ?? `manual-${shop.shopDate}`;
    const post = await this.draw(botId, shop, meta, { caption, postAllPages: options.postAllPages });
    const result = await callGateway<{ delivered: number; failed: number; results: { key: string; ok: boolean }[] }>(
      `/internal/bots/${encodeURIComponent(botId)}/lojarl-post`,
      { ...post, targets: targets.map(({ key, chatId, threadId }) => ({ key, chatId, threadId })) }, POST_TIMEOUT_MS);
    await this.logPosts(botId, fingerprint, shop.shopDate, targets, result.results.filter(({ ok }) => ok).map(({ key }) => key), itemKeysOf(shop));
    return { targets: targets.length, delivered: result.delivered, failed: result.failed, pages: post.imagesBase64.length, shopDate: shop.shopDate, fingerprint };
  }

  /** Imagens e legenda da publicação. */
  private async draw(botId: string, shop: ItemShopData, meta: ItemShopMeta, options: Omit<PostOptions, 'targets'> = {}) {
    const saved = readSettingsFromConfig((await resolveBotRecord(botId)).config_data);
    const caption = options.caption === undefined ? saved.caption : options.caption;
    const postAllPages = options.postAllPages ?? saved.postAllPages;
    const pages = paginateShopSections(shop.sections).length;
    if (!pages) throw new HttpError(409, 'A loja atual do Rocket League não possui itens para publicar.');
    const imagesBase64: string[] = [];
    for (let index = 0; index < (postAllPages ? pages : 1); index++) {
      imagesBase64.push((await renderShopPageImage(botId, shop, meta, index)).image.toString('base64'));
    }
    return { caption: buildCaption(caption, { shop, meta, pages, support: await supportOf(botId) }), imagesBase64 };
  }

  private async logPosts(botId: string, fingerprint: string, shopDate: string | null, targets: PostTarget[], keys: string[], itemKeys: string[] | null): Promise<void> {
    for (const target of targets.filter(({ key }) => keys.includes(key))) {
      await pool.query(
        `INSERT INTO bot_engine.tb_lojarl_post_log (fk_id_bot, fingerprint, target_key, chat_id, thread_id, shop_date, item_keys)
         VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (fk_id_bot, fingerprint, target_key) DO UPDATE SET posted_at = NOW(), item_keys = COALESCE(EXCLUDED.item_keys, tb_lojarl_post_log.item_keys)`,
        [botId, fingerprint, target.key, target.chatId, target.threadId ?? null, shopDate, itemKeys]);
    }
  }

  /**
   * O fingerprint da itemshop.gg muda também por detalhes, como um preço ou um prazo. No mesmo dia de loja, um destino só recebe outra
   * postagem quando entra um item que nenhuma das anteriores mostrou.
   */
  private async withNews(botId: string, shop: ItemShopData, targets: PostTarget[]): Promise<PostTarget[]> {
    if (!targets.length || !shop.shopDate) return targets;
    const { rows } = await pool.query<{ key: string; items: string[] }>(
      `SELECT target_key AS key, ARRAY_AGG(DISTINCT item) AS items FROM bot_engine.tb_lojarl_post_log, UNNEST(item_keys) AS item
       WHERE fk_id_bot = $1 AND shop_date = $2 GROUP BY 1`, [botId, shop.shopDate]);
    const shown = new Map(rows.map(({ key, items }) => [key, new Set(items)]));
    const current = itemKeysOf(shop);
    return targets.filter(({ key }) => !shown.has(key) || current.some((item) => !shown.get(key)!.has(item)));
  }

  /**
   * Rotina do bot_gateway: o que falta publicar e avisar desta loja. Nada é dado como enviado aqui: o gateway confirma em `recordResults`,
   * e o que não chegou volta na próxima conferência.
   */
  async checkRotation(botId: string) {
    const { entry, meta } = await itemShopClient.rotation();
    const nothing = {
      changed: false, fingerprint: entry?.fingerprint ?? null, shopDate: null as string | null, caption: null as string | null, imagesBase64: [] as string[],
      targets: [] as { key: string; chatId: number; threadId?: number }[], alerts: [] as AlertNotification[], attributionUrl: attributionUrlOf(meta),
    };
    const targets = await this.targets(botId);
    if (!entry) return nothing;
    const { fingerprint } = entry;
    const { rows: [state] } = await pool.query<{ posted: string[]; alerts: boolean }>(
      `SELECT ARRAY(SELECT target_key::text FROM bot_engine.tb_lojarl_post_log WHERE fk_id_bot = $1 AND fingerprint = $2) AS posted,
              EXISTS (SELECT 1 FROM bot_engine.tb_lojarl_alert WHERE fk_id_bot = $1 AND checked_fingerprint IS DISTINCT FROM $2) AS alerts`, [botId, fingerprint]);
    const unposted = targets.filter(({ key }) => !state.posted.includes(key));
    if (!unposted.length && !state.alerts) return nothing;

    const { data: shop, meta: shopMeta } = await itemShopClient.shop(true);
    if (shop.stale || !shop.itemCount) return nothing;
    const alerts = await newAlerts(botId, fingerprint, shop);
    const pending = await this.withNews(botId, shop, unposted);
    this.offered = { fingerprint, itemKeys: itemKeysOf(shop) };
    // Sem o image-worker a publicação espera, mas os avisos saem.
    const post = pending.length ? await this.draw(botId, shop, shopMeta).catch((error: Error) => {
      console.error('[LojaRL] A loja não foi desenhada:', error.message);
      return null;
    }) : null;
    return {
      ...nothing, ...post, changed: Boolean(post) || alerts.length > 0, shopDate: shop.shopDate, alerts, attributionUrl: attributionUrlOf(shopMeta),
      targets: post ? pending.map(({ key, chatId, threadId }) => ({ key, chatId, threadId })) : [],
    };
  }

  /** O que chegou ou foi recusado de vez pelo Telegram: não será tentado de novo nesta loja. */
  async recordResults({ botId, fingerprint, shopDate, targets, alerts }: { botId: string; fingerprint: string; shopDate?: string | null; targets: string[]; alerts: AlertMatch[] }) {
    const itemKeys = this.offered?.fingerprint === fingerprint ? this.offered.itemKeys : null;
    await this.logPosts(botId, fingerprint, shopDate ?? null, await this.allTargets(botId), targets, itemKeys);
    await markAlerts(botId, fingerprint, alerts);
    return { ok: true };
  }
}

export const lojarlPanel = new LojarlPanelService();
