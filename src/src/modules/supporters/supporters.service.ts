import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { resolveImageField } from '../../shared/storage/image-store';
import { TODAY } from '../bots/bots.service';
import { clubSuspended } from '../moderation/in-force';

/** Assinatura em vigor, sem punição: a mesma regra de `clubRightsService.isActive`, para usar dentro de outra consulta. */
export const activeMember = (userColumn: string) => `EXISTS (
  SELECT 1 FROM economy.tb_subscription sub WHERE sub.fk_id_user = ${userColumn} AND sub.status = 'active' AND sub.end_date >= ${TODAY}
    AND NOT ${clubSuspended('sub.fk_id_user')})`;

export interface SupporterCodeInput {
  code: string; ownerName: string; description?: string; imageUrl?: string | null; linkUrl?: string | null; sortOrder?: number; isActive?: boolean;
  /** Antiga marcação por código, lida só pela versão anterior da API. Onde o código aparece agora vem de `tb_supporter_placement`. */
  placements?: string[];
  /** Grupos em que o código aparece nas imagens dos bots. Vazio: em todos. */
  communityIds?: string[];
}

/** Lugares onde os códigos aparecem: três no site e as imagens dos bots (camada do código no Fabric). */
export const PLACEMENTS = ['supporters', 'footer', 'combos', 'card'] as const;
export type Placement = typeof PLACEMENTS[number];
/** Regra de um lugar: todos os ativos, um fixo, um sorteado (do grupo escolhido ou de todos) ou o grupo escolhido. */
export const PLACEMENT_MODES = ['all', 'fixed', 'random', 'group'] as const;
export type PlacementMode = typeof PLACEMENT_MODES[number];
export interface PlacementRule { placement: Placement; mode: PlacementMode; codeIds: number[] }

/**
 * Como a camada do código no Fabric escolhe o que escrever. `first` (ou nada) segue a regra de "Imagens dos bots";
 * os demais valem só para aquele modelo.
 */
export const SUPPORT_MODES = ['first', 'fixed', 'random', 'all'] as const;
export type SupportMode = typeof SUPPORT_MODES[number];
export interface SupportChoice { mode?: string | null; code?: string | null }
type CodeRow = { id: number; code: string } & Record<string, unknown>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PUBLIC = `
  id_supporter_code AS id, code, owner_name AS "ownerName", description, image_url AS "imageUrl", link_url AS "linkUrl", placements`;
const COLUMNS = `${PUBLIC}, sort_order AS "sortOrder", is_active AS "isActive", community_ids AS "communityIds"`;
const ORDER = 'ORDER BY sort_order, id_supporter_code';

/** Membros do Clubinho no site e códigos de apoiador da comunidade. */
class SupportersService {
  /**
   * Quem desligou a participação no ranking não quer aparecer no site: entra só na contagem.
   * A lista é organizada por valor total pago (maior primeiro) e tempo assinando (mais meses/dias e início mais antigo).
   */
  async members() {
    const result = await pool.query(
      `SELECT COALESCE(config.display_name, person.name) AS name, COALESCE(config.avatar_url, person.avatar_url) AS "avatarUrl",
              CASE WHEN config.is_public THEN config.handle END AS handle, COALESCE(config.ranking_enabled, TRUE) AS visible
       FROM iam.vw_user_profile person
       LEFT JOIN gamification.tb_elemental_user_config config ON config.fk_id_user = person.id_user
       LEFT JOIN LATERAL (
         SELECT COALESCE(SUM(t.amount_paid), 0) AS total_paid,
                COALESCE(SUM(t.months_added), 0) AS total_months,
                COALESCE(SUM(GREATEST(t.end_date - t.start_date, 0)), 0) AS total_days,
                MIN(COALESCE(t.start_date, s.start_date)) AS first_start
         FROM economy.tb_subscription s
         LEFT JOIN economy.tb_subscription_transaction t ON t.fk_id_subscription = s.id_subscription
         WHERE s.fk_id_user = person.id_user
       ) history ON TRUE
       WHERE person.status = 'active' AND ${activeMember('person.id_user')}
       ORDER BY history.total_paid DESC, history.total_months DESC, history.total_days DESC, history.first_start ASC NULLS LAST,
                LOWER(COALESCE(config.display_name, person.name)), person.id_user`);
    const members = result.rows.filter((row) => row.visible).map(({ visible: _visible, ...member }) => member);
    return { total: result.rows.length, members };
  }

