import { Injectable } from '@nestjs/common';
import { pool } from '../../../infra/database/postgres.config';
import { contentsService, slugify } from '../../contents/contents.service';
import { MOSAIC_KEYS, MOSAIC_PROPERTIES, mosaicTheme, MosaicTheme } from '../../render/mosaic-theme';
import { button, columns, html, logMessage, markup, Notice, Reply, Session, text, withAnswer } from '../fortme.session';
import { ElementalCatalog } from './elemental.catalog';
import { closeRow, ElementalImages } from './elemental.images';

const COLOR_COLUMNS: Record<string, string> = {
  cor_borda: 'border_color', cor_card: 'card_color', cor_painel: 'panel_color', cor_progresso: 'progress_color',
};

/** Temporadas, cadastro de elementais e aparência dos mosaicos. O acesso é conferido antes, em FortmeService. */
@Injectable()
export class ElementalAdmin {
  constructor(private readonly catalog: ElementalCatalog, private readonly images: ElementalImages) {}

  // Temporadas -------------------------------------------------------------------------------------------------

  async addSeason(session: Session): Promise<Reply> {
    const [code, chapter, seasonNumber, ...name] = session.argument.split(/\s+/).filter(Boolean);
    if (!code || !name.length || !/^\d+$/.test(chapter) || !/^\d+$/.test(seasonNumber)) {
      return text('📝 <b>Como registrar uma nova temporada:</b>\n\nEla é ativada na hora e começa com todos os elementais no cofre.\n\n'
        + '<b>Formato:</b>\n<code>/addtemporada [CÓDIGO] [CAPÍTULO] [TEMPORADA] [NOME]</code>\n\n<b>Exemplo:</b>\n<code>/addtemporada C7T4 7 4 Assuma o controle</code>');
    }
    const season = await contentsService.createSeason({ code, name: name.join(' '), chapter: Number(chapter), seasonNumber: Number(seasonNumber) });
    return text(`🏆 <b>Temporada registrada com sucesso!</b>\n\n• ${html(season.code)} | Cap ${season.chapter} Temp ${season.seasonNumber}\n• Nome: ${html(season.name)}\n\n`
      + '🔒 <i>Todos os elementais foram para o cofre desta temporada. Libere-os em /configelemental.</i>');
  }

  async setSeason(session: Session): Promise<Reply> {
    if (!session.argument) {
      const seasons = await contentsService.seasons();
      const list = seasons.map((season) => `${season.isActive ? '🟢' : '⚫'} <code>${html(season.code)}</code> — ${html(season.name)}`).join('\n');
      return text(`Use <code>/settemporada [CÓDIGO]</code> para ativar uma temporada já cadastrada.\n\n${list || 'Nenhuma temporada cadastrada.'}`);
    }
    const season = await contentsService.activateSeasonByCode(session.argument.split(/\s+/)[0]);
    return text(`🏆 A temporada <b>${html(season.name)}</b> está ativa, com ${season.availableVariants} elemental(is) liberado(s).`);
  }

  async seasonMenu(): Promise<Reply> {
    const seasons = await contentsService.seasons();
    if (!seasons.length) return text('Nenhuma temporada cadastrada. Use /addtemporada para criar a primeira.');
    return text('⚙️ <b>Gestor de Temporadas e Cofre</b>\n\nSelecione a temporada que deseja configurar:', [
      ...seasons.map((season) => [button(`${season.isActive ? '🟢' : '⚫'} ${season.name}`, `cfg_season:${season.id}`)]), closeRow()]);
  }

  async seasonSprites(seasonId: number): Promise<Reply> {
    const [season, sprites] = await Promise.all([
      contentsService.season(seasonId),
      pool.query('SELECT id_elemental_sprite AS id, name FROM gamification.tb_elemental_sprite WHERE is_active ORDER BY name'),
    ]);
    return text(`👾 <b>${html(season.name)}</b>\n\nEscolha um elemental para liberar ou guardar as cartas dele nesta temporada:`, [
      ...columns(sprites.rows.map(({ id, name }) => button(`👾 ${name}`, `cfg_sprite:${seasonId}:${id}`))), closeRow({ text: '⬅️ Temporadas', data: 'cfg_seasons' })]);
  }

