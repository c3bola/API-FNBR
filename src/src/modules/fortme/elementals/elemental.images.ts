import { Injectable } from '@nestjs/common';
import { pool } from '../../../infra/database/postgres.config';
import { cacheKeyOf, FortmeJobs } from '../fortme.jobs';
import {
  button,
  html,
  Keyboard,
  markup,
  mediaSource,
  Reply,
  resolveCommandKeyboard,
  resolveCommandText,
  Session,
  text,
} from '../fortme.session';
import { categoryEmoji, Variant } from './elemental.catalog';
import { mosaicPayload } from './mosaic-payload';

const CARD_TEMPLATE = 'elemental_card';
const MOSAIC_TEMPLATE = 'elemental_mosaic';

/** Dados do elemental para os textos dos comandos. */
export const elementalValues = (variant: Variant) =>
  ({ elemental_name: html(variant.spriteName), category: html(variant.categoryName), elemental: variantCaption(variant) });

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
    const cfg = session.responseConfig;

    if (cfg?.imageEnabled === false) {
      return text(options.caption || variant.spriteName, options.keyboard, { ephemeral: options.ephemeral });
    }
    if (cfg?.imageMode === 'fixed' && cfg.mediaUrl) {
      const fixed = mediaSource(null, cfg.mediaUrl);
      if (fixed) return photo(fixed, options);
    }

    const templateCode = cfg?.imageMode === 'fabric' && cfg.fabricTemplateCode ? cfg.fabricTemplateCode : CARD_TEMPLATE;
    const version = await this.publishedTemplate(context.botId, templateCode);
    const job = version ? cardJob(version, variant) : null;
    if (job) {
      const cached = (await this.jobs.cachedFileIds(context.botId, [job.cacheKey])).get(job.cacheKey);
      if (cached) return photo({ fileId: cached }, options);
      return this.enqueue(session, command, { kind: 'card', templateVersionId: version!, ...job }, this.applyOptions(session, options), '⏳ <i>Gerando imagem...</i>');
    }
    const media = mediaSource(variant.fileId, variant.imageUrl);
    if (media) return photo(media, options);
    return text(`${options.caption}\n\n⚠️ <i>Imagem indisponível.</i>`, options.keyboard, { ephemeral: options.ephemeral });
  }

  /** Renderiza qualquer saída de imagem dos bots que tenha um modelo Fabric.js publicado. */
  async renderPublishedTemplate(
    session: Session,
    templateCode: string,
    command: string,
    payload: { fields: Record<string, string>; images: Record<string, string | null>; variant?: string },
    options: ImageOptions & { kind?: 'card' | 'mosaic'; parseMode?: 'HTML' | 'Markdown'; /** Modelo próprio do item, que vale mais que o do comando enquanto estiver publicado. */ ownTemplateCode?: string | null },
  ): Promise<Reply | null> {
    const { context } = session;
    const cfg = session.responseConfig;

    if (cfg?.imageEnabled === false) {
      return text(options.caption || ' ', options.keyboard, { ephemeral: options.ephemeral, parseMode: options.parseMode });
    }
    if (cfg?.imageMode === 'fixed' && cfg.mediaUrl) {
      const fixed = mediaSource(null, cfg.mediaUrl);
      if (fixed) return photo(fixed, options);
    }

    const effectiveCode = cfg?.imageMode === 'fabric' && cfg.fabricTemplateCode ? cfg.fabricTemplateCode : templateCode;
    const version = (options.ownTemplateCode && await this.publishedTemplate(context.botId, options.ownTemplateCode)) || await this.publishedTemplate(context.botId, effectiveCode);
    if (!version) return null;
    const cacheKey = cacheKeyOf([version, payload]);
    const cached = (await this.jobs.cachedFileIds(context.botId, [cacheKey])).get(cacheKey);
    if (cached) return photo({ fileId: cached }, options);
    return this.enqueue(
      session,
      command,
      { kind: options.kind ?? 'card', templateVersionId: version, payload, cacheKey },
      this.applyOptions(session, options),
      '⏳ <i>Gerando imagem...</i>',
    );
  }

  /** Imagem de um modelo que já foi enviada por este bot, para reaproveitar em outro chat. */
  async sentTemplate(botId: string, templateCode: string, payload: object): Promise<string | null> {
    const version = await this.publishedTemplate(botId, templateCode);
    if (!version) return null;
    const cacheKey = cacheKeyOf([version, payload]);
    return (await this.jobs.cachedFileIds(botId, [cacheKey])).get(cacheKey) ?? null;
  }

  /** Um único personagem usa o layout de cartas grandes; os demais casos, uma faixa por categoria. */
  async mosaic(session: Session, variants: Variant[], command: string, options: ImageOptions & { single?: boolean }): Promise<Reply> {
    const { context } = session;
    const cfg = session.responseConfig;

    if (cfg?.imageEnabled === false) {
      return text(options.caption || ' ', options.keyboard, { ephemeral: options.ephemeral });
    }
    if (cfg?.imageMode === 'fixed' && cfg.mediaUrl) {
      const fixed = mediaSource(null, cfg.mediaUrl);
      if (fixed) return photo(fixed, options);
    }

    const templateCode = cfg?.imageMode === 'fabric' && cfg.fabricTemplateCode ? cfg.fabricTemplateCode : MOSAIC_TEMPLATE;
    const [templateVersionId, payload] = await Promise.all([
      this.publishedTemplate(context.botId, templateCode),
      mosaicPayload(context.botId, variants, {
        single: Boolean(options.single), isMissing: command === 'faltam', collector: context.displayName || context.username || 'Colecionador' }),
    ]);
    const cacheKey = cacheKeyOf([templateVersionId ?? 'legacy', payload]);
    const cached = (await this.jobs.cachedFileIds(context.botId, [cacheKey])).get(cacheKey);
    if (cached) return photo({ fileId: cached }, options);
    return this.enqueue(
      session,
      command,
      { kind: 'mosaic', ...(templateVersionId ? { templateVersionId } : {}), payload, cacheKey },
      this.applyOptions(session, options),
      '⏳ <b>Montando a imagem da coleção...</b>\n\nPode demorar um pouco. Ela chega em instantes!',
    );
  }

  private applyOptions<T extends ImageOptions>(session: Session, options: T): T {
    return {
      ...options,
      caption: resolveCommandText(options.caption, session, true),
      keyboard: resolveCommandKeyboard(options.keyboard, session),
    };
  }

  /** /buildcards: deixa os cards prontos para o primeiro pedido sem duplicar jobs já em fila. */
  async buildAll(session: Session, variants: Variant[], force: boolean): Promise<{ queued: number; ready: number; skipped: number } | null> {
    const { context } = session;
    const version = await this.publishedTemplate(context.botId, CARD_TEMPLATE);
    if (!version) return null;
    const jobs = variants.map((variant) => cardJob(version, variant)).filter((job) => job !== null);
    const keys = jobs.map((job) => job.cacheKey);
    if (force) await this.jobs.forget(context.botId, keys);
    const ready = await this.jobs.cachedFileIds(context.botId, keys);
    const inFlightResult = keys.length
      ? await pool.query(
        `SELECT DISTINCT cache_key FROM gamification.tb_fortme_async_job
         WHERE bot_id = $1 AND status IN ('queued', 'processing', 'ready') AND cache_key = ANY($2::text[])`,
        [context.botId, keys],
      )
      : { rows: [] };
    const inFlight = new Set(inFlightResult.rows.map((row) => row.cache_key as string));
    const pending = jobs.filter((job) => !ready.has(job.cacheKey) && !inFlight.has(job.cacheKey));
    for (const job of pending) {
      await this.jobs.create({
        ...job, kind: 'card', templateVersionId: version, correlationId: null, botId: context.botId, command: 'buildcards', communityId: session.communityId,
        userId: session.userId, chatId: context.telegramChatId, telegramUserId: context.telegramUserId, discardMessage: true, priority: -1,
      });
    }
    return { queued: pending.length, ready: ready.size, skipped: variants.length - jobs.length };
  }

  private async publishedTemplate(botId: string, code: string): Promise<string | null> {
    const result = await pool.query(
      'SELECT fk_id_published_version AS id FROM bot_engine.tb_render_template WHERE fk_id_bot = $1 AND code = $2', [botId, code]);
    return result.rows[0]?.id ?? null;
  }

  private async enqueue(session: Session, command: string, job: { kind: 'card' | 'mosaic'; payload: object; cacheKey: string; templateVersionId?: string },
    options: ImageOptions, waiting: string): Promise<Reply> {
    const { context } = session;
    const jobId = await this.jobs.create({
      ...job, command, correlationId: context.correlationId, botId: context.botId, communityId: session.communityId, userId: session.userId,
      chatId: context.telegramChatId, telegramUserId: context.telegramUserId,
      // Nos botões, a mensagem do contexto é o próprio menu, que pode ser apagado antes da entrega: vale o comando que ele respondeu.
      commandMessageId: context.callbackData ? context.repliedMessageId : context.telegramMessageId,
      caption: options.caption, keyboard: options.keyboard, ephemeral: options.ephemeral || session.isPersonal,
    });
    return {
      status: 'processing', jobId,
      response: { type: 'temporary_message', text: waiting, parseMode: 'HTML', ...(options.ephemeral || session.isPersonal ? { ephemeral: true } : {}) },
    };
  }
}