  /**
   * Códigos do site. Com um lugar, só os que a regra dele mostra agora (o sorteio é refeito a cada pedido);
   * sem lugar, todos os ativos, cada um com os lugares onde pode aparecer.
   */
  async activeCodes(placement?: string) {
    if (placement !== undefined) {
      if (!isPlacement(placement)) throw new HttpError(400, 'Lugar inválido.');
      return (await this.resolve(placement)).map((row) => ({ ...row, placements: [placement] }));
    }
    const [rules, rows] = await Promise.all([this.rules(), pool.query<CodeRow>(`SELECT ${PUBLIC} FROM economy.tb_supporter_code WHERE is_active ${ORDER}`)]);
    return rows.rows.map((row) => ({ ...row, placements: rules.filter((rule) => mayShow(rule, row.id)).map((rule) => rule.placement) }))
      .filter((row) => row.placements.length);
  }

  /**
   * Códigos escritos numa imagem de bot, entre os liberados para o grupo (sem grupo, no privado ou no site,
   * só os liberados para todos). Sem modo próprio na camada do Fabric, vale a regra de "Imagens dos bots";
   * com modo, a camada escolhe entre todos os ativos: um fixo, um sorteado a cada imagem ou todos.
   */
  async cardCodes(communityId: string | null, choice: SupportChoice = {}): Promise<string[]> {
    const mode: SupportMode = SUPPORT_MODES.includes(choice.mode as SupportMode) ? choice.mode as SupportMode : 'first';
    if (mode === 'first') return (await this.resolve('card', communityId)).map((row) => row.code);
    if (mode === 'fixed' && choice.code) {
      const fixed = await pool.query('SELECT code FROM economy.tb_supporter_code WHERE is_active AND LOWER(code) = LOWER($1)', [choice.code]);
      if (fixed.rows[0]) return [fixed.rows[0].code];
    }
    const eligible = (await this.eligible('card', communityId)).map((row) => row.code);
    if (mode === 'all') return eligible;
    if (mode === 'random' && eligible.length) return [pick(eligible)];
    return eligible.slice(0, 1);
  }

  // Regras dos lugares ------------------------------------------------------------------------------------------
  /** Os quatro lugares, sempre. Um lugar sem linha (banco anterior à migração 012) mostra todos. */
  async rules(): Promise<PlacementRule[]> {
    const rows = (await pool.query<PlacementRule>('SELECT placement, mode, code_ids AS "codeIds" FROM economy.tb_supporter_placement')).rows;
    return PLACEMENTS.map((placement) => rows.find((row) => row.placement === placement) ?? { placement, mode: 'all', codeIds: [] });
  }

  async saveRule(placement: string, input: { mode: string; codeIds?: number[] }, userId: string): Promise<PlacementRule> {
    if (!isPlacement(placement)) throw new HttpError(404, 'Lugar não encontrado.');
    if (!PLACEMENT_MODES.includes(input.mode as PlacementMode)) throw new HttpError(400, 'Regra inválida.');
    const mode = input.mode as PlacementMode;
    let codeIds = mode === 'all' ? [] : [...new Set((input.codeIds ?? []).map(Number))];
    if (codeIds.some((id) => !Number.isInteger(id))) throw new HttpError(400, 'Código inválido.');
    if (mode === 'fixed') codeIds = codeIds.slice(0, 1);
    if ((mode === 'fixed' || mode === 'group') && !codeIds.length) throw new HttpError(400, mode === 'fixed' ? 'Escolha o código fixo.' : 'Escolha os códigos do grupo.');
    const found = codeIds.length ? (await pool.query('SELECT 1 FROM economy.tb_supporter_code WHERE id_supporter_code = ANY($1::int[])', [codeIds])).rowCount : 0;
    if (found !== codeIds.length) throw new HttpError(400, 'Algum dos códigos escolhidos não existe mais.');
    await pool.query(
      `INSERT INTO economy.tb_supporter_placement (placement, mode, code_ids, fk_id_updated_by) VALUES ($1, $2, $3, $4)
       ON CONFLICT (placement) DO UPDATE SET mode = EXCLUDED.mode, code_ids = EXCLUDED.code_ids, fk_id_updated_by = EXCLUDED.fk_id_updated_by, updated_at = NOW()`,
      [placement, mode, codeIds, userId]);
    return { placement, mode, codeIds };
  }

