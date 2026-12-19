import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { defaultTemplateByCode, FORTME_DEFAULT_TEMPLATES } from './default-templates';

const MAX_CANVAS_BYTES = 1024 * 1024;
const ASSET_REFERENCE = /^asset:\/\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

const TEMPLATES = `
  SELECT t.id_template AS id, t.fk_id_bot AS "botId", t.code, t.name, p.version AS "publishedVersion",
         (SELECT MAX(v.version) FROM bot_engine.tb_render_template_version v WHERE v.fk_id_template = t.id_template) AS "latestVersion",
         t.updated_at AS "updatedAt"
  FROM bot_engine.tb_render_template t
  LEFT JOIN bot_engine.tb_render_template_version p ON p.id_version = t.fk_id_published_version`;

const VERSION = `
  SELECT v.id_version AS id, v.version, v.width, v.height, v.fabric_version AS "fabricVersion", v.canvas_json AS canvas, v.created_at AS "createdAt",
         v.id_version IS NOT DISTINCT FROM t.fk_id_published_version AS "isPublished"
  FROM bot_engine.tb_render_template_version v JOIN bot_engine.tb_render_template t ON t.id_template = v.fk_id_template`;

interface VersionInput { width: number; height: number; fabricVersion: string; canvas: object }

class RenderService {
  async list(botId?: string) {
    if (!botId || botId === 'fortme') await this.ensureFortmeDefaults();
    return (await pool.query(`${TEMPLATES} WHERE $1::text IS NULL OR t.fk_id_bot = $1 ORDER BY t.name`, [botId ?? null])).rows;
  }

  /** Garante que todos os modelos padrão do FortMe existam e tenham versão inicial pronta no canvas. */
  async ensureFortmeDefaults(): Promise<void> {
    const bot = await pool.query('SELECT 1 FROM bot_engine.tb_bot WHERE id_bot = $1', ['fortme']);
    if (!bot.rows[0]) return;
    for (const preset of FORTME_DEFAULT_TEMPLATES) {
      const created = await pool.query(
        `INSERT INTO bot_engine.tb_render_template (fk_id_bot, code, name)
         VALUES ('fortme', $1, $2)
         ON CONFLICT (fk_id_bot, code) DO UPDATE SET name = EXCLUDED.name
         RETURNING id_template`,
        [preset.code, preset.name],
      );
      const templateId = created.rows[0]?.id_template as string | undefined;
      if (!templateId) continue;
      const inserted = await pool.query(
        `INSERT INTO bot_engine.tb_render_template_version (fk_id_template, version, width, height, fabric_version, canvas_json)
         SELECT $1, 1, $2, $3, '7.4.0', $4::jsonb
         WHERE NOT EXISTS (SELECT 1 FROM bot_engine.tb_render_template_version WHERE fk_id_template = $1)
         RETURNING id_version`,
        [templateId, preset.width, preset.height, JSON.stringify(preset.canvas)],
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
    }
  }

  async resetDefault(templateId: string, userId: string) {
    const current = await this.get(templateId);
    const preset = defaultTemplateByCode(current.code);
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
    return { ...template.rows[0], versions: versions.rows, latest: latest.rows[0] ?? null };
  }

  async create(input: { botId: string; code: string; name: string }) {
    if (!/^[a-z0-9_]+$/.test(input.code)) throw new HttpError(400, 'O código aceita letras minúsculas, números e "_".');
    const result = await pool.query(
      `INSERT INTO bot_engine.tb_render_template (fk_id_bot, code, name) SELECT id_bot, $2, $3 FROM bot_engine.tb_bot WHERE id_bot = $1
       ON CONFLICT (fk_id_bot, code) DO NOTHING RETURNING id_template`, [input.botId, input.code, input.name]);
    if (!result.rows[0]) throw new HttpError(409, 'O bot não existe ou já tem um modelo com este código.');
    return this.get(result.rows[0].id_template);
  }

  async version(templateId: string, version: number) {
    const result = await pool.query(`${VERSION} WHERE v.fk_id_template = $1 AND v.version = $2`, [templateId, version]);
    if (!result.rows[0]) throw new HttpError(404, 'Versão não encontrada.');
    return result.rows[0];
  }

  async createVersion(templateId: string, input: VersionInput, userId: string) {
    const canvas = JSON.stringify(input.canvas);
    if (Buffer.byteLength(canvas) > MAX_CANVAS_BYTES) throw new HttpError(413, 'O modelo é grande demais. Envie as imagens como arquivos.');
    const assets = collectAssets(input.canvas);
    const known = await pool.query('SELECT COUNT(*)::int AS total FROM bot_engine.tb_render_asset WHERE id_asset = ANY($1::uuid[])', [[...assets]]);
    if (known.rows[0].total !== assets.size) throw new HttpError(400, 'O modelo usa uma imagem que não foi enviada.');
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
    return this.get(templateId);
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
