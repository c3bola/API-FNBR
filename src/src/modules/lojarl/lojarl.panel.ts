import { pool } from '../../infra/database/postgres.config';
import { html } from '../fortme/fortme.session';
import { callGateway } from '../../shared/gateway-client';
import { HttpError } from '../../shared/http';
import { AlertMatch, AlertNotification, markAlerts, newAlerts } from './lojarl.alerts';
import {
  attributionUrlOf,
  formatBrasiliaDate,
  formatItemPrice,
  formatShopDateLabel,
  itemArtUrl,
  itemShopClient,
  ItemShopData,
  ItemShopMeta,
} from './itemshop.client';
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
}

export interface PostTarget {
  key: string;
  label: string;
  chatId: number;
  threadId?: number;
}

const DEFAULT_SETTINGS: LojarlSettings = {
  autoPostChannel: true,
  autoPostGroups: true,
  postAllPages: false,
};

function readSettingsFromConfig(raw: Record<string, unknown> | null | undefined): LojarlSettings {
  return {
    autoPostChannel: raw?.autoPostChannel !== false,
    autoPostGroups: raw?.autoPostGroups !== false,
    postAllPages: raw?.postAllPages === true,
  };
}

function buildPostCaption(shop: ItemShopData, meta: ItemShopMeta | undefined, totalPages: number): string {
  const topSections = shop.sections.slice(0, 6).map((s) => `• <b>${html(sectionLabel(s.title))}</b> (${s.items.length})`).join('\n');
  const more = shop.sections.length > 6 ? `\n<i>+${shop.sections.length - 6} seção(ões) — use /loja ou /secoes para explorar tudo!</i>` : '';
  return [
    `🏎️ <b>Loja Rocket League — ${formatShopDateLabel(shop.shopDate)}</b>`,
    `📦 <b>${shop.itemCount} itens</b> em ${shop.sections.length} seções` + (totalPages > 1 ? ` · ${totalPages} páginas` : ''),
    shop.expiresAt ? `⏰ Disponível até ${formatBrasiliaDate(shop.expiresAt)}` : '',
    topSections ? `\n${topSections}${more}` : '',
    `\n📊 <a href="${html(attributionUrlOf(meta))}">Data from itemshop.gg</a>`,
  ].filter(Boolean).join('\n');
}

async function resolveBotRecord(botId: string) {
  const { rows } = await pool.query<{ id_bot: string; status: string; config_data: Record<string, unknown> }>(
    `SELECT id_bot, status, config_data FROM bot_engine.tb_bot WHERE id_bot = $1 AND category = $2`,
    [botId, CATEGORY],
  );
  if (!rows[0]) throw new HttpError(404, 'Bot Rocket League não encontrado.');
  return rows[0];
}

async function resolveTargets(botId: string, settings: LojarlSettings): Promise<PostTarget[]> {
  const targets: PostTarget[] = [];
  // O canal escolhido pode ser um dos grupos: cada conversa recebe a loja uma vez.
  const seen = new Set<number>();

  if (settings.autoPostChannel) {
    const { rows } = await pool.query<{ purpose: string; chat_id: string; thread_id: string | null }>(
      `SELECT purpose, chat_id::text AS chat_id, thread_id::text AS thread_id
         FROM bot_engine.tb_bot_channel
        WHERE fk_id_bot = $1 AND purpose = 'shop:post'`,
      [botId],
    );
    for (const row of rows) {
      const chatId = Number(row.chat_id);
      const threadId = row.thread_id ? Number(row.thread_id) : undefined;
      const key = `channel:${chatId}:${threadId ?? 0}`;
      if (!seen.has(chatId)) {
        seen.add(chatId);
        targets.push({ key, label: 'Canal da loja (shop:post)', chatId, threadId });
      }
    }
  }

  if (settings.autoPostGroups) {
    const { rows } = await pool.query<{ name: string; platform_id: string }>(
      `SELECT c.name, c.platform_id
         FROM bot_engine.tb_comunidade_bot_setting s
         JOIN community.tb_comunidade c ON c.id_comunidade = s.fk_id_comunidade
        WHERE s.fk_id_bot = $1
          AND s.is_enabled AND s.presence <> 'absent'
          AND NOT EXISTS (SELECT 1 FROM community.tb_blocked_chat b WHERE b.chat_id::text = c.platform_id)
          AND c.status = 'active'
          AND c.platform = 'telegram'`,
      [botId],
    );
    for (const row of rows) {
      const chatId = Number(row.platform_id);
      if (!Number.isFinite(chatId)) continue;
      const key = `group:${chatId}:0`;
      if (!seen.has(chatId)) {
        seen.add(chatId);
        targets.push({ key, label: row.name, chatId });
      }
    }
  }

  return targets;
}

