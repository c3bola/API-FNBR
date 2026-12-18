import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { invalidateGatewayCache } from '../../shared/gateway-client';
import { HttpError } from '../../shared/http';
import { TODAY } from '../bots/bots.service';

interface NewCommand { commandTrigger: string; description?: string; accessLevel?: string }
interface CommandChanges {
  commandTrigger?: string; aliases?: string[]; description?: string; categoryName?: string | null;
  icon?: string; isActive?: boolean; responseConfig?: object; customConfig?: object;
}

const COMMAND_COLUMNS = `
  c.id_command AS id, c.fk_id_module AS "moduleId", c.command_trigger AS "commandTrigger", c.aliases, c.description,
  c.category_name AS "categoryName", c.icon, c.is_active AS "isActive", c.response_config AS "responseConfig", c.custom_config AS "customConfig",
  c.access_level AS "accessLevel", c.requires_worker AS "requiresWorker", c.is_custom AS "isCustom",
  ARRAY(SELECT g.fk_id_comunidade::text FROM bot_engine.tb_command_authorized_group g WHERE g.fk_id_command = c.id_command) AS "authorizedGroupIds",
  (SELECT COALESCE(SUM(u.executions), 0)::int FROM bot_engine.tb_command_usage u
   WHERE u.fk_id_command = c.id_command AND u.usage_date > ${TODAY} - 7) AS "metricExecutions"`;

function trigger(value: string): string {
  const normalized = `/${value.trim().replace(/^\/+/, '').toLowerCase()}`;
  if (!/^\/[a-z0-9_]{1,32}$/.test(normalized)) {
    throw new HttpError(400, 'O comando deve ter até 32 letras sem acento, números ou "_".');
  }
  return normalized;
}

class ResourcesService {
  async modules(botId?: string) {
    const result = await pool.query(
      `SELECT m.id_module AS id, m.fk_id_bot AS "botId", m.code, m.name, m.description, m.icon, m.status,
              COALESCE(SUM(u.executions), 0)::int AS "metricInteractions", COUNT(DISTINCT u.fk_id_user)::int AS "metricUsers"
       FROM bot_engine.tb_module m
       LEFT JOIN bot_engine.tb_command c ON c.fk_id_module = m.id_module
       LEFT JOIN bot_engine.tb_command_usage u ON u.fk_id_command = c.id_command AND u.usage_date > ${TODAY} - 7
       WHERE $1::text IS NULL OR m.fk_id_bot = $1
       GROUP BY m.id_module ORDER BY m.id_module`,
      [botId ?? null],
    );
    return result.rows;
  }

  async createModule(botId: string, module: { code: string; name: string; description?: string | null; icon?: string }, command: NewCommand) {
    return transaction(async (client) => {
      const created = await client.query(
        `INSERT INTO bot_engine.tb_module (fk_id_bot, code, name, description, icon)
         SELECT id_bot, $2, $3, $4, COALESCE($5, 'Box') FROM bot_engine.tb_bot WHERE id_bot = $1
         RETURNING id_module`,
        [botId, module.code, module.name, module.description ?? null, module.icon ?? null],
      );
      if (!created.rows[0]) throw new HttpError(404, 'Bot não encontrado.');
      const moduleId = created.rows[0].id_module as number;
      const commandId = await this.insertCommand(client, moduleId, command);
      return { moduleId, commandId };
    }).then(async (created) => {
      await invalidateGatewayCache({ botId, scopes: ['commands'] });
      return created;
    });
  }

  async setModuleStatus(moduleId: number, status: string): Promise<void> {
    const result = await pool.query('UPDATE bot_engine.tb_module SET status = $2 WHERE id_module = $1 RETURNING fk_id_bot', [moduleId, status]);
    if (!result.rowCount) throw new HttpError(404, 'Módulo não encontrado.');
    await invalidateGatewayCache({ botId: result.rows[0].fk_id_bot, scopes: ['commands'] });
  }

