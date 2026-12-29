import { randomInt } from 'crypto';
import { pool } from '../../infra/database/postgres.config';
import { Queryable, transaction } from '../../infra/database/transaction';
import { callGateway } from '../../shared/gateway-client';
import { HttpError } from '../../shared/http';
import { ensureTelegramUser, TelegramProfile } from '../../shared/telegram/telegram-identity';
import { clubRightsService } from '../vips/club-rights.service';

/** Cada vitória anterior no grupo reduz a chance: 1 / (1 + vitórias * 0,3). */
const WIN_PENALTY = 0.3;
const RANDOM_RANGE = 2 ** 47;

export interface NewGiveaway {
  communityId: string; botId?: string; title: string; type?: string; value?: string | null; description?: string | null; date?: string | null;
  winnersCount?: number; cost?: number; requiresSubscription?: boolean; imageUrl?: string | null; telegramFileId?: string | null;
}

const GIVEAWAYS = `
  SELECT g.id_giveaway AS id, g.number, g.title, g.type, g.prize_value AS value, g.description, g.cost::float8 AS cost, g.draw_date AS date,
         (ARRAY['Ativo', 'Finalizado', 'Cancelado'])[ARRAY_POSITION(ARRAY['open', 'drawn', 'cancelled'], g.status::text)] AS status,
         g.num_winners AS "winnersCount", g.requires_subscription AS "requiresSubscription", c.id_comunidade AS "groupId", c.name AS "groupName",
         c.platform_id::float8 AS "groupTelegramId", g.image_url AS "imageUrl", g.telegram_file_id AS "telegramFileId",
         g.telegram_message_id::float8 AS "telegramMessageId", g.drawn_at AS "drawnAt", g.created_at AS "createdAt", g.fk_id_bot AS "botId",
         (SELECT COALESCE(json_agg(json_build_object('id', p.id_user, 'telegramId', p.telegram_id, 'name', p.name, 'username', p.username, 'avatar', p.avatar_url,
                                                     'isWinner', gp.win_position IS NOT NULL, 'position', gp.win_position)
                                   ORDER BY gp.win_position NULLS LAST, gp.created_at), '[]'::json)
          FROM economy.tb_giveaway_participant gp JOIN iam.vw_user_profile p ON p.id_user = gp.fk_id_user
          WHERE gp.fk_id_giveaway = g.id_giveaway) AS participants
  FROM economy.tb_giveaway g JOIN community.tb_comunidade c ON c.id_comunidade = g.fk_id_comunidade`;

class GiveawaysService {
  async list(status?: string, chatId?: string) {
    const result = await pool.query(
      `SELECT * FROM (${GIVEAWAYS}) g WHERE ($1::text IS NULL OR g.status = $1) AND ($2::float8 IS NULL OR g."groupTelegramId" = $2)
       ORDER BY g."createdAt" DESC LIMIT 200`, [status ?? null, chatId ?? null]);
    return result.rows;
  }

  async get(id: string, db: Queryable = pool) {
    const result = await db.query(`${GIVEAWAYS} WHERE g.id_giveaway = $1`, [id]);
    if (!result.rows[0]) throw new HttpError(404, 'Ação promocional não encontrada.');
    return result.rows[0];
  }

  /** Aceita o UUID, o número curto ou "m<ID da mensagem>". */
  async resolve(reference: string): Promise<string> {
    const isNumber = /^\d{1,9}$/.test(reference);
    const message = /^m(\d{1,15})$/.exec(reference)?.[1];
    if (!isNumber && !message) return reference;
    const result = await pool.query(
      `SELECT id_giveaway FROM economy.tb_giveaway WHERE ${message ? 'telegram_message_id' : 'number'} = $1 ORDER BY created_at DESC LIMIT 1`, [message ?? reference]);
    if (!result.rows[0]) throw new HttpError(404, 'Ação promocional não encontrada.');
    return result.rows[0].id_giveaway;
  }

