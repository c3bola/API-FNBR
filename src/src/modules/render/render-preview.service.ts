import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../../shared/http';
import { ElementalCatalog, Variant } from '../fortme/elementals/elemental.catalog';
import { cardPayload } from '../fortme/elementals/elemental.images';
import { mosaicPayload } from '../fortme/elementals/mosaic-payload';
import { checkCanvas, renderService } from './render.service';

export interface PreviewInput {
  width: number; height: number; canvas: object;
  scenario?: { items?: number; ownedPercent?: number; isSingle?: boolean; variantId?: number };
}

const NOBODY = '00000000-0000-0000-0000-000000000000';
const COLLECTOR = 'Colecionador';
const WAIT_MS = 25_000;
const POLL_MS = 250;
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
    await pool.query(`DELETE FROM bot_engine.tb_render_preview WHERE created_at < NOW() - INTERVAL '5 minutes'`);
    const created = await pool.query(
      `INSERT INTO bot_engine.tb_render_preview (kind, width, height, canvas_json, payload) VALUES ($1, $2, $3, $4::jsonb, $5::jsonb) RETURNING id_preview AS id`,
      [baseCode === 'elemental_mosaic' ? 'mosaic' : 'card', width, height, json, JSON.stringify(payload)]);
    const { image, cellSize } = await this.wait(created.rows[0].id);
    const warnings: string[] = [];
    if (width + height > MAX_SIDES) warnings.push('A soma da largura com a altura passa de 10.000 pixels, o limite do Telegram.');
    if (Math.max(width / height, height / width) > MAX_RATIO) warnings.push('A imagem é comprida demais: o Telegram aceita um lado até 20 vezes maior que o outro.');
    if (cellSize !== null && cellSize < MIN_CELL) warnings.push(`Cada elemental fica com ${cellSize} pixels e pode ficar ilegível no celular. Aumente a área da grade ou a largura da imagem.`);
    return { image: `data:image/${image[0] === 0x89 ? 'png' : 'jpeg'};base64,${image.toString('base64')}`, width, height, sizeBytes: image.length, warnings };
  }

  private async wait(id: string): Promise<{ image: Buffer; cellSize: number | null }> {
    const deadline = Date.now() + WAIT_MS;
    try {
      while (Date.now() < deadline) {
        const row = (await pool.query(
          'SELECT status, image, cell_size AS "cellSize", error_message AS error FROM bot_engine.tb_render_preview WHERE id_preview = $1', [id])).rows[0];
        if (row?.status === 'done') return row;
        if (row?.status === 'failed') throw new HttpError(409, `Não foi possível desenhar: ${row.error}`);
        await new Promise((resolve) => { setTimeout(resolve, POLL_MS); });
      }
      throw new HttpError(503, 'O serviço que desenha as imagens não respondeu. Confira se o image-worker está ligado.');
    } finally {
      await pool.query('DELETE FROM bot_engine.tb_render_preview WHERE id_preview = $1', [id]);
    }
  }

  private async sample(botId: string, baseCode: string, scenario: NonNullable<PreviewInput['scenario']>): Promise<object> {
    if (baseCode === 'fortme_skin') {
      return { fields: { 'skin.command': 'FORTME DO DIA', 'skin.name': 'Cavaleiro Negro', 'skin.text': 'Sua skin do dia na comunidade FNBR!' }, images: { 'skin.image': await this.skin() } };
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
    if (baseCode !== 'elemental_mosaic') {
      return cardPayload(variants.find((variant) => variant.id === scenario.variantId) ?? variants.find((variant) => variant.imageUrl) ?? variants[0]);
    }
    const chosen = scenario.isSingle ? variants.filter((variant) => variant.spriteId === variants[0].spriteId) : pick(variants, scenario.items ?? variants.length);
    const owned = Math.round((chosen.length * (scenario.ownedPercent ?? 60)) / 100);
    return mosaicPayload(botId, chosen.map((variant, index) => ({ ...variant, isOwned: index < owned, isDominated: index < owned / 3 })),
      { single: Boolean(scenario.isSingle), isMissing: false, collector: COLLECTOR });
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
