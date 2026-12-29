import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { defaultTemplateByCode, DefaultRenderTemplate, DEFAULT_TEMPLATES } from './default-templates';
import { FORTCARDS_BOT } from '../fortcards/fortcards.config';
import { isRarityKey } from '../cosmetics/rarity-art';
import { MOSAIC_BORDER, MOSAIC_PROPERTIES } from './mosaic-theme';
import { siteTemplatesService } from './site-templates';
import { adaptFields, fieldsOf } from './template-fields';

/** O Fabric escreve cada traçado ponto a ponto: um modelo só de formas passa de 1 MB com facilidade. */
const MAX_CANVAS_BYTES = 4 * 1024 * 1024;
const ASSET_REFERENCE = /^asset:\/\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

const TEMPLATES = `
  SELECT t.id_template AS id, t.fk_id_bot AS "botId", t.code, COALESCE(t.base_code, t.code) AS "baseCode", t.name, p.version AS "publishedVersion",
         (SELECT MAX(v.version) FROM bot_engine.tb_render_template_version v WHERE v.fk_id_template = t.id_template) AS "latestVersion",
         t.updated_at AS "updatedAt"
  FROM bot_engine.tb_render_template t
  LEFT JOIN bot_engine.tb_render_template_version p ON p.id_version = t.fk_id_published_version`;

const VERSION = `
  SELECT v.id_version AS id, v.version, v.width, v.height, v.fabric_version AS "fabricVersion", v.canvas_json AS canvas, v.created_at AS "createdAt",
         v.id_version IS NOT DISTINCT FROM t.fk_id_published_version AS "isPublished"
  FROM bot_engine.tb_render_template_version v JOIN bot_engine.tb_render_template t ON t.id_template = v.fk_id_template`;

interface VersionInput { width: number; height: number; fabricVersion: string; canvas: object }

interface TemplateRow { code: string; baseCode: string }
/** O formato pronto do próprio modelo ou, numa cópia, o do modelo que lhe deu os dados. */
const presetOf = ({ code, baseCode }: TemplateRow) => defaultTemplateByCode(code) ?? defaultTemplateByCode(baseCode);
/** Os que vêm com o sistema são refeitos sozinhos, por isso não podem ser excluídos. */
const described = <T extends TemplateRow>(row: T) => ({ ...row, isBuiltIn: row.code === row.baseCode || Boolean(defaultTemplateByCode(row.code)) });

class RenderService {
  async list(botId?: string) {
    if (!botId || botId in DEFAULT_TEMPLATES) await this.ensureAllDefaults();
    return (await pool.query(`${TEMPLATES} WHERE $1::text IS NULL OR t.fk_id_bot = $1 ORDER BY t.name`, [botId ?? null])).rows.map(described);
  }

  /** Garante que todos os modelos padrão dos bots existam e tenham versão inicial pronta no canvas. */
  async ensureAllDefaults(): Promise<void> {
    // As cópias criadas antes de um modelo novo existir também precisam dele.
    const bots = await pool.query(
      `SELECT id_bot AS id, COALESCE(fk_id_source_bot, id_bot) AS family FROM bot_engine.tb_bot
       WHERE COALESCE(fk_id_source_bot, id_bot) = ANY($1::text[]) ORDER BY fk_id_source_bot IS NOT NULL, sort_order`, [Object.keys(DEFAULT_TEMPLATES)]);
    for (const { id, family } of bots.rows) await this.ensureDefaults(id, family);
  }