class LojarlPanelService {
  async summary(botId = LOJARL_BOT_ID) {
    const bot = await resolveBotRecord(botId);
    const settings = readSettingsFromConfig(bot.config_data);
    const targets = await resolveTargets(botId, settings);

    const [{ rows: [alertStats] }, { rows: [lastPost] }, shopResult, rotationResult] = await Promise.all([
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
      targetsCount: targets.length,
      targets: targets.map((t) => ({ key: t.key, label: t.label, chatId: t.chatId, threadId: t.threadId ?? null })),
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
    };
    await pool.query(
      `UPDATE bot_engine.tb_bot
          SET config_data = config_data || $2::jsonb, updated_at = CURRENT_TIMESTAMP
        WHERE id_bot = $1`,
      [botId, JSON.stringify(next)],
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

  async targets(botId: string): Promise<PostTarget[]> {
    const bot = await resolveBotRecord(botId);
    return resolveTargets(botId, readSettingsFromConfig(bot.config_data));
  }

  /** Publica em todos os destinos, mesmo nos que já receberam esta loja. A rotina não repete o que saiu por aqui. */
  async postNow(botId: string) {
    const targets = await this.targets(botId);
    if (!targets.length) throw new HttpError(409, 'Nenhum destino configurado. Configure o canal "shop:post" ou ative o bot em pelo menos um grupo.');
    const [{ data: shop, meta }, { entry }] = await Promise.all([itemShopClient.shop(), itemShopClient.rotation()]);
    const fingerprint = entry?.fingerprint ?? `manual-${shop.shopDate}`;
    const { caption, imagesBase64 } = await this.draw(botId, shop, meta);
    const result = await callGateway<{ delivered: number; failed: number; results: { key: string; ok: boolean }[] }>(
      `/internal/bots/${encodeURIComponent(botId)}/lojarl-post`,
      { caption, imagesBase64, targets: targets.map(({ key, chatId, threadId }) => ({ key, chatId, threadId })) }, POST_TIMEOUT_MS);
    await this.logPosts(botId, fingerprint, shop.shopDate, targets, result.results.filter(({ ok }) => ok).map(({ key }) => key));
    return { targets: targets.length, delivered: result.delivered, failed: result.failed, pages: imagesBase64.length, shopDate: shop.shopDate, fingerprint };
  }

  /** Imagens e legenda da publicação. */
  private async draw(botId: string, shop: ItemShopData, meta: ItemShopMeta) {
    const settings = readSettingsFromConfig((await resolveBotRecord(botId)).config_data);
    const pages = paginateShopSections(shop.sections).length;
    if (!pages) throw new HttpError(409, 'A loja atual do Rocket League não possui itens para publicar.');
    const imagesBase64: string[] = [];
    for (let index = 0; index < (settings.postAllPages ? pages : 1); index++) {
      imagesBase64.push((await renderShopPageImage(botId, shop, meta, index)).image.toString('base64'));
    }
    return { caption: buildPostCaption(shop, meta, pages), imagesBase64 };
  }

  private async logPosts(botId: string, fingerprint: string, shopDate: string | null, targets: PostTarget[], keys: string[]): Promise<void> {
    for (const target of targets.filter(({ key }) => keys.includes(key))) {
      await pool.query(
        `INSERT INTO bot_engine.tb_lojarl_post_log (fk_id_bot, fingerprint, target_key, chat_id, thread_id, shop_date)
         VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (fk_id_bot, fingerprint, target_key) DO UPDATE SET posted_at = NOW()`,
        [botId, fingerprint, target.key, target.chatId, target.threadId ?? null, shopDate]);
    }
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
    const pending = targets.filter(({ key }) => !state.posted.includes(key));
    if (!pending.length && !state.alerts) return nothing;

    const { data: shop, meta: shopMeta } = await itemShopClient.shop(true);
    if (shop.stale || !shop.itemCount) return nothing;
    const alerts = await newAlerts(botId, fingerprint, shop);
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
    await this.logPosts(botId, fingerprint, shopDate ?? null, await this.targets(botId), targets);
    await markAlerts(botId, fingerprint, alerts);
    return { ok: true };
  }
}

export const lojarlPanel = new LojarlPanelService();