  async vault(seasonId: number, spriteId: number): Promise<Reply> {
    const { rows } = await pool.query(
      `SELECT v.id_elemental_variant AS id, s.name AS sprite, c.name AS category, COALESCE(sv.is_available, FALSE) AS available
       FROM gamification.tb_elemental_variant v
       JOIN gamification.tb_elemental_sprite s ON s.id_elemental_sprite = v.fk_id_sprite
       JOIN gamification.tb_elemental_category c ON c.id_elemental_category = v.fk_id_category
       LEFT JOIN gamification.tb_elemental_season_variant sv ON sv.fk_id_variant = v.id_elemental_variant AND sv.fk_id_season = $1
       WHERE v.fk_id_sprite = $2 AND v.is_active ORDER BY c.display_order, v.id_elemental_variant`, [seasonId, spriteId]);
    if (!rows.length) throw new Notice('⚠️ Este elemental não tem cartas ativas.');
    return text(`👾 <b>Cofre: ${html(rows[0].sprite)}</b>\n\nToque no status para liberar ou guardar a carta:`, [
      ...rows.map((row) => [
        button(`📁 ${row.category}`, 'noop'),
        button(row.available ? '🟢 Na temporada' : '🔴 No cofre', `cfg_vault:${seasonId}:${spriteId}:${row.id}:${row.available ? 0 : 1}`)]),
      closeRow({ text: '⬅️ Elementais', data: `cfg_season:${seasonId}` }),
    ]);
  }

  async setVault(seasonId: number, spriteId: number, variantId: number, available: boolean): Promise<Reply> {
    await contentsService.setSeasonVariant(seasonId, variantId, available);
    return withAnswer(await this.vault(seasonId, spriteId), available ? 'Liberado na temporada!' : 'Enviado para o cofre!');
  }

  // Cadastro ---------------------------------------------------------------------------------------------------

  /** A legenda da imagem respondida traz os dados. Repetir um elemental na mesma categoria atualiza a carta. */
  async addElemental(session: Session): Promise<Reply> {
    const caption = session.context.repliedText ?? '';
    const field = (name: string) => new RegExp(`^\\s*${name}:[ \\t]*(.+)$`, 'im').exec(caption)?.[1].trim();
    const [name, categoryName] = [field('Nome'), field('Categoria')];
    const imageUrl = session.context.repliedAssetUrl;
    if (!imageUrl || !name || !categoryName) {
      return text('📝 <b>Como registrar um elemental:</b>\n\n1. Envie a imagem (de preferência como <b>arquivo</b>) com a legenda:\n'
        + '<code>Nome: Moita\nCategoria: Básico\nLocal: No chão\nCusto: 0\nChance: 0\nDica: Gera um Arbusto...</code>\n\n'
        + '2. <b>Responda</b> a essa mensagem com <code>/addelemental</code>');
    }
    const number = (value: string | undefined, label: string, max: number) => {
      if (!value) return null;
      const parsed = Number(value.replace('%', '').replace(',', '.').trim());
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > max) throw new Notice(`❌ O campo "${label}" precisa ser um número válido.`);
      return parsed;
    };
    const summonCost = number(field('Custo'), 'Custo', 1_000_000_000);
    const dropChance = number(field('Chance'), 'Chance', 100);
    const category = (await contentsService.categories()).find((item) => [item.code, slugify(item.name)].includes(slugify(categoryName)));
    if (!category) throw new Notice(`❌ A categoria "${categoryName}" não existe.`);

