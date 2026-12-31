import { pool } from '../../infra/database/postgres.config';
import { Queryable, transaction } from '../../infra/database/transaction';
import { callGateway } from '../../shared/gateway-client';
import { HttpError } from '../../shared/http';
import { ensureTelegramUser, TelegramProfile } from '../../shared/telegram/telegram-identity';
import { clubRightsService, holdsBenefit } from '../vips/club-rights.service';
import { chanceSummary, DEFAULT_CHANCES, drawByTier, GiveawayChances, historyOf, luckOf, luckText, winChances } from './giveaways.chances';

const BENEFIT = 'acoesPromocionais';

export interface NewGiveaway {
  communityId: string; botId?: string; title: string; type?: string; value?: string | null; description?: string | null; date?: string | null;
  winnersCount?: number; cost?: number; requiresSubscription?: boolean; imageUrl?: string | null; telegramFileId?: string | null;
  chances?: GiveawayChances; countsInHistory?: boolean;
}
export type GiveawayEdit = Partial<Pick<NewGiveaway, 'title' | 'type' | 'value' | 'description' | 'date' | 'winnersCount' | 'cost' | 'chances' | 'countsInHistory'>>;
export interface ChancePreview { chances: GiveawayChances; winnersCount?: number; giveawayId?: string; groupId?: string; requiresSubscription?: boolean }

const GIVEAWAYS = `
  SELECT g.id_giveaway AS id, g.number, g.title, g.type, g.prize_value AS value, g.description, g.cost::float8 AS cost, g.draw_date AS date,
         (ARRAY['Ativo', 'Finalizado', 'Cancelado'])[ARRAY_POSITION(ARRAY['open', 'drawn', 'cancelled'], g.status::text)] AS status,
         g.num_winners AS "winnersCount", g.requires_subscription AS "requiresSubscription", c.id_comunidade AS "groupId", c.name AS "groupName",
         c.platform_id::float8 AS "groupTelegramId", g.image_url AS "imageUrl", g.telegram_file_id AS "telegramFileId",
         g.telegram_message_id::float8 AS "telegramMessageId", g.chances AS "savedChances", g.counts_in_history AS "countsInHistory", g.drawn_at AS "drawnAt", g.created_at AS "createdAt", g.fk_id_bot AS "botId",
         (SELECT COALESCE(json_agg(json_build_object('id', p.id_user, 'telegramId', p.telegram_id, 'name', p.name, 'username', p.username, 'avatar', p.avatar_url,
                                                     'isWinner', gp.win_position IS NOT NULL, 'position', gp.win_position, 'weight', gp.luck_weight)
                                   ORDER BY gp.win_position NULLS LAST, gp.created_at), '[]'::json)
          FROM economy.tb_giveaway_participant gp JOIN iam.vw_user_profile p ON p.id_user = gp.fk_id_user
          WHERE gp.fk_id_giveaway = g.id_giveaway) AS participants
  FROM economy.tb_giveaway g JOIN community.tb_comunidade c ON c.id_comunidade = g.fk_id_comunidade`;

class GiveawaysService {
  async list(status?: string, chatId?: string) {
    const result = await pool.query(
      `SELECT * FROM (${GIVEAWAYS}) g WHERE ($1::text IS NULL OR g.status = $1) AND ($2::float8 IS NULL OR g."groupTelegramId" = $2)
       ORDER BY g."createdAt" DESC LIMIT 200`, [status ?? null, chatId ?? null]);
    const defaults = await this.chances();
    return result.rows.map((row) => withChances(row, defaults));
  }

