import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { invalidateGatewayCache } from '../../shared/gateway-client';
import { HttpError } from '../../shared/http';
import { TODAY } from '../bots/bots.service';
import { inForce } from '../moderation/in-force';

export interface MemberFilters { search?: string; role?: string; status?: string; groupId?: string; page?: number; pageSize?: number }

const activeAction = (type: string) =>
  `EXISTS (SELECT 1 FROM community.tb_moderation_action a WHERE a.fk_id_user = p.id_user AND a.type = '${type}' AND ${inForce('a')})`;

/**
 * Onde a pessoa está agora. O grupo do Clubinho só conta com assinatura vigente ou cargo na equipe: ter assinado
 * um dia, ou ter vindo da importação, não faz de ninguém membro.
 */
const currentMembership = (member: string, community: string, person: string) => `${member}.status = 'active' AND ${community}.status = 'active'
  AND (NOT ${community}.is_vip OR ${person}.is_admin OR EXISTS (
    SELECT 1 FROM economy.tb_subscription vs WHERE vs.fk_id_user = ${member}.fk_id_user AND vs.status = 'active' AND vs.end_date >= ${TODAY}))`;

/** Papel e situação exibidos no painel, calculados a partir da conta, do Clubinho e das punições em vigor. */
const MEMBERS = `
  SELECT p.id_user AS id, p.telegram_id::float8 AS "telegramId", p.name, p.username, p.avatar_url AS avatar, p.created_at AS "joinDate",
         CASE WHEN p.is_owner THEN 'SuperAdmin'
              WHEN p.is_admin THEN 'Admin'
              WHEN EXISTS (SELECT 1 FROM economy.tb_subscription s WHERE s.fk_id_user = p.id_user AND s.status = 'active' AND s.end_date >= ${TODAY}) THEN 'VIP'
              ELSE 'Membro' END AS role,
         CASE WHEN p.status = 'banned' OR ${activeAction('ban')} THEN 'Banido'
              WHEN p.status = 'suspended' OR ${activeAction('mute')} THEN 'Suspenso'
              ELSE 'Ativo' END AS status,
         (SELECT COUNT(*)::int FROM community.tb_moderation_action a WHERE a.fk_id_user = p.id_user AND a.type = 'warn' AND ${inForce('a')}) AS warns,
         (SELECT MAX(cm.last_interaction_at) FROM community.tb_comunidade_member cm WHERE cm.fk_id_user = p.id_user) AS "lastInteractionAt",
         (SELECT COALESCE(json_agg(json_build_object('id', c.id_comunidade, 'name', c.name, 'type', CASE WHEN c.type = 'channel' THEN 'channel' ELSE 'group' END,
                                               'isVip', c.is_vip, 'verifiedAt', cm.verified_at) ORDER BY c.is_official DESC, c.name), '[]'::json)
          FROM community.tb_comunidade_member cm JOIN community.tb_comunidade c ON c.id_comunidade = cm.fk_id_comunidade
          WHERE cm.fk_id_user = p.id_user AND ${currentMembership('cm', 'c', 'p')}) AS registrations
  FROM iam.vw_user_profile p`;

