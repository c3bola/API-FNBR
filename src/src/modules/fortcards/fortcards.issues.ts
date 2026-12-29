import { PoolClient } from 'pg';
import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { personJson } from '../../shared/person';
import { Coin, COINS } from './fortcards.config';
import { Filter, Page } from './fortcards.filter';
import { CARD_MOVES } from './fortcards.ledger';
import { notify } from './fortcards.notices';
import { REPEATED_CARDS } from './fortcards.quests';
import { addCard, lockPlayer } from './fortcards.wallet';

/**
 * O que não bate na entrega de cards. O sistema aponta e nunca pune: cada item espera a decisão da equipe no painel.
 * - `merge`: coleção de uma segunda conta do Google, que não foi somada.
 * - `overspent`: abriu ou comprou mais do que recebeu de moedas.
 * - `balance`: o saldo é menor do que o extrato diz.
 * - `extra`: cópias no álbum sem uma origem registrada.
 * - `missing`: cópias que deveriam estar no álbum e não estão.
 * - `trades`: as mesmas duas pessoas trocando os mesmos cards de um lado para o outro.
 */
export const ISSUE_KINDS = ['merge', 'overspent', 'balance', 'extra', 'missing', 'trades'] as const;
export type IssueKind = (typeof ISSUE_KINDS)[number];
export type IssueStatus = 'open' | 'applied' | 'ignored' | 'gone';
interface CardAmount { cardId: number; amount: number }
interface Found { kind: IssueKind; key: string; userId: string; otherId?: string | null; coin?: Coin | null; amount: number; cards: CardAmount[] }
interface Issue extends CardAmountOwner { id: number; kind: IssueKind; status: IssueStatus; coin: Coin | null; amount: number; cards: CardAmount[]; fingerprint: string }
interface CardAmountOwner { userId: string }
export interface IssueDecision { action: 'apply' | 'ignore' | 'reopen'; cards?: CardAmount[]; note?: string | null; notify?: boolean }

const S = 'gamification.tb_fortcards';
const REPEATS = 3;
const FIRST_SCAN_MS = 5 * 60_000;
const SCAN_MS = 6 * 60 * 60_000;
const CARD_LIST = `JSONB_AGG(JSONB_BUILD_OBJECT('cardId', card_id, 'amount', amount) ORDER BY card_id)`;

/** Diferença entre o álbum e o que o histórico explica. Quem apagou a coleção antes de isso ser anotado não entra nas faltas. */
const CARDS = `WITH moves AS (SELECT user_id, card_id, SUM(amount)::int AS expected FROM (${CARD_MOVES}) m GROUP BY 1, 2),
  diff AS (SELECT COALESCE(a.fk_id_user, m.user_id) AS user_id, COALESCE(a.fk_id_card, m.card_id) AS card_id, COALESCE(a.amount, 0) - GREATEST(COALESCE(m.expected, 0), 0) AS amount
    FROM ${S}_album a FULL JOIN moves m ON m.user_id = a.fk_id_user AND m.card_id = a.fk_id_card)
  SELECT kind, kind || ':' || user_id AS key, user_id AS "userId", SUM(amount)::int AS amount, ${CARD_LIST} AS cards FROM (
    SELECT CASE WHEN d.amount > 0 THEN 'extra' ELSE 'missing' END AS kind, d.user_id, d.card_id, ABS(d.amount)::int AS amount FROM diff d
    JOIN ${S}_player p ON p.fk_id_user = d.user_id JOIN ${S}_card k ON k.id_card = d.card_id
    WHERE d.amount > 0 OR (d.amount < 0 AND (NOT EXISTS (SELECT 1 FROM ${S}_statement r WHERE r.fk_id_user = d.user_id AND r.origin = 'reset')
      OR EXISTS (SELECT 1 FROM ${S}_removal r WHERE r.fk_id_user = d.user_id AND r.reason = 'reset')))) found GROUP BY kind, user_id`;

