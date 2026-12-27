import { pool } from '../../infra/database/postgres.config';
import { Queryable, transaction } from '../../infra/database/transaction';
import { callGateway, invalidateGatewayCache, invalidateGatewayConfig } from '../../shared/gateway-client';
import { HttpError } from '../../shared/http';
import { resolveImageField } from '../../shared/storage/image-store';
import { moderationConfig } from '../moderation/moderation-config';
import { blockedChatsService } from './blocked-chats.service';

interface GroupInput {
  name?: string; description?: string | null; language?: string | null; mode?: string; visibility?: string; themeColor?: string | null;
  iconName?: string | null; coverImageUrl?: string | null; type?: string; isLinkedToChannel?: boolean; linkedChannelId?: string | null;
  isForum?: boolean; isVip?: boolean; isOfficial?: boolean; platformId?: string;
}

const GROUP_COLUMNS = `
  c.id_comunidade AS id, c.platform_id AS "platformId", c.name, c.description, c.cover_image_url AS "coverImageUrl", c.icon_name AS "iconName",
  c.theme_color AS "themeColor", c.type, c.visibility, c.badge_text AS "badgeText", c.badge_color AS "badgeColor", c.is_official AS "isOfficial",
  c.is_vip AS "isVip", c.language, m.name AS mode, c.created_at AS "createdAt",
  COALESCE(c.member_count, (SELECT COUNT(*)::int FROM community.tb_comunidade_member cm WHERE cm.fk_id_comunidade = c.id_comunidade AND cm.status = 'active'
            AND (NOT c.is_vip OR EXISTS (SELECT 1 FROM economy.tb_subscription vs WHERE vs.fk_id_user = cm.fk_id_user AND vs.status = 'active'
                                         AND vs.end_date >= (CURRENT_TIMESTAMP AT TIME ZONE 'America/Sao_Paulo')::date)))) AS "memberCount",
  link.other_id IS NOT NULL AS "isLinkedToChannel", link.other_id AS "linkedChannelId",
  EXISTS (SELECT 1 FROM bot_engine.tb_comunidade_bot_setting s WHERE s.fk_id_comunidade = c.id_comunidade AND s.is_enabled AND s.presence <> 'absent') AS "botActive"`;

/** O vínculo é visto dos dois lados: no grupo aponta para o canal, e no canal para o grupo. */
const GROUP_FROM = `
  FROM community.tb_comunidade c
  JOIN community.tb_mode m ON m.id_mode = c.fk_id_mode
  LEFT JOIN LATERAL (
    SELECT CASE WHEN v.fk_id_grupo = c.id_comunidade THEN v.fk_id_canal ELSE v.fk_id_grupo END AS other_id
    FROM community.tb_comunidade_vinculo v WHERE c.id_comunidade IN (v.fk_id_grupo, v.fk_id_canal) LIMIT 1
  ) link ON TRUE`;

const blacklistSelect = (source: string) =>
  `SELECT id_item AS id, kind, pattern, reason, fk_id_comunidade AS "groupId", created_at AS "createdAt" FROM ${source}`;

class GroupsService {
  async list() {
    const result = await pool.query(
      `SELECT ${GROUP_COLUMNS},
              (SELECT json_build_object('id', b.id_bot, 'name', b.name, 'iconName', b.icon, 'themeColor', b.theme_color)
               FROM bot_engine.tb_comunidade_bot_setting s JOIN bot_engine.tb_bot b ON b.id_bot = s.fk_id_bot AND b.category = 'Moderação'
               WHERE s.fk_id_comunidade = c.id_comunidade AND s.is_enabled AND s.presence <> 'absent' ORDER BY b.sort_order LIMIT 1) AS "moderatorBot"
       ${GROUP_FROM} WHERE c.status = 'active' ORDER BY c.is_official DESC, c.name`,
    );
    return result.rows;
  }

