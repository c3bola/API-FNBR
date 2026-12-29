import { Injectable } from '@nestjs/common';
import { button, close, html, medal, mention, Notice, personalText, Reply, Session, text, visibility, withAnswer } from '../fortme.session';
import { categoryEmoji, ElementalCatalog, groupByCategory, Variant } from './elemental.catalog';
import { ElementalImages, elementalValues } from './elemental.images';
import { say } from '../fortme.responses';

/** Pedidos de ajuda, agradecimentos e atividade do grupo. O último número de cada botão é o dono do menu. */
@Injectable()
export class ElementalSocial {
  constructor(private readonly catalog: ElementalCatalog, private readonly images: ElementalImages) {}

  // /ajuda -----------------------------------------------------------------------------------------------------

  async help(session: Session): Promise<Reply> {
    this.requireGroup(session, '⚠️ O comando /ajuda é exclusivo para grupos!');
    if (!session.argument) {
      return personalText(say(session, 'ajuda/usage'));
    }
    const all = await this.catalog.variants(session.userId);
    const { name, category } = this.splitCategory(session.argument, all);
    const needle = name.toLowerCase();
    const similar = all.filter((variant) => variant.spriteName.toLowerCase().includes(needle) || variant.spriteSlug === needle);
    const exact = similar.filter((variant) => variant.spriteName.toLowerCase() === needle);
    const matches = exact.length ? exact : similar;
    if (!matches.length) {
      return personalText(say(session, 'ajuda/notfound', { search: html(name) }));
    }
    const sprites = new Map(matches.map((variant) => [variant.spriteId, variant.spriteName]));
    if (sprites.size > 1) {
      const options = [...sprites].slice(0, 25).map(([id, label]) => [button(label, `el_hlpspr_${id}_${session.context.telegramUserId}`)]);
      return text(say(session, 'ajuda/choose', { search: html(name), total: sprites.size }), options, visibility(session));
    }
    if (!category) return this.confirmHelp(session, matches[0]);
    const match = matches.find((variant) => variant.categoryId === category.categoryId);
    if (match) return this.confirmHelp(session, match);
    return personalText(say(session, 'ajuda/no_category', { elemental_name: html(matches[0].spriteName), category: html(category.categoryName) }));
  }

  async chooseVariant(session: Session, spriteId: number): Promise<Reply> {
    const variants = await this.catalog.variants(session.userId, { spriteId });
    if (!variants.length) throw new Notice('⚠️ Nenhuma carta ativa encontrada.');
    if (variants.length === 1) return this.confirmHelp(session, variants[0]);
    return text(say(session, 'ajuda/categories', { elemental_name: html(variants[0].spriteName) }), variants.map((variant) => [
      button(`${categoryEmoji(variant.categoryCode)} ${variant.categoryName}`, `el_hlpvar_${variant.id}_${session.context.telegramUserId}`)]), visibility(session));
  }

  async confirmVariant(session: Session, variantId: number): Promise<Reply> {
    return this.confirmHelp(session, await this.catalog.variant(session.userId, variantId));
  }

  /** A lista é pública: substitui o menu pessoal por uma mensagem no grupo. */
  async showHelpers(session: Session, variantId: number): Promise<Reply> {
    this.requireGroup(session, '⚠️ O comando /ajuda é exclusivo para grupos!');
    const variant = await this.catalog.variant(session.userId, variantId);
    const helpers = await this.catalog.helpers(variantId, session.userId);
    await this.catalog.recordRequest(session.userId, session.communityId, variantId);
    const elemental = `${categoryEmoji(variant.categoryCode)} <b>${html(variant.spriteName)}</b> (<i>${html(variant.categoryName)}</i>)`;
    if (!helpers.length) return text(say(session, 'ajuda/nobody', { elemental }), undefined, { action: 'replace' });
    const names = helpers.map((helper) => {
      if (!helper.mentions) return `• <b>${html(helper.name)}</b>`;
      return `• ${helper.username ? `@${html(helper.username)}` : mention(helper.telegramId, helper.name)}`;
    });
    return text(say(session, 'ajuda/helpers', { elemental, helpers: names.join('\n') }), undefined, { action: 'replace' });
  }

  // /agradecer -------------------------------------------------------------------------------------------------

  async startThanks(session: Session, helperId: string | null): Promise<Reply> {
    this.requireGroup(session, '⚠️ O comando /agradecer deve ser usado em um grupo!');
    const { context } = session;
    if (context.repliedUserIsBot) throw new Notice('⚠️ Bots não precisam de agradecimentos, mas aprecio muito a intenção! 🤖');
    if (!helperId) throw new Notice('⚠️ Você precisa responder a uma mensagem da pessoa que te ajudou para usar este comando!');
    if (helperId === session.userId) throw new Notice('⚠️ Você não pode agradecer a si mesmo!');
    await this.catalog.startThanks(session.userId, helperId, session.communityId!, context.telegramUserId);
    return this.thanksCategories(session);
  }