  /** O que a regra do lugar mostra agora, na ordem dos códigos. Nas imagens dos bots, só os liberados para o grupo. */
  private async resolve(placement: Placement, communityId: string | null = null): Promise<CodeRow[]> {
    const rule = (await this.rules()).find((item) => item.placement === placement)!;
    const rows = (await this.eligible(placement, communityId)).filter((row) => mayShow(rule, row.id));
    if (rule.mode === 'fixed') return rows.slice(0, 1);
    if (rule.mode === 'random') return rows.length ? [pick(rows)] : [];
    return rows;
  }

  private async eligible(placement: Placement, communityId: string | null): Promise<CodeRow[]> {
    // A restrição por grupo do Telegram vale só nas imagens dos bots.
    if (placement !== 'card') return (await pool.query<CodeRow>(`SELECT ${PUBLIC} FROM economy.tb_supporter_code WHERE is_active ${ORDER}`)).rows;
    return (await pool.query<CodeRow>(
      `SELECT ${PUBLIC} FROM economy.tb_supporter_code WHERE is_active AND (community_ids = '{}' OR $1::uuid = ANY(community_ids)) ${ORDER}`, [communityId])).rows;
  }

  async codes() {
    return (await pool.query(`SELECT ${COLUMNS} FROM economy.tb_supporter_code ${ORDER}`)).rows;
  }

  async saveCode(id: number | null, input: SupporterCodeInput, userId: string) {
    const values = [input.code.trim(), input.ownerName.trim(), input.description?.trim() ?? '', await resolveImageField(input.imageUrl, userId) ?? null,
      input.linkUrl?.trim() || null, input.placements ? [...new Set(input.placements)] : null, input.sortOrder ?? 0, input.isActive ?? true, await this.groups(input.communityIds)];
    if (!values[0] || !values[1]) throw new HttpError(400, 'Informe o código e de quem ele é.');
    const taken = await pool.query('SELECT 1 FROM economy.tb_supporter_code WHERE LOWER(code) = LOWER($1) AND id_supporter_code IS DISTINCT FROM $2', [values[0], id]);
    if (taken.rowCount) throw new HttpError(409, 'Este código já está cadastrado.');
    const result = id === null
      ? await pool.query(
        `INSERT INTO economy.tb_supporter_code (code, owner_name, description, image_url, link_url, placements, sort_order, is_active, community_ids)
         VALUES ($1, $2, $3, $4, $5, COALESCE($6, ARRAY['supporters', 'footer', 'combos', 'card']), $7, $8, $9) RETURNING ${COLUMNS}`, values)
      : await pool.query(
        `UPDATE economy.tb_supporter_code SET code = $1, owner_name = $2, description = $3, image_url = $4, link_url = $5, placements = COALESCE($6, placements), sort_order = $7,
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
    await transaction(async (client) => {
      const result = await client.query('DELETE FROM economy.tb_supporter_code WHERE id_supporter_code = $1', [id]);
      if (!result.rowCount) throw new HttpError(404, 'Código não encontrado.');
      await client.query('UPDATE economy.tb_supporter_placement SET code_ids = ARRAY_REMOVE(code_ids, $1), updated_at = NOW() WHERE $1 = ANY(code_ids)', [id]);
    });
  }
}

const isPlacement = (value: string): value is Placement => PLACEMENTS.includes(value as Placement);
/** Se a regra pode mostrar o código (num sorteio, ele é um dos candidatos). */
const mayShow = (rule: PlacementRule, id: number) => rule.mode === 'all' || (rule.mode === 'random' && !rule.codeIds.length) || rule.codeIds.includes(id);
const pick = <T>(list: T[]): T => list[Math.floor(Math.random() * list.length)];

export const supportersService = new SupportersService();