  async get(id: string, db: Queryable = pool) {
    const result = await db.query(`${GIVEAWAYS} WHERE g.id_giveaway = $1`, [id]);
    if (!result.rows[0]) throw new HttpError(404, 'Ação promocional não encontrada.');
    return withChances(result.rows[0], await this.chances(db));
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

  /** Padrão dos próximos sorteios. */
  async chances(db: Queryable = pool): Promise<GiveawayChances> {
    return { ...DEFAULT_CHANCES, ...(await db.query('SELECT giveaway_chances AS saved FROM economy.tb_cash_config')).rows[0]?.saved };
  }

  async saveChances(input: GiveawayChances): Promise<GiveawayChances> {
    const changed = Object.fromEntries(Object.entries(input).filter(([key, value]) => value !== DEFAULT_CHANCES[key as keyof GiveawayChances]));
    await pool.query('UPDATE economy.tb_cash_config SET giveaway_chances = $1::jsonb, updated_at = NOW()', [JSON.stringify(changed)]);
    return this.chances();
  }

  /** A chance de cada participante ou, sem sorteio (ou ainda sem ninguém nele), a de cada assinante de hoje. Não grava nada. */
  async previewChances({ chances, winnersCount, giveawayId, groupId, requiresSubscription }: ChancePreview) {
    const giveaway = giveawayId ? await this.get(giveawayId) : null;
    const isClub = giveaway?.requiresSubscription ?? requiresSubscription ?? true;
    const entered: string[] = giveaway?.participants.map((person: { id: string }) => person.id) ?? [];
    const people = (await pool.query(
      `SELECT p.id_user AS id, p.name, p.username, p.avatar_url AS avatar, ${holdsBenefit('p.id_user', BENEFIT)} AS subscribes FROM iam.vw_user_profile p
       WHERE CASE WHEN $2 THEN p.id_user = ANY($1::uuid[]) ELSE ${holdsBenefit('p.id_user', BENEFIT)} END ORDER BY p.name, p.id_user`, [entered, entered.length > 0])).rows;
    const able = people.filter((person) => !isClub || person.subscribes);
    const history = await historyOf(pool, people.map((person) => person.id), { communityId: giveaway?.groupId ?? groupId ?? null, isClub }, chances.rotationMonths);
    const histories = new Map(history.map((item) => [item.id, item]));
    const luck = luckOf(able.map((person) => histories.get(person.id)!), chances);
    const odds = winChances([...luck].map(([id, { weight, tier }]) => ({ id, weight, tier })), winnersCount ?? giveaway?.winnersCount ?? 1);
    return {
      source: entered.length ? 'participants' as const : 'subscribers' as const, summary: chanceSummary(chances),
      people: people.map(({ subscribes: _subscribes, ...person }) => {
        const { joined, wins, waiting, lastWinAt } = histories.get(person.id)!;
        const own = luck.get(person.id);
        return { ...person, joined, wins, waiting, lastWinAt, weight: own && !(own.tier > 0 && chances.mode === 'balanced') ? own.weight : 0, reason: own?.reason ?? 'not_subscriber' as const, chance: odds.get(person.id) ?? 0 };
      }).sort((a, b) => b.chance - a.chance),
    };
  }

  private async luckFor(giveaway: { groupId: string; requiresSubscription: boolean; chances: GiveawayChances }, userId: string, others: string[], db: Queryable = pool): Promise<string> {
    const history = await historyOf(db, [...new Set([userId, ...others])], { communityId: giveaway.groupId, isClub: giveaway.requiresSubscription }, giveaway.chances.rotationMonths);
    return luckText(luckOf(history, giveaway.chances).get(userId)!, history.find((item) => item.id === userId)!);
  }

  /** O que a pessoa vê no /acoes: o que está aberto, se já entrou, a chance dela e o que já ganhou. */
  async ofPerson(userId: string) {
    const [open, subscribes, won] = await Promise.all([
      this.list('Ativo'), clubRightsService.has(userId, BENEFIT),
      pool.query(`SELECT g.title, g.drawn_at AS "drawnAt" FROM economy.tb_giveaway_participant gp JOIN economy.tb_giveaway g ON g.id_giveaway = gp.fk_id_giveaway
                  WHERE gp.fk_id_user = $1 AND gp.win_position IS NOT NULL AND g.status = 'drawn' ORDER BY g.drawn_at DESC LIMIT 5`, [userId])]);
    return {
      wins: won.rows,
      open: await Promise.all(open.filter((giveaway) => giveaway.telegramMessageId).map(async (giveaway) => {
        const entered: string[] = giveaway.participants.map((person: { id: string }) => person.id);
        const canJoin = !giveaway.requiresSubscription || subscribes;
        return {
          number: giveaway.number, title: giveaway.title, value: giveaway.value, date: giveaway.date, groupName: giveaway.groupName, groupTelegramId: giveaway.groupTelegramId,
          telegramMessageId: giveaway.telegramMessageId, participants: entered.length, hasJoined: entered.includes(userId), canJoin, requiresSubscription: giveaway.requiresSubscription,
          luck: canJoin ? await this.luckFor(giveaway, userId, entered) : null,
        };
      })),
    };
  }

  async create(input: NewGiveaway, createdBy: string) {
    const result = await pool.query(
      `INSERT INTO economy.tb_giveaway (fk_id_comunidade, fk_id_created_by, title, type, prize_value, description, draw_date, num_winners, cost,
                                        requires_subscription, image_url, telegram_file_id, chances, counts_in_history, fk_id_bot)
       SELECT id_comunidade, $2, $3, COALESCE($4, 'Mensal'), $5, $6, $7, $8, $9, COALESCE($10, is_vip), $11, $12, $14::jsonb, COALESCE($15, TRUE),
              COALESCE($13, (SELECT b.id_bot FROM bot_engine.tb_bot b JOIN bot_engine.tb_comunidade_bot_setting s ON s.fk_id_bot = b.id_bot AND s.is_enabled
                             WHERE s.fk_id_comunidade = id_comunidade AND b.category = 'Sorteios' AND b.is_active AND b.status = 'online'
                             ORDER BY b.fk_id_source_bot IS NOT NULL, b.sort_order LIMIT 1))
       FROM community.tb_comunidade WHERE id_comunidade = $1 AND status = 'active' AND type <> 'channel' RETURNING id_giveaway`,
      [input.communityId, createdBy, input.title, input.type ?? null, input.value ?? null, input.description ?? null, input.date ?? null,
        input.winnersCount ?? 1, input.cost ?? 0, input.requiresSubscription ?? null, input.imageUrl ?? null, input.telegramFileId ?? null, input.botId ?? null,
        JSON.stringify(input.chances ?? await this.chances()), input.countsInHistory ?? null]);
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

  /** Pelo painel. Depois de apurado ou cancelado, só o custo muda. */
  async edit(id: string, input: GiveawayEdit) {
    const { cost, ...content } = input;
    const isContent = Object.keys(content).length > 0;
    const has = (key: keyof GiveawayEdit) => key in input;
    const result = await pool.query(
      `UPDATE economy.tb_giveaway SET cost = COALESCE($2, cost), title = COALESCE($3, title), type = COALESCE($4, type), num_winners = COALESCE($5, num_winners),
              chances = COALESCE($6::jsonb, chances), counts_in_history = COALESCE($7, counts_in_history),
              prize_value = CASE WHEN $8 THEN $9 ELSE prize_value END, description = CASE WHEN $10 THEN $11 ELSE description END, draw_date = CASE WHEN $12 THEN $13::timestamptz ELSE draw_date END
       WHERE id_giveaway = $1 AND (NOT $14 OR status = 'open')`,
      [id, cost ?? null, input.title ?? null, input.type ?? null, input.winnersCount ?? null, input.chances ? JSON.stringify(input.chances) : null, input.countsInHistory ?? null,
        has('value'), input.value ?? null, has('description'), input.description ?? null, has('date'), input.date ?? null, isContent]);
    const giveaway = await this.get(id);
    if (!result.rowCount) throw new HttpError(409, 'Só é possível alterar ações promocionais abertas.');
    if (isContent && giveaway.telegramMessageId) {
      await callGateway('/internal/giveaways/result', { giveaway }).catch((error: Error) => {
        throw new HttpError(502, `As mudanças foram salvas, mas a mensagem do grupo não foi atualizada: ${error.message}`);
      });
    }
    return giveaway;
  }

  async join(id: string, userId: string): Promise<{ result: 'joined' | 'already_joined' | 'closed' | 'subscription_required'; total: number; luck: string | null }> {
    const entry = await this.enter(id, userId);
    if (entry.result !== 'joined' && entry.result !== 'already_joined') return { ...entry, luck: null };
    const giveaway = await this.get(id);
    return { ...entry, luck: await this.luckFor(giveaway, userId, giveaway.participants.map((person: { id: string }) => person.id)) };
  }

  private async enter(id: string, userId: string): Promise<{ result: 'joined' | 'already_joined' | 'closed' | 'subscription_required'; total: number }> {
    return transaction(async (client) => {
      // A trava impede que alguém entre enquanto o sorteio está sendo apurado.
      const giveaway = await client.query('SELECT status, requires_subscription FROM economy.tb_giveaway WHERE id_giveaway = $1 FOR UPDATE', [id]);
      if (!giveaway.rows[0]) throw new HttpError(404, 'Ação promocional não encontrada.');
      const total = async () => (await client.query(
        'SELECT COUNT(*)::int AS total FROM economy.tb_giveaway_participant WHERE fk_id_giveaway = $1', [id])).rows[0].total as number;
      if (giveaway.rows[0].status !== 'open') return { result: 'closed' as const, total: await total() };
      if (giveaway.rows[0].requires_subscription && !await clubRightsService.has(userId, BENEFIT, client)) {
        return { result: 'subscription_required' as const, total: await total() };
      }
      const entry = await client.query(
        'INSERT INTO economy.tb_giveaway_participant (fk_id_giveaway, fk_id_user) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, userId]);
      return { result: entry.rowCount ? 'joined' as const : 'already_joined' as const, total: await total() };
    });
  }

  async draw(id: string, winnersCount?: number) {
    return transaction(async (client) => {
      const giveaway = await client.query(
        'SELECT status, num_winners, fk_id_comunidade, requires_subscription, chances FROM economy.tb_giveaway WHERE id_giveaway = $1 FOR UPDATE', [id]);
      const row = giveaway.rows[0];
      if (!row) throw new HttpError(404, 'Ação promocional não encontrada.');
      if (row.status !== 'open') throw new HttpError(409, 'Esta ação promocional já foi encerrada.');
      // Quem entrou assinando e deixou de assinar continua na lista, mas não concorre.
      const entries = await client.query(
        `SELECT gp.fk_id_user AS id, (NOT $2 OR ${holdsBenefit('gp.fk_id_user', BENEFIT)}) AS able FROM economy.tb_giveaway_participant gp WHERE gp.fk_id_giveaway = $1 ORDER BY gp.fk_id_user`,
        [id, row.requires_subscription]);
      if (!entries.rows.length) throw new HttpError(409, 'Ninguém está participando desta ação promocional.');
      const able: string[] = entries.rows.filter((entry) => entry.able).map((entry) => entry.id);
      if (!able.length) throw new HttpError(409, 'Nenhum participante tem a assinatura ativa.');
      const chances = { ...await this.chances(client), ...row.chances } as GiveawayChances;
      const history = await historyOf(client, able, { communityId: row.fk_id_comunidade, isClub: row.requires_subscription }, chances.rotationMonths);
      const people = [...luckOf(history, chances)].map(([personId, { weight, tier }]) => ({ id: personId, weight, tier }));
      const winners = drawByTier(people, winnersCount ?? row.num_winners);
      const reached = Math.max(...people.filter((person) => winners.includes(person.id)).map((person) => person.tier));
      const weights = new Map(people.map((person) => [person.id, person.tier > reached ? 0 : person.weight]));
      const ids: string[] = entries.rows.map((entry) => entry.id);
      await client.query(
        `UPDATE economy.tb_giveaway_participant gp SET luck_weight = e.weight, win_position = e.position
         FROM (SELECT UNNEST($2::uuid[]) AS id, UNNEST($3::numeric[]) AS weight, UNNEST($4::int[]) AS position) e
         WHERE gp.fk_id_giveaway = $1 AND gp.fk_id_user = e.id`,
        [id, ids, ids.map((personId) => (weights.get(personId) ?? 0).toFixed(4)), ids.map((personId) => winners.indexOf(personId) + 1 || null)]);
      // A regra usada fica guardada: mudar o padrão depois não muda o que foi apurado.
      await client.query('UPDATE economy.tb_giveaway SET chances = $2::jsonb WHERE id_giveaway = $1', [id, JSON.stringify(chances)]);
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

/** Aberto sem modo gravado segue o padrão; apurado sem modo é da regra anterior, e sai sem as chances. */
function withChances({ savedChances, ...row }: Record<string, any>, defaults: GiveawayChances): any {
  const chances = savedChances || row.status === 'Ativo' ? { ...defaults, ...savedChances } as GiveawayChances : null;
  return { ...row, ...(chances && { chances }), chanceText: chances && chanceSummary(chances) };
}

export const giveawaysService = new GiveawaysService();