  async get(groupId: string) {
    const result = await pool.query(`SELECT ${GROUP_COLUMNS}, c.is_forum AS "isForum" ${GROUP_FROM} WHERE c.id_comunidade = $1`, [groupId]);
    if (!result.rows[0]) throw new HttpError(404, 'Grupo não encontrado.');
    return result.rows[0];
  }

  /** Cadastrar o ID de um grupo desativado o reativa com os novos dados. */
  async create(input: GroupInput, userId: string) {
    if (!/^-?\d{1,20}$/.test(input.platformId ?? '')) throw new HttpError(400, 'O ID do Telegram deve conter apenas números.');
    if (await blockedChatsService.isBlocked(input.platformId!)) throw new HttpError(409, 'Este chat está bloqueado. Desbloqueie-o antes de cadastrar.');
    const result = await pool.query(
      `INSERT INTO community.tb_comunidade AS c
         (name, description, is_official, is_vip, cover_image_url, icon_name, theme_color, type, visibility, language, fk_id_mode, platform, platform_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
               COALESCE((SELECT id_mode FROM community.tb_mode WHERE name = $11), (SELECT id_mode FROM community.tb_mode WHERE name = 'Geral')), 'telegram', $12)
       ON CONFLICT (platform, platform_id) DO UPDATE
       SET name = EXCLUDED.name, description = EXCLUDED.description, is_official = EXCLUDED.is_official, is_vip = EXCLUDED.is_vip,
           cover_image_url = EXCLUDED.cover_image_url, icon_name = EXCLUDED.icon_name, theme_color = EXCLUDED.theme_color, type = EXCLUDED.type,
           visibility = EXCLUDED.visibility, language = EXCLUDED.language, fk_id_mode = EXCLUDED.fk_id_mode, status = 'active', updated_at = NOW()
       WHERE c.status <> 'active'
       RETURNING id_comunidade`,
      [input.name, input.description || null, input.isOfficial ?? true, input.isVip ?? false, await resolveImageField(input.coverImageUrl, userId) ?? null,
        input.iconName || 'Users', input.themeColor || '#9333ea', input.type, input.visibility || 'public', input.language || 'pt-BR',
        input.mode || 'Geral', input.platformId],
    );
    if (!result.rows[0]) throw new HttpError(409, 'Já existe um grupo ou canal cadastrado com este ID do Telegram.');
    return this.get(result.rows[0].id_comunidade);
  }

  async update(groupId: string, input: GroupInput, userId: string) {
    const current = await this.get(groupId);
    const isForum = input.isForum ?? current.isForum;
    const isLinked = input.isLinkedToChannel ?? current.isLinkedToChannel;
    if (isForum && isLinked) throw new HttpError(409, 'Um grupo não pode ter o Modo Fórum ativado e um canal vinculado ao mesmo tempo.');
    if (input.isLinkedToChannel && !input.linkedChannelId) throw new HttpError(400, 'Escolha o canal que será vinculado.');

    // Só entram no UPDATE os campos enviados: null limpa o valor e a ausência o preserva.
    const columns: Record<string, unknown> = {
      name: input.name, description: input.description, language: input.language, visibility: input.visibility, theme_color: input.themeColor,
      icon_name: input.iconName, type: input.type, is_forum: input.isForum, is_official: input.isOfficial, is_vip: input.isVip,
      cover_image_url: await resolveImageField(input.coverImageUrl, userId),
      fk_id_mode: input.mode === undefined ? undefined : await this.modeId(input.mode),
    };
    const changes = Object.entries(columns).filter(([, value]) => value !== undefined);
    await transaction(async (client) => {
      if (changes.length) {
        await client.query(
          `UPDATE community.tb_comunidade SET ${changes.map(([column], index) => `${column} = $${index + 2}`).join(', ')}, updated_at = NOW()
           WHERE id_comunidade = $1`,
          [groupId, ...changes.map(([, value]) => value)],
        );
      }
      if (input.isLinkedToChannel === false) {
        await client.query('DELETE FROM community.tb_comunidade_vinculo WHERE $1 IN (fk_id_grupo, fk_id_canal)', [groupId]);
      } else if (input.isLinkedToChannel) {
        const isChannel = (input.type ?? current.type) === 'channel';
        const [group, channel] = isChannel ? [input.linkedChannelId, groupId] : [groupId, input.linkedChannelId];
        await client.query('DELETE FROM community.tb_comunidade_vinculo WHERE fk_id_grupo = $1 OR fk_id_canal = $2', [group, channel]);
        await client.query('INSERT INTO community.tb_comunidade_vinculo (fk_id_grupo, fk_id_canal) VALUES ($1, $2)', [group, channel]);
      }
    });
    const updated = await this.get(groupId);
    await invalidateGatewayCache({ chatId: updated.platformId, scopes: ['communities'] });
    return updated;
  }

