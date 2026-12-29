import { pool } from '../../infra/database/postgres.config';
import { callGateway } from '../../shared/gateway-client';
import { HttpError } from '../../shared/http';
import { PostTarget, shopTargets } from '../bots/shop-targets';
import { supportersService } from '../supporters/supporters.service';
import { buildCaption, captionIssues, captionValues, captionVariables, DEFAULT_CAPTION } from './lojafortnite.caption';
import { lojafortniteCatalog } from './lojafortnite.catalog';
import { drawTemplate, pageCount, predictionPayload, PREDICTION_TEMPLATE, SHOP_TEMPLATE, shopPayload, visibleOffers } from './lojafortnite.render';
import { botSettings, FileMode, LojafortniteSettings, saveSettings } from './lojafortnite.settings';
import { predictionText, resultText } from './lojafortnite.prediction-text';
import { Prediction, predictionService } from './prediction.service';
import { shopMirror, ShopDay } from './shop.mirror';
import { brDate, dateOf, dayOf, OFFER_TYPES, Offer, priceLabel, sectionsOf, turnOf } from './shop.offers';

/** Vários grupos, com a espera que o Telegram pedir e a do comentário no canal. */
const POST_TIMEOUT_MS = 280_000;

export type PostKind = 'shop' | 'prediction' | 'result';
/** O que muda só em uma publicação feita pelo painel. */
export interface PostOptions { targets?: string[]; caption?: string | null; postAllPages?: boolean; fileMode?: FileMode }
interface Delivery { key: string; messageId?: number | null; fileStatus?: 'message' | 'comment' | 'fallback' | 'failed' | null }
interface Post { kind: PostKind; shopDate: string; revision: number; caption: string; imagesBase64: string[]; fileMode: FileMode; fileName: string; targets: { key: string; chatId: number; threadId?: number }[] }

const NO_SHOP = 'A loja de hoje ainda não foi lida. Tente de novo em alguns minutos.';

/** Só o texto que difere do padrão é guardado: assim uma melhoria do padrão chega a quem não o mudou. */
function cleanCaption(caption: string | null | undefined): string | null {
  const text = caption?.trim();
  if (!text || text === DEFAULT_CAPTION) return null;
  const issues = captionIssues(text);
  if (issues.length) throw new HttpError(400, issues.join(' '));
  return text;
}

/** A mesma legenda vai para todos os destinos: só entram os códigos liberados para todos os grupos. */
const supportOf = async (botId: string) => (await supportersService.botSupport(botId, null))?.text ?? '';
const destination = ({ key, chatId, threadId }: PostTarget) => ({ key, chatId, threadId });

