import { Injectable } from '@nestjs/common';
import { button, close, columns, html, Keyboard, Notice, Reply, Session, text, withAnswer } from '../fortme.session';
import { categoryEmoji, ElementalCatalog, groupByCategory, UserConfig, Variant } from './elemental.catalog';
import { closeRow, ElementalImages, elementalValues } from './elemental.images';
import { say } from '../fortme.responses';

const MOSAIC_BUTTON = button('🖼️ Gerar imagem da coleção', 'el_updatemosaic');
/** Os menus são pessoais: nos grupos, só quem chamou enxerga. */
const PERSONAL = { ephemeral: true };

function bar(owned: number, total: number, size = 5): string {
  const filled = total ? Math.round((owned / total) * size) : 0;
  return '●'.repeat(filled) + '○'.repeat(size - filled);
}

function percent(owned: number, total: number): number {
  return total ? Math.round((owned / total) * 1000) / 10 : 0;
}

const owned = (variants: Variant[]) => variants.filter((variant) => variant.isOwned);

const progress = (count: number, total: number) => ({ bar: bar(count, total, 10), percent: percent(count, total), owned: count, total });
const spriteValues = (variants: Variant[]) => ({ elemental_name: html(variants[0].spriteName), owned: owned(variants).length, total: variants.length });

/** Coleção pessoal: menus, perfil, comparação e mosaicos. */
@Injectable()
export class ElementalService {
  constructor(private readonly catalog: ElementalCatalog, private readonly images: ElementalImages) {}

  // Menus ------------------------------------------------------------------------------------------------------

  modes(session: Session): Reply {
    return text(say(session, 'elementais'), [
      [button('📝 Ver como Lista (Múltipla Seleção)', 'el_mode_list')],
      [button('🖼️ Ver como Galeria (Detalhes e Imagens)', 'el_mode_gal')],
      [button('👾 Ver por Elemental', 'el_mode_spr')],
      closeRow(),
    ], PERSONAL);
  }

  async categories(session: Session, gallery: boolean): Promise<Reply> {
    const groups = groupByCategory(await this.catalog.variants(session.userId));
    if (!groups.length) throw new Notice('⚠️ Nenhum elemental foi liberado nesta temporada ainda.');
    const buttons = groups.map(([{ categoryId, categoryCode, categoryName }]) => button(
      `${categoryEmoji(categoryCode)} ${categoryName}`, gallery ? `el_gal_${categoryId}_0` : `el_cat_${categoryId}`));
    return text(say(session, gallery ? 'elementais/gallery' : 'elementais/list'), [
      ...columns(buttons, gallery ? 2 : 1),
      ...(gallery ? [] : [[MOSAIC_BUTTON]]),
      closeRow({ text: '🔙 Voltar aos Modos', data: 'el_mode_select' }),
    ], PERSONAL);
  }

  async category(session: Session, categoryId: number): Promise<Reply> {
    const variants = await this.catalog.variants(session.userId, { categoryId });
    if (!variants.length) throw new Notice('⚠️ Esta categoria não tem elementais nesta temporada.');
    const [{ categoryCode, categoryName }] = variants;
    return text(
      say(session, 'elementais/category', { category: `${categoryEmoji(categoryCode)} <b>${html(categoryName)}</b>`, total: variants.length, owned: owned(variants).length }),
      [
        ...variants.map((variant) => [
          button(variant.spriteName, `el_var_${variant.id}`),
          button(variant.isOwned ? '✅' : '☑️', `el_chk_${variant.id}_${categoryId}`),
          button(variant.isDominated ? '👑' : '➖', `el_dom_${variant.id}_${categoryId}`),
        ]),
        [MOSAIC_BUTTON],
        closeRow({ text: '⬅️ Categorias', data: 'el_mode_list' }),
      ], PERSONAL);
  }

  async toggleInCategory(session: Session, variantId: number, categoryId: number, domination: boolean): Promise<Reply> {
    const message = await this.toggle(session, variantId, domination);
    return withAnswer(await this.category(session, categoryId), message);
  }