  async deactivate(groupId: string): Promise<void> {
    const bots = await transaction(async (client) => {
      const result = await client.query(
        `UPDATE community.tb_comunidade SET status = 'inactive', updated_at = NOW()
         WHERE id_comunidade = $1 AND status <> 'inactive' RETURNING platform_id`, [groupId]);
      if (!result.rows[0]) throw new HttpError(404, 'Grupo não encontrado ou já desativado.');
      await client.query('DELETE FROM community.tb_comunidade_vinculo WHERE $1 IN (fk_id_grupo, fk_id_canal)', [groupId]);
      const settings = await client.query(
        'UPDATE bot_engine.tb_comunidade_bot_setting SET is_enabled = FALSE, updated_at = NOW() WHERE fk_id_comunidade = $1 RETURNING fk_id_bot', [groupId]);
      return settings.rows.map((row) => ({ botId: row.fk_id_bot as string, chatId: result.rows[0].platform_id as string }));
    });
    await Promise.all(bots.map(({ botId, chatId }) => invalidateGatewayConfig(botId, chatId, false)));
  }

  async modes() {
    return (await pool.query('SELECT id_mode AS id, name FROM community.tb_mode WHERE is_active ORDER BY name')).rows;
  }

  /** Canais sem vínculo, mais o que já pertence ao grupo informado. */
  async availableChannels(groupId?: string) {
    const result = await pool.query(
      `SELECT c.id_comunidade AS id, c.name, c.platform_id AS "platformId" FROM community.tb_comunidade c
       LEFT JOIN community.tb_comunidade_vinculo v ON v.fk_id_canal = c.id_comunidade
       WHERE c.type = 'channel' AND c.status = 'active' AND (v.fk_id_canal IS NULL OR v.fk_id_grupo = $1) ORDER BY c.name`, [groupId ?? null]);
    return result.rows;
  }

  async availableGroups(channelId?: string) {
    const result = await pool.query(
      `SELECT c.id_comunidade AS id, c.name, c.platform_id AS "platformId" FROM community.tb_comunidade c
       LEFT JOIN community.tb_comunidade_vinculo v ON v.fk_id_grupo = c.id_comunidade
       WHERE c.type IN ('group', 'supergroup') AND NOT c.is_forum AND c.status = 'active'
         AND (v.fk_id_grupo IS NULL OR v.fk_id_canal = $1) ORDER BY c.name`,
      [channelId ?? null]);
    return result.rows;
  }

  /** Itens que valem no grupo; sem grupo, todos os itens. */
  async blacklist(groupId: string | null) {
    const result = await pool.query(
      `${blacklistSelect('community.tb_blacklist_item')} WHERE $1::uuid IS NULL OR fk_id_comunidade IS NULL OR fk_id_comunidade = $1 ORDER BY created_at DESC`, [groupId]);
    return result.rows;
  }