class LojafortnitePanel {
  async summary(botId: string) {
    const { status, settings } = await botSettings(botId);
    const [targets, shop, support, counts, lastPost, score, nights, predictions] = await Promise.all([
      shopTargets(botId, settings), shopMirror.current(), supportOf(botId),
      pool.query(`SELECT (SELECT COUNT(*)::int FROM cosmetics.tb_cosmetic_alert WHERE is_active AND alert_type = 'return') AS alerts,
        (SELECT COUNT(DISTINCT fk_id_user)::int FROM cosmetics.tb_cosmetic_alert WHERE is_active AND alert_type = 'return') AS "alertUsers",
        (SELECT COUNT(*)::int FROM cosmetics.tb_user_cosmetic) AS owned, (SELECT COUNT(DISTINCT fk_id_user)::int FROM cosmetics.tb_user_cosmetic) AS "ownedUsers"`),
      pool.query(`SELECT kind, shop_date::text AS "shopDate", posted_at AS "postedAt",
          (SELECT COUNT(*)::int FROM bot_engine.tb_lojafortnite_post_log l WHERE l.fk_id_bot = p.fk_id_bot AND l.shop_date = p.shop_date AND l.file_status = 'failed') AS "failedFiles",
          (SELECT COUNT(*)::int FROM bot_engine.tb_lojafortnite_post_log l WHERE l.fk_id_bot = p.fk_id_bot AND l.shop_date = p.shop_date AND l.file_status = 'fallback') AS "fallbackFiles"
        FROM bot_engine.tb_lojafortnite_post_log p WHERE fk_id_bot = $1 ORDER BY posted_at DESC LIMIT 1`, [botId]),
      predictionService.score(), predictionService.trainedNights(), predictionService.list({ limit: 8 })]);
    const offers = shop ? visibleOffers(shop.offers, settings.hiddenTypes) : [];
    const pages = shop && offers.length ? pageCount({ shopDate: shop.shopDate, offers }) : 0;
    return {
      botId, botStatus: status, settings, targets: targets.map((target) => ({ ...target, threadId: target.threadId ?? null })), targetsCount: targets.filter(({ enabled }) => enabled).length,
      ...counts.rows[0], offerTypes: Object.entries(OFFER_TYPES).map(([code, name]) => ({ code, name, total: shop?.offers.filter(({ type }) => type === code).length ?? 0 })),
      defaultCaption: DEFAULT_CAPTION, captionVariables: captionVariables(shop && offers.length ? await captionValues({ shopDate: shop.shopDate, offers }, pages, support) : null),
      lastPost: lastPost.rows[0] ? { ...lastPost.rows[0], postedAt: lastPost.rows[0].postedAt.toISOString() } : null,
      shop: shop ? {
        shopDate: shop.shopDate, revision: shop.revision, syncedAt: shop.syncedAt.toISOString(), expiresAt: turnOf(shop.shopDate).toISOString(), total: shop.offers.length, shown: offers.length, totalPages: pages,
        sections: sectionsOf(shop.offers).map(({ title, offers: list }) => ({ title, items: list.map((offer: Offer) => ({
          key: offer.key, name: offer.name, typeName: offer.typeName, price: offer.price, regularPrice: offer.regularPrice, outAt: offer.outAt, imageUrl: offer.imageUrl })) })),
      } : null,
      prediction: { nights, score, history: predictions },
    };
  }

  async updateSettings(botId: string, patch: Partial<LojafortniteSettings>): Promise<LojafortniteSettings> {
    const { settings } = await botSettings(botId);
    const next = { ...settings, ...patch, targets: { ...settings.targets, ...patch.targets }, caption: patch.caption === undefined ? settings.caption : cleanCaption(patch.caption) };
    if (next.hiddenTypes.length >= Object.keys(OFFER_TYPES).length) throw new HttpError(400, 'Deixe pelo menos um tipo de item na imagem.');
    await saveSettings(botId, next);
    return next;
  }

  async preview(botId: string, kind: 'shop' | 'prediction', page: number) {
    const { settings } = await botSettings(botId);
    const drawn = async (code: string, payload: object, shopDate: string, current = 1, totalPages = 1) => {
      const { image, width, height } = await drawTemplate(botId, code, payload);
      return { image: `data:image/jpeg;base64,${image.toString('base64')}`, page: current, totalPages, width, height, shopDate };
    };
    if (kind === 'prediction') {
      const [prediction] = await predictionService.list({ includeSimulated: true });
      if (!prediction) throw new HttpError(409, 'Ainda não há previsão para mostrar.');
      return drawn(PREDICTION_TEMPLATE, predictionPayload(prediction), prediction.shopDate);
    }
    const shop = await shopMirror.current();
    const offers = shop ? visibleOffers(shop.offers, settings.hiddenTypes) : [];
    if (!shop || !offers.length) throw new HttpError(409, NO_SHOP);
    const built = shopPayload({ shopDate: shop.shopDate, offers }, page - 1);
    return drawn(SHOP_TEMPLATE, built.payload, shop.shopDate, built.page, built.pages);
  }

  /** Os que recebem a postagem automática e a do comando. */
  async targets(botId: string): Promise<PostTarget[]> {
    return (await shopTargets(botId, (await botSettings(botId)).settings)).filter(({ enabled }) => enabled);
  }