const BALANCES = `SELECT CASE WHEN kept.balance > spent.total THEN 'overspent' ELSE 'balance' END AS kind, kept.coin, p.fk_id_user AS "userId", ABS(kept.balance - spent.total)::int AS amount,
    CASE WHEN kept.balance > spent.total THEN COALESCE((SELECT ${CARD_LIST} FROM (SELECT card_id, COUNT(*)::int AS amount FROM (
      SELECT UNNEST(last.reference::int || last.extra_cards) AS card_id FROM (SELECT s.reference, s.extra_cards FROM ${S}_statement s
        WHERE s.fk_id_user = p.fk_id_user AND s.coin = kept.coin AND s.amount < 0 AND s.origin IN ('card', 'shop') AND s.reference ~ '^[0-9]{1,9}$' ORDER BY s.id_statement DESC
        LIMIT CASE WHEN kept.coin = 'vbuck' THEN 1 ELSE LEAST(kept.balance - spent.total, 100) END) last) bought GROUP BY card_id) listed), '[]') ELSE '[]' END AS cards
  FROM ${S}_player p CROSS JOIN LATERAL (VALUES ${Object.entries(COINS).map(([coin, { column }]) => `('${coin}', p.${column})`).join(', ')}) kept(coin, balance)
  CROSS JOIN LATERAL (SELECT COALESCE(SUM(s.amount), 0)::int AS total FROM ${S}_statement s WHERE s.fk_id_user = p.fk_id_user AND s.coin = kept.coin) spent
  WHERE kept.balance <> spent.total`;

const TRADES = `SELECT 'trades' AS kind, LEAST(t.fk_id_user, t.fk_id_partner) AS "userId", GREATEST(t.fk_id_user, t.fk_id_partner) AS "otherId", COUNT(*)::int AS amount
  FROM ${S}_trade t WHERE t.status = 'done' AND t.finished_at > NOW() - INTERVAL '30 days' AND EXISTS ${REPEATED_CARDS} GROUP BY 2, 3 HAVING COUNT(*) >= ${REPEATS}`;

async function find(): Promise<Found[]> {
  const [merges, balances, cards, trades] = await Promise.all([
    pool.query(`SELECT 'merge' AS kind, 'merge:' || id_merge AS key, fk_id_user AS "userId", cards, (SELECT SUM((c->>'amount')::int)::int FROM JSONB_ARRAY_ELEMENTS(cards) c) AS amount
      FROM ${S}_merge WHERE status = 'held'`),
    pool.query(BALANCES), pool.query(CARDS), pool.query(TRADES)]);
  return [
    ...merges.rows, ...balances.rows.map((row) => ({ ...row, key: `coin:${row.userId}:${row.coin}` })), ...cards.rows,
    ...trades.rows.map((row) => ({ ...row, key: `trades:${row.userId}:${row.otherId}`, cards: [] }))];
}

/** A união de contas por trás do item: a que ficou de fora ou, num gasto maior que o recebido, a que juntou as coleções. Só números, para a equipe comparar. */
const side = (name: string) => `CASE WHEN JSONB_TYPEOF(m.snapshot->'${name}') = 'object' THEN JSONB_BUILD_OBJECT('coupons', m.snapshot->'${name}'->'balance'->'coupon', 'stars', m.snapshot->'${name}'->'balance'->'star', 'vbucks', m.snapshot->'${name}'->'balance'->'vbuck',
  'cards', JSONB_ARRAY_LENGTH(m.snapshot->'${name}'->'cards'), 'copies', (SELECT COALESCE(SUM((c->>'amount')::int), 0) FROM JSONB_ARRAY_ELEMENTS(m.snapshot->'${name}'->'cards') c),
  'styles', JSONB_ARRAY_LENGTH(m.snapshot->'${name}'->'styles'), 'quests', JSONB_ARRAY_LENGTH(m.snapshot->'${name}'->'quests')) END`;
const MERGE = `(SELECT JSONB_BUILD_OBJECT('at', m.created_at, 'from', ${side('from')}, 'into', ${side('into')}, 'after', ${side('after')}) FROM ${S}_merge m
  WHERE m.snapshot IS NOT NULL AND ((i.kind = 'merge' AND i.fingerprint = 'merge:' || m.id_merge) OR (i.kind = 'overspent' AND m.fk_id_user = i.fk_id_user AND m.status = 'carried')) ORDER BY m.id_merge DESC LIMIT 1)`;
