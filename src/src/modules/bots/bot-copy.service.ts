import { pool } from '../../infra/database/postgres.config';
import { Queryable, transaction } from '../../infra/database/transaction';
import { callGateway } from '../../shared/gateway-client';
import { HttpError } from '../../shared/http';
import { botsService } from './bots.service';

const TELEGRAM_TIMEOUT_MS = 10_000;
/** Categorias com código no gateway. */
const SUPPORTED = ['Engajamento', 'Moderação', 'Sorteios', 'Coleção de Cards'];
/** Ajustes que apontam para um lugar, arquivo ou segredo do bot de origem nunca são copiados. */
const PRIVATE_KEY = /chat|channel|canal|topic|topico|thread|token|secret|senha|password|file_?id|group|grupo/i;

export interface BotCopyInput { sourceBotId: string; id: string; name: string; token: string; responses: boolean; settings: boolean; templates: boolean }
interface Identity { id: number; username: string; name: string }

class BotCopyService {
  /** O que seria copiado, sem gravar nada. */
  async preview(sourceBotId: string) {
    const source = await this.source(sourceBotId);
    const counts = await pool.query(
      `SELECT (SELECT COUNT(*)::int FROM bot_engine.tb_module WHERE fk_id_bot = $1) AS modules,
              (SELECT COUNT(*)::int FROM bot_engine.tb_command c JOIN bot_engine.tb_module m ON m.id_module = c.fk_id_module WHERE m.fk_id_bot = $1) AS commands,
              (SELECT COUNT(*)::int FROM bot_engine.tb_command c JOIN bot_engine.tb_module m ON m.id_module = c.fk_id_module
               WHERE m.fk_id_bot = $1 AND c.response_config <> '{}'::jsonb) AS responses,
              (SELECT COUNT(*)::int FROM bot_engine.tb_render_template WHERE fk_id_bot = $1 AND fk_id_published_version IS NOT NULL) AS templates`, [sourceBotId]);
    return { sourceBotId, name: source.name, category: source.category, ...counts.rows[0], settings: Object.keys(copyableSettings(source.config_data)).sort() };
  }

  /** Um comando limitado a certos grupos continua limitado, com a lista vazia. A cópia nasce desligada e sem grupos, administradores, canais, logs ou histórico. */
  async create(input: BotCopyInput, actorId: string) {
    await botsService.requirePanelOwner(actorId, 'Somente um SuperAdmin pode cadastrar bots.');
    const source = await this.source(input.sourceBotId);
    const identity = await this.identify(input.token);
    await transaction(async (client) => {
      const taken = await client.query(
        `SELECT id_bot FROM bot_engine.tb_bot WHERE id_bot = $1 OR split_part(bot_token, ':', 1) = $2::text OR LOWER(LTRIM(username, '@')) = LOWER($3)`,
        [input.id, String(identity.id), identity.username]);
      if (taken.rows[0]) {
        throw new HttpError(409, taken.rows[0].id_bot === input.id ? 'Já existe um bot com este identificador.' : `O @${identity.username} já está cadastrado no painel.`);
      }
      await client.query(
        `INSERT INTO bot_engine.tb_bot (id_bot, bot_token, name, username, category, theme_color, status, route, icon, sort_order, config_data, fk_id_source_bot)
         SELECT $1, $2, $3, $4, category, theme_color, 'offline', $5, icon, (SELECT MAX(sort_order) + 1 FROM bot_engine.tb_bot), $6::jsonb, COALESCE(fk_id_source_bot, id_bot)
         FROM bot_engine.tb_bot WHERE id_bot = $7`,
        [input.id, input.token, input.name.trim(), `@${identity.username}`, `/bots/${input.id}`,
          JSON.stringify(input.settings ? copyableSettings(source.config_data) : {}), input.sourceBotId]);
      await client.query(
        `INSERT INTO bot_engine.tb_module (fk_id_bot, code, name, description, icon, status)
         SELECT $1, code, name, description, icon, status FROM bot_engine.tb_module WHERE fk_id_bot = $2 ORDER BY id_module`, [input.id, input.sourceBotId]);
      await client.query(
        `INSERT INTO bot_engine.tb_command (fk_id_module, command_trigger, aliases, description, category_name, icon, response_config, custom_config,
                                            access_level, min_access_level, group_scope, requires_worker, is_custom, is_active, is_ephemeral, is_private_only)
         SELECT copy.id_module, c.command_trigger, c.aliases, c.description, c.category_name, c.icon,
                CASE WHEN $3 OR c.is_custom THEN c.response_config ELSE '{}'::jsonb END, CASE WHEN $4 THEN c.custom_config ELSE '{}'::jsonb END,
                c.access_level, c.min_access_level, c.group_scope, c.requires_worker, c.is_custom, c.is_active, c.is_ephemeral, c.is_private_only
         FROM bot_engine.tb_command c JOIN bot_engine.tb_module m ON m.id_module = c.fk_id_module
         JOIN bot_engine.tb_module copy ON copy.fk_id_bot = $1 AND copy.code = m.code
         WHERE m.fk_id_bot = $2 ORDER BY c.id_command`, [input.id, input.sourceBotId, input.responses, input.settings]);
      if (input.templates) await this.copyTemplates(client, input.sourceBotId, input.id, actorId);
    });
    return botsService.get(input.id);
  }

