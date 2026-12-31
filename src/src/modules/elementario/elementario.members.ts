import crypto from 'crypto';
import { PoolClient } from 'pg';
import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { channelOf, cleanChannel, rewardIdsOf } from '../twitch/twitch.channel';
import { eraseGames } from '../games/games.store';
import { slugify } from '../contents/contents.service';
import { twitchUrl } from '../twitch/twitch.profile';
import { holdsBenefit, inClub, planBadge } from '../vips/club-rights.service';
import { removeAvatar, storeAvatar } from './avatar-store';
import { elementarioCatalog } from './elementario.catalog';

export interface MemberUpdate {
  name?: string; handle?: string; avatar?: string | null; isPublic?: boolean; /** Só pela página de streamer, que confere a Twitch. */ isStreamer?: boolean; rankingEnabled?: boolean; defaultSeasonId?: number | null;
  helpEnabled?: boolean; dmEnabled?: boolean; mentionsEnabled?: boolean;
}

/** Colunas que o PATCH altera sem tratamento. */
const COLUMNS = {
  isPublic: 'is_public', rankingEnabled: 'ranking_enabled', defaultSeasonId: 'fk_id_default_season',
  helpEnabled: 'help_enabled', dmEnabled: 'dm_enabled', mentionsEnabled: 'mentions_enabled', isStreamer: 'is_streamer',
} as const;

const isDuplicate = (error: unknown) => typeof error === 'object' && error !== null && Reflect.get(error, 'code') === '23505';

/** Perfil, preferências e coleção de quem entrou no site. A coleção é a mesma usada pelo bot. */
class ElementarioMembers {
  async profile(userId: string) {
    await this.ensureHandle(userId);
    const result = await pool.query(
      `SELECT COALESCE(config.display_name, person.name) AS name, config.handle, COALESCE(config.avatar_url, person.avatar_url) AS "avatarUrl",
              config.is_public AS "isPublic", config.ranking_enabled AS "rankingEnabled", config.fk_id_default_season AS "defaultSeasonId",
              config.help_enabled AS "helpEnabled", config.dm_enabled AS "dmEnabled", config.mentions_enabled AS "mentionsEnabled", person.created_at AS since,
              ARRAY(SELECT provider::text FROM iam.tb_user_identity WHERE fk_id_user = person.id_user ORDER BY provider) AS providers,
              ${inClub('person.id_user')} AS "isClubMember", ${planBadge('person.id_user')} AS "clubBadge", ${holdsBenefit('person.id_user', 'publicarCombos')} AS "canPublishCombos",
              EXISTS (SELECT 1 FROM gamification.tb_fortcards_player player WHERE player.fk_id_user = person.id_user) AS "hasFortcards"
       FROM iam.vw_user_profile person JOIN gamification.tb_elemental_user_config config ON config.fk_id_user = person.id_user WHERE person.id_user = $1`, [userId]);
    const notifications = await this.notifications(userId);
    return { ...result.rows[0], unreadNotifications: notifications.filter((item) => item.isUnread).length };
  }

  async update(userId: string, input: MemberUpdate) {
    await this.ensureHandle(userId);
    const changes: [string, unknown][] = Object.entries(COLUMNS)
      .filter(([key]) => input[key as keyof typeof COLUMNS] !== undefined).map(([key, column]) => [column, input[key as keyof typeof COLUMNS]]);
    if (input.name !== undefined) {
      if (!input.name.trim()) throw new HttpError(400, 'Informe um nome.');
      changes.push(['display_name', input.name.trim()]);
    }
    if (input.handle !== undefined) {
      const handle = input.handle.trim().toLowerCase();
      if (!/^[a-z0-9_]{3,30}$/.test(handle)) throw new HttpError(400, 'O endereço deve ter de 3 a 30 letras sem acento, números ou _.');
      changes.push(['handle', handle]);
    }
    const previous = input.avatar === undefined ? null : await this.avatar(userId);
    const avatarUrl = input.avatar ? await storeAvatar(input.avatar) : null;
    if (input.avatar !== undefined) changes.push(['avatar_url', avatarUrl]);
    try {
      if (changes.length) {
        // Os nomes de coluna vêm das listas acima, nunca da requisição.
        await pool.query(
          `UPDATE gamification.tb_elemental_user_config SET ${changes.map(([column], index) => `${column} = $${index + 2}`).join(', ')}, updated_at = NOW()
           WHERE fk_id_user = $1`, [userId, ...changes.map(([, value]) => value)]);
      }
    } catch (error) {
      await removeAvatar(avatarUrl);
      if (isDuplicate(error)) throw new HttpError(409, 'Este endereço já está em uso. Escolha outro.');
      throw error;
    }
    await removeAvatar(previous);
    return this.profile(userId);
  }