  private async ensureDefaults(botId: string, family: string): Promise<void> {
    for (const preset of DEFAULT_TEMPLATES[family]) {
      if (preset.originalOnly && botId !== family) continue;
      const created = await pool.query(
        `INSERT INTO bot_engine.tb_render_template (fk_id_bot, code, name, base_code)
         VALUES ($3, $1, $2, $5)
         ON CONFLICT (fk_id_bot, code) DO UPDATE SET name = CASE WHEN $4 THEN EXCLUDED.name ELSE tb_render_template.name END
         RETURNING id_template`,
        [preset.code, preset.name, botId, botId === family, preset.baseCode ?? null],
      );
      const templateId = created.rows[0]?.id_template as string | undefined;
      if (!templateId) continue;
      const inserted = await pool.query(
        `INSERT INTO bot_engine.tb_render_template_version (fk_id_template, version, width, height, fabric_version, canvas_json)
         SELECT $1, 1, $2, $3, '7.4.0', $4::jsonb
         WHERE NOT EXISTS (SELECT 1 FROM bot_engine.tb_render_template_version WHERE fk_id_template = $1)
         RETURNING id_version`,
        [templateId, preset.width, preset.height, JSON.stringify(preset.revision ? { ...preset.canvas, presetRevision: preset.revision } : preset.canvas)],
      );
      const firstVersionId = inserted.rows[0]?.id_version as string | undefined;
      if (firstVersionId) {
        await pool.query(
          `UPDATE bot_engine.tb_render_template
           SET fk_id_published_version = $2
           WHERE id_template = $1 AND fk_id_published_version IS NULL`,
          [templateId, firstVersionId],
        );
      }
      if (preset.revision) await this.upgradeDefault(templateId, preset);
    }
  }

  /**
   * Padrão novo no código: se o que está no ar ainda é um padrão anterior que ninguém editou (versão criada aqui,
   * sem autor), entra uma versão nova com o padrão atual, já publicada. Versões feitas no painel nunca são trocadas.
   */
  private async upgradeDefault(templateId: string, preset: DefaultRenderTemplate): Promise<void> {
    const canvas = { ...preset.canvas, presetRevision: preset.revision };
    await transaction(async (client) => {
      const live = await client.query(
        `SELECT v.id_version FROM bot_engine.tb_render_template t
         JOIN bot_engine.tb_render_template_version v ON v.id_version = t.fk_id_published_version
         WHERE t.id_template = $1 AND v.fk_id_created_by IS NULL AND COALESCE((v.canvas_json->>'presetRevision')::int, 1) < $2
         FOR UPDATE OF t`, [templateId, preset.revision]);
      if (!live.rowCount) return;
      const created = await client.query(
        `INSERT INTO bot_engine.tb_render_template_version (fk_id_template, version, width, height, fabric_version, canvas_json)
         SELECT $1, COALESCE(MAX(version), 0) + 1, $2, $3, '7.4.0', $4::jsonb FROM bot_engine.tb_render_template_version WHERE fk_id_template = $1
         RETURNING id_version`, [templateId, preset.width, preset.height, JSON.stringify(canvas)]);
      await client.query('UPDATE bot_engine.tb_render_template SET fk_id_published_version = $2, updated_at = NOW() WHERE id_template = $1',
        [templateId, created.rows[0].id_version]);
    });
  }

  async resetDefault(templateId: string, userId: string) {
    const current = await this.get(templateId);
    const preset = presetOf(current);
    if (!preset) throw new HttpError(404, 'Este modelo não possui um formato padrão cadastrado.');
    return this.createVersion(templateId, {
      width: preset.width,
      height: preset.height,
      fabricVersion: '7.4.0',
      canvas: preset.canvas,
    }, userId);
  }

  async get(templateId: string) {
    const template = await pool.query(`${TEMPLATES} WHERE t.id_template = $1`, [templateId]);
    if (!template.rows[0]) throw new HttpError(404, 'Modelo não encontrado.');
    const versions = await pool.query(
      `SELECT v.id_version AS id, v.version, v.width, v.height, v.created_at AS "createdAt", p.name AS author,
              v.id_version IS NOT DISTINCT FROM t.fk_id_published_version AS "isPublished"
       FROM bot_engine.tb_render_template_version v JOIN bot_engine.tb_render_template t ON t.id_template = v.fk_id_template
       LEFT JOIN iam.vw_user_profile p ON p.id_user = v.fk_id_created_by
       WHERE v.fk_id_template = $1 ORDER BY v.version DESC LIMIT 50`, [templateId]);
    const latest = await pool.query(`${VERSION} WHERE v.fk_id_template = $1 ORDER BY v.version DESC LIMIT 1`, [templateId]);
    return { ...described(template.rows[0]), versions: versions.rows, latest: latest.rows[0] ?? null };
  }