  async gallery(session: Session, categoryId: number, index: number): Promise<Reply> {
    const variants = await this.catalog.variants(session.userId, { categoryId });
    const variant = variants[Math.min(index, variants.length - 1)];
    if (!variant) throw new Notice('⚠️ Esta categoria não tem elementais nesta temporada.');
    const position = variants.indexOf(variant);
    const last = variants.length - 1;
    const go = (label: string, target: number) =>
      button(label, target === position || target < 0 || target > last ? 'noop' : `el_gal_${categoryId}_${target}`);
    return this.images.card(session, variant, 'elementais', {
      ...PERSONAL,
      caption: say(session, 'elementais/card', elementalValues(variant)),
      keyboard: [
        [go('⏮️', 0), go('◀️', position - 1), button(`${position + 1}/${variants.length}`, 'noop'), go('▶️', position + 1), go('⏭️', last)],
        [
          button(variant.isOwned ? '❌ Remover' : '✅ Marcar Obtido', `el_galtog_${categoryId}_${position}_${variant.id}`),
          button(variant.isDominated ? '⬛ Remover Dominação' : '👑 Dominar', `el_galdom_${categoryId}_${position}_${variant.id}`),
        ],
        closeRow({ text: '⬅️ Voltar', data: 'el_mode_gal' }),
      ],
    });
  }

  async toggleInGallery(session: Session, categoryId: number, index: number, variantId: number, domination: boolean): Promise<Reply> {
    const message = await this.toggle(session, variantId, domination);
    return withAnswer(await this.gallery(session, categoryId, index), message);
  }

  async card(session: Session, variantId: number): Promise<Reply> {
    const variant = await this.catalog.variant(session.userId, variantId);
    return this.images.card(session, variant, 'elementais', {
      ...PERSONAL,
      caption: say(session, 'elementais/card', elementalValues(variant)),
      keyboard: [
        [button(variant.isOwned ? '❌ Remover da coleção' : '✅ Tenho este elemental!', `el_toggle_${variantId}`)],
        [button('⬅️ Voltar', `el_cat_${variant.categoryId}`)],
      ],
    });
  }

  async toggleInCard(session: Session, variantId: number): Promise<Reply> {
    const message = await this.toggle(session, variantId, false);
    return withAnswer(await this.card(session, variantId), message);
  }

  async sprites(session: Session): Promise<Reply> {
    const names = new Map((await this.catalog.variants(session.userId)).map((variant) => [variant.spriteId, variant.spriteName]));
    if (!names.size) throw new Notice('⚠️ Nenhum elemental foi liberado nesta temporada ainda.');
    const sorted = [...names].sort(([, first], [, second]) => first.localeCompare(second, 'pt-BR'));
    return text(say(session, 'elementais/sprites'), [
      ...columns(sorted.map(([id, name]) => button(`👾 ${name}`, `el_sp_${id}`))),
      closeRow({ text: '🔙 Voltar aos Modos', data: 'el_mode_select' }),
    ], PERSONAL);
  }

  async spriteVariants(session: Session, spriteId: number): Promise<Reply> {
    const variants = await this.spriteCollection(session, spriteId);
    return text(say(session, 'elementais/sprite', spriteValues(variants)), this.spriteKeyboard(variants), PERSONAL);
  }

  async toggleInSprite(session: Session, variantId: number, spriteId: number, domination: boolean): Promise<Reply> {
    const message = await this.toggle(session, variantId, domination);
    return withAnswer(await this.spriteVariants(session, spriteId), message);
  }

  async spriteMosaic(session: Session, spriteId: number): Promise<Reply> {
    const variants = await this.spriteCollection(session, spriteId);
    return this.images.mosaic(session, variants, 'elementais', {
      ...PERSONAL, single: true, keyboard: this.spriteKeyboard(variants),
      caption: say(session, 'elementais/mosaic', spriteValues(variants)),
    });
  }

  // Consultas --------------------------------------------------------------------------------------------------

  async sprite(session: Session): Promise<Reply> {
    const { argument } = session;
    if (!argument) return text(say(session, 'sprite/usage'));
    const found = await this.catalog.variants(session.userId, { name: argument });
    if (!found.length) return text(say(session, 'sprite/notfound', { search: html(argument) }));
    const exact = found.find((variant) => variant.spriteName.toLowerCase() === argument.toLowerCase()) ?? found[0];
    return this.spriteCard(session, exact.id);
  }

  async spriteCard(session: Session, variantId: number): Promise<Reply> {
    const variant = await this.catalog.variant(session.userId, variantId);
    const others = (await this.catalog.variants(session.userId, { spriteId: variant.spriteId })).filter(({ id }) => id !== variantId);
    return this.images.card(session, variant, 'sprite', {
      caption: say(session, 'sprite', elementalValues(variant)),
      keyboard: columns(others.map((item) => button(`${categoryEmoji(item.categoryCode)} ${item.categoryName}`, `el_spvar_${item.id}`))),
    });
  }