  /**
   * Apaga o que pertence ao Elementário. A conta é a mesma do FortCards: quem joga lá mantém o perfil e as ligações com o Google e a Twitch, a não ser que peça
   * a exclusão da conta inteira (`isAccount`). Quem usa os bots mantém sempre a conta do Telegram, da qual dependem moderação e assinaturas; a criada
   * só pelo Google ou pela Twitch é apagada por inteiro, com a coleção do FortCards junto.
   */
  async remove(userId: string, isAccount = false): Promise<void> {
    const avatar = await this.avatar(userId);
    const [channel, rewardIds] = [await channelOf(userId), await rewardIdsOf(userId)];
    const isKept = await transaction(async (client) => {
      // Os agradecimentos que a pessoa fez continuam contando para quem a ajudou.
      await client.query(`DELETE FROM gamification.tb_elemental_help_log WHERE fk_id_sender = $1`, [userId]);
      await client.query('DELETE FROM gamification.tb_fortme_thanks_session WHERE fk_requester = $1 OR fk_helper = $1', [userId]);
      await client.query('DELETE FROM gamification.tb_elemental_collection WHERE fk_id_user = $1', [userId]);
      await client.query('DELETE FROM gamification.tb_elemental_cover WHERE fk_id_user = $1', [userId]);
      await eraseGames(client, userId);
      // Os combos saem do site e continuam no histórico do bot.
      await client.query('UPDATE cosmetics.tb_combo SET published_at = NULL, updated_at = NOW() WHERE fk_id_user = $1 AND published_at IS NOT NULL', [userId]);
      if (!isAccount && (await client.query('SELECT 1 FROM gamification.tb_fortcards_player WHERE fk_id_user = $1', [userId])).rowCount) {
        // Nome, foto, endereço, privacidade e participação no ranking valem para os dois sites. Só as preferências do Elementário voltam ao começo.
        await client.query(
          `UPDATE gamification.tb_elemental_user_config SET fk_id_default_season = DEFAULT, help_enabled = DEFAULT, dm_enabled = DEFAULT, mentions_enabled = DEFAULT,
             notifications_read_at = DEFAULT, updated_at = NOW() WHERE fk_id_user = $1`, [userId]);
        return true;
      }
      await client.query('DELETE FROM gamification.tb_elemental_user_config WHERE fk_id_user = $1', [userId]);
      await client.query(`DELETE FROM iam.tb_user_identity WHERE fk_id_user = $1 AND provider IN ('google', 'twitch')`, [userId]);
      await client.query('DELETE FROM gamification.tb_fortcards_streamer WHERE fk_id_user = $1', [userId]);
      await client.query(
        `DELETE FROM iam.tb_user u USING iam.tb_role r WHERE u.id_user = $1 AND r.id_role = u.fk_id_role AND NOT r.is_admin
           AND NOT EXISTS (SELECT 1 FROM iam.tb_user_identity i WHERE i.fk_id_user = u.id_user)
           AND NOT EXISTS (SELECT 1 FROM economy.tb_subscription s WHERE s.fk_id_user = u.id_user)`, [userId]);
      return false;
    });
    if (isKept) return;
    await removeAvatar(avatar);
    if (channel && channel.status !== 'disconnected') void cleanChannel(channel, rewardIds);
  }

  // Coleção ----------------------------------------------------------------------------------------------------

  async collection(userId: string, seasonId: number) {
    const result = await pool.query(
      `SELECT fk_id_variant AS "variantId", is_dominated AS "isDominated" FROM gamification.tb_elemental_collection
       WHERE fk_id_user = $1 AND fk_id_season = $2 ORDER BY fk_id_variant`, [userId, seasonId]);
    return result.rows;
  }

  /** Ao contrário do bot, o site também completa temporadas passadas. Elementais no cofre ficam de fora. */
  async mark(userId: string, seasonId: number, variantId: number, isDominated?: boolean) {
    const result = await pool.query(
      `INSERT INTO gamification.tb_elemental_collection AS mark (fk_id_user, fk_id_season, fk_id_variant, is_dominated, origin)
       SELECT $1, sv.fk_id_season, sv.fk_id_variant, COALESCE($4, FALSE), 'site' FROM gamification.tb_elemental_season_variant sv
       JOIN gamification.tb_elemental_variant v ON v.id_elemental_variant = sv.fk_id_variant AND v.is_active
       WHERE sv.fk_id_season = $2 AND sv.fk_id_variant = $3 AND sv.is_available
       ON CONFLICT (fk_id_user, fk_id_season, fk_id_variant) DO UPDATE SET is_dominated = COALESCE($4, mark.is_dominated)
       RETURNING fk_id_variant AS "variantId", is_dominated AS "isDominated"`, [userId, seasonId, variantId, isDominated ?? null]);
    if (!result.rows[0]) throw new HttpError(404, 'Este elemental não está disponível nesta temporada.');
    return result.rows[0];
  }