  async create(input: { botId: string; code: string; name: string }) {
    if (!/^[a-z0-9_]+$/.test(input.code)) throw new HttpError(400, 'O código aceita letras minúsculas, números e "_".');
    const result = await pool.query(
      `INSERT INTO bot_engine.tb_render_template (fk_id_bot, code, name) SELECT id_bot, $2, $3 FROM bot_engine.tb_bot WHERE id_bot = $1
       ON CONFLICT (fk_id_bot, code) DO NOTHING RETURNING id_template`, [input.botId, input.code, input.name]);
    if (!result.rows[0]) throw new HttpError(409, 'O bot não existe ou já tem um modelo com este código.');
    return this.get(result.rows[0].id_template);
  }

  /**
   * Cópia independente: nasce sem publicação. No mesmo bot recebe os dados do modelo de origem; em outro bot, os do
   * modelo de mesmo tipo de lá ou, quando ele não existe, os do modelo escolhido em `targetBaseCode`.
   */
  async copy(templateId: string, input: { name: string; source: 'latest' | 'default'; targetBotId?: string; targetBaseCode?: string }, userId: string) {
    const origin = await this.get(templateId);
    const preset = input.source === 'default' ? presetOf(origin) : undefined;
    const content = preset ? { width: preset.width, height: preset.height, fabricVersion: '7.4.0', canvas: preset.canvas } : origin.latest;
    if (!content) throw new HttpError(409, 'O modelo de origem ainda não tem conteúdo.');
    const name = input.name.trim();
    if (!name) throw new HttpError(400, 'Informe o nome do modelo.');
    const botId = input.targetBotId ?? origin.botId;
    const baseCode = input.targetBaseCode ?? origin.baseCode;
    const { width, height, fabricVersion } = content;
    let { canvas } = content;
    if (botId !== origin.botId || baseCode !== origin.baseCode) {
      const target = await this.base(botId, baseCode);
      if (baseCode !== origin.baseCode) canvas = adaptFields(canvas, fieldsOf(target));
    }
    const created = await pool.query(
      `INSERT INTO bot_engine.tb_render_template (fk_id_bot, code, name, base_code)
       VALUES ($1, LEFT($2, 41) || '_' || SUBSTRING(MD5(public.uuid_generate_v4()::text) FROM 1 FOR 8), $3, $2) RETURNING id_template AS id`,
      [botId, baseCode, name]);
    await this.createVersion(created.rows[0].id, { width, height, fabricVersion, canvas }, userId);
    return this.get(created.rows[0].id);
  }

  /** Desenhos do modelo do bot que dá os dados: o último salvo e o que vem com o sistema. */
  private async base(botId: string, baseCode: string): Promise<object[]> {
    const found = await pool.query(
      `SELECT (SELECT v.canvas_json FROM bot_engine.tb_render_template_version v WHERE v.fk_id_template = t.id_template ORDER BY v.version DESC LIMIT 1) AS canvas
       FROM bot_engine.tb_render_template t WHERE t.fk_id_bot = $1 AND t.code = $2 AND COALESCE(t.base_code, t.code) = $2`, [botId, baseCode]);
    if (!found.rowCount) throw new HttpError(409, 'O bot de destino não tem um modelo deste tipo. Escolha qual modelo dele dá os dados.');
    return [found.rows[0].canvas, defaultTemplateByCode(baseCode)?.canvas].filter(Boolean) as object[];
  }