const ISSUE = `i.id_issue::float8 AS id, i.kind, i.status, i.coin, i.amount, i.note, i.created_at AS "createdAt", i.decided_at AS "decidedAt", ${personJson('u')} AS "user",
  CASE WHEN o.id_user IS NULL THEN NULL ELSE ${personJson('o')} END AS other, author.name AS author, ${MERGE} AS merge,
  (SELECT COALESCE(JSON_AGG(JSON_BUILD_OBJECT('cardId', k.id_card, 'name', c.name, 'imageUrl', COALESCE(k.image_url, c.icon_url), 'amount', (item->>'amount')::int) ORDER BY k.id_card), '[]')
   FROM JSONB_ARRAY_ELEMENTS(i.cards) item JOIN ${S}_card k ON k.id_card = (item->>'cardId')::int JOIN cosmetics.tb_cosmetic c ON c.id_cosmetic = k.fk_id_cosmetic) AS cards`;
const ISSUE_FROM = `FROM ${S}_issue i JOIN iam.vw_user_profile u ON u.id_user = i.fk_id_user LEFT JOIN iam.vw_user_profile o ON o.id_user = i.fk_id_other LEFT JOIN iam.vw_user_profile author ON author.id_user = i.fk_id_author`;

class FortcardsIssues {
  private scanning: Promise<number> | null = null;

  async list({ kind, status = 'open', ...page }: { kind?: string; status?: string } & Page) {
    const [found, open, last] = await Promise.all([
      new Filter().add(kind, (value) => `i.kind = ${value}`).add(status, (value) => `i.status = ${value}`).page(ISSUE, ISSUE_FROM, 'COALESCE(i.decided_at, i.created_at) DESC, i.id_issue DESC', page),
      pool.query<{ kind: IssueKind; total: number }>(`SELECT kind, COUNT(*)::int AS total FROM ${S}_issue WHERE status = 'open' GROUP BY kind`),
      pool.query<{ at: string | null }>(`SELECT config_data->>'issuesScannedAt' AS at FROM bot_engine.tb_bot WHERE id_bot = 'fortcards'`)]);
    return { ...found, open: ISSUE_KINDS.map((item) => ({ kind: item, total: open.rows.find((row) => row.kind === item)?.total ?? 0 })), scannedAt: last.rows[0]?.at ?? null };
  }

  /** Confere tudo e devolve quantos itens esperam decisão. Dois pedidos ao mesmo tempo dividem a mesma conferência. */
  scan(): Promise<number> {
    this.scanning ??= this.run().finally(() => { this.scanning = null; });
    return this.scanning;
  }

  private async run(): Promise<number> {
    const started = (await pool.query<{ now: Date }>('SELECT NOW() AS now')).rows[0].now;
    const found = await find();
    for (const { kind, key, userId, otherId = null, coin = null, amount, cards } of found) {
      // O que foi ignorado só volta quando a diferença cresce. O que foi corrigido ou se resolveu sozinho volta se aparecer de novo.
      const isNews = `(i.status <> 'ignored' OR EXCLUDED.amount > i.amount OR EXCLUDED.kind <> i.kind)`;
      const renewed = (column: string, value: string) => `${column} = CASE WHEN ${isNews} THEN ${value} ELSE i.${column} END`;
      await pool.query(
        `INSERT INTO ${S}_issue AS i (kind, fingerprint, fk_id_user, fk_id_other, coin, amount, cards) VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (fingerprint) DO UPDATE SET seen_at = NOW(), ${renewed('kind', 'EXCLUDED.kind')}, ${renewed('amount', 'EXCLUDED.amount')}, ${renewed('cards', 'EXCLUDED.cards')},
           ${renewed('status', "'open'")}, ${renewed('note', 'NULL')}, ${renewed('fk_id_author', 'NULL')}, ${renewed('decided_at', 'NULL')}`,
        [kind, key, userId, otherId, coin, amount, JSON.stringify(cards)]);
    }
    await pool.query(`UPDATE ${S}_issue SET status = 'gone', decided_at = NOW() WHERE status = 'open' AND seen_at < $1`, [started]);
    await pool.query(`UPDATE bot_engine.tb_bot SET config_data = JSONB_SET(COALESCE(config_data, '{}'), '{issuesScannedAt}', TO_JSONB(NOW())) WHERE id_bot = 'fortcards'`);
    return (await pool.query(`SELECT COUNT(*)::int AS total FROM ${S}_issue WHERE status = 'open'`)).rows[0].total;
  }

