import { pool } from '../../infra/database/postgres.config';
import { Queryable, transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { personJson } from '../../shared/person';
import { Notice } from '../fortme/fortme.session';
import { clubRightsService } from '../vips/club-rights.service';
import { Card, cardScope, CardScope } from './fortcards.cards';
import { CREW } from './fortcards.config';

/** Quem pede um card. A assinatura é conferida antes, uma vez só, para não repetir a conta em cada card. */
export interface Receiver { userId: string; isClub: boolean }

export async function receiverOf(userId: string, db: Queryable = pool): Promise<Receiver> {
  return { userId, isClub: await clubRightsService.isActive(userId, db) };
}

const ROWS = 'gamification.tb_fortcards_card_audience x JOIN gamification.tb_fortcards_audience g ON g.id_audience = x.fk_id_audience WHERE x.fk_id_card = k.id_card';
const isMember = (user: string) => `EXISTS (SELECT 1 FROM gamification.tb_fortcards_audience_member m WHERE m.fk_id_audience = g.id_audience AND m.fk_id_user = ${user})`;

/**
 * Condição SQL: a pessoa pode receber o card `k`. Sem nenhum público escolhido vale a regra automática, em que as skins do Clube são só do
 * Clubinho e as outras são de todos. `user` e `club` são parâmetros da consulta.
 */
export const canReceive = (user: string, club: string) => `CASE WHEN EXISTS (SELECT 1 FROM ${ROWS})
  THEN EXISTS (SELECT 1 FROM ${ROWS} AND (g.code = 'all' OR (g.code = 'club' AND ${club}) OR ${isMember(user)}))
  ELSE k.source <> '${CREW}' OR ${club} END`;

/** Condição SQL: alguém liberou o card `k` para todos ou para um grupo da pessoa. Só assim uma skin do Clube sai fora do /clube. */
export const isReleasedTo = (user: string) => `EXISTS (SELECT 1 FROM ${ROWS} AND (g.code = 'all' OR ${isMember(user)}))`;

export const CLUB_ONLY = '💎 As skins do Clube do Fortnite são exclusivas para quem tem assinatura ativa do Clubinho Fortnite Brasil.';

/** Numa troca, os dois lados precisam poder ter todos os cards dela. */
export async function requireTradable(client: Queryable, cards: Card[], people: { userId: string; name: string }[], actorId: string): Promise<void> {
  const exclusive = cards.filter((card) => card.exclusiveTo);
  if (!exclusive.length) return;
  for (const { userId, name } of people) {
    const { isClub } = await receiverOf(userId, client);
    const allowed = new Set((await client.query(
      `SELECT k.id_card AS id FROM gamification.tb_fortcards_card k WHERE k.id_card = ANY($1::int[]) AND ${canReceive('$2::uuid', '$3::boolean')}`,
      [exclusive.map((card) => card.id), userId, isClub])).rows.map((row) => row.id));
    const refused = exclusive.find((card) => !allowed.has(card.id));
    if (!refused) continue;
    const isActor = userId === actorId;
    if (refused.exclusiveTo === 'group') {
      throw new Notice(`🔒 ${refused.name} é exclusiva de um grupo de jogadores definido pela equipe, e ${isActor ? 'você não faz' : `${name} não faz`} parte dele.`);
    }
    throw new Notice(`💎 ${refused.name} é uma skin ${refused.source === CREW ? 'do Clube do Fortnite' : 'exclusiva'}: só pode ser trocada entre assinantes ativos do Clubinho, e ${isActor ? 'você não é um' : `${name} não é um`}.`);
  }
}

/** Compra na loja da coleção. */
export async function requireReceiver(client: Queryable, card: Card, userId: string): Promise<void> {
  if (!card.exclusiveTo) return;
  const { isClub } = await receiverOf(userId, client);
  const allowed = await client.query(
    `SELECT 1 FROM gamification.tb_fortcards_card k WHERE k.id_card = $1 AND ${canReceive('$2::uuid', '$3::boolean')}`, [card.id, userId, isClub]);
  if (allowed.rowCount) return;
  throw new Notice(card.exclusiveTo === 'group'
    ? `🔒 ${card.name} é exclusiva de um grupo de jogadores definido pela equipe.` : `💎 ${card.name} é exclusiva para quem tem assinatura ativa do Clubinho.`);
}

/** Cards que valem para o público `g`, contando os da regra automática. */
const EFFECTIVE = (audience: string) => `EXISTS (SELECT 1 FROM gamification.tb_fortcards_card_audience x WHERE x.fk_id_card = k.id_card AND x.fk_id_audience = ${audience}.id_audience)
  OR (NOT EXISTS (SELECT 1 FROM gamification.tb_fortcards_card_audience x WHERE x.fk_id_card = k.id_card) AND ${audience}.code = CASE WHEN k.source = '${CREW}' THEN 'club' ELSE 'all' END)`;

/** Filtro da lista de cards: os que este público recebe. */
export const inAudience = (id: string) => `EXISTS (SELECT 1 FROM gamification.tb_fortcards_audience aud WHERE aud.id_audience = ${id} AND (${EFFECTIVE('aud')}))`;

const AUDIENCES = `SELECT g.id_audience AS id, g.code, g.name,
  CASE WHEN g.code IS NULL THEN (SELECT COUNT(*)::int FROM gamification.tb_fortcards_audience_member m WHERE m.fk_id_audience = g.id_audience) END AS members,
  (SELECT COUNT(*)::int FROM gamification.tb_fortcards_card k WHERE ${EFFECTIVE('g')}) AS cards
  FROM gamification.tb_fortcards_audience g`;
const ORDER = `ORDER BY CASE g.code WHEN 'all' THEN 0 WHEN 'club' THEN 1 ELSE 2 END, LOWER(g.name)`;
const isDuplicate = (error: unknown) => typeof error === 'object' && error !== null && Reflect.get(error, 'code') === '23505';

/** Os grupos de pessoas do painel e os cards de cada um. */
class FortcardsAudiences {
  async list() {
    return (await pool.query(`${AUDIENCES} ${ORDER}`)).rows;
  }

  async save(audienceId: number | null, input: { name: string }) {
    const name = input.name.trim();
    if (!name) throw new HttpError(400, 'Informe o nome do grupo.');
    if (audienceId !== null) await this.requireCustom(audienceId);
    const result = await (audienceId === null
      ? pool.query('INSERT INTO gamification.tb_fortcards_audience (name) VALUES ($1) RETURNING id_audience AS id', [name])
      : pool.query('UPDATE gamification.tb_fortcards_audience SET name = $1 WHERE id_audience = $2 RETURNING id_audience AS id', [name, audienceId]))
      .catch((error) => { throw isDuplicate(error) ? new HttpError(409, 'Já existe um grupo com este nome.') : error; });
    return (await pool.query(`${AUDIENCES} WHERE g.id_audience = $1`, [result.rows[0].id])).rows[0];
  }

  /** Um grupo em uso não sai: os cards dele voltariam à regra automática e abririam para todos. */
  async remove(audienceId: number): Promise<void> {
    await this.requireCustom(audienceId);
    const used = (await pool.query('SELECT COUNT(*)::int AS total FROM gamification.tb_fortcards_card_audience WHERE fk_id_audience = $1', [audienceId])).rows[0].total;
    if (used) throw new HttpError(409, `Este grupo ainda tem ${used} card(s). Escolha antes quem passa a recebê-los.`);
    await pool.query('DELETE FROM gamification.tb_fortcards_audience WHERE id_audience = $1', [audienceId]);
  }

  async members(audienceId: number) {
    await this.requireCustom(audienceId);
    return (await pool.query(
      `SELECT ${personJson('u')} AS person FROM gamification.tb_fortcards_audience_member m JOIN iam.vw_user_profile u ON u.id_user = m.fk_id_user
       WHERE m.fk_id_audience = $1 ORDER BY LOWER(u.name)`, [audienceId])).rows.map((row) => row.person);
  }

  async setMember(audienceId: number, { userId, isMember: joins }: { userId: string; isMember: boolean }) {
    await this.requireCustom(audienceId);
    if (joins) {
      const saved = await pool.query(
        `INSERT INTO gamification.tb_fortcards_audience_member (fk_id_audience, fk_id_user) SELECT $1, id_user FROM iam.tb_user WHERE id_user = $2
         ON CONFLICT (fk_id_audience, fk_id_user) DO UPDATE SET fk_id_user = EXCLUDED.fk_id_user`, [audienceId, userId]);
      if (!saved.rowCount) throw new HttpError(404, 'Pessoa não encontrada.');
    } else await pool.query('DELETE FROM gamification.tb_fortcards_audience_member WHERE fk_id_audience = $1 AND fk_id_user = $2', [audienceId, userId]);
    return this.members(audienceId);
  }

  /** Troca o público dos cards. Uma lista vazia volta à regra automática. */
  async setCards({ audienceIds, ...scope }: CardScope & { audienceIds: number[] }) {
    const { ids, values } = cardScope(scope);
    return transaction(async (client) => {
      // A mesma trava do painel: duas escolhas ao mesmo tempo não se misturam.
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('fortcards_card'))`);
      const known = (await client.query('SELECT id_audience AS id, code FROM gamification.tb_fortcards_audience WHERE id_audience = ANY($1::int[])', [audienceIds])).rows;
      if (known.length !== new Set(audienceIds).size) throw new HttpError(404, 'Grupo não encontrado.');
      // "Todos" já inclui os outros.
      const everyone = known.find((audience) => audience.code === 'all');
      const chosen = (everyone ? [everyone] : known).map((audience) => audience.id as number);
      const cards = (await client.query(ids, values)).rows.map((row) => row.id_card as number);
      await client.query('DELETE FROM gamification.tb_fortcards_card_audience WHERE fk_id_card = ANY($1::int[])', [cards]);
      if (chosen.length) {
        await client.query(
          'INSERT INTO gamification.tb_fortcards_card_audience (fk_id_card, fk_id_audience) SELECT card, audience FROM UNNEST($1::int[]) card CROSS JOIN UNNEST($2::int[]) audience', [cards, chosen]);
      }
      return { updated: cards.length };
    });
  }

  private async requireCustom(audienceId: number): Promise<void> {
    const audience = (await pool.query('SELECT code FROM gamification.tb_fortcards_audience WHERE id_audience = $1', [audienceId])).rows[0];
    if (!audience) throw new HttpError(404, 'Grupo não encontrado.');
    if (audience.code) throw new HttpError(409, 'Este grupo é calculado pelo sistema e não pode ser alterado.');
  }
}

export const fortcardsAudiences = new FortcardsAudiences();
