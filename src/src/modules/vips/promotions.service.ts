import { PoolClient } from 'pg';
import { pool } from '../../infra/database/postgres.config';
import { Queryable, transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { personJson } from '../../shared/person';
import { supportService } from '../support/support.service';
import { ClubRights, clubRightsService, PromotionKind } from './club-rights.service';

const REVIEW_DAYS = 7;

export type ReserveOutcome = 'reserved' | 'duplicate' | 'not_official' | 'not_subscriber' | 'benefit_off' | 'not_in_plan' | 'no_balance';
interface Source { botId: string; userId: string; chatId: number; messageId: number; caption: string }
interface ChannelSource extends Source { fileId: string; captionEntities: unknown[] }
export interface ReserveResult { outcome: ReserveOutcome; promotionId: string | null; rights: ClubRights | null }

const PROMOTIONS = `
  SELECT pr.id_promotion AS id, pr.kind, pr.status, ${personJson('u')} AS user, pr.chat_id::float8 AS "chatId", pr.message_id::float8 AS "messageId",
         c.name AS "groupName", pr.caption, pr.telegram_file_id AS "fileId", COALESCE(pr.caption_entities, '[]'::jsonb) AS "captionEntities",
         pr.review_chat_id::float8 AS "reviewChatId", pr.review_thread_id::float8 AS "reviewThreadId", pr.review_message_id::float8 AS "reviewMessageId",
         d.name AS "decidedBy", pr.reason, pr.published_chat_id::float8 AS "publishedChatId", pr.published_message_id::float8 AS "publishedMessageId",
         pr.expires_at AS "expiresAt", pr.created_at AS "createdAt"
  FROM economy.tb_promotion pr JOIN iam.vw_user_profile u ON u.id_user = pr.fk_id_user
  LEFT JOIN iam.vw_user_profile d ON d.id_user = pr.fk_id_decided_by
  LEFT JOIN community.tb_comunidade c ON c.id_comunidade = pr.fk_id_comunidade`;

class PromotionsService {
  async list(filter: { userId?: string; status?: string } = {}) {
    return (await pool.query(
      `${PROMOTIONS} WHERE ($1::uuid IS NULL OR pr.fk_id_user = $1) AND ($2::text IS NULL OR pr.status = $2) ORDER BY pr.created_at DESC LIMIT 100`,
      [filter.userId ?? null, filter.status ?? null])).rows;
  }

  async get(id: string, db: Queryable = pool) {
    const row = (await db.query(`${PROMOTIONS} WHERE pr.id_promotion = $1`, [id])).rows[0];
    if (!row) throw new HttpError(404, 'Divulgação não encontrada.');
    return row;
  }

  /** Separa uma unidade antes de fixar. Só grupos oficiais, em que o bot está ligado e que não são da equipe. */
  async reserveGroup(communityId: string, source: Source): Promise<ReserveResult> {
    const official = (await pool.query(
      `SELECT 1 FROM community.tb_comunidade c
       JOIN bot_engine.tb_comunidade_bot_setting s ON s.fk_id_comunidade = c.id_comunidade AND s.fk_id_bot = $2 AND s.is_enabled AND s.presence <> 'absent'
       WHERE c.id_comunidade = $1 AND c.is_official AND c.status = 'active' AND c.type <> 'channel' AND NOT EXISTS (
         SELECT 1 FROM bot_engine.tb_bot_channel ch WHERE ch.chat_id::text = c.platform_id AND (ch.purpose LIKE 'log%' OR ch.purpose LIKE 'ticket:%'))`,
      [communityId, source.botId])).rowCount;
    if (!official) return { outcome: 'not_official', promotionId: null, rights: null };
    return this.reserve('group', source, (client, rights) => client.query(
      `INSERT INTO economy.tb_promotion (kind, fk_id_user, fk_id_subscription, fk_id_plan_version, fk_id_bot, fk_id_comunidade, chat_id, message_id, caption)
       VALUES ('group', $1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (chat_id, message_id) DO NOTHING RETURNING id_promotion`,
      [source.userId, rights.subscriptionId, rights.planVersionId, source.botId, communityId, source.chatId, source.messageId, source.caption.slice(0, 1024)]));
  }

  /** Guarda a foto e a legenda como estão agora: editar a mensagem depois não muda o que será publicado. */
  reserveChannel(source: ChannelSource): Promise<ReserveResult> {
    return this.reserve('channel', source, (client, rights) => client.query(
      `INSERT INTO economy.tb_promotion
         (kind, fk_id_user, fk_id_subscription, fk_id_plan_version, fk_id_bot, chat_id, message_id, telegram_file_id, caption, caption_entities, expires_at)
       VALUES ('channel', $1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, NOW() + INTERVAL '${REVIEW_DAYS} days')
       ON CONFLICT (chat_id, message_id) DO NOTHING RETURNING id_promotion`,
      [source.userId, rights.subscriptionId, rights.planVersionId, source.botId, source.chatId, source.messageId, source.fileId,
        source.caption.slice(0, 1024), JSON.stringify(source.captionEntities)]));
  }

  private reserve(
    kind: PromotionKind, source: Source, insert: (client: PoolClient, rights: ClubRights) => Promise<{ rows: { id_promotion: string }[] }>,
  ): Promise<ReserveResult> {
    return transaction(async (client) => {
      // A trava por pessoa faz duas mensagens simultâneas disputarem a última unidade uma de cada vez.
      await client.query('SELECT 1 FROM iam.tb_user WHERE id_user = $1 FOR UPDATE', [source.userId]);
      const seen = await client.query('SELECT 1 FROM economy.tb_promotion WHERE chat_id = $1 AND message_id = $2', [source.chatId, source.messageId]);
      const rights = await clubRightsService.of(source.userId, client);
      const refuse = (outcome: ReserveOutcome): ReserveResult => ({ outcome, promotionId: null, rights });
      if (seen.rowCount) return refuse('duplicate');
      if (!rights) return refuse('not_subscriber');
      if (!rights.benefits.divulgacao) return refuse('benefit_off');
      if (!rights[kind].limit) return refuse('not_in_plan');
      if (!rights[kind].available) return refuse('no_balance');
      const created = (await insert(client, rights)).rows[0];
      if (!created) return refuse('duplicate');
      return { outcome: 'reserved', promotionId: created.id_promotion, rights: await clubRightsService.of(source.userId, client) };
    });
  }

  /** O pedido chegou à equipe. */
  async sentToReview(id: string, review: { chatId: number; threadId?: number | null; messageId: number }) {
    await this.move(pool, id, ['reserved'], 'in_review', `, review_chat_id = $4, review_thread_id = $5, review_message_id = $6`,
      [review.chatId, review.threadId ?? null, review.messageId]);
    return this.get(id);
  }

  /**
   * Resultado no Telegram. `consumed` gasta a unidade; `failed` é recusa certa: no grupo devolve a unidade e no canal volta para
   * análise; `uncertain` mantém a unidade presa até alguém conferir.
   */
  async finish(id: string, input: { result: 'consumed' | 'failed' | 'uncertain'; chatId?: number | null; messageId?: number | null; reason?: string | null }) {
    const { kind, status } = await this.get(id);
    const next = input.result === 'failed' ? (kind === 'channel' && status !== 'reserved' ? 'in_review' : 'released') : input.result;
    await this.move(pool, id, kind === 'channel' ? ['reserved', 'publishing', 'uncertain'] : ['reserved', 'uncertain'], next,
      ', published_chat_id = COALESCE($4, published_chat_id), published_message_id = COALESCE($5, published_message_id), reason = $6',
      [input.chatId ?? null, input.messageId ?? null, input.reason?.slice(0, 300) ?? null]);
    return this.get(id);
  }

  /** Uma decisão por pedido. A aprovação confere de novo os direitos e reserva a publicação para quem decidiu. */
  async approve(id: string, reviewerId: string) {
    return transaction(async (client) => {
      const promotion = await this.lockForReview(client, id);
      const rights = await clubRightsService.of(promotion.user.id, client);
      if (!rights?.benefits.divulgacao || !rights.channel.limit) {
        await this.move(client, id, ['in_review'], 'released', ', fk_id_decided_by = $4, decided_at = NOW(), reason = $5',
          [reviewerId, 'A pessoa não tem mais direito à divulgação no canal.']);
        return { eligible: false, promotion: await this.get(id, client) };
      }
      await this.move(client, id, ['in_review'], 'publishing', ', fk_id_decided_by = $4, decided_at = NOW(), reason = NULL', [reviewerId]);
      return { eligible: true, promotion: await this.get(id, client) };
    });
  }

  /** Devolve a unidade e liga o pedido a um atendimento, novo ou o que a pessoa já tem aberto. */
  async reject(id: string, reviewerId: string, reason: string) {
    const promotion = await transaction(async (client) => {
      await this.lockForReview(client, id);
      await this.move(client, id, ['in_review'], 'rejected', ', fk_id_decided_by = $4, decided_at = NOW(), reason = $5', [reviewerId, reason.slice(0, 300)]);
      return this.get(id, client);
    });
    const { botId } = (await pool.query('SELECT fk_id_bot AS "botId" FROM economy.tb_promotion WHERE id_promotion = $1', [id])).rows[0];
    const { created, ticket } = await supportService.openTicket(botId, promotion.user.id, 'divulgacao');
    if (created) {
      await supportService.updateTicket(ticket.id, {
        serviceChatId: promotion.reviewChatId, serviceThreadId: promotion.reviewThreadId, serviceMessageId: promotion.reviewMessageId });
    }
    // A mensagem do pedido passa a fazer parte do atendimento: responder a ela chega à pessoa.
    await supportService.addTicketMessage(ticket.id, reviewerId, {
      fromStaff: true, text: `Divulgação no canal recusada: ${reason}`, serviceMessageId: created ? null : promotion.reviewMessageId });
    return { promotion, ticketId: ticket.id as string, ticketCreated: created };
  }

  /**
   * Rotina do gateway: fixações a tentar de novo (fixar duas vezes não tem efeito), publicações interrompidas, que passam a depender
   * de conferência, e pedidos que venceram.
   */
  async due(botId: string) {
    const stuck = await pool.query(
      `UPDATE economy.tb_promotion SET status = 'uncertain', reason = 'A publicação foi interrompida.', updated_at = NOW()
       WHERE fk_id_bot = $1 AND kind = 'channel' AND status = 'publishing' AND updated_at < NOW() - INTERVAL '2 minutes' RETURNING id_promotion AS id`, [botId]);
    const expired = await pool.query(
      `UPDATE economy.tb_promotion SET status = 'expired', updated_at = NOW(), reason = 'Sem resposta no prazo.'
       WHERE fk_id_bot = $1 AND ((kind = 'channel' AND ((status = 'in_review' AND expires_at <= NOW()) OR (status = 'reserved' AND updated_at < NOW() - INTERVAL '5 minutes')))
         OR (kind = 'group' AND status IN ('reserved', 'uncertain') AND created_at < NOW() - INTERVAL '1 day')) RETURNING id_promotion AS id, kind`, [botId]);
    const pins = await pool.query(
      `SELECT id_promotion AS id FROM economy.tb_promotion
       WHERE fk_id_bot = $1 AND kind = 'group' AND status IN ('reserved', 'uncertain') AND updated_at < NOW() - INTERVAL '2 minutes' ORDER BY created_at LIMIT 20`, [botId]);
    const load = (rows: { id: string }[]) => Promise.all(rows.map((row) => this.get(row.id)));
    return { pins: await load(pins.rows), uncertain: await load(stuck.rows), expired: await load(expired.rows.filter((row) => row.kind === 'channel')) };
  }

  private async lockForReview(client: PoolClient, id: string) {
    const row = (await client.query('SELECT status FROM economy.tb_promotion WHERE id_promotion = $1 FOR UPDATE', [id])).rows[0];
    if (!row) throw new HttpError(404, 'Divulgação não encontrada.');
    const promotion = await this.get(id, client);
    if (row.status !== 'in_review') {
      throw new HttpError(409, promotion.decidedBy ? `Este pedido já foi decidido por ${promotion.decidedBy}.` : 'Este pedido não está mais em análise.');
    }
    return promotion;
  }

  private async move(db: Queryable, id: string, from: string[], to: string, extra: string, values: unknown[]): Promise<void> {
    const result = await db.query(
      `UPDATE economy.tb_promotion SET status = $2, updated_at = NOW()${extra} WHERE id_promotion = $1 AND status = ANY($3::text[])`, [id, to, from, ...values]);
    if (!result.rowCount) throw new HttpError(409, 'Esta divulgação já foi concluída.');
  }
}

export const promotionsService = new PromotionsService();