  async addToBlacklist(groupId: string | null, input: { kind?: string; pattern: string; reason?: string | null }, userId: string) {
    const pattern = input.pattern.trim().toLowerCase();
    if (!pattern) throw new HttpError(400, 'Informe o link ou a palavra.');
    const result = await pool.query(
      `WITH item AS (
         INSERT INTO community.tb_blacklist_item (fk_id_comunidade, kind, pattern, reason, fk_id_created_by) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (fk_id_comunidade, pattern) DO UPDATE SET kind = EXCLUDED.kind, reason = EXCLUDED.reason RETURNING *
       ) ${blacklistSelect('item')}`,
      [groupId, input.kind ?? 'url', pattern, input.reason ?? null, userId],
    );
    await invalidateGatewayCache({ scopes: ['blacklist'] });
    return result.rows[0];
  }

  async removeFromBlacklist(groupId: string, itemId: number): Promise<void> {
    const result = await pool.query(
      'DELETE FROM community.tb_blacklist_item WHERE id_item = $1 AND (fk_id_comunidade = $2 OR fk_id_comunidade IS NULL)', [itemId, groupId]);
    if (!result.rowCount) throw new HttpError(404, 'Item não encontrado.');
    await invalidateGatewayCache({ scopes: ['blacklist'] });
  }

  async removePattern(pattern: string): Promise<void> {
    const result = await pool.query(
      'DELETE FROM community.tb_blacklist_item WHERE pattern = $1 AND fk_id_comunidade IS NULL', [pattern.trim().toLowerCase()]);
    if (!result.rowCount) throw new HttpError(404, 'Este item não está na lista negra.');
    await invalidateGatewayCache({ scopes: ['blacklist'] });
  }

  async moderationBots(groupId: string) {
    const result = await pool.query(
      `SELECT b.id_bot AS id, b.name, b.icon AS "iconName", b.theme_color AS "themeColor", COALESCE(s.is_enabled, FALSE) AS "isEnabled"
       FROM bot_engine.tb_bot b
       LEFT JOIN bot_engine.tb_comunidade_bot_setting s ON s.fk_id_bot = b.id_bot AND s.fk_id_comunidade = $1
       WHERE b.category = 'Moderação' AND b.is_active ORDER BY b.sort_order`, [groupId]);
    return result.rows;
  }

  async setModerationBot(groupId: string, botId: string, isEnabled: boolean): Promise<void> {
    const chatId = await this.moderationTarget(groupId, botId);
    const previous = await transaction(async (client) => {
      await client.query(
        `INSERT INTO bot_engine.tb_comunidade_bot_setting (fk_id_comunidade, fk_id_bot, is_enabled) VALUES ($1, $2, $3)
         ON CONFLICT (fk_id_comunidade, fk_id_bot) DO UPDATE SET is_enabled = EXCLUDED.is_enabled, updated_at = NOW()`, [groupId, botId, isEnabled]);
      return isEnabled ? this.releaseOtherModerators(client, groupId, botId) : [];
    });
    for (const id of previous) await invalidateGatewayConfig(id, chatId, false);
    await invalidateGatewayConfig(botId, chatId, isEnabled);
    await this.syncClubPromotions(Number(chatId));
  }

  /** Um grupo tem um moderador só: ligar um bot desliga os outros. */
  async releaseOtherModerators(db: Queryable, groupId: string, botId: string): Promise<string[]> {
    return (await db.query(
      `UPDATE bot_engine.tb_comunidade_bot_setting s SET is_enabled = FALSE, updated_at = NOW()
       FROM bot_engine.tb_bot b WHERE b.id_bot = s.fk_id_bot AND b.category = 'Moderação' AND s.fk_id_comunidade = $1 AND s.fk_id_bot <> $2 AND s.is_enabled
       RETURNING s.fk_id_bot AS id`, [groupId, botId])).rows.map((row) => row.id);
  }

  /**
   * Passa os cargos do Clubinho para o moderador atual: o gateway faz o bot anterior despromover e o novo promover. Se ele estiver fora do
   * ar, a rotina diária de assinaturas repete a conferência.
   */
  async syncClubPromotions(chatId: number): Promise<void> {
    if (!process.env.GATEWAY_SECRET) return;
    await callGateway('/internal/club/sync-group', { chatId })
      .catch((error) => console.warn('[Groups] Os cargos do Clubinho serão conferidos pela rotina diária:', error instanceof Error ? error.message : error));
  }