  async unmark(userId: string, seasonId: number, variantId: number): Promise<void> {
    await pool.query('DELETE FROM gamification.tb_elemental_collection WHERE fk_id_user = $1 AND fk_id_season = $2 AND fk_id_variant = $3', [userId, seasonId, variantId]);
  }

  // Perfil público ---------------------------------------------------------------------------------------------

  async publicProfile(handle: string) {
    const person = await this.publicMember(handle);
    const [standing, totals] = await Promise.all([
      elementarioCatalog.standing(person.userId),
      pool.query(
        `SELECT
           (SELECT COUNT(*)::int FROM gamification.tb_elemental_collection WHERE fk_id_user = $1) AS collected,
           (SELECT COUNT(*)::int FROM gamification.tb_elemental_help_log WHERE fk_id_sender = $1 AND action = 'thank' AND is_scored) AS helps,
           (SELECT COUNT(*)::int FROM gamification.tb_fortcards_album WHERE fk_id_user = $1) AS fortcards`,
        [person.userId],
      ),
    ]);
    const collected = standing?.collected ?? totals.rows[0].collected;
    const helps = standing?.helps ?? totals.rows[0].helps;
    const points = standing?.points ?? (collected * 20 + helps * 10);
    return {
      name: person.name, handle: person.handle, avatarUrl: person.avatarUrl, since: person.since, clubBadge: person.clubBadge, twitchUrl: person.twitchUrl,
      collected, helps, points, position: standing?.position ?? null, fortcards: totals.rows[0].fortcards as number,
    };
  }

  async publicCollection(handle: string, seasonId: number) {
    return this.collection((await this.publicMember(handle)).userId, seasonId);
  }

  /** Um perfil privado responde o mesmo que um inexistente. */
  async publicMember(handle: string) {
    const result = await pool.query(
      `SELECT person.id_user AS "userId", COALESCE(config.display_name, person.name) AS name, config.handle,
              COALESCE(config.avatar_url, person.avatar_url) AS "avatarUrl", person.created_at AS since, ${planBadge('person.id_user')} AS "clubBadge", ${twitchUrl('person.id_user')} AS "twitchUrl"
       FROM gamification.tb_elemental_user_config config JOIN iam.vw_user_profile person ON person.id_user = config.fk_id_user AND person.status = 'active'
       WHERE config.handle = LOWER($1) AND config.is_public`, [handle]);
    if (!result.rows[0]) throw new HttpError(404, 'Este Elementário não existe ou é privado.');
    return result.rows[0];
  }

  // Avisos -----------------------------------------------------------------------------------------------------

  /** Os avisos são montados na hora; só a data da última leitura é gravada. */
  async notifications(userId: string): Promise<{ id: string; kind: string; title: string; date: Date; isUnread: boolean; path: string }[]> {
    const result = await pool.query(
      `SELECT feed.*, feed.date > COALESCE((SELECT notifications_read_at FROM gamification.tb_elemental_user_config WHERE fk_id_user = $1), '-infinity') AS "isUnread"
       FROM (
         SELECT 'news:' || id_news AS id, 'news' AS kind, title::text, published_at AS date, '/noticias/' || slug AS path
         FROM gamification.tb_elemental_news WHERE is_published AND published_at BETWEEN NOW() - INTERVAL '30 days' AND NOW()
         UNION ALL
         SELECT 'event:' || id_event, 'event', title || ' em ' || TO_CHAR(starts_on, 'DD/MM'), created_at, '/calendario'
         FROM gamification.tb_elemental_event WHERE starts_on BETWEEN (NOW() AT TIME ZONE 'America/Sao_Paulo')::date AND (NOW() AT TIME ZONE 'America/Sao_Paulo')::date + 7
         UNION ALL
         SELECT 'thanks:' || h.fk_id_receiver || ':' || EXTRACT(EPOCH FROM h.created_at)::bigint, 'thanks',
                COALESCE(config.display_name, person.name) || ' agradeceu sua ajuda com ' || COUNT(*) || CASE WHEN COUNT(*) = 1 THEN ' elemental' ELSE ' elementais' END,
                h.created_at, '/ranking'
         FROM gamification.tb_elemental_help_log h JOIN iam.vw_user_profile person ON person.id_user = h.fk_id_receiver
         LEFT JOIN gamification.tb_elemental_user_config config ON config.fk_id_user = h.fk_id_receiver
         WHERE h.fk_id_sender = $1 AND h.action = 'thank' AND h.created_at > NOW() - INTERVAL '30 days'
         GROUP BY h.fk_id_receiver, h.created_at, config.display_name, person.name
       ) feed ORDER BY feed.date DESC LIMIT 20`, [userId]);
    return result.rows;
  }