function photo(media: { fileId: string } | { fileUrl: string }, options: ImageOptions & { parseMode?: 'HTML' | 'Markdown' }): Reply {
  return {
    status: 'ok',
    response: {
      type: 'photo', ...media, caption: options.caption, parseMode: options.parseMode ?? 'HTML',
      ...(options.keyboard ? { replyMarkup: markup(options.keyboard) } : {}), ...(options.ephemeral ? { ephemeral: true } : {}),
    },
  };
}

/** O card não leva dados do jogador, então o mesmo desenho serve para todos. */
export function cardPayload(variant: Variant): object {
  return {
    fields: {
      'elemental.name': variant.spriteName,
      'elemental.category': variant.categoryName,
      'elemental.description': variant.description ?? '',
      'elemental.location': variant.location ?? '',
      'elemental.cost': variant.summonCost === null ? '' : Number(variant.summonCost).toLocaleString('pt-BR'),
      'elemental.chance': variant.dropChance === null ? '' : `${Number(variant.dropChance).toLocaleString('pt-BR')}%`,
    },
    images: { 'elemental.sprite': variant.imageUrl, 'elemental.background': variant.backgroundUrl },
  };
}

/** Sem arte original não há o que desenhar. */
function cardJob(templateVersionId: string, variant: Variant): { payload: object; cacheKey: string } | null {
  if (!variant.imageUrl) return null;
  const payload = cardPayload(variant);
  return { payload, cacheKey: cacheKeyOf([templateVersionId, payload]) };
}

export function closeRow(back?: { text: string; data: string }): Keyboard[number] {
  return [...(back ? [button(back.text, back.data)] : []), button('🗑️ Fechar', 'el_close')];
}
