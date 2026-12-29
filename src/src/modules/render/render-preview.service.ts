import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../../shared/http';
import { ElementalCatalog, Variant } from '../fortme/elementals/elemental.catalog';
import { cardPayload } from '../fortme/elementals/elemental.images';
import { mosaicPayload } from '../fortme/elementals/mosaic-payload';
import { isRarityKey, rarityArt, RARITY_LABELS, RarityKey } from '../cosmetics/rarity-art';
import { combosService } from '../combos/combos.service';
import { COLLECTION_THEMES, collectionPayload, collectionSeason } from '../elementario/collection-image';
import { cardPayload as fortcardsPayload, findCards, tradePayload, Card } from '../fortcards/fortcards.cards';
import { readSettings } from '../fortcards/fortcards.config';
import { lojafortniteSample } from '../lojafortnite/lojafortnite.sample';
import { itemShopClient } from '../lojarl/itemshop.client';
import { buildItemCardPayload, buildShopMosaicPayload, sampleItemPayload, sampleShopPayload } from '../lojarl/lojarl.render';
import { AWARDS_LOGO } from './awards-card.template';
import { drawImage } from './render-queue';
import { checkCanvas, renderService } from './render.service';

export interface PreviewInput {
  width: number; height: number; canvas: object;
  scenario?: { items?: number; ownedPercent?: number; isSingle?: boolean; variantId?: number; rarity?: string; theme?: string };
}

const NOBODY = '00000000-0000-0000-0000-000000000000';
const COLLECTOR = 'Colecionador';
/** Limites do sendPhoto: https://core.telegram.org/bots/api#sendphoto. O tamanho em bytes já é tratado pelo worker. */
const MAX_SIDES = 10_000;
const MAX_RATIO = 20;
const MIN_CELL = 56;

/**
 * Prévia desenhada pelo image-worker, com o mesmo código das imagens enviadas. Usa artes reais do catálogo e uma coleção inventada:
 * nada sai para o Telegram, nada conta como uso e nenhum dado de membro aparece.
 */
class RenderPreviewService {
  async render(templateId: string, input: PreviewInput) {
    const { width, height, canvas, scenario = {} } = input;
    const { botId, baseCode } = await renderService.get(templateId);
    const json = await checkCanvas(canvas);
    const payload = await this.sample(botId, baseCode, scenario);
    const kind = ['elemental_mosaic', 'elementario_collection', 'lojarl_shop', 'lojafn_loja', 'lojafn_previsao'].includes(baseCode) ? 'mosaic' : 'card';
    const { image, cellSize } = await drawImage({ kind, width, height, canvas: json, payload });
    const warnings: string[] = [];
    if (width + height > MAX_SIDES) warnings.push('A soma da largura com a altura passa de 10.000 pixels, o limite do Telegram.');
    if (Math.max(width / height, height / width) > MAX_RATIO) warnings.push('A imagem é comprida demais: o Telegram aceita um lado até 20 vezes maior que o outro.');
    if (cellSize !== null && cellSize < MIN_CELL) warnings.push(`Cada elemental fica com ${cellSize} pixels e pode ficar ilegível no celular. Aumente a área da grade ou a largura da imagem.`);
    return { image: `data:image/${image[0] === 0x89 ? 'png' : 'jpeg'};base64,${image.toString('base64')}`, width, height, sizeBytes: image.length, warnings };
  }

