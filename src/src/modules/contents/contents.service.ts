import { PoolClient } from 'pg';
import { pool } from '../../infra/database/postgres.config';
import { Queryable, transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { resolveImageField } from '../../shared/storage/image-store';
import { normalizeSeasonMosaic, SeasonMosaicConfig } from './season-mosaic';

export interface VariantInput {
  id?: number; categoryId: number; name: string; rarity?: string | null; location?: string | null; summonCost?: number | null; dropChance?: number | null;
  imageUrl?: string | null; isActive?: boolean; isAvailable?: boolean;
}
export interface ElementalInput { name: string; slug?: string; description?: string | null; imageUrl?: string | null; isActive?: boolean; variants: VariantInput[] }
interface SkinInput {
  feature: string; name: string; text?: string; tag?: string | null; mediaType?: string; imageUrl?: string | null; telegramFileId?: string | null; isActive?: boolean;
}
interface CategoryInput {
  code: string; name: string; description?: string | null; backgroundUrl?: string | null; cardColor?: string | null; panelColor?: string | null;
  borderColor?: string | null; progressColor?: string | null; displayOrder?: number; isActive?: boolean;
}

interface SeasonInput {
  name: string;
  chapter?: number | null;
  seasonNumber?: number | null;
  description?: string | null;
  themeColor?: string | null;
  imageUrl?: string | null;
  mosaicConfig?: Partial<SeasonMosaicConfig> | null;
}

interface CreateSeasonInput extends SeasonInput {
  code: string;
  activate?: boolean;
}

interface BulkSeasonVariantsInput {
  seasonIds: number[];
  variantIds: number[];
  isAvailable: boolean;
}

interface ScheduleActivationInput {
  title?: string | null;
  seasonIds: number[];
  variantIds: number[];
  isAvailable: boolean;
  scheduledFor: string;
}

const CATEGORY = `
  id_elemental_category AS id, code, name, description, background_url AS "backgroundUrl", card_color AS "cardColor", panel_color AS "panelColor",
  border_color AS "borderColor", progress_color AS "progressColor", display_order AS "displayOrder", is_active AS "isActive"`;

const SEASONS = `
  SELECT s.id_season AS id, s.code, s.name, s.chapter, s.season_number AS "seasonNumber", s.description, s.theme_color AS "themeColor",
         s.image_url AS "imageUrl", s.mosaic_config AS "mosaicConfig", s.is_active AS "isActive",
         (SELECT COUNT(*)::int FROM gamification.tb_elemental_season_variant sv
          JOIN gamification.tb_elemental_variant v ON v.id_elemental_variant = sv.fk_id_variant AND v.is_active
          WHERE sv.fk_id_season = s.id_season AND sv.is_available) AS "availableVariants"
  FROM gamification.tb_elemental_season s`;

function formatSeason<T extends { mosaicConfig?: unknown }>(row: T): T & { mosaicConfig: SeasonMosaicConfig } {
  return { ...row, mosaicConfig: normalizeSeasonMosaic(row.mosaicConfig) };
}

function uniquePositiveInts(values: number[], label: string): number[] {
  const unique = [...new Set((values ?? []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!unique.length) throw new HttpError(400, `Selecione ao menos um ${label}.`);
  return unique;
}

export function slugify(value: string): string {
  return value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50);
}

class ContentsService {
  async list(type?: string) {
    const result = await pool.query(
      `SELECT * FROM (
         SELECT s.id_elemental_sprite::text AS id, 'elemental' AS type, s.name,
                (SELECT STRING_AGG(c.name, ', ' ORDER BY c.display_order) FROM gamification.tb_elemental_variant v
                 JOIN gamification.tb_elemental_category c ON c.id_elemental_category = v.fk_id_category
                 WHERE v.fk_id_sprite = s.id_elemental_sprite AND v.is_active) AS category,
                s.is_active AS "isActive",
                COALESCE(s.image_url, (SELECT v.image_url FROM gamification.tb_elemental_variant v
                                       WHERE v.fk_id_sprite = s.id_elemental_sprite AND v.image_url IS NOT NULL ORDER BY v.display_order, v.id_elemental_variant LIMIT 1)) AS "imageUrl",
                s.telegram_file_id IS NOT NULL AS "hasTelegramMedia",
                (SELECT COUNT(*)::int FROM gamification.tb_elemental_variant v WHERE v.fk_id_sprite = s.id_elemental_sprite AND v.is_active) AS "variationCount"
         FROM gamification.tb_elemental_sprite s
         UNION ALL
         SELECT c.id_content::text, 'skin', c.name, f.name, c.status = 'active', c.source_url, c.telegram_file_id IS NOT NULL, 1
         FROM gamification.tb_fortme_content c JOIN gamification.tb_fortme_feature f ON f.id_feature = c.fk_id_feature WHERE c.status <> 'deleted'
       ) contents WHERE $1::text IS NULL OR type = $1 ORDER BY type, name`, [type ?? null]);
    return result.rows;
  }

  async elemental(id: number, db: Queryable = pool) {
    const result = await db.query(
      `SELECT s.id_elemental_sprite AS id, s.name, s.slug, s.description, s.image_url AS "imageUrl", s.is_active AS "isActive",
              (SELECT COALESCE(json_agg(json_build_object(
                        'id', v.id_elemental_variant, 'categoryId', c.id_elemental_category, 'categoryName', c.name, 'name', v.name, 'rarity', v.rarity, 'location', v.location,
                        'summonCost', v.summon_cost, 'dropChance', v.drop_chance, 'imageUrl', v.image_url, 'isActive', v.is_active,
                        'isAvailable', COALESCE(sv.is_available, FALSE)) ORDER BY c.display_order, v.id_elemental_variant), '[]'::json)
               FROM gamification.tb_elemental_variant v
               JOIN gamification.tb_elemental_category c ON c.id_elemental_category = v.fk_id_category
               LEFT JOIN gamification.tb_elemental_season_variant sv ON sv.fk_id_variant = v.id_elemental_variant
                 AND sv.fk_id_season = (SELECT id_season FROM gamification.tb_elemental_season WHERE is_active)
               WHERE v.fk_id_sprite = s.id_elemental_sprite) AS variants
       FROM gamification.tb_elemental_sprite s WHERE s.id_elemental_sprite = $1`, [id]);
    if (!result.rows[0]) throw new HttpError(404, 'Elemental não encontrado.');
    return result.rows[0];
  }

  async saveElemental(id: number | null, input: ElementalInput, userId: string | null) {
    const categories = input.variants.map((variant) => variant.categoryId);
    if (new Set(categories).size !== categories.length) throw new HttpError(400, 'Cada categoria pode aparecer uma única vez no elemental.');
    const slug = slugify(input.slug || input.name);
    if (!slug) throw new HttpError(400, 'O nome do elemental precisa ter letras ou números.');
    const imageUrl = await resolveImageField(input.imageUrl, userId) ?? null;
    const images = await Promise.all(input.variants.map((variant) => resolveImageField(variant.imageUrl, userId)));
    return transaction(async (client) => {
      const sprite = id === null
        ? await client.query(
          `INSERT INTO gamification.tb_elemental_sprite (slug, name, description, image_url, is_active) VALUES ($1, $2, $3, $4, $5) RETURNING id_elemental_sprite`,
          [slug, input.name, input.description ?? null, imageUrl, input.isActive ?? true])
        // Trocar a imagem descarta o file_id antigo; manter a mesma preserva o envio rápido.
        : await client.query(
          `UPDATE gamification.tb_elemental_sprite
           SET slug = $2, name = $3, description = $4, telegram_file_id = CASE WHEN image_url IS DISTINCT FROM $5 THEN NULL ELSE telegram_file_id END,
               image_url = $5, is_active = $6, updated_at = NOW()
           WHERE id_elemental_sprite = $1 RETURNING id_elemental_sprite`,
          [id, slug, input.name, input.description ?? null, imageUrl, input.isActive ?? true]);
      if (!sprite.rows[0]) throw new HttpError(404, 'Elemental não encontrado.');
      const spriteId = sprite.rows[0].id_elemental_sprite as number;
      for (const [index, variant] of input.variants.entries()) await this.saveVariant(client, spriteId, variant, images[index] ?? null, index);
      await client.query(
        `UPDATE gamification.tb_elemental_variant SET is_active = FALSE, updated_at = NOW()
         WHERE fk_id_sprite = $1 AND fk_id_category <> ALL($2::int[])`, [spriteId, categories]);
      return this.elemental(spriteId, client);
    });
  }

  /** Desativa em vez de apagar: as coleções apontam para os elementais. */
  async deactivateElemental(id: number): Promise<void> {
    const result = await pool.query('UPDATE gamification.tb_elemental_sprite SET is_active = FALSE, updated_at = NOW() WHERE id_elemental_sprite = $1', [id]);
    if (!result.rowCount) throw new HttpError(404, 'Elemental não encontrado.');
  }

  /** Volta com o elemental. Se todas as variações dele estavam desligadas, elas voltam junto: sem nenhuma, ele não apareceria. */
  reactivateElemental(id: number) {
    return transaction(async (client) => {
      const sprite = await client.query('UPDATE gamification.tb_elemental_sprite SET is_active = TRUE, updated_at = NOW() WHERE id_elemental_sprite = $1', [id]);
      if (!sprite.rowCount) throw new HttpError(404, 'Elemental não encontrado.');
      await client.query(
        `UPDATE gamification.tb_elemental_variant SET is_active = TRUE, updated_at = NOW()
         WHERE fk_id_sprite = $1 AND NOT EXISTS (SELECT 1 FROM gamification.tb_elemental_variant v WHERE v.fk_id_sprite = $1 AND v.is_active)`, [id]);
      return this.elemental(id, client);
    });
  }

  /** Tira a imagem do elemental ou de uma variação dele. O arquivo continua na biblioteca, onde outro conteúdo pode usá-lo. */
  deleteElementalImage(id: number, variantId: number | null) {
    return transaction(async (client) => {
      const result = variantId === null
        ? await client.query(
          'UPDATE gamification.tb_elemental_sprite SET image_url = NULL, telegram_file_id = NULL, updated_at = NOW() WHERE id_elemental_sprite = $1', [id])
        : await client.query(
          `UPDATE gamification.tb_elemental_variant SET image_url = NULL, telegram_file_id = NULL, updated_at = NOW()
           WHERE id_elemental_variant = $2 AND fk_id_sprite = $1`, [id, variantId]);
      if (!result.rowCount) throw new HttpError(404, variantId === null ? 'Elemental não encontrado.' : 'Variação não encontrada neste elemental.');
      return this.elemental(id, client);
    });
  }

  async skin(id: string) {
    const result = await pool.query(
      `SELECT c.id_content AS id, f.code AS feature, c.name, c.text, c.tag, c.media_type AS "mediaType", c.source_url AS "imageUrl",
              c.telegram_file_id AS "telegramFileId", c.status = 'active' AS "isActive"
       FROM gamification.tb_fortme_content c JOIN gamification.tb_fortme_feature f ON f.id_feature = c.fk_id_feature
       WHERE c.id_content = $1 AND c.status <> 'deleted'`, [id]);
    if (!result.rows[0]) throw new HttpError(404, 'Skin não encontrada.');
    return result.rows[0];
  }

  async saveSkin(id: string | null, input: SkinInput, userId: string | null) {
    const tag = input.feature === 'tryhardme' ? input.tag ?? null : null;
    if (input.feature === 'tryhardme' && !tag) throw new HttpError(400, 'Escolha o tipo da mídia do TryhardMe.');
    const imageUrl = await resolveImageField(input.imageUrl, userId) ?? null;
    if (!imageUrl && !input.telegramFileId) throw new HttpError(400, 'Envie a imagem da skin.');
    const values = [input.feature, input.name, input.text ?? '', tag, input.mediaType ?? 'photo', imageUrl, input.telegramFileId ?? null,
      input.isActive === false ? 'inactive' : 'active', userId];
    const result = id === null
      ? await pool.query(
        `INSERT INTO gamification.tb_fortme_content (fk_id_feature, name, text, tag, media_type, source_url, telegram_file_id, status, fk_created_by)
         SELECT id_feature, $2, $3, $4, $5, $6, $7, $8, $9 FROM gamification.tb_fortme_feature WHERE code = $1 RETURNING id_content`, values)
      : await pool.query(
        `UPDATE gamification.tb_fortme_content
         SET fk_id_feature = (SELECT id_feature FROM gamification.tb_fortme_feature WHERE code = $1), name = $2, text = $3, tag = $4, media_type = $5,
             telegram_file_id = CASE WHEN $6::text IS NOT NULL AND source_url IS DISTINCT FROM $6 THEN NULL ELSE COALESCE($7, telegram_file_id) END,
             source_url = $6, status = $8, fk_created_by = COALESCE(fk_created_by, $9), updated_at = NOW()
         WHERE id_content = $10 AND status <> 'deleted' RETURNING id_content`, [...values, id]);
    if (!result.rows[0]) throw new HttpError(404, 'Skin não encontrada.');
    return this.skin(result.rows[0].id_content);
  }

  async deleteSkin(id: string): Promise<void> {
    const result = await pool.query(
      `UPDATE gamification.tb_fortme_content SET status = 'deleted', updated_at = NOW() WHERE id_content = $1 AND status <> 'deleted'`, [id]);
    if (!result.rowCount) throw new HttpError(404, 'Skin não encontrada.');
  }

  async categories() {
    return (await pool.query(`SELECT ${CATEGORY} FROM gamification.tb_elemental_category ORDER BY display_order, id_elemental_category`)).rows;
  }

  async saveCategory(id: number | null, input: CategoryInput, userId: string) {
    const code = slugify(input.code);
    if (!code) throw new HttpError(400, 'O código da categoria precisa ter letras ou números.');
    const values = [code, input.name, input.description ?? null, await resolveImageField(input.backgroundUrl, userId) ?? null, input.cardColor ?? null,
      input.panelColor ?? null, input.borderColor ?? null, input.progressColor ?? null, input.displayOrder ?? 0, input.isActive ?? true];
    const result = id === null
      ? await pool.query(
        `INSERT INTO gamification.tb_elemental_category
           (code, name, description, background_url, card_color, panel_color, border_color, progress_color, display_order, is_active)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING ${CATEGORY}`, values)
      : await pool.query(
        `UPDATE gamification.tb_elemental_category
         SET code = $1, name = $2, description = $3, background_url = $4, card_color = $5, panel_color = $6, border_color = $7, progress_color = $8,
             display_order = $9, is_active = $10, updated_at = NOW()
         WHERE id_elemental_category = $11 RETURNING ${CATEGORY}`, [...values, id]);
    if (!result.rows[0]) throw new HttpError(404, 'Categoria não encontrada.');
    return result.rows[0];
  }

  async seasons() {
    const rows = (await pool.query(`${SEASONS} ORDER BY s.is_active DESC, s.id_season DESC`)).rows;
    return rows.map((row) => formatSeason(row));
  }

  async season(id: number, db: Queryable = pool) {
    const result = await db.query(`${SEASONS} WHERE s.id_season = $1`, [id]);
    if (!result.rows[0]) throw new HttpError(404, 'Temporada não encontrada.');
    return formatSeason(result.rows[0]);
  }

  /** Toda temporada nova começa com os elementais no cofre; eles são liberados um a um ou em massa. */
  async createSeason(input: CreateSeasonInput, userId: string | null = null) {
    const imageUrl = await resolveImageField(input.imageUrl, userId) ?? null;
    const mosaic = await this.resolveMosaicConfig(input.mosaicConfig, userId);
    return transaction(async (client) => {
      const code = input.code.trim().toUpperCase();
      const created = await client.query(
        `INSERT INTO gamification.tb_elemental_season (code, name, chapter, season_number, description, theme_color, image_url, mosaic_config)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
         ON CONFLICT (code) DO NOTHING RETURNING id_season`,
        [
          code,
          input.name.trim(),
          input.chapter ?? null,
          input.seasonNumber ?? null,
          input.description || null,
          input.themeColor ?? null,
          imageUrl,
          JSON.stringify(mosaic),
        ],
      );
      if (!created.rows[0]) throw new HttpError(409, `A temporada ${code} já existe.`);
      const id = created.rows[0].id_season as number;
      await client.query(
        `INSERT INTO gamification.tb_elemental_season_variant (fk_id_season, fk_id_variant, is_available)
         SELECT $1, id_elemental_variant, FALSE FROM gamification.tb_elemental_variant`, [id]);
      if (input.activate === false) return this.season(id, client);
      return this.activate(client, id);
    });
  }

  async updateSeason(id: number, input: SeasonInput, userId: string) {
    const current = await this.season(id);
    const imageUrl = await resolveImageField(input.imageUrl, userId) ?? null;
    const mosaic = input.mosaicConfig !== undefined
      ? await this.resolveMosaicConfig(input.mosaicConfig, userId)
      : current.mosaicConfig;
    await pool.query(
      `UPDATE gamification.tb_elemental_season
       SET name = $2, chapter = $3, season_number = $4, description = $5, theme_color = $6, image_url = $7, mosaic_config = $8::jsonb
       WHERE id_season = $1`,
      [id, input.name.trim(), input.chapter ?? null, input.seasonNumber ?? null, input.description || null, input.themeColor ?? null, imageUrl, JSON.stringify(mosaic)]);
    return this.season(id);
  }

  activateSeason(id: number) {
    return transaction((client) => this.activate(client, id));
  }

  async activateSeasonByCode(code: string) {
    const result = await pool.query('SELECT id_season FROM gamification.tb_elemental_season WHERE code = $1', [code.trim().toUpperCase()]);
    if (!result.rows[0]) throw new HttpError(404, 'Temporada não encontrada.');
    return this.activateSeason(result.rows[0].id_season);
  }

  async setSeasonVariant(seasonId: number, variantId: number, isAvailable: boolean): Promise<void> {
    await pool.query(
      `INSERT INTO gamification.tb_elemental_season_variant (fk_id_season, fk_id_variant, is_available) VALUES ($1, $2, $3)
       ON CONFLICT (fk_id_season, fk_id_variant) DO UPDATE SET is_available = EXCLUDED.is_available, updated_at = NOW()`, [seasonId, variantId, isAvailable]);
  }

  async seasonVariants(seasonId: number) {
    const exists = await pool.query('SELECT 1 FROM gamification.tb_elemental_season WHERE id_season = $1', [seasonId]);
    if (!exists.rows[0]) throw new HttpError(404, 'Temporada não encontrada.');
    const result = await pool.query(
      `SELECT v.id_elemental_variant AS "variantId", s.id_elemental_sprite AS "elementalId", s.name AS "elementalName",
              v.name AS "variantName", c.name AS "categoryName", COALESCE(v.image_url, s.image_url) AS "imageUrl",
              COALESCE(sv.is_available, FALSE) AS "isAvailable"
       FROM gamification.tb_elemental_variant v
       JOIN gamification.tb_elemental_sprite s ON s.id_elemental_sprite = v.fk_id_sprite AND s.is_active
       JOIN gamification.tb_elemental_category c ON c.id_elemental_category = v.fk_id_category
       LEFT JOIN gamification.tb_elemental_season_variant sv ON sv.fk_id_variant = v.id_elemental_variant AND sv.fk_id_season = $1
       WHERE v.is_active
       ORDER BY c.display_order, s.name, v.display_order`,
      [seasonId],
    );
    return result.rows;
  }

  /** Lista todas as variações ativas do catálogo para ativação em massa e agendamentos. */
  async listAllVariants() {
    const result = await pool.query(
      `SELECT v.id_elemental_variant AS "variantId", s.id_elemental_sprite AS "elementalId", s.name AS "elementalName",
              v.name AS "variantName", c.id_elemental_category AS "categoryId", c.name AS "categoryName",
              COALESCE(v.image_url, s.image_url) AS "imageUrl"
       FROM gamification.tb_elemental_variant v
       JOIN gamification.tb_elemental_sprite s ON s.id_elemental_sprite = v.fk_id_sprite AND s.is_active
       JOIN gamification.tb_elemental_category c ON c.id_elemental_category = v.fk_id_category
       WHERE v.is_active
       ORDER BY c.display_order, s.name, v.display_order`,
    );
    return result.rows;
  }

  /** Ativa ou envia ao cofre vários elementais em uma ou várias temporadas de uma só vez. */
  async bulkSetSeasonVariants(input: BulkSeasonVariantsInput) {
    const seasonIds = uniquePositiveInts(input.seasonIds, 'temporada');
    const variantIds = uniquePositiveInts(input.variantIds, 'elemental');
    const isAvailable = Boolean(input.isAvailable);

    return transaction(async (client) => {
      const applied = await this.applySeasonVariants(client, seasonIds, variantIds, isAvailable);
      if (applied.seasonsAffected === 0) throw new HttpError(404, 'Nenhuma temporada válida encontrada.');
      if (applied.variantsAffected === 0) throw new HttpError(404, 'Nenhuma variação de elemental válida encontrada.');
      return applied;
    });
  }

  /** Lista agendamentos de ativação/desativação de elementais. */
  async listSchedules() {
    const result = await pool.query(
      `SELECT sch.id_schedule AS id, sch.title, sch.season_ids AS "seasonIds", sch.variant_ids AS "variantIds",
              sch.is_available AS "isAvailable", sch.scheduled_for AS "scheduledFor", sch.status,
              sch.executed_at AS "executedAt", sch.created_at AS "createdAt",
              COALESCE((SELECT JSON_AGG(JSON_BUILD_OBJECT('id', s.id_season, 'code', s.code, 'name', s.name) ORDER BY s.id_season DESC)
                        FROM gamification.tb_elemental_season s WHERE s.id_season = ANY(sch.season_ids)), '[]'::json) AS seasons,
              COALESCE((SELECT JSON_AGG(JSON_BUILD_OBJECT('variantId', v.id_elemental_variant, 'elementalName', sp.name, 'variantName', v.name, 'categoryName', c.name)
                                        ORDER BY c.display_order, sp.name, v.display_order)
                        FROM gamification.tb_elemental_variant v
                        JOIN gamification.tb_elemental_sprite sp ON sp.id_elemental_sprite = v.fk_id_sprite
                        JOIN gamification.tb_elemental_category c ON c.id_elemental_category = v.fk_id_category
                        WHERE v.id_elemental_variant = ANY(sch.variant_ids)), '[]'::json) AS variants
       FROM gamification.tb_elemental_activation_schedule sch
       ORDER BY CASE sch.status WHEN 'pending' THEN 0 WHEN 'executed' THEN 1 ELSE 2 END,
                sch.scheduled_for ASC, sch.created_at DESC
       LIMIT 200`,
    );
    return result.rows;
  }

  async scheduleById(scheduleId: string, db: Queryable = pool) {
    const result = await db.query(
      `SELECT sch.id_schedule AS id, sch.title, sch.season_ids AS "seasonIds", sch.variant_ids AS "variantIds",
              sch.is_available AS "isAvailable", sch.scheduled_for AS "scheduledFor", sch.status,
              sch.executed_at AS "executedAt", sch.created_at AS "createdAt",
              COALESCE((SELECT JSON_AGG(JSON_BUILD_OBJECT('id', s.id_season, 'code', s.code, 'name', s.name) ORDER BY s.id_season DESC)
                        FROM gamification.tb_elemental_season s WHERE s.id_season = ANY(sch.season_ids)), '[]'::json) AS seasons,
              COALESCE((SELECT JSON_AGG(JSON_BUILD_OBJECT('variantId', v.id_elemental_variant, 'elementalName', sp.name, 'variantName', v.name, 'categoryName', c.name)
                                        ORDER BY c.display_order, sp.name, v.display_order)
                        FROM gamification.tb_elemental_variant v
                        JOIN gamification.tb_elemental_sprite sp ON sp.id_elemental_sprite = v.fk_id_sprite
                        JOIN gamification.tb_elemental_category c ON c.id_elemental_category = v.fk_id_category
                        WHERE v.id_elemental_variant = ANY(sch.variant_ids)), '[]'::json) AS variants
       FROM gamification.tb_elemental_activation_schedule sch
       WHERE sch.id_schedule = $1`,
      [scheduleId],
    );
    if (!result.rows[0]) throw new HttpError(404, 'Agendamento não encontrado.');
    return result.rows[0];
  }

  async createSchedule(input: ScheduleActivationInput, userId: string | null) {
    const seasonIds = uniquePositiveInts(input.seasonIds, 'temporada');
    const variantIds = uniquePositiveInts(input.variantIds, 'elemental');
    const scheduledDate = new Date(input.scheduledFor);
    if (Number.isNaN(scheduledDate.getTime())) throw new HttpError(400, 'Data e hora do agendamento inválidas.');

    const created = await pool.query(
      `INSERT INTO gamification.tb_elemental_activation_schedule (title, season_ids, variant_ids, is_available, scheduled_for, fk_created_by)
       VALUES ($1, $2::int[], $3::int[], $4, $5, $6)
       RETURNING id_schedule`,
      [input.title?.trim() || null, seasonIds, variantIds, Boolean(input.isAvailable), scheduledDate.toISOString(), userId],
    );
    return this.scheduleById(created.rows[0].id_schedule);
  }

  async cancelSchedule(scheduleId: string): Promise<void> {
    const result = await pool.query(
      `UPDATE gamification.tb_elemental_activation_schedule
       SET status = 'cancelled'
       WHERE id_schedule = $1 AND status = 'pending'`,
      [scheduleId],
    );
    if (!result.rowCount) {
      const exists = await pool.query('SELECT status FROM gamification.tb_elemental_activation_schedule WHERE id_schedule = $1', [scheduleId]);
      if (!exists.rows[0]) throw new HttpError(404, 'Agendamento não encontrado.');
      throw new HttpError(409, 'Apenas agendamentos pendentes podem ser cancelados.');
    }
  }

  async executeScheduleNow(scheduleId: string) {
    return transaction(async (client) => {
      const found = await client.query(
        `SELECT id_schedule, season_ids, variant_ids, is_available, status
         FROM gamification.tb_elemental_activation_schedule
         WHERE id_schedule = $1
         FOR UPDATE`,
        [scheduleId],
      );
      const row = found.rows[0];
      if (!row) throw new HttpError(404, 'Agendamento não encontrado.');
      if (row.status !== 'pending') throw new HttpError(409, 'Este agendamento não está mais pendente.');
      await this.applySeasonVariants(client, row.season_ids, row.variant_ids, row.is_available);
      await client.query(
        `UPDATE gamification.tb_elemental_activation_schedule
         SET status = 'executed', executed_at = NOW()
         WHERE id_schedule = $1`,
        [scheduleId],
      );
      return this.scheduleById(scheduleId, client);
    });
  }

  /** Executado periodicamente pelo agendador do servidor para aplicar liberações programadas vencidas. */
  async processDueSchedules(): Promise<number> {
    return transaction(async (client) => {
      const due = await client.query(
        `SELECT id_schedule, season_ids, variant_ids, is_available
         FROM gamification.tb_elemental_activation_schedule
         WHERE status = 'pending' AND scheduled_for <= NOW()
         ORDER BY scheduled_for ASC
         FOR UPDATE SKIP LOCKED`,
      );
      for (const row of due.rows) {
        await this.applySeasonVariants(client, row.season_ids, row.variant_ids, row.is_available);
        await client.query(
          `UPDATE gamification.tb_elemental_activation_schedule
           SET status = 'executed', executed_at = NOW()
           WHERE id_schedule = $1`,
          [row.id_schedule],
        );
      }
      return due.rows.length;
    });
  }

  private async resolveMosaicConfig(raw: Partial<SeasonMosaicConfig> | null | undefined, userId: string | null): Promise<SeasonMosaicConfig> {
    const normalized = normalizeSeasonMosaic(raw);
    if (normalized.backgroundImageUrl) {
      normalized.backgroundImageUrl = await resolveImageField(normalized.backgroundImageUrl, userId) ?? null;
    }
    return normalized;
  }

  private async applySeasonVariants(client: PoolClient, seasonIds: number[], variantIds: number[], isAvailable: boolean) {
    const [validSeasons, validVariants] = await Promise.all([
      client.query('SELECT id_season FROM gamification.tb_elemental_season WHERE id_season = ANY($1::int[])', [seasonIds]),
      client.query('SELECT id_elemental_variant FROM gamification.tb_elemental_variant WHERE id_elemental_variant = ANY($1::int[])', [variantIds]),
    ]);
    const seasons = validSeasons.rows.map((r) => r.id_season as number);
    const variants = validVariants.rows.map((r) => r.id_elemental_variant as number);
    if (!seasons.length || !variants.length) {
      return { updated: 0, seasonsAffected: seasons.length, variantsAffected: variants.length };
    }
    const result = await client.query(
      `INSERT INTO gamification.tb_elemental_season_variant (fk_id_season, fk_id_variant, is_available)
       SELECT s, v, $3
       FROM UNNEST($1::int[]) AS s
       CROSS JOIN UNNEST($2::int[]) AS v
       ON CONFLICT (fk_id_season, fk_id_variant) DO UPDATE
       SET is_available = EXCLUDED.is_available, updated_at = NOW()`,
      [seasons, variants, isAvailable],
    );
    return {
      updated: result.rowCount ?? seasons.length * variants.length,
      seasonsAffected: seasons.length,
      variantsAffected: variants.length,
    };
  }

  async covers() {
    const result = await pool.query(
      `SELECT id_cover AS id, COALESCE(name, 'Capa sem nome') AS name, source_url AS "imageUrl",
              telegram_file_id AS "telegramFileId", is_default AS "isDefault", created_at AS "createdAt"
       FROM gamification.tb_elemental_cover
       WHERE fk_id_user IS NULL AND is_active
       ORDER BY is_default DESC, display_order, created_at DESC`,
    );
    return result.rows;
  }

  async createCover(input: { name: string; imageUrl: string; isDefault?: boolean }, userId: string) {
    const imageUrl = await resolveImageField(input.imageUrl, userId);
    if (!imageUrl) throw new HttpError(400, 'Envie a imagem da capa.');
    const id = await transaction(async (client) => {
      if (input.isDefault) {
        await client.query('UPDATE gamification.tb_elemental_cover SET is_default = FALSE WHERE fk_id_user IS NULL AND is_default');
      }
      const created = await client.query(
        `INSERT INTO gamification.tb_elemental_cover (name, source_url, is_default)
         VALUES ($1, $2, $3) RETURNING id_cover`,
        [input.name.trim(), imageUrl, Boolean(input.isDefault)],
      );
      return created.rows[0].id_cover as string;
    });
    const result = await pool.query(
      `SELECT id_cover AS id, COALESCE(name, 'Capa sem nome') AS name, source_url AS "imageUrl",
              telegram_file_id AS "telegramFileId", is_default AS "isDefault", created_at AS "createdAt"
       FROM gamification.tb_elemental_cover WHERE id_cover = $1`,
      [id],
    );
    return result.rows[0];
  }

  async setDefaultCover(coverId: string) {
    await transaction(async (client) => {
      await client.query('UPDATE gamification.tb_elemental_cover SET is_default = FALSE WHERE fk_id_user IS NULL AND is_default');
      const updated = await client.query(
        'UPDATE gamification.tb_elemental_cover SET is_default = TRUE WHERE id_cover = $1 AND fk_id_user IS NULL AND is_active',
        [coverId],
      );
      if (!updated.rowCount) throw new HttpError(404, 'Capa não encontrada.');
    });
    return this.covers();
  }

  async deleteCover(coverId: string): Promise<void> {
    const result = await pool.query(
      'UPDATE gamification.tb_elemental_cover SET is_active = FALSE, is_default = FALSE WHERE id_cover = $1 AND fk_id_user IS NULL AND is_active',
      [coverId],
    );
    if (!result.rowCount) throw new HttpError(404, 'Capa não encontrada.');
  }

  private async activate(client: PoolClient, id: number) {
    await client.query('UPDATE gamification.tb_elemental_season SET is_active = FALSE WHERE is_active AND id_season <> $1', [id]);
    await client.query('UPDATE gamification.tb_elemental_season SET is_active = TRUE WHERE id_season = $1', [id]);
    return this.season(id, client);
  }

  private async saveVariant(client: PoolClient, spriteId: number, variant: VariantInput, imageUrl: string | null, order: number): Promise<void> {
    const saved = await client.query(
      `INSERT INTO gamification.tb_elemental_variant AS v (fk_id_sprite, fk_id_category, name, location, summon_cost, drop_chance, image_url, is_active, display_order, rarity)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (fk_id_sprite, fk_id_category) DO UPDATE
       SET name = EXCLUDED.name, location = EXCLUDED.location, summon_cost = EXCLUDED.summon_cost, drop_chance = EXCLUDED.drop_chance,
           telegram_file_id = CASE WHEN v.image_url IS DISTINCT FROM EXCLUDED.image_url THEN NULL ELSE v.telegram_file_id END,
           image_url = EXCLUDED.image_url, is_active = EXCLUDED.is_active, display_order = EXCLUDED.display_order,
           rarity = EXCLUDED.rarity, updated_at = NOW()
       RETURNING id_elemental_variant`,
      [spriteId, variant.categoryId, variant.name, variant.location ?? null, variant.summonCost ?? null, variant.dropChance ?? null, imageUrl, variant.isActive ?? true, order,
        variant.rarity ?? null]);
    await client.query(
      `INSERT INTO gamification.tb_elemental_season_variant (fk_id_season, fk_id_variant, is_available)
       SELECT id_season, $1, COALESCE($2, TRUE) FROM gamification.tb_elemental_season WHERE is_active
       ON CONFLICT (fk_id_season, fk_id_variant) DO UPDATE SET is_available = COALESCE($2, tb_elemental_season_variant.is_available), updated_at = NOW()`,
      [saved.rows[0].id_elemental_variant, variant.isAvailable ?? null]);
  }
}

export const contentsService = new ContentsService();