  async thanksCategories(session: Session): Promise<Reply> {
    const owner = session.context.telegramUserId;
    const [thanks, variants] = await Promise.all([this.catalog.thanks(session.userId, session.communityId), this.catalog.variants(session.userId)]);
    return text(say(session, 'agradecer', { helper: html(thanks.helperName) }), [
      ...groupByCategory(variants).map(([item]) => [button(`${categoryEmoji(item.categoryCode)} ${item.categoryName}`, `el_agr_cat_${item.categoryId}_${owner}`)]),
      [button(`✅ Encerrar (${thanks.selected.length} selecionados)`, `el_agr_end_${owner}`)],
      [button('❌ Cancelar', `el_agr_cancel_${owner}`)],
    ]);
  }

  async thanksVariants(session: Session, categoryId: number): Promise<Reply> {
    const owner = session.context.telegramUserId;
    const [thanks, variants] = await Promise.all([
      this.catalog.thanks(session.userId, session.communityId), this.catalog.variants(session.userId, { categoryId })]);
    if (!variants.length) throw new Notice('⚠️ Esta categoria não tem elementais nesta temporada.');
    const category = `${categoryEmoji(variants[0].categoryCode)} <b>${html(variants[0].categoryName)}</b>`;
    return text(say(session, 'agradecer/elementals', { category, helper: html(thanks.helperName) }), [
      ...variants.map((variant) => [
        button(`${thanks.selected.includes(variant.id) ? '✅' : '☑️'} ${variant.spriteName}`, `el_agr_tog_${variant.id}_${categoryId}_${owner}`)]),
      [button('⬅️ Voltar', `el_agr_back_${owner}`)],
      [button(`✅ Encerrar (${thanks.selected.length} selecionados)`, `el_agr_end_${owner}`)],
    ]);
  }

  async toggleThanks(session: Session, variantId: number, categoryId: number): Promise<Reply> {
    await this.catalog.variant(session.userId, variantId);
    await this.catalog.toggleThanks(session.userId, session.communityId, variantId);
    return this.thanksVariants(session, categoryId);
  }

  async cancelThanks(session: Session): Promise<Reply> {
    await this.catalog.cancelThanks(session.userId, session.communityId);
    return close('Agradecimento cancelado.');
  }

  /** O menu é pessoal, mas o agradecimento é público: quem ajudou precisa ver. */
  async finishThanks(session: Session): Promise<Reply> {
    const { helperName } = await this.catalog.thanks(session.userId, session.communityId);
    const { total, added, scored } = await this.catalog.finishThanks(session.userId, session.communityId);
    const result = (added
      ? `🌟 <b>${added} novo(s) elemental(is)</b> entraram na coleção de ${session.name}!`
      : `ℹ️ <i>Todos os elementais marcados já estavam na coleção de ${session.name}.</i>`)
      + (scored < total ? `\n<i>${scored ? `${scored} de ${total} ajuda(s) valem` : 'Esta ajuda fica no histórico, mas não vale'} pontos no ranking: só conta o elemental novo para quem agradece.</i>` : '');
    return withAnswer(text(
      say(session, 'agradecer/done', { total, helper: html(helperName), result }), undefined, { action: 'replace' }), 'Agradecimento registrado!');
  }

  // Grupo ------------------------------------------------------------------------------------------------------

  async guardians(session: Session): Promise<Reply> {
    this.requireGroup(session, '⚠️ O ranking de guardiões é exclusivo para grupos. Use este comando no seu grupo de colecionadores!');
    const rows = await this.catalog.guardians(session.communityId!);
    if (!rows.length) {
      return personalText(say(session, 'guardioes/empty'));
    }
    const lines = rows.map((row, index) => `${medal(index)} <b>${html(row.name)}</b> — ${row.helps} ajuda(s)`);
    return text(say(session, 'guardioes', { ranking: lines.join('\n') }));
  }

  async diary(session: Session): Promise<Reply> {
    this.requireGroup(session, '⚠️ O diário de atividades é exclusivo para grupos. Use este comando no seu grupo de colecionadores!');
    const rows = await this.catalog.diary(session.communityId!);
    if (!rows.length) return personalText(say(session, 'diario/empty'));
    const lines = rows.map((row) => `• [${row.time}] <b>${html(row.name)}</b> obteve <b>${html(row.spriteName)}</b> (<i>${html(row.categoryName)}</i>)`);
    return text(say(session, 'diario', { activity: lines.join('\n') }));
  }

  private confirmHelp(session: Session, variant: Variant): Promise<Reply> {
    const owner = session.context.telegramUserId;
    return this.images.card(session, variant, 'ajuda', {
      ...visibility(session),
      caption: say(session, 'ajuda', elementalValues(variant)),
      keyboard: [[button('👍 É esse!', `el_hlp_yes_${variant.id}_${owner}`), button('❌ Cancelar', `el_hlp_cancel_${owner}`)]],
    });
  }

  private splitCategory(argument: string, variants: Variant[]): { name: string; category: Variant | null } {
    const lower = argument.toLowerCase();
    const categories = groupByCategory(variants).map(([item]) => item).sort((a, b) => b.categoryName.length - a.categoryName.length);
    for (const item of categories) {
      const suffix = [item.categoryName, item.categoryCode].find((value) => lower.endsWith(` ${value.toLowerCase()}`));
      if (suffix) return { name: argument.slice(0, -suffix.length).trim(), category: item };
    }
    return { name: argument, category: null };
  }

  private requireGroup(session: Session, message: string): void {
    if (!session.communityId) throw new Notice(message);
  }
}