  /** Só cópias podem ser excluídas, e só quando nenhum comando as usa. */
  async remove(templateId: string): Promise<void> {
    const template = await this.get(templateId);
    if (template.isBuiltIn) throw new HttpError(409, 'Os modelos originais não podem ser excluídos.');
    const used = await pool.query(
      `SELECT c.command_trigger AS trigger FROM bot_engine.tb_command c JOIN bot_engine.tb_module m ON m.id_module = c.fk_id_module
       WHERE m.fk_id_bot = $1 AND c.response_config->>'fabricTemplateCode' = $2 ORDER BY c.command_trigger`, [template.botId, template.code]);
    if (used.rowCount) throw new HttpError(409, `Este modelo é usado por ${used.rows.map((row) => row.trigger).join(', ')}. Troque o modelo do comando antes.`);
    const special = await pool.query('SELECT COUNT(*)::int AS total FROM gamification.tb_fortcards_card WHERE template_code = $1 AND $2 = $3', [template.code, template.botId, FORTCARDS_BOT]);
    if (special.rows[0].total) throw new HttpError(409, `Este modelo é o de ${special.rows[0].total} card(s) especial(is) do FortCards. Troque o modelo deles antes.`);
    const places = await siteTemplatesService.usedBy(template.botId, template.code);
    if (places.length) throw new HttpError(409, `Este modelo é mostrado no site: ${places.join(', ')}. Troque-o em Ferramentas > Sites antes.`);
    await transaction(async (client) => {
      // A versão publicada e o modelo apontam um para o outro.
      await client.query('UPDATE bot_engine.tb_render_template SET fk_id_published_version = NULL WHERE id_template = $1', [templateId]);
      await client.query('DELETE FROM bot_engine.tb_render_template WHERE id_template = $1', [templateId]);
    });
  }

  async version(templateId: string, version: number) {
    const result = await pool.query(`${VERSION} WHERE v.fk_id_template = $1 AND v.version = $2`, [templateId, version]);
    if (!result.rows[0]) throw new HttpError(404, 'Versão não encontrada.');
    return result.rows[0];
  }

  async createVersion(templateId: string, input: VersionInput, userId: string) {
    const canvas = await checkCanvas(input.canvas);
    const version = await transaction(async (client) => {
      // A trava no modelo impede que dois salvamentos simultâneos recebam o mesmo número.
      const template = await client.query(
        'UPDATE bot_engine.tb_render_template SET updated_at = NOW() WHERE id_template = $1 RETURNING id_template', [templateId]);
      if (!template.rows[0]) throw new HttpError(404, 'Modelo não encontrado.');
      const result = await client.query(
        `INSERT INTO bot_engine.tb_render_template_version (fk_id_template, version, width, height, fabric_version, canvas_json, fk_id_created_by)
         SELECT $1, COALESCE(MAX(version), 0) + 1, $2, $3, $4, $5::jsonb, $6 FROM bot_engine.tb_render_template_version WHERE fk_id_template = $1
         RETURNING version`, [templateId, input.width, input.height, input.fabricVersion, canvas, userId]);
      return result.rows[0].version as number;
    });
    return this.version(templateId, version);
  }

  async publish(templateId: string, version: number) {
    const result = await pool.query(
      `UPDATE bot_engine.tb_render_template t SET fk_id_published_version = v.id_version, updated_at = NOW()
       FROM bot_engine.tb_render_template_version v WHERE t.id_template = $1 AND v.fk_id_template = t.id_template AND v.version = $2`, [templateId, version]);
    if (!result.rowCount) throw new HttpError(404, 'Versão não encontrada.');
    const template = await this.get(templateId);
    await siteTemplatesService.onPublish(template.botId, template.code);
    return template;
  }
}