  async collection(session: Session, missingOnly: boolean): Promise<Reply> {
    const all = await this.catalog.variants(session.userId);
    const { variants, names, ignored, single } = this.filter(all, session.argument);
    const filter = names.length ? ` (${names.map(html).join(', ')})` : '';
    const ignoredWords = ignored.length ? `<tg-spoiler>Ignorados: ${ignored.map(html).join(', ')}</tg-spoiler>` : '';
    const label = ([{ categoryCode, categoryName }]: Variant[]) => `${categoryEmoji(categoryCode)} <b>${html(categoryName)}</b>`;

    if (missingOnly) {
      const missing = variants.filter((variant) => !variant.isOwned);
      if (!missing.length) return this.complete(session, names);
      const lines = groupByCategory(missing).map((items) => `${label(items)}: <i>Faltam ${items.length}</i>`);
      return this.images.mosaic(session, missing, 'faltam', {
        single,
        caption: say(session, 'faltam', { filter, categories: lines.join('\n'), total: missing.length, ignored: ignoredWords }),
      });
    }
    if (!owned(all).length) return text(say(session, 'colecao/empty'));
    const lines = groupByCategory(variants).map((items) =>
      `${label(items)}  ${bar(owned(items).length, items.length)}  <i>${owned(items).length}/${items.length}</i>`);
    return this.images.mosaic(session, variants, 'colecao', {
      single, caption: say(session, 'colecao', { filter, categories: lines.join('\n'), total: owned(variants).length, ignored: ignoredWords }),
    });
  }

  ignoreMosaic(): Reply {
    return close('Sem problemas! Veja a coleção atualizada com /colecao depois.');
  }

  async statistics(session: Session, fromProfile: boolean): Promise<Reply> {
    const variants = await this.catalog.variants(session.userId);
    const total = owned(variants).length;
    const lines = groupByCategory(variants).map((items) => {
      const count = owned(items).length;
      return `${categoryEmoji(items[0].categoryCode)} ${html(items[0].categoryName)}: ${count}/${items.length} (${Math.round(percent(count, items.length))}%)`;
    });
    return text(
      say(session, 'estatisticas', { ...progress(total, variants.length), categories: lines.join('\n') }),
      fromProfile ? [[button('⬅️ Voltar ao Perfil', 'el_perfil')]] : undefined);
  }

  async profile(session: Session): Promise<Reply> {
    const [variants, config] = await Promise.all([this.catalog.variants(session.userId), this.catalog.config(session.userId)]);
    const total = owned(variants).length;
    const state = (enabled: boolean) => enabled ? '✅ Aceita' : '❌ Recusa';
    return text(
      say(session, 'perfil', {
        ...progress(total, variants.length), handle: session.context.username ? ` · @${html(session.context.username)}` : '',
        help: state(config.help), dm: state(config.dm), mentions: state(config.mentions),
      }),
      [[button('📊 Estatísticas', 'el_stats'), button('⚙️ Configurações', 'el_config')], [MOSAIC_BUTTON], closeRow()]);
  }

  async settings(session: Session): Promise<Reply> {
    const config = await this.catalog.config(session.userId);
    const options: [keyof UserConfig, string, string][] = [
      ['help', 'Pedidos de ajuda', 'Aceitar pedidos de ajuda'],
      ['dm', 'Mensagens privadas', 'Permitir mensagens privadas'],
      ['mentions', 'Marcação no grupo', 'Permitir marcação no grupo'],
      ['ranking', 'Ranking da comunidade', 'Participar do ranking'],
    ];
    const summary = options.map(([key, title]) => `• ${title}: <b>${config[key] ? 'Ativado' : 'Desativado'}</b>`).join('\n');
    return text(say(session, 'configsprites', { options: summary }), [
      ...options.map(([key, , label]) => [button(`${config[key] ? '✅' : '❌'} ${label}`, `el_cfg_${key}`)]),
      closeRow({ text: '⬅️ Voltar ao Perfil', data: 'el_perfil' }),
    ]);
  }

  async toggleSetting(session: Session, setting: keyof UserConfig): Promise<Reply> {
    await this.catalog.toggleConfig(session.userId, setting);
    return withAnswer(await this.settings(session), '✅ Preferência salva.');
  }

