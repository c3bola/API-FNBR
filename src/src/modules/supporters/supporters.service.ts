import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../../shared/http';
import { resolveImageField } from '../../shared/storage/image-store';
import { TODAY } from '../bots/bots.service';
import { clubSuspended } from '../moderation/in-force';

/** Assinatura em vigor, sem punição: a mesma regra de `clubRightsService.isActive`, para usar dentro de outra consulta. */
export const activeMember = (userColumn: string) => `EXISTS (
  SELECT 1 FROM economy.tb_subscription sub WHERE sub.fk_id_user = ${userColumn} AND sub.status = 'active' AND sub.end_date >= ${TODAY}
    AND NOT ${clubSuspended('sub.fk_id_user')})`;

export interface SupporterCodeInput {
  code: string; ownerName: string; description?: string; imageUrl?: string | null; linkUrl?: string | null; placements: string[]; sortOrder?: number; isActive?: boolean;
  /** Grupos em que o código aparece nas imagens dos bots. Vazio: em todos. */
  communityIds?: string[];
}

/** Como a camada do código no Fabric escolhe o que escrever. */
export const SUPPORT_MODES = ['first', 'fixed', 'random', 'all'] as const;
export type SupportMode = typeof SUPPORT_MODES[number];
export interface SupportChoice { mode?: string | null; code?: string | null }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PUBLIC = `
  id_supporter_code AS id, code, owner_name AS "ownerName", description, image_url AS "imageUrl", link_url AS "linkUrl", placements`;
const COLUMNS = `${PUBLIC}, sort_order AS "sortOrder", is_active AS "isActive", community_ids AS "communityIds"`;
const ORDER = 'ORDER BY sort_order, id_supporter_code';

/** Membros do Clubinho no site e códigos de apoiador da comunidade. */
class SupportersService {
  /** Quem desligou a participação no ranking não quer aparecer no site: entra só na contagem. */
  async members() {
    const result = await pool.query(
      `SELECT COALESCE(config.display_name, person.name) AS name, COALESCE(config.avatar_url, person.avatar_url) AS "avatarUrl",
              CASE WHEN config.is_public THEN config.handle END AS handle, COALESCE(config.ranking_enabled, TRUE) AS visible
       FROM iam.vw_user_profile person LEFT JOIN gamification.tb_elemental_user_config config ON config.fk_id_user = person.id_user
       WHERE person.status = 'active' AND ${activeMember('person.id_user')}
       ORDER BY LOWER(COALESCE(config.display_name, person.name)), person.id_user`);
    const members = result.rows.filter((row) => row.visible).map(({ visible: _visible, ...member }) => member);
    return { total: result.rows.length, members };
  }

  async activeCodes() {
    return (await pool.query(`SELECT ${PUBLIC} FROM economy.tb_supporter_code WHERE is_active AND placements <> '{}' ${ORDER}`)).rows;
  }

  /**
   * Códigos escritos numa imagem de bot. Valem os marcados para as imagens e liberados para o grupo
   * (sem grupo, no privado ou no site, só os liberados para todos). O modo vem da camada do código no Fabric:
   * o primeiro da ordem, um fixo, um sorteado a cada imagem ou todos.
   */
  async cardCodes(communityId: string | null, choice: SupportChoice = {}): Promise<string[]> {
    const mode: SupportMode = SUPPORT_MODES.includes(choice.mode as SupportMode) ? choice.mode as SupportMode : 'first';
    if (mode === 'fixed' && choice.code) {
      const fixed = await pool.query('SELECT code FROM economy.tb_supporter_code WHERE is_active AND LOWER(code) = LOWER($1)', [choice.code]);
      if (fixed.rows[0]) return [fixed.rows[0].code];
    }
    const eligible = (await pool.query(
      `SELECT code FROM economy.tb_supporter_code
       WHERE is_active AND 'card' = ANY(placements) AND (community_ids = '{}' OR $1::uuid = ANY(community_ids)) ${ORDER}`, [communityId])).rows.map((row) => row.code as string);
    if (mode === 'all') return eligible;
    if (mode === 'random' && eligible.length) return [eligible[Math.floor(Math.random() * eligible.length)]];
    return eligible.slice(0, 1);
  }

  async codes() {
    return (await pool.query(`SELECT ${COLUMNS} FROM economy.tb_supporter_code ${ORDER}`)).rows;
  }

  async saveCode(id: number | null, input: SupporterCodeInput, userId: string) {
    const values = [input.code.trim(), input.ownerName.trim(), input.description?.trim() ?? '', await resolveImageField(input.imageUrl, userId) ?? null,
      input.linkUrl?.trim() || null, [...new Set(input.placements)], input.sortOrder ?? 0, input.isActive ?? true, await this.groups(input.communityIds)];
    if (!values[0] || !values[1]) throw new HttpError(400, 'Informe o código e de quem ele é.');
    const taken = await pool.query('SELECT 1 FROM economy.tb_supporter_code WHERE LOWER(code) = LOWER($1) AND id_supporter_code IS DISTINCT FROM $2', [values[0], id]);
    if (taken.rowCount) throw new HttpError(409, 'Este código já está cadastrado.');
    const result = id === null
      ? await pool.query(
        `INSERT INTO economy.tb_supporter_code (code, owner_name, description, image_url, link_url, placements, sort_order, is_active, community_ids)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ${COLUMNS}`, values)
      : await pool.query(
        `UPDATE economy.tb_supporter_code SET code = $1, owner_name = $2, description = $3, image_url = $4, link_url = $5, placements = $6, sort_order = $7,
                is_active = $8, community_ids = $9, updated_at = NOW() WHERE id_supporter_code = $10 RETURNING ${COLUMNS}`, [...values, id]);
    if (!result.rows[0]) throw new HttpError(404, 'Código não encontrado.');
    return result.rows[0];
  }

  private async groups(ids: string[] = []): Promise<string[]> {
    const unique = [...new Set(ids)];
    if (unique.some((id) => !UUID.test(id))) throw new HttpError(400, 'Grupo inválido.');
    if (!unique.length) return [];
    const found = await pool.query('SELECT id_comunidade AS id FROM community.tb_comunidade WHERE id_comunidade = ANY($1::uuid[])', [unique]);
    if (found.rowCount !== unique.length) throw new HttpError(400, 'Algum dos grupos escolhidos não existe mais.');
    return unique;
  }

  async deleteCode(id: number): Promise<void> {
    const result = await pool.query('DELETE FROM economy.tb_supporter_code WHERE id_supporter_code = $1', [id]);
    if (!result.rowCount) throw new HttpError(404, 'Código não encontrado.');
  }
}

export const supportersService = new SupportersService();