  /** Publica nos destinos pedidos, ou em todos os ligados, mesmo nos que já receberam esta loja. As escolhas valem só para esta publicação. */
  async postNow(botId: string, options: PostOptions = {}) {
    const { settings } = await botSettings(botId);
    const all = await shopTargets(botId, settings);
    const targets = all.filter(({ key, enabled }) => options.targets ? options.targets.includes(key) : enabled);
    if (!targets.length) throw new HttpError(409, 'Nenhum destino escolhido. Marque pelo menos um canal ou grupo.');
    if (options.targets?.some((key) => !all.some((target) => target.key === key))) throw new HttpError(409, 'Um dos destinos não está mais disponível. Atualize a página e escolha de novo.');
    const shop = await shopMirror.current();
    if (!shop || dayOf(shop.shopDate) < dayOf(new Date())) throw new HttpError(409, NO_SHOP);
    const post = await this.shopPost(botId, shop, targets, {
      ...settings, caption: options.caption === undefined ? settings.caption : cleanCaption(options.caption),
      postAllPages: options.postAllPages ?? settings.postAllPages, fileMode: options.fileMode ?? settings.fileMode });
    const result = await callGateway<{ results: ({ ok: boolean } & Delivery)[] }>(`/internal/bots/${encodeURIComponent(botId)}/fortnite-shop-post`, post, POST_TIMEOUT_MS);
    const sent = result.results.filter(({ ok }) => ok);
    await this.logPosts(botId, post, targets, sent);
    return {
      targets: targets.length, delivered: sent.length, failed: result.results.length - sent.length, pages: post.imagesBase64.length, shopDate: shop.shopDate,
      failedFiles: sent.filter(({ fileStatus }) => fileStatus === 'failed').length, fallbackFiles: sent.filter(({ fileStatus }) => fileStatus === 'fallback').length,
    };
  }

  /** Imagens e legenda da loja. Com `since`, só o que entrou depois daquela troca do dia. */
  private async shopPost(botId: string, shop: ShopDay, targets: PostTarget[], settings: LojafortniteSettings, since = 0): Promise<Post> {
    const offers = visibleOffers(shop.offers, settings.hiddenTypes).filter(({ revision }) => revision > since);
    if (!offers.length) throw new HttpError(409, 'Não há itens para publicar com os tipos escolhidos.');
    const view = { shopDate: shop.shopDate, offers };
    const pages = pageCount(view);
    const imagesBase64: string[] = [];
    for (let index = 0; index < (settings.postAllPages ? pages : 1); index++) {
      const { payload } = shopPayload(view, index, since ? 'ENTROU AGORA' : undefined);
      imagesBase64.push((await drawTemplate(botId, SHOP_TEMPLATE, payload)).image.toString('base64'));
    }
    return {
      kind: 'shop', shopDate: shop.shopDate, revision: shop.revision, caption: buildCaption(settings.caption, await captionValues(view, pages, await supportOf(botId)), since > 0), imagesBase64,
      fileMode: settings.fileMode, fileName: `loja-fortnite-${brDate(shop.shopDate).replaceAll('/', '-')}`, targets: targets.map(destination),
    };
  }

  private async predictionPost(botId: string, kind: 'prediction' | 'result', prediction: Prediction, targets: PostTarget[], hour: number): Promise<Post> {
    const score = await predictionService.score();
    const { image } = await drawTemplate(botId, PREDICTION_TEMPLATE, predictionPayload(prediction, kind === 'result' ? 'O QUE EU ACERTEI' : undefined));
    return {
      kind, shopDate: prediction.shopDate, revision: 1, caption: await (kind === 'result' ? resultText(botId, prediction, score, hour) : predictionText(botId, prediction, score)),
      imagesBase64: [image.toString('base64')], fileMode: 'off', fileName: 'previsao', targets: targets.map(destination) };
  }

  private async logPosts(botId: string, { kind, shopDate, revision }: Pick<Post, 'kind' | 'shopDate' | 'revision'>, targets: PostTarget[], deliveries: Delivery[]): Promise<void> {
    for (const { key, messageId, fileStatus } of deliveries) {
      const target = targets.find((item) => item.key === key);
      if (!target) continue;
      await pool.query(
        `INSERT INTO bot_engine.tb_lojafortnite_post_log (fk_id_bot, kind, shop_date, revision, target_key, chat_id, message_id, file_status) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (fk_id_bot, kind, shop_date, revision, target_key) DO UPDATE SET posted_at = NOW(), message_id = EXCLUDED.message_id, file_status = EXCLUDED.file_status`,
        [botId, kind, shopDate, revision, key, target.chatId, messageId ?? null, fileStatus ?? null]);
    }
  }