  async create(input: NewGiveaway, createdBy: string) {
    const result = await pool.query(
      `INSERT INTO economy.tb_giveaway (fk_id_comunidade, fk_id_created_by, title, type, prize_value, description, draw_date, num_winners, cost,
                                        requires_subscription, image_url, telegram_file_id, fk_id_bot)
       SELECT id_comunidade, $2, $3, COALESCE($4, 'Mensal'), $5, $6, $7, $8, $9, COALESCE($10, is_vip), $11, $12,
              COALESCE($13, (SELECT b.id_bot FROM bot_engine.tb_bot b JOIN bot_engine.tb_comunidade_bot_setting s ON s.fk_id_bot = b.id_bot AND s.is_enabled
                             WHERE s.fk_id_comunidade = id_comunidade AND b.category = 'Sorteios' AND b.is_active AND b.status = 'online'
                             ORDER BY b.fk_id_source_bot IS NOT NULL, b.sort_order LIMIT 1))
       FROM community.tb_comunidade WHERE id_comunidade = $1 AND status = 'active' AND type <> 'channel' RETURNING id_giveaway`,
      [input.communityId, createdBy, input.title, input.type ?? null, input.value ?? null, input.description ?? null, input.date ?? null,
        input.winnersCount ?? 1, input.cost ?? 0, input.requiresSubscription ?? null, input.imageUrl ?? null, input.telegramFileId ?? null, input.botId ?? null]);
    if (!result.rows[0]) throw new HttpError(404, 'Grupo não encontrado ou inativo.');
    return this.get(result.rows[0].id_giveaway);
  }

  /** Sorteio que não chega ao Telegram não serve para nada: se a publicação falhar, ele é desfeito. */
  async createFromPanel(input: NewGiveaway, createdBy: string) {
    const giveaway = await this.create(input, createdBy);
    try {
      const sent = await callGateway<{ messageId: number; fileId?: string }>('/internal/giveaways/publish', { giveaway });
      return await this.update(giveaway.id, { telegramMessageId: sent.messageId, telegramFileId: sent.fileId });
    } catch (error) {
      await pool.query('DELETE FROM economy.tb_giveaway WHERE id_giveaway = $1 AND telegram_message_id IS NULL', [giveaway.id]);
      throw error;
    }
  }

  async update(id: string, input: { cost?: number; telegramMessageId?: number; telegramFileId?: string }) {
    const result = await pool.query(
      `UPDATE economy.tb_giveaway SET cost = COALESCE($2, cost), telegram_message_id = COALESCE($3, telegram_message_id),
              telegram_file_id = COALESCE($4, telegram_file_id) WHERE id_giveaway = $1`,
      [id, input.cost ?? null, input.telegramMessageId ?? null, input.telegramFileId ?? null]);
    if (!result.rowCount) throw new HttpError(404, 'Ação promocional não encontrada.');
    return this.get(id);
  }