    const existing = await pool.query('SELECT id_elemental_sprite AS id FROM gamification.tb_elemental_sprite WHERE slug = $1', [slugify(name)]);
    const current = existing.rows[0] ? await contentsService.elemental(existing.rows[0].id) : null;
    const variants = (current?.variants ?? []) as { categoryId: number; isActive: boolean; name: string; rarity: string | null }[];
    const isNew = !variants.some((variant) => variant.categoryId === category.id && variant.isActive);
    const saved = await contentsService.saveElemental(current?.id ?? null, {
      name, description: field('Dica') ?? current?.description ?? null, imageUrl: current?.imageUrl ?? null, isActive: true,
      variants: [
        ...variants.filter((variant) => variant.categoryId !== category.id),
        { categoryId: category.id, name: `${name} ${category.name}`, rarity: variants.find((variant) => variant.categoryId === category.id)?.rarity ?? null, location: field('Local') ?? null, summonCost: summonCost === null ? null : Math.round(summonCost), dropChance, imageUrl, isActive: true, isAvailable: true },
      ],
    }, session.userId);
    const variantId = saved.variants.find((variant: { categoryId: number; id: number }) => variant.categoryId === category.id).id as number;
    const season = await pool.query('SELECT name FROM gamification.tb_elemental_season WHERE is_active');
    const summary = `👤 <b>Nome:</b> ${html(name)}\n📂 <b>Categoria:</b> ${html(category.name)}`;
    return text(`✅ <b>Elemental ${isNew ? 'cadastrado' : 'atualizado'}!</b>\n\n${summary}\n🏆 <b>Temporada:</b> ${html(season.rows[0]?.name ?? 'nenhuma ativa')}\n\n`
      + '<i>O card é gerado no primeiro pedido, ou agora com /buildcards.</i>',
    season.rows[0] ? [this.visibilityRow(variantId, true)] : undefined,
    { directMessages: await logMessage(session.context.botId, 'elementais', `📊 <b>Elemental ${isNew ? 'novo' : 'atualizado'}</b>\n\n${summary}\n🛠️ <b>Por:</b> ${session.name}`, {
      type: 'photo', fileUrl: imageUrl, ...(season.rows[0] ? { replyMarkup: markup([this.visibilityRow(variantId, true)]) } : {}) }) });
  }

  async toggleVisibility(variantId: number): Promise<Reply> {
    const { id } = await this.catalog.season();
    const result = await pool.query(
      `UPDATE gamification.tb_elemental_season_variant SET is_available = NOT is_available, updated_at = NOW()
       WHERE fk_id_season = $1 AND fk_id_variant = $2 RETURNING is_available`, [id, variantId]);
    if (!result.rows[0]) throw new Notice('⚠️ Esta carta não faz parte da temporada ativa.');
    const isAvailable = result.rows[0].is_available as boolean;
    // Sem texto, o gateway troca apenas os botões da mensagem.
    return { status: 'ok', response: {
      type: 'none', replyMarkup: markup([this.visibilityRow(variantId, isAvailable)]),
      callbackAnswer: { text: isAvailable ? '✅ Liberado na temporada.' : '❌ Enviado para o cofre.' } } };
  }

  async buildCards(session: Session): Promise<Reply> {
    const words = session.argument.toLowerCase().split(/\s+/).filter(Boolean);
    const filter = words.filter((word) => word !== 'force').join(' ');
    let variants = await this.catalog.variants(session.userId);
    if (filter) variants = variants.filter((variant) => variant.categoryCode === slugify(filter) || variant.categoryName.toLowerCase() === filter);
    if (!variants.length) throw new Notice('❌ Nenhuma carta encontrada.');
    const result = await this.images.buildAll(session, variants, words.includes('force'));
    if (!result) throw new Notice('❌ Publique o modelo do card no painel antes de gerar as cartas.');
    return text(`⏳ <b>Geração de cartas</b>\n\n🆕 Na fila: ${result.queued}\n⏭️ Já prontas: ${result.ready}\n❌ Sem imagem original: ${result.skipped}\n\n`
      + '<i>As cartas passam por este chat por um instante, para o Telegram guardá-las, e são apagadas. Envie o comando de novo para ver o andamento.</i>');
  }

  // Mosaico ----------------------------------------------------------------------------------------------------

  async mosaicSettings(session: Session): Promise<Reply> {
    const [property, color, ...categoryWords] = session.argument.split(/\s+/).filter(Boolean);
    const categories = await contentsService.categories();
    if (!property) {
      const list = categories.map((category) => `${category.isActive ? '🔹' : '🔸 <i>(inativa)</i>'} ${html(category.name)}: <code>${html(category.code)}</code>`);
      return text('🎨 <b>Aparência do Mosaico</b>\n\nToque no <b>nome</b> para ver o que cada ajuste faz e use ➕ e ➖ para alterar.\n\n'
        + '<b>Cores:</b> <code>/configmosaico [cor] [#RRGGBB] [categoria]</code>\nSem a categoria, vale para todas.\n'
        + `${Object.keys(COLOR_COLUMNS).map((key) => `• ${key}`).join('\n')}\n\n<b>Categorias:</b>\n${list.join('\n')}`, this.themeKeyboard(await this.theme(session)));
    }
    const column = COLOR_COLUMNS[property.toLowerCase()];
    if (!column) throw new Notice(`❌ A cor "${property}" não existe. Use: ${Object.keys(COLOR_COLUMNS).join(', ')}.`);
    if (!/^#[0-9a-f]{6}$/i.test(color ?? '')) throw new Notice('❌ Informe a cor no formato #RRGGBB.');
    const code = slugify(categoryWords.join(' '));
    // `column` vem da lista fechada acima, nunca do usuário: pode compor o SQL.
    const updated = await pool.query(
      `UPDATE gamification.tb_elemental_category SET ${column} = $1, updated_at = NOW() WHERE $2 = '' OR code = $2`, [color.toUpperCase(), code]);
    if (!updated.rowCount) throw new Notice(`❌ A categoria "${code}" não existe.`);
    return text(`✅ <b>${html(property.toLowerCase())}</b> alterada para <b>${color.toUpperCase()}</b> em ${code ? `<b>${html(code)}</b>` : 'todas as categorias'}.`);
  }

  async adjustMosaic(session: Session, key: string, direction: number): Promise<Reply> {
    const property = MOSAIC_PROPERTIES[key as keyof MosaicTheme];
    if (!property) throw new Notice('❌ Ajuste desconhecido.');
    if (!direction) return { status: 'ok', response: { type: 'none', callbackAnswer: { text: `ℹ️ ${property.label}\n\n${property.description}`, showAlert: true } } };
    const current = await this.theme(session);
    const theme = mosaicTheme({ ...current, [key]: current[key as keyof MosaicTheme] + direction * property.step });
    await pool.query(
      `UPDATE bot_engine.tb_bot SET config_data = jsonb_set(config_data, '{mosaic}', $2::jsonb), updated_at = NOW() WHERE id_bot = $1`,
      [session.context.botId, JSON.stringify(theme)]);
    return { status: 'ok', response: {
      type: 'none', replyMarkup: markup(this.themeKeyboard(theme)), callbackAnswer: { text: `${property.label}: ${theme[key as keyof MosaicTheme]}` } } };
  }

  private async theme(session: Session): Promise<MosaicTheme> {
    const result = await pool.query('SELECT config_data->\'mosaic\' AS mosaic FROM bot_engine.tb_bot WHERE id_bot = $1', [session.context.botId]);
    return mosaicTheme(result.rows[0]?.mosaic);
  }

  private themeKeyboard(theme: MosaicTheme) {
    return [
      ...MOSAIC_KEYS.map((key) => [button('➖', `ui_dec_${key}`), button(`${MOSAIC_PROPERTIES[key].label}: ${theme[key]}`, `ui_info_${key}`), button('➕', `ui_inc_${key}`)]),
      closeRow(),
    ];
  }

  private visibilityRow(variantId: number, isAvailable: boolean) {
    return [button('Visibilidade', 'noop'), button(isAvailable ? '✅ Ativo' : '❌ Inativo', `adm_el_logtog_${variantId}`)];
  }
}