  async decide(id: number, { action, cards, note, notify: tell }: IssueDecision, authorId: string | null) {
    await transaction(async (client) => {
      const issue = (await client.query<Issue>(
        `SELECT id_issue::float8 AS id, kind, status, coin, amount, cards, fingerprint, fk_id_user AS "userId" FROM ${S}_issue WHERE id_issue = $1 FOR UPDATE`, [id])).rows[0];
      if (!issue) throw new HttpError(404, 'Inconsistência não encontrada.');
      if (action === 'reopen') {
        if (issue.status !== 'ignored') throw new HttpError(409, 'Só o que foi ignorado pode voltar para a lista.');
        await client.query(`UPDATE ${S}_issue SET status = 'open', decided_at = NULL, note = NULL, fk_id_author = NULL WHERE id_issue = $1`, [id]);
        return;
      }
      if (issue.status !== 'open') throw new HttpError(409, 'Esta inconsistência já foi decidida.');
      if (action === 'apply') await this.apply(client, issue, cards, note?.trim() || null, Boolean(tell), authorId);
      else if (issue.kind === 'merge') await client.query(`UPDATE ${S}_merge SET status = 'discarded' WHERE id_merge = $1`, [issue.fingerprint.split(':')[1]]);
      await client.query(`UPDATE ${S}_issue SET status = $2, note = $3, fk_id_author = $4, decided_at = NOW() WHERE id_issue = $1`,
        [id, action === 'apply' ? 'applied' : 'ignored', note?.trim() || null, authorId]);
    });
    return (await pool.query(`SELECT ${ISSUE} ${ISSUE_FROM} WHERE i.id_issue = $1`, [id])).rows[0];
  }