  async join(id: string, userId: string): Promise<{ result: 'joined' | 'already_joined' | 'closed' | 'subscription_required'; total: number }> {
    return transaction(async (client) => {
      // A trava impede que alguém entre enquanto o sorteio está sendo apurado.
      const giveaway = await client.query('SELECT status, requires_subscription FROM economy.tb_giveaway WHERE id_giveaway = $1 FOR UPDATE', [id]);
      if (!giveaway.rows[0]) throw new HttpError(404, 'Ação promocional não encontrada.');
      const total = async () => (await client.query(
        'SELECT COUNT(*)::int AS total FROM economy.tb_giveaway_participant WHERE fk_id_giveaway = $1', [id])).rows[0].total as number;
      if (giveaway.rows[0].status !== 'open') return { result: 'closed' as const, total: await total() };
      if (giveaway.rows[0].requires_subscription && !await clubRightsService.has(userId, 'acoesPromocionais', client)) {
        return { result: 'subscription_required' as const, total: await total() };
      }
      const entry = await client.query(
        'INSERT INTO economy.tb_giveaway_participant (fk_id_giveaway, fk_id_user) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, userId]);
      return { result: entry.rowCount ? 'joined' as const : 'already_joined' as const, total: await total() };
    });
  }

  async draw(id: string, winnersCount?: number) {
    return transaction(async (client) => {
      const giveaway = await client.query('SELECT status, num_winners, fk_id_comunidade FROM economy.tb_giveaway WHERE id_giveaway = $1 FOR UPDATE', [id]);
      const row = giveaway.rows[0];
      if (!row) throw new HttpError(404, 'Ação promocional não encontrada.');
      if (row.status !== 'open') throw new HttpError(409, 'Esta ação promocional já foi encerrada.');
      const entries = await client.query(
        `SELECT gp.fk_id_user AS id, (SELECT COUNT(*)::int FROM economy.tb_giveaway_participant past JOIN economy.tb_giveaway g ON g.id_giveaway = past.fk_id_giveaway
                                      WHERE past.fk_id_user = gp.fk_id_user AND past.win_position IS NOT NULL AND g.fk_id_comunidade = $2) AS wins
         FROM economy.tb_giveaway_participant gp WHERE gp.fk_id_giveaway = $1 ORDER BY gp.fk_id_user`, [id, row.fk_id_comunidade]);
      if (!entries.rows.length) throw new HttpError(409, 'Ninguém está participando desta ação promocional.');
      const people = entries.rows.map((entry) => ({ id: entry.id as string, weight: 1 / (1 + entry.wins * WIN_PENALTY) }));
      const winners = pickWinners(people, winnersCount ?? row.num_winners);
      await client.query(
        `UPDATE economy.tb_giveaway_participant gp SET luck_weight = e.weight, win_position = e.position
         FROM (SELECT UNNEST($2::uuid[]) AS id, UNNEST($3::numeric[]) AS weight, UNNEST($4::int[]) AS position) e
         WHERE gp.fk_id_giveaway = $1 AND gp.fk_id_user = e.id`,
        [id, people.map((person) => person.id), people.map((person) => person.weight.toFixed(4)),
          people.map((person) => winners.indexOf(person.id) + 1 || null)]);
      await client.query(`UPDATE economy.tb_giveaway SET status = 'drawn', drawn_at = NOW(), num_winners = $2 WHERE id_giveaway = $1`, [id, winnersCount ?? row.num_winners]);
      return this.get(id, client);
    });
  }

  /** O resultado já está gravado quando é anunciado; uma falha do Telegram não permite um novo sorteio. */
  async drawFromPanel(id: string, winnersCount?: number) {
    const giveaway = await this.draw(id, winnersCount);
    await callGateway('/internal/giveaways/result', { giveaway }).catch((error: Error) => {
      throw new HttpError(502, `A ação promocional foi apurada, mas o resultado não foi publicado: ${error.message}`);
    });
    return giveaway;
  }

  async cancel(id: string) {
    const result = await pool.query(`UPDATE economy.tb_giveaway SET status = 'cancelled' WHERE id_giveaway = $1 AND status = 'open'`, [id]);
    if (!result.rowCount) {
      await this.get(id);
      throw new HttpError(409, 'Só é possível cancelar ações promocionais abertas.');
    }
    return this.get(id);
  }

  async cancelFromPanel(id: string) {
    const giveaway = await this.cancel(id);
    if (giveaway.telegramMessageId) {
      await callGateway('/internal/giveaways/result', { giveaway }).catch(() => console.warn('[Giveaways] A mensagem do sorteio cancelado não foi atualizada.'));
    }
    return giveaway;
  }

  async importDrawn(communityId: string, createdBy: string, input: { title: string; drawnAt?: string; participants: TelegramProfile[]; winnerIds: number[] }) {
    const known = new Set(input.participants.map((person) => Number(person.id)));
    if (!input.winnerIds.length || input.winnerIds.some((id) => !known.has(id))) throw new HttpError(400, 'Os ganhadores devem estar na lista de participantes.');
    const users = new Map<number, string>();
    for (const person of input.participants) users.set(Number(person.id), (await ensureTelegramUser(pool, person)).userId);
    return transaction(async (client) => {
      const created = await client.query(
        `INSERT INTO economy.tb_giveaway (fk_id_comunidade, fk_id_created_by, title, num_winners, status, drawn_at)
         VALUES ($1, $2, $3, $4, 'drawn', COALESCE($5::timestamptz, NOW())) RETURNING id_giveaway`,
        [communityId, createdBy, input.title, input.winnerIds.length, input.drawnAt ?? null]);
      const id = created.rows[0].id_giveaway as string;
      await client.query(
        `INSERT INTO economy.tb_giveaway_participant (fk_id_giveaway, fk_id_user, win_position) SELECT $1, UNNEST($2::uuid[]), UNNEST($3::int[])`,
        [id, [...users.values()], [...users.keys()].map((telegramId) => input.winnerIds.indexOf(telegramId) + 1 || null)]);
      return this.get(id, client);
    });
  }
}

/** Sorteio ponderado sem reposição, com números aleatórios criptográficos. */
export function pickWinners(people: { id: string; weight: number }[], count: number): string[] {
  const remaining = [...people];
  const winners: string[] = [];
  while (winners.length < count && remaining.length) {
    let ticket = (randomInt(RANDOM_RANGE) / RANDOM_RANGE) * remaining.reduce((total, person) => total + person.weight, 0);
    let index = remaining.findIndex((person) => (ticket -= person.weight) < 0);
    if (index < 0) index = remaining.length - 1;
    winners.push(remaining.splice(index, 1)[0].id);
  }
  return winners;
}

export const giveawaysService = new GiveawaysService();