  async deleteModule(moduleId: number): Promise<void> {
    const builtin = await pool.query('SELECT 1 FROM bot_engine.tb_command WHERE fk_id_module = $1 AND NOT is_custom LIMIT 1', [moduleId]);
    if (builtin.rowCount) throw new HttpError(409, 'Este módulo faz parte do bot e não pode ser excluído. Desative-o para que os comandos parem de responder.');
    const result = await pool.query('DELETE FROM bot_engine.tb_module WHERE id_module = $1 RETURNING fk_id_bot', [moduleId]);
    if (!result.rowCount) throw new HttpError(404, 'Módulo não encontrado.');
    await invalidateGatewayCache({ botId: result.rows[0].fk_id_bot, scopes: ['commands'] });
  }

  async commands(moduleId: number) {
    const result = await pool.query(`SELECT ${COMMAND_COLUMNS} FROM bot_engine.tb_command c WHERE c.fk_id_module = $1 ORDER BY c.id_command`, [moduleId]);
    return result.rows;
  }

  async botCommands(botId: string) {
    const result = await pool.query(
      `SELECT ${COMMAND_COLUMNS},
              CASE WHEN m.status = 'testing' THEN 'admin' ELSE c.access_level END AS "effectiveAccessLevel"
       FROM bot_engine.tb_command c
       JOIN bot_engine.tb_module m ON m.id_module = c.fk_id_module AND m.status <> 'inactive'
       WHERE m.fk_id_bot = $1 ORDER BY c.id_command`,
      [botId],
    );
    return result.rows.map(({ effectiveAccessLevel, ...row }) => ({ ...row, accessLevel: effectiveAccessLevel }));
  }

  async command(commandId: number) {
    const result = await pool.query(`SELECT ${COMMAND_COLUMNS} FROM bot_engine.tb_command c WHERE c.id_command = $1`, [commandId]);
    if (!result.rows[0]) throw new HttpError(404, 'Comando não encontrado.');
    return result.rows[0];
  }

  async addCommand(moduleId: number, command: NewCommand) {
    const id = await this.insertCommand(pool, moduleId, command);
    await this.invalidateModuleBot(moduleId);
    return this.command(id);
  }

  async updateCommand(commandId: number, input: CommandChanges, botId?: string) {
    const current = await this.command(commandId);
    const newTrigger = input.commandTrigger && trigger(input.commandTrigger);
    if (newTrigger && newTrigger !== current.commandTrigger && !current.isCustom) {
      throw new HttpError(409, 'O nome deste comando é usado pelo bot. Para atender por outro nome, adicione um apelido.');
    }
    const aliases = input.aliases && [...new Set(input.aliases.map(trigger))];
    const names = [newTrigger, ...(aliases ?? [])].filter((name): name is string => Boolean(name));
    if (names.length) await this.assertFree(pool, current.moduleId, names, commandId);
    const result = await pool.query(
      `UPDATE bot_engine.tb_command c
       SET command_trigger = COALESCE($2, command_trigger), aliases = COALESCE($3, aliases), description = COALESCE($4, description),
           category_name = CASE WHEN $5 THEN $6 ELSE category_name END, icon = COALESCE($7, icon), is_active = COALESCE($8, is_active),
           response_config = COALESCE($9::jsonb, response_config), custom_config = COALESCE($10::jsonb, custom_config),
           updated_at = CURRENT_TIMESTAMP
       WHERE id_command = $1 AND ($11::text IS NULL OR EXISTS (
         SELECT 1 FROM bot_engine.tb_module m WHERE m.id_module = c.fk_id_module AND m.fk_id_bot = $11))`,
      [commandId, newTrigger || null, aliases ?? null,
        input.description ?? null, input.categoryName !== undefined, input.categoryName ?? null, input.icon ?? null, input.isActive ?? null,
        input.responseConfig ? JSON.stringify(input.responseConfig) : null, input.customConfig ? JSON.stringify(input.customConfig) : null, botId ?? null],
    );
    if (!result.rowCount) throw new HttpError(404, 'Comando não encontrado.');
    await this.invalidateModuleBot(current.moduleId);
    return this.command(commandId);
  }