  /** `chosen`: os cards em que a equipe quer mexer. Só valem os que estão no item, até a quantidade dele. */
  private async apply(client: PoolClient, issue: Issue, chosen: CardAmount[] | undefined, note: string | null, tell: boolean, authorId: string | null): Promise<void> {
    const { kind, userId, coin } = issue;
    if (kind === 'trades') throw new HttpError(409, 'Aqui não há o que corrigir: cards que voltam entre as mesmas pessoas já não contam nas missões de concluir trocas e de receber cards. As de abrir trocas e pedidos contam. Ignore o item ou retire a recompensa na página do jogador.');
    if (kind === 'balance') {
      // Refeito agora: a pessoa pode ter jogado depois da conferência.
      await lockPlayer(client, userId);
      const { column } = COINS[coin!];
      await client.query(
        `UPDATE ${S}_player SET ${column} = GREATEST(${column}, (SELECT COALESCE(SUM(amount), 0) FROM ${S}_statement WHERE fk_id_user = $1 AND coin = $2)) WHERE fk_id_user = $1`, [userId, coin]);
      return;
    }
    const cards = (chosen ?? issue.cards).filter(({ amount }) => amount > 0);
    for (const { cardId, amount } of cards) {
      if (amount > (issue.cards.find((item) => item.cardId === cardId)?.amount ?? 0)) throw new HttpError(400, `O card ${cardId} não está nesta quantidade na inconsistência.`);
    }
    if (!cards.length && kind !== 'overspent') throw new HttpError(400, 'Escolha pelo menos um card.');
    if (kind === 'merge') await client.query(`INSERT INTO ${S}_player (fk_id_user) VALUES ($1) ON CONFLICT DO NOTHING`, [userId]);
    await lockPlayer(client, userId);
    const isGiving = kind === 'merge' || kind === 'missing';
    let changed = 0;
    for (const { cardId, amount } of cards) {
      if (isGiving) {
        await addCard(client, userId, cardId, amount);
        // O que faltava já está no histórico; o da outra conta chega agora.
        if (kind === 'merge') await client.query(`INSERT INTO ${S}_delivery (fk_id_user, fk_id_card, amount, note, fk_id_author) VALUES ($1, $2, $3, $4, $5)`, [userId, cardId, amount, note ?? 'Coleção de outra conta', authorId]);
        changed += amount;
      } else changed += await this.take(client, userId, cardId, amount, kind === 'overspent', authorId);
    }
    if (isGiving) await client.query(`UPDATE ${S}_player SET album_at = COALESCE(album_at, NOW()) WHERE fk_id_user = $1`, [userId]);
    if (kind === 'merge') await client.query(`UPDATE ${S}_merge SET status = 'delivered' WHERE id_merge = $1`, [issue.fingerprint.split(':')[1]]);
    if (kind === 'overspent') {
      const { column } = COINS[coin!];
      await client.query(
        `INSERT INTO ${S}_statement (fk_id_user, coin, amount, origin, note, fk_id_author)
         SELECT $1, $2, difference, 'fix', $3, $4 FROM (SELECT p.${column} - COALESCE((SELECT SUM(amount) FROM ${S}_statement WHERE fk_id_user = $1 AND coin = $2), 0)::int AS difference
           FROM ${S}_player p WHERE p.fk_id_user = $1) d WHERE difference > 0`, [userId, coin, note ?? 'Conferência da equipe', authorId]);
    }
    if (tell && changed) {
      await notify(client, 'bonus', {
        title: isGiving ? 'Cards devolvidos à sua coleção' : 'Ajuste na sua coleção', link: '/conta/album',
        body: `${changed} ${changed === 1 ? 'cópia' : 'cópias'} ${isGiving ? (changed === 1 ? 'entrou no' : 'entraram no') : (changed === 1 ? 'saiu do' : 'saíram do')} seu álbum depois de uma conferência da equipe.${note ? `\n${note}` : ''}`,
      }, { userId });
    }
  }

  /** Retira até `amount` cópias, o que ainda houver no álbum. `isKnown`: a entrada delas está no histórico, então a saída também precisa estar. */
  private async take(client: PoolClient, userId: string, cardId: number, amount: number, isKnown: boolean, authorId: string | null): Promise<number> {
    const owned = (await client.query<{ amount: number }>(`SELECT amount FROM ${S}_album WHERE fk_id_user = $1 AND fk_id_card = $2`, [userId, cardId])).rows[0]?.amount ?? 0;
    const taken = Math.min(owned, amount);
    if (!taken) return 0;
    // Como na troca: quem já evoluiu o card fica com zero cópias, e ele continua registrado.
    const kept = taken < owned || (await client.query(`SELECT 1 FROM ${S}_evolved WHERE fk_id_user = $1 AND fk_id_card = $2`, [userId, cardId])).rowCount;
    await (kept ? client.query(`UPDATE ${S}_album SET amount = amount - $3 WHERE fk_id_user = $1 AND fk_id_card = $2`, [userId, cardId, taken])
      : client.query(`DELETE FROM ${S}_album WHERE fk_id_user = $1 AND fk_id_card = $2`, [userId, cardId]));
    if (isKnown) await client.query(`INSERT INTO ${S}_removal (fk_id_user, fk_id_card, amount, reason, fk_id_author) VALUES ($1, $2, $3, 'staff', $4)`, [userId, cardId, taken, authorId]);
    return taken;
  }
}

export const fortcardsIssues = new FortcardsIssues();

let timer: NodeJS.Timeout | null = null;

export function startFortcardsIssues(): void {
  if (timer) return;
  const next = (delay: number) => {
    timer = setTimeout(() => {
      void fortcardsIssues.scan().catch((error) => console.warn('[FortCards] Conferência das coleções não concluída:', error instanceof Error ? error.message : error)).finally(() => { if (timer) next(SCAN_MS); });
    }, delay);
    timer.unref();
  };
  next(FIRST_SCAN_MS);
}

export function stopFortcardsIssues(): void {
  if (timer) clearTimeout(timer);
  timer = null;
}