  private async sample(botId: string, baseCode: string, scenario: NonNullable<PreviewInput['scenario']>): Promise<object> {
    const rarity: RarityKey = isRarityKey(scenario.rarity) ? scenario.rarity : 'Epic';
    if (baseCode === 'skin_combo') {
      const payload = await combosService.samplePayload();
      return { ...payload, variant: rarity, fields: { ...payload.fields, 'combo.rarity': RARITY_LABELS[rarity].toUpperCase() }, images: { ...payload.images, 'combo.background': rarityArt(rarity).background } };
    }
    if (baseCode === 'fortme_skin') {
      const { background, frame, gradient } = rarityArt(rarity);
      return {
        fields: { 'skin.command': 'FORTME DO DIA', 'skin.name': 'Cavaleiro Negro', 'skin.text': 'Sua skin do dia na comunidade FNBR!', 'skin.season': 'C1\nT2' },
        images: { 'skin.image': await this.skin(), 'skin.background': background, 'skin.frame': frame, 'skin.gradient': gradient }, variant: rarity,
      };
    }
    if (baseCode === 'fortcards_card') {
      const [card] = await this.fortcards();
      return fortcardsPayload({ ...card, rarity, series: null }, (await readSettings()).signature);
    }
    if (baseCode === 'fortcards_trade') {
      const [give, ...others] = await this.fortcards(4);
      const last = others.pop() ?? give;
      return tradePayload([give, ...others], [last]);
    }
    if (baseCode.startsWith('lojafn_')) return lojafortniteSample(baseCode);
    if (baseCode === 'lojarl_shop') {
      const live = await itemShopClient.shop().catch(() => null);
      if (live?.data?.sections?.length) return buildShopMosaicPayload(live.data, live.meta, 0).payload;
      return sampleShopPayload();
    }
    if (baseCode === 'lojarl_item') {
      const live = await itemShopClient.shop().catch(() => null);
      const firstSection = live?.data?.sections?.find((s) => s.items.length > 0);
      const firstItem = firstSection?.items[0];
      if (firstSection && firstItem) return buildItemCardPayload(firstItem, firstSection.title, live?.meta);
      return sampleItemPayload();
    }
    if (baseCode === 'awards_skin') {
      const skin = await pool.query(
        `SELECT c.name, c.featured_url AS url FROM cosmetics.tb_cosmetic c JOIN cosmetics.tb_cosmetic_type t ON t.id_type = c.fk_id_type
         WHERE t.code = 'outfit' AND c.featured_url IS NOT NULL ORDER BY c.added_at DESC NULLS LAST LIMIT 1`);
      return { fields: { 'awards.name': String(skin.rows[0]?.name ?? 'Cavaleiro Negro').toLocaleUpperCase('pt-BR') },
        images: { 'awards.skin': skin.rows[0]?.url ?? await this.skin(), 'awards.logo': AWARDS_LOGO } };
    }
    if (baseCode === 'tryhardme_card') {
      return { fields: { 'tryhard.percentage': '87% Try Hard', 'tryhard.banana': '13% Embananado', 'tryhard.user': COLLECTOR }, images: { 'tryhard.image': await this.skin() } };
    }
    if (baseCode === 'garden_cover') {
      const cover = await pool.query('SELECT source_url AS url FROM gamification.tb_elemental_cover WHERE source_url IS NOT NULL ORDER BY is_default DESC LIMIT 1');
      return {
        fields: { 'garden.user': COLLECTOR, 'garden.season': 'Temporada atual', 'garden.progress': '18/24', 'garden.stats': '18/24 · 10 dominados · 12 ajudas' },
        images: { 'garden.cover': cover.rows[0]?.url ?? null },
      };
    }
    const variants = await new ElementalCatalog().variants(NOBODY).catch(() => [] as Variant[]);
    if (!variants.length) throw new HttpError(409, 'Ative uma temporada com elementais para ver a prévia deste modelo.');
    if (!['elemental_mosaic', 'elementario_collection'].includes(baseCode)) {
      return cardPayload(variants.find((variant) => variant.id === scenario.variantId) ?? variants.find((variant) => variant.imageUrl) ?? variants[0]);
    }
    const chosen = scenario.isSingle ? variants.filter((variant) => variant.spriteId === variants[0].spriteId) : pick(variants, scenario.items ?? variants.length);
    const owned = Math.round((chosen.length * (scenario.ownedPercent ?? 60)) / 100);
    const collection = chosen.map((variant, index) => ({ ...variant, isOwned: index < owned, isDominated: index < owned / 3 }));
    if (baseCode === 'elementario_collection') {
      return collectionPayload(collection, (await collectionSeason(null))!, COLLECTOR, COLLECTION_THEMES.find((theme) => theme === scenario.theme));
    }
    return mosaicPayload(botId, collection,
      { single: Boolean(scenario.isSingle), isMissing: false, collector: COLLECTOR });
  }

  private async fortcards(limit = 1): Promise<Card[]> {
    const ids = await pool.query(`SELECT id_card AS id FROM gamification.tb_fortcards_card WHERE status = 'available' ORDER BY id_card LIMIT $1`, [limit]);
    const cards = [...(await findCards(ids.rows.map((row) => row.id))).values()];
    if (!cards.length) throw new HttpError(409, 'Libere ao menos um card do FortCards para ver a prévia deste modelo.');
    return cards;
  }

  private async skin(): Promise<string | null> {
    const result = await pool.query(
      `SELECT source_url AS url FROM gamification.tb_fortme_content WHERE source_url IS NOT NULL AND media_type = 'photo' ORDER BY created_at LIMIT 1`);
    return result.rows[0]?.url ?? null;
  }
}

/** Com mais itens que o catálogo, repete as artes. A ordem do catálogo mantém as categorias juntas. */
function pick(variants: Variant[], total: number): Variant[] {
  return Array.from({ length: total }, (_, index) => index % variants.length).sort((a, b) => a - b).map((index) => variants[index]);
}

export const renderPreviewService = new RenderPreviewService();
