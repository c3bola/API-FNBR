import { Injectable } from '@nestjs/common';
import { button, close, html, medal, mention, Notice, Reply, Session, text, withAnswer } from '../fortme.session';
import { categoryEmoji, ElementalCatalog, groupByCategory, Variant } from './elemental.catalog';
import { ElementalImages, variantCaption } from './elemental.images';

const PERSONAL = { ephemeral: true };

/** Pedidos de ajuda, agradecimentos e atividade do grupo. O último número de cada botão é o dono do menu. */
@Injectable()
export class ElementalSocial {
  constructor(private readonly catalog: ElementalCatalog, private readonly images: ElementalImages) {}

  // /ajuda -----------------------------------------------------------------------------------------------------

  async help(session: Session): Promise<Reply> {
    this.requireGroup(session, '⚠️ O comando /ajuda é exclusivo para grupos!');
    if (!session.argument) {
      return text('🔍 <b>Buscar Ajudantes</b>\n\nInforme o nome do elemental que você precisa encontrar:\n<code>/ajuda Duck</code>\n'
        + '<i>Ou pesquise a categoria diretamente:</i>\n<code>/ajuda Duck Galáxia</code>', undefined, PERSONAL);
    }
    const all = await this.catalog.variants(session.userId);
    const { name, category } = this.splitCategory(session.argument, all);
    const needle = name.toLowerCase();
    const similar = all.filter((variant) => variant.spriteName.toLowerCase().includes(needle) || variant.spriteSlug === needle);
    const exact = similar.filter((variant) => variant.spriteName.toLowerCase() === needle);
    const matches = exact.length ? exact : similar;
    if (!matches.length) {
      return text(`🔍 Nenhum elemental encontrado para "<b>${html(name)}</b>" na temporada atual.\nVerifique o nome e tente novamente.`, undefined, PERSONAL);
    }
    const sprites = new Map(matches.map((variant) => [variant.spriteId, variant.spriteName]));
    if (sprites.size > 1) {
      const options = [...sprites].slice(0, 25).map(([id, label]) => [button(label, `el_hlpspr_${id}_${session.context.telegramUserId}`)]);
      return text(`🔍 Encontrei <b>${sprites.size}</b> elementais para "${html(name)}". Escolha um:`, options, PERSONAL);
    }
    if (!category) return this.confirmHelp(session, matches[0]);
    const match = matches.find((variant) => variant.categoryId === category.categoryId);
    if (match) return this.confirmHelp(session, match);
    return text(`⚠️ <b>${html(matches[0].spriteName)}</b> não existe na categoria <b>${html(category.categoryName)}</b>.`, undefined, PERSONAL);
  }

  async chooseVariant(session: Session, spriteId: number): Promise<Reply> {
    const variants = await this.catalog.variants(session.userId, { spriteId });
    if (!variants.length) throw new Notice('⚠️ Nenhuma carta ativa encontrada.');
    if (variants.length === 1) return this.confirmHelp(session, variants[0]);
    return text(`🔍 Escolha a categoria de <b>${html(variants[0].spriteName)}</b> que você procura:`, variants.map((variant) => [
      button(`${categoryEmoji(variant.categoryCode)} ${variant.categoryName}`, `el_hlpvar_${variant.id}_${session.context.telegramUserId}`)]), PERSONAL);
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
    const person = mention(session.context.telegramUserId, session.context.displayName || 'Colecionador');
    const intro = `🆘 <b>Buscando Ajuda</b>\n\n${person} procura: ${categoryEmoji(variant.categoryCode)} <b>${html(variant.spriteName)}</b> (<i>${html(variant.categoryName)}</i>)\n\n`;
    if (!helpers.length) return text(`${intro}Nenhum colecionador possui este elemental com pedidos de ajuda ativos. 😔`, undefined, { action: 'replace' });
    const names = helpers.map((helper) => {
      if (!helper.mentions) return `• <b>${html(helper.name)}</b>`;
      return `• ${helper.username ? `@${html(helper.username)}` : mention(helper.telegramId, helper.name)}`;
    });
    return text(`${intro}Estes colecionadores possuem o elemental e aceitam pedidos de ajuda:\n\n${names.join('\n')}\n\n`
      + '<blockquote>⚠️ <b>Não chame os membros no privado</b> para pedir um elemental, a menos que a pessoa autorize aqui no grupo.</blockquote>\n\n'
      + '<i>Responda uma mensagem de quem te ajudar com /agradecer para registrar o ato!</i>', undefined, { action: 'replace' });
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
    return text(`🤝 <b>Agradecimento para ${html(thanks.helperName)}</b>\n\nEscolha a categoria dos elementais que você recebeu:`, [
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
    const title = `${categoryEmoji(variants[0].categoryCode)} <b>${html(variants[0].categoryName)}</b>`;
    return text(`${title}\n\nMarque quais elementais <b>${html(thanks.helperName)}</b> te ajudou a conseguir:`, [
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

  async finishThanks(session: Session): Promise<Reply> {
    const { helperName } = await this.catalog.thanks(session.userId, session.communityId);
    const { total, added } = await this.catalog.finishThanks(session.userId, session.communityId);
    const result = added
      ? `🌟 <b>${added} novo(s) elemental(is)</b> entraram na coleção de ${session.name}!`
      : `ℹ️ <i>Todos os elementais marcados já estavam na coleção de ${session.name}.</i>`;
    return withAnswer(text(
      `🎉 <b>Agradecimento Registrado!</b>\n\n${session.name} conseguiu <b>${total} elemental(is)</b> com a ajuda de <b>${html(helperName)}</b>.\n\n`
        + `${result}\n\nObrigado por fortalecer a comunidade! 🛡️`), 'Agradecimento registrado!');
  }

  // Grupo ------------------------------------------------------------------------------------------------------

  async guardians(session: Session): Promise<Reply> {
    this.requireGroup(session, '⚠️ O ranking de guardiões é exclusivo para grupos. Use este comando no seu grupo de colecionadores!');
    const rows = await this.catalog.guardians(session.communityId!);
    if (!rows.length) {
      return text('🛡️ <b>Guardiões dos Elementais</b>\n\nAinda não há registros de ajudas neste grupo.\n'
        + 'Responda a quem te ajudou com /agradecer para começar a movimentar a comunidade!');
    }
    const lines = rows.map((row, index) => `${medal(index)} <b>${html(row.name)}</b> — ${row.helps} ajuda(s)`);
    return text(`🛡️ <b>Guardiões dos Elementais - Top Ajudantes</b>\n\n${lines.join('\n')}`);
  }

  async diary(session: Session): Promise<Reply> {
    this.requireGroup(session, '⚠️ O diário de atividades é exclusivo para grupos. Use este comando no seu grupo de colecionadores!');
    const rows = await this.catalog.diary(session.communityId!);
    if (!rows.length) return text('📰 <b>Diário da Comunidade</b>\n\nNenhuma atividade recente encontrada.\nAs marcações dos membros do grupo aparecerão aqui!');
    const lines = rows.map((row) => `• [${row.time}] <b>${html(row.name)}</b> obteve <b>${html(row.spriteName)}</b> (<i>${html(row.categoryName)}</i>)`);
    return text(`📰 <b>Diário da Comunidade - Últimas Marcações</b>\n\n${lines.join('\n')}`);
  }

  private confirmHelp(session: Session, variant: Variant): Promise<Reply> {
    const owner = session.context.telegramUserId;
    return this.images.card(session, variant, 'ajuda', {
      ...PERSONAL,
      caption: `❓ <i>É este o elemental que você está procurando?</i>\n\n${variantCaption(variant)}`,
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