  async moderationConfig(groupId: string, botId: string) {
    await this.moderationTarget(groupId, botId);
    const result = await pool.query(
      'SELECT config_data FROM bot_engine.tb_comunidade_bot_setting WHERE fk_id_comunidade = $1 AND fk_id_bot = $2', [groupId, botId]);
    return moderationConfig(result.rows[0]?.config_data);
  }

  async saveModerationConfig(groupId: string, botId: string, config: object) {
    const chatId = await this.moderationTarget(groupId, botId);
    const result = await pool.query(
      `INSERT INTO bot_engine.tb_comunidade_bot_setting (fk_id_comunidade, fk_id_bot, is_enabled, config_data) VALUES ($1, $2, FALSE, $3::jsonb)
       ON CONFLICT (fk_id_comunidade, fk_id_bot) DO UPDATE SET config_data = EXCLUDED.config_data, updated_at = NOW() RETURNING config_data`,
      [groupId, botId, JSON.stringify(config)]);
    await invalidateGatewayConfig(botId, chatId, true);
    return moderationConfig(result.rows[0].config_data);
  }

  async openClose(groupId: string, input: { action: 'open' | 'close'; botId?: string; topicId?: number | null }) {
    const group = await this.get(groupId);
    const bot = await pool.query(
      `SELECT s.fk_id_bot FROM bot_engine.tb_comunidade_bot_setting s
       JOIN bot_engine.tb_bot b ON b.id_bot = s.fk_id_bot AND b.is_active AND b.category = 'Moderação'
       WHERE s.fk_id_comunidade = $1 AND s.is_enabled AND ($2::text IS NULL OR s.fk_id_bot = $2)
       ORDER BY b.sort_order LIMIT 1`,
      [groupId, input.botId ?? null],
    );
    const botId = bot.rows[0]?.fk_id_bot as string | undefined;
    if (!botId) throw new HttpError(409, 'Nenhum bot de moderação está ativo neste grupo.');
    await callGateway(`/internal/bots/${encodeURIComponent(botId)}/group-state`, {
      chatId: Number(group.platformId),
      action: input.action,
      topicId: input.topicId ?? null,
    });
    if (input.topicId !== undefined && input.topicId !== null) {
      const current = await this.moderationConfig(groupId, botId);
      const topics = current.topics.map((topic) => (
        topic.id === input.topicId ? { ...topic, status: input.action === 'open' ? 'open' : 'close' } : topic
      ));
      await pool.query(
        'UPDATE bot_engine.tb_comunidade_bot_setting SET config_data = jsonb_set(config_data, \'{topics}\', $3::jsonb, TRUE), updated_at = NOW() WHERE fk_id_comunidade = $1 AND fk_id_bot = $2',
        [groupId, botId, JSON.stringify(topics)],
      );
      await invalidateGatewayCache({ botId, chatId: group.platformId, scopes: ['communities'], syncPermissions: false });
    }
    return { ok: true, action: input.action, topicId: input.topicId ?? null };
  }

  private async modeId(name: string): Promise<number> {
    const result = await pool.query('SELECT id_mode FROM community.tb_mode WHERE name = $1', [name]);
    if (!result.rows[0]) throw new HttpError(400, 'O modo informado não existe.');
    return result.rows[0].id_mode;
  }

  private async moderationTarget(groupId: string, botId: string): Promise<string> {
    const result = await pool.query(
      `SELECT c.platform_id FROM community.tb_comunidade c, bot_engine.tb_bot b
       WHERE c.id_comunidade = $1 AND b.id_bot = $2 AND b.category = 'Moderação'`, [groupId, botId]);
    if (!result.rows[0]) throw new HttpError(404, 'Grupo ou bot de moderação não encontrado.');
    return result.rows[0].platform_id;
  }
}

export const groupsService = new GroupsService();