/** Confere um desenho antes de salvar ou de mandar para a prévia e devolve o JSON pronto para o banco. */
export async function checkCanvas(input: object): Promise<string> {
  const canvas = JSON.stringify(input);
  if (Buffer.byteLength(canvas) > MAX_CANVAS_BYTES) throw new HttpError(413, 'O modelo passou de 4 MB. Envie as imagens como arquivos e apague as camadas que não usa.');
  const { objects } = input as { objects?: unknown };
  if (Array.isArray(objects)) for (const node of objects) {
    checkMosaicTheme(node?.mosaicTheme);
    const showFor = node?.showFor;
    if (showFor && !(Array.isArray(showFor) && showFor.every(isRarityKey))) throw new HttpError(400, 'O modelo tem uma camada com raridade desconhecida.');
  }
  checkWatermark((input as { watermark?: unknown }).watermark);
  const assets = collectAssets(input);
  const known = await pool.query('SELECT COUNT(*)::int AS total FROM bot_engine.tb_render_asset WHERE id_asset = ANY($1::uuid[])', [[...assets]]);
  if (known.rows[0].total !== assets.size) throw new HttpError(400, 'O modelo usa uma imagem que não foi enviada.');
  return canvas;
}

const WATERMARK_POSITIONS = ['tl', 'tc', 'tr', 'ml', 'mc', 'mr', 'bl', 'bc', 'br', 'tile'];

/** Marca d'água guardada no modelo (`watermark.ts` do image-worker). O endereço da imagem é conferido com as outras do modelo. */
export function checkWatermark(value: unknown): void {
  if (value === undefined || value === null) return;
  const mark = value as Record<string, unknown>;
  const between = (key: string, min: number, max: number) => typeof mark[key] === 'number' && mark[key] >= min && mark[key] <= max;
  const isValid = typeof value === 'object' && typeof mark.isEnabled === 'boolean' && (mark.kind === 'text' || mark.kind === 'image') && typeof mark.text === 'string' && mark.text.length <= 80
    && typeof mark.src === 'string' && WATERMARK_POSITIONS.includes(mark.position as string) && between('size', 3, 100) && between('opacity', 0.05, 1) && between('angle', -180, 180)
    && /^#[0-9a-f]{6}$/i.test(String(mark.color)) && typeof mark.hasShadow === 'boolean';
  if (!isValid) throw new HttpError(400, 'A marca d’água do modelo tem um valor inválido.');
  if (mark.isEnabled && (mark.kind === 'image' ? !mark.src : !(mark.text as string).trim())) throw new HttpError(400, mark.kind === 'image' ? 'Escolha a imagem da marca d’água.' : 'Escreva o texto da marca d’água.');
}

/** Ajustes da grade guardados no próprio modelo. O worker confia neles, então só entram valores dentro dos limites. */
function checkMosaicTheme(theme: unknown): void {
  if (theme === undefined || theme === null) return;
  const limits = new Map(Object.entries(MOSAIC_PROPERTIES));
  for (const [key, value] of Object.entries(theme)) {
    if ((key === 'autoColumns' || key === 'fitBackground') && typeof value === 'boolean') continue;
    const property = key === 'border' ? MOSAIC_BORDER : limits.get(key);
    if (!property) throw new HttpError(400, 'O modelo tem um ajuste de mosaico desconhecido.');
    const { min, max, label } = property;
    if (typeof value !== 'number' || !(value >= min && value <= max)) throw new HttpError(400, `Mosaico, ${label}: use de ${min} a ${max}.`);
  }
}

/**
 * Percorre o JSON do Fabric e devolve os assets usados. Um modelo publicado é renderizado no servidor:
 * data URLs, blobs e endereços externos não são aceitos.
 */
export function collectAssets(canvas: unknown): Set<string> {
  const assets = new Set<string>();
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (typeof node !== 'object' || node === null) return;
    for (const [key, value] of Object.entries(node)) {
      if ((key === 'src' || key === 'source') && typeof value === 'string' && value) {
        const id = ASSET_REFERENCE.exec(value)?.[1];
        if (!id) throw new HttpError(400, 'As imagens do modelo precisam ser enviadas como arquivos antes de salvar.');
        assets.add(id.toLowerCase());
      } else visit(value);
    }
  };
  visit(canvas);
  return assets;
}

export const renderService = new RenderService();