  /** Última troca do dia que cada destino já recebeu. */
  private async posted(botId: string, kind: PostKind, shopDate: string): Promise<Map<string, number>> {
    const { rows } = await pool.query<{ key: string; revision: number }>(
      'SELECT target_key AS key, MAX(revision) AS revision FROM bot_engine.tb_lojafortnite_post_log WHERE fk_id_bot = $1 AND kind = $2 AND shop_date = $3 GROUP BY 1', [botId, kind, shopDate]);
    return new Map(rows.map(({ key, revision }) => [key, revision]));
  }

  /** Uma publicação por vez, na ordem: a loja, o que entrou depois, o resultado da previsão e a próxima previsão. */
  private async nextPost(botId: string, now: Date): Promise<Post | null> {
    const { settings } = await botSettings(botId);
    const targets = (await shopTargets(botId, settings)).filter(({ enabled }) => enabled);
    const shop = await shopMirror.current();
    if (!targets.length || !shop || dayOf(shop.shopDate) !== dayOf(now) || !shopMirror.isSettled(now, shop)) return null;

    const posted = await this.posted(botId, 'shop', shop.shopDate);
    const fresh = targets.filter(({ key }) => !posted.has(key));
    if (fresh.length) return this.shopPost(botId, shop, fresh, settings);
    if (settings.postChanges) {
      const behind = targets.filter(({ key }) => posted.get(key)! < shop.revision);
      const since = Math.min(...behind.map(({ key }) => posted.get(key)!));
      const group = behind.filter(({ key }) => posted.get(key) === since);
      if (group.length) {
        if (visibleOffers(shop.offers, settings.hiddenTypes).some(({ revision }) => revision > since)) return this.shopPost(botId, shop, group, settings, since);
        // O que entrou é de um tipo escondido da imagem.
        await this.logPosts(botId, { kind: 'shop', shopDate: shop.shopDate, revision: shop.revision }, group, group.map(({ key }) => ({ key })));
      }
    }

    const wanted = [['result', settings.postPredictionResult, shop.shopDate], ['prediction', settings.postPrediction, dateOf(dayOf(shop.shopDate) + 1)]] as const;
    for (const [kind, isOn, shopDate] of wanted) {
      if (!isOn) continue;
      const [prediction] = await predictionService.list({ shopDate });
      if (!prediction || (kind === 'result' && prediction.hitsNight === null)) continue;
      const done = await this.posted(botId, kind, shopDate);
      const pending = targets.filter(({ key }) => !done.has(key));
      if (pending.length) return this.predictionPost(botId, kind, prediction, pending, settings.predictionHour);
    }
    return null;
  }

  /** Rotina do bot_gateway. Nada é dado como enviado aqui: ele confirma em `recordResults`, e o que não chegou volta na próxima conferência. */
  async check(botId: string) {
    const now = new Date();
    // Sem o image-worker a publicação espera, mas os avisos saem.
    const post = await this.nextPost(botId, now).catch((error: Error) => {
      console.error('[Loja Fortnite] A publicação não foi montada:', error.message);
      return null;
    });
    return { post, alerts: await this.alerts() };
  }

  private async alerts() {
    const [people, shop] = await Promise.all([lojafortniteCatalog.pendingAlerts(), shopMirror.current()]);
    return people.map(({ telegramUserId, alertIds, items }) => ({
      telegramUserId, alertIds,
      items: items.map(({ gameId, name }) => {
        const offers = shop?.offers.filter(({ gameIds }) => gameIds.includes(gameId)) ?? [];
        const alone = offers.find(({ gameIds }) => gameIds.length === 1) ?? offers.find(({ type }) => type !== 'bundle') ?? offers[0];
        return { name, price: alone ? priceLabel(alone.price) : null, bundle: alone?.type === 'bundle' ? alone.name : null, until: alone?.outAt ?? null };
      }),
    }));
  }

  /** O que chegou ou foi recusado de vez pelo Telegram: não será tentado de novo. */
  async recordResults({ botId, post, alertIds }: { botId: string; post?: { kind: PostKind; shopDate: string; revision: number; targets: Delivery[] } | null; alertIds?: number[] }) {
    if (post) await this.logPosts(botId, post, await shopTargets(botId, (await botSettings(botId)).settings), post.targets);
    await lojafortniteCatalog.alertsSent(alertIds ?? []);
    return { ok: true };
  }
}

export const lojafortnitePanel = new LojafortnitePanel();