  async compare(session: Session, target: { userId: string; name: string } | null): Promise<Reply> {
    if (!target) {
      const username = session.argument.replace(/^@/, '');
      if (!username) return text(say(session, 'comparar/usage'));
      const found = await this.catalog.findUser(username);
      if (!found) return text(say(session, 'comparar/notfound', { search: html(username) }));
      return this.compare(session, found);
    }
    if (target.userId === session.userId) throw new Notice('⚠️ Você não pode comparar a coleção com você mesmo!');
    const [mine, theirs] = await Promise.all([this.catalog.variants(session.userId), this.catalog.variants(target.userId)]);
    const mineIds = new Set(owned(mine).map(({ id }) => id));
    const theirIds = owned(theirs).map(({ id }) => id);
    const common = theirIds.filter((id) => mineIds.has(id)).length;
    return text(say(session, 'comparar', {
      other: html(target.name), mine: mineIds.size, theirs: theirIds.length, total: mine.length,
      mine_percent: percent(mineIds.size, mine.length), theirs_percent: percent(theirIds.length, mine.length),
      common, only_mine: mineIds.size - common, only_theirs: theirIds.length - common,
    }));
  }

  private complete(session: Session, names: string[]): Reply {
    return text(names.length ? say(session, 'faltam/complete_filter', { filter: names.map(html).join(', ') }) : say(session, 'faltam/complete'));
  }

  private async toggle(session: Session, variantId: number, domination: boolean): Promise<string> {
    if (domination) return await this.catalog.toggleDominated(session.userId, variantId) ? '👑 Elemental dominado!' : '⬛ Marcação removida.';
    return await this.catalog.toggleOwned(session.userId, variantId, session.communityId) ? '✅ Adicionado à coleção!' : '❌ Removido da coleção.';
  }

  private async spriteCollection(session: Session, spriteId: number): Promise<Variant[]> {
    const variants = await this.catalog.variants(session.userId, { spriteId });
    if (!variants.length) throw new Notice('⚠️ Este elemental não tem cartas nesta temporada.');
    return variants;
  }

  private spriteKeyboard(variants: Variant[]): Keyboard {
    const { spriteId } = variants[0];
    return [
      ...variants.map((variant) => [
        button(`${categoryEmoji(variant.categoryCode)} ${variant.categoryName}`, `el_var_${variant.id}`),
        button(variant.isOwned ? '✅' : '☑️', `el_stog_${variant.id}_${spriteId}`),
        button(variant.isDominated ? '👑' : '➖', `el_sdom_${variant.id}_${spriteId}`),
      ]),
      [button('🖼️ Gerar imagem', `el_supd_${spriteId}`)],
      closeRow({ text: '⬅️ Voltar', data: 'el_mode_spr' }),
    ];
  }

  /** Cada palavra pode ser uma categoria ou um elemental; categorias e elementais juntos se cruzam. */
  private filter(variants: Variant[], argument: string): { variants: Variant[]; names: string[]; ignored: string[]; single: boolean } {
    const words = [...new Set(argument.toLowerCase().split(/\s+/).filter(Boolean))];
    if (!words.length) return { variants, names: [], ignored: [], single: false };
    const categories = new Map<number, string>();
    const sprites = new Map<number, string>();
    const ignored = words.filter((word) => {
      let matched = false;
      for (const variant of variants) {
        if (variant.categoryCode.includes(word) || variant.categoryName.toLowerCase().includes(word)) {
          categories.set(variant.categoryId, variant.categoryName);
          matched = true;
        }
        if (variant.spriteSlug.includes(word) || variant.spriteName.toLowerCase().includes(word)) {
          sprites.set(variant.spriteId, variant.spriteName);
          matched = true;
        }
      }
      return !matched;
    });
    if (ignored.length === words.length) throw new Notice(`❌ Nenhum filtro válido encontrado para: ${words.join(', ')}.`);
    const filtered = variants.filter((variant) =>
      (!categories.size || categories.has(variant.categoryId)) && (!sprites.size || sprites.has(variant.spriteId)));
    if (!filtered.length) throw new Notice('❌ Nenhum elemental combina com todos esses filtros.');
    return { variants: filtered, names: [...categories.values(), ...sprites.values()], ignored, single: sprites.size === 1 && !categories.size };
  }
}