  async setPermissions(commandId: number, accessLevel: string, groupIds: string[]) {
    const moduleId = await transaction(async (client) => {
      const result = await client.query(
        'UPDATE bot_engine.tb_command SET access_level = $2, updated_at = CURRENT_TIMESTAMP WHERE id_command = $1 RETURNING fk_id_module', [commandId, accessLevel]);
      if (!result.rowCount) throw new HttpError(404, 'Comando não encontrado.');
      await client.query('DELETE FROM bot_engine.tb_command_authorized_group WHERE fk_id_command = $1', [commandId]);
      await client.query(
        'INSERT INTO bot_engine.tb_command_authorized_group (fk_id_command, fk_id_comunidade) SELECT $1, UNNEST($2::uuid[])',
        [commandId, [...new Set(groupIds)]],
      );
      return result.rows[0].fk_id_module as number;
    });
    await this.invalidateModuleBot(moduleId);
    return this.command(commandId);
  }

  async deleteCommand(commandId: number): Promise<void> {
    const current = await this.command(commandId);
    if (!current.isCustom) throw new HttpError(409, 'Este comando faz parte do bot e não pode ser excluído. Desative-o para que pare de responder.');
    await pool.query('DELETE FROM bot_engine.tb_command WHERE id_command = $1', [commandId]);
    await this.invalidateModuleBot(current.moduleId);
  }

  private async invalidateModuleBot(moduleId: number): Promise<void> {
    const result = await pool.query('SELECT fk_id_bot FROM bot_engine.tb_module WHERE id_module = $1', [moduleId]);
    if (result.rows[0]?.fk_id_bot) await invalidateGatewayCache({ botId: result.rows[0].fk_id_bot, scopes: ['commands'] });
  }

  async variables(scope?: string) {
    const result = await pool.query(
      `SELECT id_variable AS id, tag, name, description, example_preview AS "examplePreview", scope,
              accepts_parameters AS "acceptsParameters", params_schema AS "paramsSchema"
       FROM bot_engine.tb_dynamic_variable WHERE is_active AND ($1::text IS NULL OR scope IN ('global', $1)) ORDER BY name`,
      [scope ?? null],
    );
    return result.rows;
  }

  /** Dois comandos do mesmo bot não podem atender pelo mesmo nome: só um deles responderia. */
  private async assertFree(db: Pick<typeof pool, 'query'>, moduleId: number, names: string[], ignoredId?: number): Promise<void> {
    const result = await db.query(
      `SELECT c.command_trigger FROM bot_engine.tb_command c JOIN bot_engine.tb_module m ON m.id_module = c.fk_id_module
       WHERE m.fk_id_bot = (SELECT fk_id_bot FROM bot_engine.tb_module WHERE id_module = $1) AND c.id_command IS DISTINCT FROM $3
         AND (c.command_trigger = ANY($2) OR c.aliases && $2::text[]) LIMIT 1`, [moduleId, names, ignoredId ?? null]);
    if (result.rows[0]) throw new HttpError(409, `O comando ${result.rows[0].command_trigger} já usa este nome.`);
  }

  private async insertCommand(db: Pick<typeof pool, 'query'>, moduleId: number, command: NewCommand): Promise<number> {
    const name = trigger(command.commandTrigger);
    await this.assertFree(db, moduleId, [name]);
    const result = await db.query(
      `INSERT INTO bot_engine.tb_command (fk_id_module, command_trigger, description, access_level, is_custom)
       SELECT id_module, $2, $3, $4, TRUE FROM bot_engine.tb_module WHERE id_module = $1
       RETURNING id_command`,
      [moduleId, name, command.description || 'Novo comando', command.accessLevel ?? 'community'],
    );
    if (!result.rows[0]) throw new HttpError(404, 'Módulo não encontrado.');
    return result.rows[0].id_command;
  }
}

export const resourcesService = new ResourcesService();
