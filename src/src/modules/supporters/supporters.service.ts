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
}

const PUBLIC = `
  id_supporter_code AS id, code, owner_name AS "ownerName", description, image_url AS "imageUrl", link_url AS "linkUrl", placements`;
const COLUMNS = `${PUBLIC}, sort_order AS "sortOrder", is_active AS "isActive"`;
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

  /** Código escrito nas imagens de combo: o primeiro marcado para elas. */
  async cardCode(): Promise<string | null> {
    return (await pool.query(`SELECT code FROM economy.tb_supporter_code WHERE is_active AND 'card' = ANY(placements) ${ORDER} LIMIT 1`)).rows[0]?.code ?? null;
  }

  async codes() {
    return (await pool.query(`SELECT ${COLUMNS} FROM economy.tb_supporter_code ${ORDER}`)).rows;
  }

  async saveCode(id: number | null, input: SupporterCodeInput, userId: string) {
    const values = [input.code.trim(), input.ownerName.trim(), input.description?.trim() ?? '', await resolveImageField(input.imageUrl, userId) ?? null,
      input.linkUrl?.trim() || null, [...new Set(input.placements)], input.sortOrder ?? 0, input.isActive ?? true];
    if (!values[0] || !values[1]) throw new HttpError(400, 'Informe o código e de quem ele é.');
    const taken = await pool.query('SELECT 1 FROM economy.tb_supporter_code WHERE LOWER(code) = LOWER($1) AND id_supporter_code IS DISTINCT FROM $2', [values[0], id]);
    if (taken.rowCount) throw new HttpError(409, 'Este código já está cadastrado.');
    const result = id === null
      ? await pool.query(
        `INSERT INTO economy.tb_supporter_code (code, owner_name, description, image_url, link_url, placements, sort_order, is_active)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${COLUMNS}`, values)
      : await pool.query(
        `UPDATE economy.tb_supporter_code SET code = $1, owner_name = $2, description = $3, image_url = $4, link_url = $5, placements = $6, sort_order = $7,
                is_active = $8, updated_at = NOW() WHERE id_supporter_code = $9 RETURNING ${COLUMNS}`, [...values, id]);
    if (!result.rows[0]) throw new HttpError(404, 'Código não encontrado.');
    return result.rows[0];
  }

  async deleteCode(id: number): Promise<void> {
    const result = await pool.query('DELETE FROM economy.tb_supporter_code WHERE id_supporter_code = $1', [id]);
    if (!result.rowCount) throw new HttpError(404, 'Código não encontrado.');
  }
}

export const supportersService = new SupportersService();
