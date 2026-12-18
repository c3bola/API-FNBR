import { Injectable } from '@nestjs/common';
import { pool } from '../../../infra/database/postgres.config';
import { mosaicTheme } from '../../render/mosaic-theme';
import { cacheKeyOf, FortmeJobs } from '../fortme.jobs';
import { button, html, Keyboard, markup, mediaSource, Reply, Session, text } from '../fortme.session';
import { categoryEmoji, groupByCategory, Variant } from './elemental.catalog';

const CARD_TEMPLATE = 'elemental_card';

interface ImageOptions { caption: string; keyboard?: Keyboard; ephemeral?: boolean }

/** Ficha do elemental, no texto que acompanha o card. */
export function variantCaption(variant: Variant): string {
  return [
    `${categoryEmoji(variant.categoryCode)} <b>${html(variant.spriteName)}</b>`,
    `📁 <i>Categoria: ${html(variant.categoryName)}</i>`,
    variant.location ? `📍 Local: ${html(variant.location)}` : '',
    variant.summonCost ? `💰 Custo de invocação: ${variant.summonCost}` : '',
    variant.dropChance ? `🎲 Chance de obtenção: ${variant.dropChance}%` : '',
    variant.description ? `\n📖 <i>${html(variant.description)}</i>` : '',
  ].filter(Boolean).join('\n');
}

/** Entrega imagens já prontas pelo file_id; as demais entram na fila do image-worker. */
@Injectable()
export class ElementalImages {
  constructor(private readonly jobs: FortmeJobs) {}

  async card(session: Session, variant: Variant, command: string, options: ImageOptions): Promise<Reply> {
    const { context } = session;
    const version = await this.cardTemplate(context.botId);
    const job = version ? cardJob(version, variant) : null;
    if (job) {
      const cached = (await this.jobs.cachedFileIds(context.botId, [job.cacheKey])).get(job.cacheKey);
      if (cached) return photo({ fileId: cached }, options);
      return this.enqueue(session, command, { kind: 'card', templateVersionId: version!, ...job }, options, '⏳ <i>Gerando imagem...</i>');
    }
    const media = mediaSource(variant.fileId, variant.imageUrl);
    if (media) return photo(media, options);
    return text(`${options.caption}\n\n⚠️ <i>Imagem indisponível.</i>`, options.keyboard, { ephemeral: options.ephemeral });
  }

  /** Um único personagem usa o layout de cartas grandes; os demais casos, uma faixa por categoria. */
  async mosaic(session: Session, variants: Variant[], command: string, options: ImageOptions & { single?: boolean }): Promise<Reply> {
    const { context } = session;
    const bot = await pool.query('SELECT config_data FROM bot_engine.tb_bot WHERE id_bot = $1', [context.botId]);
    const payload = {
      layout: options.single ? 'sprite' : 'categories',
      title: options.single ? variants[0].spriteName : null,
      theme: mosaicTheme(bot.rows[0]?.config_data?.mosaic),
      backgroundUrl: bot.rows[0]?.config_data?.mosaicBackgroundUrl ?? null,
      bands: groupByCategory(variants).map((items) => ({
        name: items[0].categoryName,
        cardColor: items[0].cardColor, panelColor: items[0].panelColor, borderColor: items[0].borderColor, progressColor: items[0].progressColor,
        items: items.map(({ imageUrl, isOwned, isDominated }) => ({ imageUrl, isOwned, isDominated })),
      })),
    };
    const cacheKey = cacheKeyOf(payload);
    const cached = (await this.jobs.cachedFileIds(context.botId, [cacheKey])).get(cacheKey);
    if (cached) return photo({ fileId: cached }, options);
    return this.enqueue(session, command, { kind: 'mosaic', payload, cacheKey }, options,
      '⏳ <b>Montando a imagem da coleção...</b>\n\nPode demorar um pouco. Ela chega em instantes!');
  }

  /** /buildcards: deixa os cards prontos para o primeiro pedido. */
  async buildAll(session: Session, variants: Variant[], force: boolean): Promise<{ queued: number; ready: number; skipped: number } | null> {
    const { context } = session;
    const version = await this.cardTemplate(context.botId);
    if (!version) return null;
    const jobs = variants.map((variant) => cardJob(version, variant)).filter((job) => job !== null);
    const keys = jobs.map((job) => job.cacheKey);
    if (force) await this.jobs.forget(context.botId, keys);
    const ready = await this.jobs.cachedFileIds(context.botId, keys);
    const pending = jobs.filter((job) => !ready.has(job.cacheKey));
    for (const job of pending) {
      await this.jobs.create({
        ...job, kind: 'card', templateVersionId: version, correlationId: null, botId: context.botId, command: 'buildcards', communityId: session.communityId,
        userId: session.userId, chatId: context.telegramChatId, telegramUserId: context.telegramUserId, discardMessage: true, priority: -1,
      });
    }
    return { queued: pending.length, ready: ready.size, skipped: variants.length - jobs.length };
  }

  private async cardTemplate(botId: string): Promise<string | null> {
    const result = await pool.query(
      'SELECT fk_id_published_version AS id FROM bot_engine.tb_render_template WHERE fk_id_bot = $1 AND code = $2', [botId, CARD_TEMPLATE]);
    return result.rows[0]?.id ?? null;
  }

  private async enqueue(session: Session, command: string, job: { kind: 'card' | 'mosaic'; payload: object; cacheKey: string; templateVersionId?: string },
    options: ImageOptions, waiting: string): Promise<Reply> {
    const { context } = session;
    const jobId = await this.jobs.create({
      ...job, command, correlationId: context.correlationId, botId: context.botId, communityId: session.communityId, userId: session.userId,
      chatId: context.telegramChatId, telegramUserId: context.telegramUserId,
      // Nos botões, a mensagem do contexto é o próprio menu, que pode ser apagado antes da entrega.
      commandMessageId: context.callbackData ? undefined : context.telegramMessageId,
      caption: options.caption, keyboard: options.keyboard, ephemeral: options.ephemeral,
    });
    return {
      status: 'processing', jobId,
      response: { type: 'temporary_message', text: waiting, parseMode: 'HTML', ...(options.ephemeral ? { ephemeral: true } : {}) },
    };
  }
}

function photo(media: { fileId: string } | { fileUrl: string }, options: ImageOptions): Reply {
  return {
    status: 'ok',
    response: {
      type: 'photo', ...media, caption: options.caption, parseMode: 'HTML',
      ...(options.keyboard ? { replyMarkup: markup(options.keyboard) } : {}), ...(options.ephemeral ? { ephemeral: true } : {}),
    },
  };
}

/** Sem arte original não há o que desenhar. O card não leva dados do jogador, então serve para todos. */
function cardJob(templateVersionId: string, variant: Variant): { payload: object; cacheKey: string } | null {
  if (!variant.imageUrl) return null;
  const payload = {
    fields: {
      'elemental.name': variant.spriteName,
      'elemental.category': variant.categoryName,
      'elemental.description': variant.description ?? '',
      'elemental.location': variant.location ?? '',
      'elemental.cost': variant.summonCost === null ? '' : String(variant.summonCost),
      'elemental.chance': variant.dropChance === null ? '' : `${variant.dropChance}%`,
    },
    images: { 'elemental.sprite': variant.imageUrl, 'elemental.background': variant.backgroundUrl },
  };
  return { payload, cacheKey: cacheKeyOf([templateVersionId, payload]) };
}

export function closeRow(back?: { text: string; data: string }): Keyboard[number] {
  return [...(back ? [button(back.text, back.data)] : []), button('🗑️ Fechar', 'el_close')];
}