class MembersService {
  async list(filters: MemberFilters) {
    const page = filters.page ?? 1;
    const pageSize = filters.pageSize ?? 20;
    const search = filters.search?.trim().replace(/^@/, '').replace(/^#[a-z]{2,5}(\d+)$/i, '$1').replace(/[\\%_]/g, '\\$&') || null;
    const result = await pool.query(
      `WITH filtered AS (
         SELECT * FROM (${MEMBERS}
           WHERE ($1::text IS NULL OR p.name ILIKE '%' || $1 || '%' OR p.username ILIKE '%' || $1 || '%' OR p.telegram_id::text = $1)
             AND ($4::uuid IS NULL OR EXISTS (
               SELECT 1 FROM community.tb_comunidade_member cm JOIN community.tb_comunidade c ON c.id_comunidade = cm.fk_id_comunidade
               WHERE cm.fk_id_user = p.id_user AND cm.fk_id_comunidade = $4 AND ${currentMembership('cm', 'c', 'p')}))
         ) m WHERE ($2::text IS NULL OR m.role = $2) AND ($3::text IS NULL OR m.status = $3)
       )
       SELECT (SELECT COUNT(*)::int FROM filtered) AS total,
              (SELECT COALESCE(json_agg(row_to_json(f)), '[]'::json)
               FROM (SELECT * FROM filtered ORDER BY "joinDate" DESC, id LIMIT $5 OFFSET $6) f) AS data`,
      [search, filters.role ?? null, filters.status ?? null, filters.groupId ?? null, pageSize, (page - 1) * pageSize],
    );
    const stats = await pool.query(
      `SELECT (SELECT COUNT(*)::int FROM iam.tb_user) AS total,
              (SELECT COUNT(DISTINCT fk_id_user)::int FROM community.tb_comunidade_member
               WHERE (last_interaction_at AT TIME ZONE 'America/Sao_Paulo')::date = ${TODAY}) AS "activeToday",
              (SELECT COUNT(*)::int FROM economy.tb_subscription WHERE status = 'active' AND end_date >= ${TODAY}) AS vip,
              (SELECT COUNT(*)::int FROM iam.tb_user u WHERE u.status = 'banned' OR EXISTS (
                 SELECT 1 FROM community.tb_moderation_action a WHERE a.fk_id_user = u.id_user AND a.type = 'ban' AND ${inForce('a')})) AS banned`,
    );
    const { data, total } = result.rows[0];
    return { data, stats: stats.rows[0], pagination: { page, pageSize, total } };
  }

  async get(memberId: string) {
    const result = await pool.query(`${MEMBERS} WHERE p.id_user = $1`, [memberId]);
    if (!result.rows[0]) throw new HttpError(404, 'Membro não encontrado.');
    return result.rows[0];
  }

  async roles() {
    return (await pool.query('SELECT id_role AS id, name, is_admin AS "isAdmin", is_owner AS "isOwner" FROM iam.tb_role ORDER BY id_role')).rows;
  }

  /** Papéis abrem o painel, por isso só um SuperAdmin os altera. Mantém ao menos um SuperAdmin ativo. */
  async update(memberId: string, input: { roleId?: number; status?: string }, actorId: string) {
    if (memberId === actorId) throw new HttpError(409, 'Você não pode alterar a própria conta.');
    await transaction(async (client) => {
      const people = await client.query(
        'SELECT id_user, is_owner, is_admin, status FROM iam.vw_user_profile WHERE id_user = ANY($1::uuid[])',
        [[memberId, actorId]],
      );
      const member = people.rows.find((row) => row.id_user === memberId);
      const actor = people.rows.find((row) => row.id_user === actorId);
      if (!member) throw new HttpError(404, 'Membro não encontrado.');
      if (member.is_owner && !actor?.is_owner) throw new HttpError(403, 'Somente um SuperAdmin pode alterar a conta de outro SuperAdmin.');
      if (member.is_admin && !actor?.is_owner) throw new HttpError(403, 'Somente um SuperAdmin pode alterar a conta de outro administrador.');

      let targetRole: { id_role: number; is_owner: boolean } | null = null;
      if (input.roleId !== undefined) {
        if (!actor?.is_owner) throw new HttpError(403, 'Somente um SuperAdmin pode alterar papéis.');
        const role = await client.query('SELECT id_role, is_owner FROM iam.tb_role WHERE id_role = $1', [input.roleId]);
        if (!role.rows[0]) throw new HttpError(400, 'Este papel não pode ser atribuído.');
        targetRole = role.rows[0];
      }

      const removesOwner = Boolean(member.is_owner) && (
        (targetRole !== null && !targetRole.is_owner) ||
        (input.status !== undefined && input.status !== 'active')
      );
      if (removesOwner) {
        const remaining = await client.query(
          `SELECT COUNT(*)::int AS total FROM iam.tb_user u
           JOIN iam.tb_role r ON r.id_role = u.fk_id_role
           WHERE r.is_owner AND u.status = 'active' AND u.id_user <> $1`,
          [memberId],
        );
        if ((remaining.rows[0]?.total ?? 0) < 1) {
          throw new HttpError(409, 'Deve permanecer pelo menos um SuperAdmin ativo no sistema.');
        }
      }

      const current = await client.query('SELECT fk_id_role FROM iam.tb_user WHERE id_user = $1 FOR UPDATE', [memberId]);
      await client.query(
        'UPDATE iam.tb_user SET fk_id_role = COALESCE($2, fk_id_role), status = COALESCE($3, status), updated_at = NOW() WHERE id_user = $1',
        [memberId, input.roleId ?? null, input.status ?? null],
      );
      // Um papel novo começa sem nenhuma tela: quem é promovido a Admin recebe tudo desligado, e quem foi rebaixado
      // não guarda liberações antigas que voltariam numa promoção futura. O SuperAdmin libera depois, item a item.
      if (targetRole && targetRole.id_role !== current.rows[0]?.fk_id_role) {
        await client.query(`DELETE FROM iam.tb_user_permission WHERE fk_id_user = $1 AND target_type IN ('global', 'bot')`, [memberId]);
      }
    });
    if (input.roleId !== undefined || input.status !== undefined) {
      await invalidateGatewayCache({ scopes: ['admins'] });
    }
    return this.get(memberId);
  }

  /** Seções e bots que podem ser liberados, com o que esta pessoa já tem. */
  async access(memberId: string) {
    const member = await this.get(memberId);
    const [sections, bots] = await Promise.all([
      pool.query(
        `SELECT p.code, parent.code AS parent, p.label, p.section, p.description,
                EXISTS (SELECT 1 FROM iam.tb_user_permission g WHERE g.fk_id_user = $1 AND g.fk_id_permission = p.id_permission AND g.target_type = 'global') AS "isGranted"
         FROM iam.tb_permission p LEFT JOIN iam.tb_permission parent ON parent.id_permission = p.fk_id_parent
         WHERE p.section <> 'BOTS' ORDER BY p.sort_order, p.id_permission`, [memberId]),
      pool.query(
        `SELECT b.id_bot AS id, b.name, EXISTS (
                  SELECT 1 FROM iam.tb_user_permission g JOIN iam.tb_permission p ON p.id_permission = g.fk_id_permission AND p.code = 'bots.manage'
                  WHERE g.fk_id_user = $1 AND g.target_type = 'bot' AND g.target_id = b.id_bot) AS "isGranted"
         FROM bot_engine.tb_bot b WHERE b.is_active ORDER BY b.sort_order`, [memberId]),
    ]);
    return { role: member.role, sections: sections.rows, bots: bots.rows };
  }

  /** Substitui as liberações. Só valem para quem tem um papel que abre o painel. */
  async saveAccess(memberId: string, input: { permissions: string[]; bots: string[] }) {
    await transaction(async (client) => {
      const member = await client.query('SELECT r.is_owner, r.is_admin FROM iam.tb_user u JOIN iam.tb_role r ON r.id_role = u.fk_id_role WHERE u.id_user = $1 FOR UPDATE OF u', [memberId]);
      if (!member.rows[0]) throw new HttpError(404, 'Membro não encontrado.');
      if (member.rows[0].is_owner) throw new HttpError(409, 'Um SuperAdmin já vê todo o painel.');
      if (!member.rows[0].is_admin) throw new HttpError(409, 'Dê primeiro o papel Admin a esta pessoa.');
      await client.query(`DELETE FROM iam.tb_user_permission WHERE fk_id_user = $1 AND target_type IN ('global', 'bot')`, [memberId]);
      const sections = await client.query(
        `INSERT INTO iam.tb_user_permission (fk_id_user, fk_id_permission, target_type)
         SELECT $1, id_permission, 'global' FROM iam.tb_permission WHERE code = ANY($2::text[]) AND section <> 'BOTS'`, [memberId, input.permissions]);
      const bots = await client.query(
        `INSERT INTO iam.tb_user_permission (fk_id_user, fk_id_permission, target_type, target_id)
         SELECT $1, p.id_permission, 'bot', b.id_bot FROM bot_engine.tb_bot b JOIN iam.tb_permission p ON p.code = 'bots.manage'
         WHERE b.id_bot = ANY($2::text[]) AND b.is_active`, [memberId, input.bots]);
      if (sections.rowCount !== new Set(input.permissions).size || bots.rowCount !== new Set(input.bots).size) {
        throw new HttpError(400, 'Há uma seção ou um bot que não existe na lista.');
      }
    });
    return this.access(memberId);
  }

  async timeline(memberId: string) {
    const result = await pool.query(
      `SELECT * FROM (
         SELECT 'action-' || a.id_action AS id, a.type::text AS type,
                CASE a.type WHEN 'ban' THEN 'Banimento' WHEN 'mute' THEN 'Silenciamento' ELSE 'Advertência' END AS title,
                COALESCE(a.reason, 'Sem motivo informado') || COALESCE(' · ' || c.name, ' · todos os grupos') AS description, a.created_at AS date
         FROM community.tb_moderation_action a LEFT JOIN community.tb_comunidade c ON c.id_comunidade = a.fk_id_comunidade WHERE a.fk_id_user = $1
         UNION ALL
         SELECT 'group-' || c.id_comunidade, 'group', 'Entrou em um grupo', c.name, cm.created_at
         FROM community.tb_comunidade_member cm JOIN community.tb_comunidade c ON c.id_comunidade = cm.fk_id_comunidade WHERE cm.fk_id_user = $1
         UNION ALL
         SELECT 'payment-' || t.id_transaction, 'subscription', 'Pagamento do Clubinho',
                'R$ ' || REPLACE(t.amount_paid::text, '.', ',') || ' · até ' || TO_CHAR(t.end_date, 'DD/MM/YYYY'), t.payment_date
         FROM economy.tb_subscription_transaction t JOIN economy.tb_subscription s ON s.id_subscription = t.fk_id_subscription WHERE s.fk_id_user = $1
         UNION ALL
         SELECT 'giveaway-' || g.id_giveaway, 'giveaway', CASE WHEN gp.win_position IS NULL THEN 'Participou de um sorteio' ELSE 'Ganhou um sorteio' END,
                g.title, gp.created_at
         FROM economy.tb_giveaway_participant gp JOIN economy.tb_giveaway g ON g.id_giveaway = gp.fk_id_giveaway WHERE gp.fk_id_user = $1
         UNION ALL
         SELECT 'command-' || u.fk_id_command || '-' || u.usage_date, 'command', 'Usou ' || c.command_trigger,
                u.executions || CASE WHEN u.executions = 1 THEN ' vez' ELSE ' vezes' END || ' em ' || b.name, u.usage_date::timestamptz
         FROM bot_engine.tb_command_usage u JOIN bot_engine.tb_command c ON c.id_command = u.fk_id_command
         JOIN bot_engine.tb_module m ON m.id_module = c.fk_id_module JOIN bot_engine.tb_bot b ON b.id_bot = m.fk_id_bot WHERE u.fk_id_user = $1
       ) events ORDER BY date DESC LIMIT 50`,
      [memberId],
    );
    return result.rows;
  }

  async notes(memberId: string) {
    const result = await pool.query(
      `SELECT n.id_note AS id, COALESCE(p.name, 'Conta removida') AS author, n.text, n.created_at AS date
       FROM community.tb_member_note n LEFT JOIN iam.vw_user_profile p ON p.id_user = n.fk_id_author
       WHERE n.fk_id_user = $1 ORDER BY n.created_at DESC`, [memberId]);
    return result.rows;
  }

  async addNote(memberId: string, text: string, authorId: string) {
    await this.get(memberId);
    const result = await pool.query(
      `WITH note AS (INSERT INTO community.tb_member_note (fk_id_user, fk_id_author, text) VALUES ($1, $2, $3) RETURNING *)
       SELECT n.id_note AS id, p.name AS author, n.text, n.created_at AS date FROM note n JOIN iam.vw_user_profile p ON p.id_user = n.fk_id_author`,
      [memberId, authorId, text.trim()]);
    return result.rows[0];
  }

  async deleteNote(memberId: string, noteId: number): Promise<void> {
    const result = await pool.query('DELETE FROM community.tb_member_note WHERE id_note = $1 AND fk_id_user = $2', [noteId, memberId]);
    if (!result.rowCount) throw new HttpError(404, 'Anotação não encontrada.');
  }
}

export const membersService = new MembersService();
