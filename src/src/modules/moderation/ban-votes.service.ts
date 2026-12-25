import { PoolClient } from 'pg';
import { pool } from '../../infra/database/postgres.config';
import { Queryable, transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { personJson } from '../../shared/person';
import { botsService } from '../bots/bots.service';
import { clubRightsService } from '../vips/club-rights.service';
import { inForce } from './in-force';
import { moderationConfig } from './moderation-config';

/** Limites para o pedido não virar arma: por autor e por alvo. */
const REQUESTS_PER_DAY = 3;
const TARGET_COOLDOWN_MINUTES = 30;

/** `request`: um assinante pediu a votação. `report`: alguém chamou a equipe e o Clubinho foi convidado a conferir, sem silenciar ninguém. */
export type BanVoteKind = 'request' | 'report';

export type CloseStatus = 'approved' | 'failed' | 'expired' | 'vetoed' | 'cancelled';
export interface BanVoteUpdate {
  topic?: { chatId: number; threadId?: number | null; messageId: number };
  restricted?: boolean;
  priorPermissions?: object | null;
  notices?: { telegramUserId: number; messageId?: number | null; error?: string | null }[];
  open?: boolean;
}

const VOTES = `
  SELECT v.id_vote AS id, v.kind, v.status, c.platform_id::float8 AS "chatId", c.name AS "groupName", ${personJson('au')} AS author, ${personJson('ta')} AS target,
         v.message_id::float8 AS "messageId", v.message_text AS text, v.votes_required AS required,
         (SELECT COUNT(*)::int FROM community.tb_ban_vote_ballot b WHERE b.fk_id_vote = v.id_vote) AS count,
         ARRAY(SELECT p.telegram_id::float8 FROM community.tb_ban_vote_ballot b JOIN iam.vw_user_profile p ON p.id_user = b.fk_id_user
               WHERE b.fk_id_vote = v.id_vote) AS "voterIds",
         COALESCE((SELECT json_agg(${personJson('bp')} ORDER BY b.created_at, bp.name) FROM community.tb_ban_vote_ballot b
                   JOIN iam.vw_user_profile bp ON bp.id_user = b.fk_id_user WHERE b.fk_id_vote = v.id_vote), '[]'::json) AS voters,
         v.expires_at AS "expiresAt", v.restriction_active AS restricted, v.prior_permissions AS "priorPermissions",
         NOT EXISTS (SELECT 1 FROM community.tb_moderation_action a
                     WHERE a.fk_id_user = v.fk_id_target AND a.type IN ('ban', 'mute') AND (a.fk_id_comunidade IS NULL OR a.fk_id_comunidade = v.fk_id_comunidade)
                       AND ${inForce('a')}) AS releasable,
         v.topic_chat_id::float8 AS "topicChatId", v.topic_thread_id::float8 AS "topicThreadId", v.topic_message_id::float8 AS "topicMessageId",
         cl.name AS "closedBy", v.close_reason AS "closeReason", v.created_at AS "createdAt", v.closed_at AS "closedAt",
         COALESCE((SELECT json_agg(json_build_object('telegramUserId', p.telegram_id, 'messageId', n.message_id) ORDER BY n.fk_id_user)
                   FROM community.tb_ban_vote_notice n JOIN iam.vw_user_profile p ON p.id_user = n.fk_id_user
                   WHERE n.fk_id_vote = v.id_vote AND n.message_id IS NOT NULL), '[]'::json) AS notices
  FROM community.tb_ban_vote v JOIN community.tb_comunidade c ON c.id_comunidade = v.fk_id_comunidade
  JOIN iam.vw_user_profile au ON au.id_user = v.fk_id_author JOIN iam.vw_user_profile ta ON ta.id_user = v.fk_id_target
  LEFT JOIN iam.vw_user_profile cl ON cl.id_user = v.fk_id_closed_by`;

/**
 * Votação de banimento pelo Clubinho. O bot só executa o que sai daqui: quem pode pedir e votar, quando há votos suficientes e quem
 * aplica o banimento são decididos no banco, com uma trava por votação.
 */
class BanVotesService {
  async get(id: string, db: Queryable = pool) {
    const row = (await db.query(`${VOTES} WHERE v.id_vote = $1`, [id])).rows[0];
    if (!row) throw new HttpError(404, 'Votação não encontrada.');
    return row;
  }

  async create(botId: string, communityId: string, input: { authorId: string; targetId: string; messageId: number; text?: string | null; kind?: BanVoteKind }) {
    const { authorId, targetId, kind = 'request' } = input;
    if (authorId === targetId) throw new HttpError(409, 'Você não pode pedir o próprio banimento.');
    const settings = await this.settings(botId, communityId);
    if (!settings) throw new HttpError(409, 'A votação de banimento está desligada neste grupo.');
    return transaction(async (client) => {
      await client.query('SELECT 1 FROM iam.tb_user WHERE id_user = $1 FOR UPDATE', [authorId]);
      if (kind === 'request' && !await clubRightsService.has(authorId, 'votarBan', client)) {
        throw new HttpError(403, 'Só quem tem assinatura ativa do Clubinho, com este benefício ligado, pode pedir uma votação.');
      }
      await this.assertNotStaff(client, botId, targetId, communityId);
      if (await clubRightsService.isActive(targetId, client)) {
        throw new HttpError(409, 'Entre membros do Clubinho não há votação: o caso vai para o atendimento.');
      }
      const state = (await client.query(
        `SELECT EXISTS (SELECT 1 FROM community.tb_moderation_action a WHERE a.fk_id_user = $1 AND a.type = 'ban'
                          AND (a.fk_id_comunidade IS NULL OR a.fk_id_comunidade = $2) AND ${inForce('a')}) AS banned,
                (SELECT COUNT(*)::int FROM community.tb_ban_vote WHERE fk_id_author = $3 AND kind = $4::text AND created_at > NOW() - INTERVAL '1 day') AS requests,
                EXISTS (SELECT 1 FROM community.tb_ban_vote WHERE fk_id_target = $1 AND fk_id_comunidade = $2 AND topic_message_id IS NOT NULL
                          AND (kind = 'request' OR $4::text = 'report') AND closed_at > NOW() - INTERVAL '${TARGET_COOLDOWN_MINUTES} minutes') AS recent`,
        [targetId, communityId, authorId, kind])).rows[0];
      if (state.banned) throw new HttpError(409, 'Esta pessoa já está banida.');
      if (state.requests >= REQUESTS_PER_DAY) throw new HttpError(409, `Você já pediu ${REQUESTS_PER_DAY} votações nas últimas 24 horas.`);
      if (state.recent) throw new HttpError(409, 'Uma votação sobre esta pessoa terminou há pouco. Fale com um administrador.');
      const voters = (await clubRightsService.holders('votarBan', client)).filter((item) => item.userId !== targetId && (kind === 'report' || item.userId !== authorId));
      if (voters.length < settings.votes) throw new HttpError(409, 'Não há assinantes suficientes para uma votação.');
      const created = await client.query(
        `INSERT INTO community.tb_ban_vote (fk_id_bot, fk_id_comunidade, fk_id_author, fk_id_target, message_id, message_text, votes_required, expires_at, kind)
         VALUES ($1, $2, $3, $4, $5, $6, $7, NOW() + $8::int * INTERVAL '1 minute', $9)
         ON CONFLICT (fk_id_comunidade, fk_id_target) WHERE status IN ('opening', 'open', 'executing') DO NOTHING RETURNING id_vote`,
        [botId, communityId, authorId, targetId, input.messageId, input.text?.slice(0, 500) ?? null, settings.votes, settings.minutes, kind]);
      if (!created.rows[0]) {
        // Um segundo chamado sobre a mesma pessoa aproveita a conferência que já está no Clubinho.
        const open = kind === 'report' ? (await client.query(
          `SELECT id_vote FROM community.tb_ban_vote
           WHERE fk_id_comunidade = $1 AND fk_id_target = $2 AND fk_id_bot = $3 AND kind = 'report' AND status IN ('opening', 'open')`,
          [communityId, targetId, botId])).rows[0] : null;
        if (!open) throw new HttpError(409, 'Já existe uma votação aberta sobre esta pessoa no grupo do Clubinho.');
        return { isNew: false, vote: await this.get(open.id_vote, client), voterIds: [] };
      }
      return { isNew: true, vote: await this.get(created.rows[0].id_vote, client), voterIds: voters.map((item) => item.telegramId) };
    });
  }

  async update(botId: string, id: string, input: BanVoteUpdate) {
    await transaction(async (client) => {
      await this.lock(client, botId, id);
      await client.query(
        `UPDATE community.tb_ban_vote SET topic_chat_id = COALESCE($2, topic_chat_id), topic_thread_id = COALESCE($3, topic_thread_id),
                topic_message_id = COALESCE($4, topic_message_id), restriction_active = COALESCE($5, restriction_active),
                prior_permissions = COALESCE($6::jsonb, prior_permissions), status = CASE WHEN $7 AND status = 'opening' THEN 'open' ELSE status END, updated_at = NOW()
         WHERE id_vote = $1`,
        [id, input.topic?.chatId ?? null, input.topic?.threadId ?? null, input.topic?.messageId ?? null, input.restricted ?? null,
          input.priorPermissions ? JSON.stringify(input.priorPermissions) : null, input.open ?? false]);
      for (const notice of input.notices ?? []) {
        await client.query(
          `INSERT INTO community.tb_ban_vote_notice (fk_id_vote, fk_id_user, message_id, error)
           SELECT $1, id_user, $3, $4 FROM iam.vw_user_profile WHERE telegram_id = $2
           ON CONFLICT (fk_id_vote, fk_id_user) DO UPDATE SET message_id = EXCLUDED.message_id, error = EXCLUDED.error`,
          [id, notice.telegramUserId, notice.messageId ?? null, notice.error?.slice(0, 300) ?? null]);
      }
    });
    return this.get(id);
  }

  /** Um voto por pessoa, venha do tópico ou do privado. Com votos suficientes, o bot confere o vínculo de quem votou. */
  async ballot(botId: string, id: string, userId: string) {
    return transaction(async (client) => {
      const vote = await this.lock(client, botId, id);
      if (vote.status !== 'open' || vote.expired) throw new HttpError(409, 'Esta votação já terminou.');
      if (vote.kind === 'request' && userId === vote.author) throw new HttpError(409, 'Quem pediu a votação não vota: o seu pedido já conta.');
      if (userId === vote.target) throw new HttpError(403, 'Você não pode votar nesta votação.');
      if (!await clubRightsService.has(userId, 'votarBan', client)) {
        throw new HttpError(403, 'Só quem tem assinatura ativa do Clubinho, com este benefício ligado, pode votar.');
      }
      const saved = await client.query('INSERT INTO community.tb_ban_vote_ballot (fk_id_vote, fk_id_user) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, userId]);
      const valid = await this.validVoters(client, id);
      return { counted: Boolean(saved.rowCount), vote: await this.get(id, client), isReady: valid.length >= vote.required };
    });
  }

  /**
   * Decide se o banimento pode ser aplicado. `presentIds` são os votantes que o bot confirmou no grupo do Clubinho. Só uma chamada
   * recebe `execute: true`.
   */
  async execute(botId: string, id: string, presentIds: number[]) {
    return transaction(async (client) => {
      const vote = await this.lock(client, botId, id);
      const present = new Set(presentIds);
      const valid = (await this.validVoters(client, id)).filter((voter) => present.has(voter));
      const execute = vote.status === 'open' && !vote.expired && valid.length >= vote.required;
      if (execute) {
        await this.assertNotStaff(client, botId, vote.target, vote.community);
        await client.query(`UPDATE community.tb_ban_vote SET status = 'executing', updated_at = NOW() WHERE id_vote = $1`, [id]);
      }
      return { execute, vote: await this.get(id, client) };
    });
  }

  async close(botId: string, id: string, input: { status: CloseStatus; reason?: string | null; actionId?: string | null }, closedBy: string | null = null) {
    const from: Record<CloseStatus, string> = {
      approved: `status = 'executing'`, failed: `status = 'executing'`, expired: `status = 'open' AND expires_at <= NOW()`,
      vetoed: `status IN ('opening', 'open')`, cancelled: `status IN ('opening', 'open', 'executing')`,
    };
    const result = await pool.query(
      `UPDATE community.tb_ban_vote SET status = $3::text, close_reason = $4, fk_id_action = $5, fk_id_closed_by = $6, closed_at = NOW(), updated_at = NOW(),
              restriction_active = restriction_active AND $3::text <> 'approved'
       WHERE id_vote = $1 AND fk_id_bot = $2 AND ${from[input.status]}`,
      [id, botId, input.status, input.reason?.slice(0, 300) ?? null, input.actionId ?? null, closedBy]);
    if (!result.rowCount) throw new HttpError(409, 'Esta votação já terminou.');
    return this.get(id);
  }

  /** Quem chamou a equipe desiste do chamado. Depois do primeiro voto a decisão já não é só dessa pessoa. */
  async withdraw(botId: string, id: string, requesterId: string) {
    await transaction(async (client) => {
      const vote = await this.lock(client, botId, id);
      if (vote.kind !== 'report' || vote.author !== requesterId) throw new HttpError(403, 'Só quem fez o chamado ou a equipe pode cancelar.');
      if (!['opening', 'open'].includes(vote.status)) throw new HttpError(409, 'Esta votação já terminou.');
      if ((await client.query('SELECT 1 FROM community.tb_ban_vote_ballot WHERE fk_id_vote = $1 LIMIT 1', [id])).rowCount) {
        throw new HttpError(403, 'O Clubinho já começou a votar: agora só a equipe pode cancelar.');
      }
      await client.query(
        `UPDATE community.tb_ban_vote SET status = 'cancelled', close_reason = 'Quem fez o chamado cancelou.', fk_id_closed_by = $2, closed_at = NOW(), updated_at = NOW()
         WHERE id_vote = $1`, [id, requesterId]);
    });
    return this.get(id);
  }

  /** Grupo onde a votação acontece, para conferir o papel de quem veta. */
  async communityOf(botId: string, id: string): Promise<string> {
    const row = (await pool.query('SELECT fk_id_comunidade AS id FROM community.tb_ban_vote WHERE id_vote = $1 AND fk_id_bot = $2', [id, botId])).rows[0];
    if (!row) throw new HttpError(404, 'Votação não encontrada.');
    return row.id;
  }

  /** O silêncio desta votação foi desfeito. */
  async restored(botId: string, id: string): Promise<void> {
    await pool.query('UPDATE community.tb_ban_vote SET restriction_active = FALSE, updated_at = NOW() WHERE id_vote = $1 AND fk_id_bot = $2', [id, botId]);
  }

  /** Trabalho pendente, inclusive o que ficou pela metade num reinício. Não muda nada: cada passo confirma o próprio resultado. */
  async due(botId: string) {
    const rows = (await pool.query(
      `SELECT v.id_vote AS id, v.status, v.expires_at <= NOW() AS expired, v.updated_at < NOW() - INTERVAL '2 minutes' AS stale,
              (SELECT COUNT(*) FROM community.tb_ban_vote_ballot b WHERE b.fk_id_vote = v.id_vote) >= v.votes_required AS ready,
              COALESCE(s.is_enabled AND s.presence <> 'absent' AND (s.config_data->'banVote'->>'status')::boolean, FALSE) AS allowed
       FROM community.tb_ban_vote v
       LEFT JOIN bot_engine.tb_comunidade_bot_setting s ON s.fk_id_comunidade = v.fk_id_comunidade AND s.fk_id_bot = v.fk_id_bot
       WHERE v.fk_id_bot = $1 AND (v.status IN ('opening', 'open', 'executing') OR (v.restriction_active AND v.updated_at < NOW() - INTERVAL '1 minute'))
       ORDER BY v.created_at LIMIT 50`, [botId])).rows as { id: string; status: string; expired: boolean; stale: boolean; ready: boolean; allowed: boolean }[];
    const stepOf = ({ status, expired, stale, ready, allowed }: typeof rows[number]) => {
      if (status === 'opening') return stale ? 'abort' : null;
      if (status === 'executing') return stale ? 'execute' : null;
      if (status !== 'open') return 'restore';
      if (expired) return 'expire';
      // Com votos suficientes e ainda aberta: o Telegram não respondeu na hora do último voto.
      return !allowed ? 'disable' : ready ? 'execute' : null;
    };
    const pending = rows.map((row) => ({ id: row.id, step: stepOf(row) })).filter((item) => item.step);
    return Promise.all(pending.map(async ({ id, step }) => ({ step, vote: await this.get(id) })));
  }

  private async settings(botId: string, communityId: string): Promise<{ votes: number; minutes: number } | null> {
    const row = (await pool.query(
      `SELECT s.config_data FROM bot_engine.tb_comunidade_bot_setting s JOIN bot_engine.tb_bot b ON b.id_bot = s.fk_id_bot AND b.category = 'Moderação'
       WHERE s.fk_id_bot = $1 AND s.fk_id_comunidade = $2 AND s.is_enabled AND s.presence <> 'absent'`, [botId, communityId])).rows[0];
    const { banVote } = moderationConfig(row?.config_data);
    return row && banVote.status ? { votes: Math.max(3, banVote.votes), minutes: Math.max(1, banVote.minutes) } : null;
  }

  private async assertNotStaff(db: Queryable, botId: string, userId: string, communityId: string): Promise<void> {
    if (await botsService.role(db, botId, userId, communityId)) throw new HttpError(403, 'Não é possível votar contra alguém da equipe.');
  }

  private async lock(client: PoolClient, botId: string, id: string) {
    const row = (await client.query(
      `SELECT status, kind, fk_id_author AS author, fk_id_target AS target, fk_id_comunidade AS community, votes_required AS required, expires_at <= NOW() AS expired
       FROM community.tb_ban_vote WHERE id_vote = $1 AND fk_id_bot = $2 FOR UPDATE`, [id, botId])).rows[0];
    if (!row) throw new HttpError(404, 'Votação não encontrada.');
    return row as { status: string; kind: BanVoteKind; author: string; target: string; community: string; required: number; expired: boolean };
  }

  /** Quem deixou de assinar ou perdeu o benefício depois de votar não conta. */
  private async validVoters(client: PoolClient, id: string): Promise<number[]> {
    const ballots = new Set((await client.query('SELECT fk_id_user AS id FROM community.tb_ban_vote_ballot WHERE fk_id_vote = $1', [id])).rows.map((row) => row.id));
    return (await clubRightsService.holders('votarBan', client)).filter((item) => ballots.has(item.userId)).map((item) => item.telegramId);
  }
}

export const banVotesService = new BanVotesService();