  /** Liga a cópia: só fica online depois que o gateway a carrega e o Telegram aceita o webhook. */
  async activate(botId: string, actorId: string) {
    await botsService.requirePanelOwner(actorId, 'Somente um SuperAdmin pode ativar um bot novo.');
    await botsService.get(botId);
    await callGateway(`/internal/bots/${encodeURIComponent(botId)}/start`, {});
    return botsService.update(botId, { status: 'online' }, true);
  }

  /** Só a versão publicada vai junto; ela vira a versão 1 do modelo novo. */
  private async copyTemplates(db: Queryable, sourceBotId: string, botId: string, actorId: string): Promise<void> {
    const published = await db.query(
      `SELECT t.code, t.base_code, t.name, v.width, v.height, v.fabric_version, v.canvas_json FROM bot_engine.tb_render_template t
       JOIN bot_engine.tb_render_template_version v ON v.id_version = t.fk_id_published_version WHERE t.fk_id_bot = $1 ORDER BY t.created_at, t.code`, [sourceBotId]);
    for (const template of published.rows) {
      await db.query(
        `WITH created AS (INSERT INTO bot_engine.tb_render_template (fk_id_bot, code, name, base_code) VALUES ($1, $2, $3, $9) RETURNING id_template)
         INSERT INTO bot_engine.tb_render_template_version (fk_id_template, version, width, height, fabric_version, canvas_json, fk_id_created_by)
         SELECT id_template, 1, $4, $5, $6, $7::jsonb, $8 FROM created`,
        [botId, template.code, template.name, template.width, template.height, template.fabric_version, JSON.stringify(template.canvas_json), actorId, template.base_code]);
    }
    await db.query(
      `UPDATE bot_engine.tb_render_template t SET fk_id_published_version = v.id_version
       FROM bot_engine.tb_render_template_version v WHERE v.fk_id_template = t.id_template AND t.fk_id_bot = $1`, [botId]);
  }

  private async source(botId: string): Promise<{ name: string; category: string; config_data: Record<string, unknown> }> {
    const result = await pool.query('SELECT name, category, config_data FROM bot_engine.tb_bot WHERE id_bot = $1 AND is_active', [botId]);
    if (!result.rows[0]) throw new HttpError(404, 'Bot de origem não encontrado.');
    if (!SUPPORTED.includes(result.rows[0].category)) throw new HttpError(409, 'Este bot ainda não tem implementação no gateway para ser copiada.');
    return result.rows[0];
  }

  /** Confere a credencial no Telegram. Nenhum erro daqui pode levar o token na mensagem. */
  private async identify(token: string): Promise<Identity> {
    const root = (process.env.TELEGRAM_API_ROOT || 'https://api.telegram.org').replace(/\/+$/, '');
    let body: { ok?: boolean; result?: { id: number; is_bot: boolean; username?: string; first_name: string } } | null;
    try {
      const response = await fetch(`${root}/bot${token}/getMe`, { signal: AbortSignal.timeout(TELEGRAM_TIMEOUT_MS) });
      body = await response.json() as typeof body;
    } catch {
      throw new HttpError(502, 'O Telegram não respondeu. Tente de novo em instantes.');
    }
    if (!body?.ok || !body.result?.is_bot || !body.result.username) throw new HttpError(400, 'O Telegram não reconheceu este token.');
    return { id: body.result.id, username: body.result.username, name: body.result.first_name };
  }
}

function copyableSettings(config: Record<string, unknown> | null): Record<string, unknown> {
  return Object.fromEntries(Object.entries(config ?? {}).filter(([key]) => !PRIVATE_KEY.test(key)));
}

export const botCopyService = new BotCopyService();