  async readNotifications(userId: string): Promise<void> {
    await pool.query('UPDATE gamification.tb_elemental_user_config SET notifications_read_at = NOW() WHERE fk_id_user = $1', [userId]);
  }

  // ------------------------------------------------------------------------------------------------------------

  private async avatar(userId: string): Promise<string | null> {
    const result = await pool.query('SELECT avatar_url FROM gamification.tb_elemental_user_config WHERE fk_id_user = $1', [userId]);
    return result.rows[0]?.avatar_url ?? null;
  }

  /** Reserva o endereço público na primeira visita, a partir do @ ou do nome. */
  private async ensureHandle(userId: string): Promise<void> {
    const result = await pool.query(
      `SELECT person.username, person.name, config.handle FROM iam.vw_user_profile person
       LEFT JOIN gamification.tb_elemental_user_config config ON config.fk_id_user = person.id_user WHERE person.id_user = $1`, [userId]);
    const person = result.rows[0];
    if (!person) throw new HttpError(404, 'Conta não encontrada.');
    if (person.handle) return;
    const base = slugify(person.username || person.name).replace(/-/g, '_').slice(0, 24) || 'colecionador';
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const handle = attempt === 0 && base.length >= 3 ? base : `${base}_${crypto.randomInt(1000, 99999)}`;
      try {
        await pool.query(
          `INSERT INTO gamification.tb_elemental_user_config AS config (fk_id_user, handle) VALUES ($1, $2)
           ON CONFLICT (fk_id_user) DO UPDATE SET handle = COALESCE(config.handle, EXCLUDED.handle)`, [userId, handle]);
        return;
      } catch (error) {
        if (!isDuplicate(error)) throw error;
      }
    }
    throw new HttpError(409, 'Não foi possível reservar seu endereço. Tente de novo.');
  }
}

/**
 * Leva a coleção, os combos e o perfil de uma conta para a que fica com ela, dentro da transação de quem chama.
 * Devolve a foto que deixou de ser usada, se houver.
 */
export async function mergeMembers(client: PoolClient, from: string, into: string): Promise<string | null> {
  await client.query(
    `INSERT INTO gamification.tb_elemental_collection AS mark (fk_id_user, fk_id_season, fk_id_variant, fk_id_comunidade, is_dominated, origin, marked_at)
     SELECT $2, fk_id_season, fk_id_variant, fk_id_comunidade, is_dominated, origin, marked_at FROM gamification.tb_elemental_collection WHERE fk_id_user = $1
     ON CONFLICT (fk_id_user, fk_id_season, fk_id_variant) DO UPDATE
     SET is_dominated = mark.is_dominated OR EXCLUDED.is_dominated, marked_at = LEAST(mark.marked_at, EXCLUDED.marked_at)`, [from, into]);
  await client.query('UPDATE cosmetics.tb_combo SET fk_id_user = $2 WHERE fk_id_user = $1', [from, into]);
  const { rows: [profile] } = await client.query(
    `DELETE FROM gamification.tb_elemental_user_config WHERE fk_id_user = $1
     RETURNING handle, display_name, avatar_url, is_public, ranking_enabled, fk_id_default_season, is_streamer`, [from]);
  if (!profile) return null;
  // O perfil do site só é aproveitado se a outra conta ainda não tiver um. Quem saiu do ranking em uma delas continua fora.
  const moved = await client.query(
    `INSERT INTO gamification.tb_elemental_user_config AS config (fk_id_user, handle, display_name, avatar_url, is_public, ranking_enabled, fk_id_default_season)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (fk_id_user) DO UPDATE SET handle = EXCLUDED.handle, display_name = EXCLUDED.display_name, avatar_url = EXCLUDED.avatar_url,
       is_public = EXCLUDED.is_public, ranking_enabled = config.ranking_enabled AND EXCLUDED.ranking_enabled, fk_id_default_season = EXCLUDED.fk_id_default_season
     WHERE config.handle IS NULL`,
    [into, profile.handle, profile.display_name, profile.avatar_url, profile.is_public, profile.ranking_enabled, profile.fk_id_default_season]);
  if (!moved.rowCount && !profile.ranking_enabled) {
    await client.query('UPDATE gamification.tb_elemental_user_config SET ranking_enabled = FALSE WHERE fk_id_user = $1', [into]);
  }
  if (profile.is_streamer) await client.query('UPDATE gamification.tb_elemental_user_config SET is_streamer = TRUE WHERE fk_id_user = $1', [into]);
  return moved.rowCount ? null : profile.avatar_url;
}

export const elementarioMembers = new ElementarioMembers();
