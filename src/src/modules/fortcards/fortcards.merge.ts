import { createHash } from 'node:crypto';
import { PoolClient } from 'pg';
import { COINS } from './fortcards.config';
import { notify } from './fortcards.notices';
import { FOR_TRADE } from './fortcards.wanted';

/** O que uma conta tinha: `balance` é o saldo e `statement`, o que o extrato soma. Diferentes, houve gasto de um crédito que não valeu. */
interface AccountSnapshot {
  balance: Record<string, number>; statement: Record<string, number>; cards: { cardId: number; amount: number }[]; styles: { cardId: number; stage: number; amount: number }[];
  quests: { questId: number; times: number }[]; hasAlbum: boolean;
}

/** Retrato de uma conta, guardado na união para a equipe comparar o antes e o depois. Nulo para quem não joga. */
async function snapshotOf(client: PoolClient, userId: string): Promise<AccountSnapshot | null> {
  const list = (fields: string, table: string) => `(SELECT COALESCE(JSONB_AGG(JSONB_BUILD_OBJECT(${fields})), '[]') FROM gamification.${table} WHERE fk_id_user = $1)`;
  return (await client.query<AccountSnapshot>(
    `SELECT JSONB_BUILD_OBJECT(${Object.entries(COINS).map(([coin, { column }]) => `'${coin}', p.${column}`).join(', ')}) AS balance, p.album_at IS NOT NULL AS "hasAlbum",
       (SELECT COALESCE(JSONB_OBJECT_AGG(coin, total), '{}') FROM (SELECT coin, SUM(amount)::int AS total FROM gamification.tb_fortcards_statement WHERE fk_id_user = $1 GROUP BY coin) sums) AS statement,
       ${list(`'cardId', fk_id_card, 'amount', amount`, 'tb_fortcards_album')} AS cards,
       ${list(`'cardId', fk_id_card, 'stage', stage, 'amount', amount`, 'tb_fortcards_evolved')} AS styles,
       ${list(`'questId', fk_id_quest, 'times', times`, 'tb_fortcards_quest_done')} AS quests
     FROM gamification.tb_fortcards_player p WHERE p.fk_id_user = $1`, [userId])).rows[0] ?? null;
}

/**
 * Leva o FortCards de uma conta para a que fica com ela, dentro da transação de quem chama.
 * O que se ganha uma vez só (boas-vindas, estrela do dia, missão) e já foi pago à outra conta não conta em dobro.
 */
export async function mergeFortcards(client: PoolClient, from: string, into: string): Promise<void> {
  await client.query(
    `INSERT INTO gamification.tb_fortcards_audience_member (fk_id_audience, fk_id_user, created_at)
     SELECT fk_id_audience, $2, created_at FROM gamification.tb_fortcards_audience_member WHERE fk_id_user = $1 ON CONFLICT DO NOTHING`, [from, into]);
  await client.query('DELETE FROM gamification.tb_fortcards_audience_member WHERE fk_id_user = $1', [from]);
  const moved = await client.query(
    `INSERT INTO gamification.tb_fortcards_player AS p (fk_id_user, fk_id_cover, album_at, free_until, created_at)
     SELECT $2, fk_id_cover, album_at, free_until, created_at FROM gamification.tb_fortcards_player WHERE fk_id_user = $1
     ON CONFLICT (fk_id_user) DO UPDATE SET fk_id_cover = COALESCE(p.fk_id_cover, EXCLUDED.fk_id_cover), album_at = LEAST(p.album_at, EXCLUDED.album_at),
       free_until = GREATEST(p.free_until, EXCLUDED.free_until), created_at = LEAST(p.created_at, EXCLUDED.created_at)`, [from, into]);
  if (!moved.rowCount) return;
  const values = [from, into];
  await client.query('SELECT 1 FROM gamification.tb_fortcards_player WHERE fk_id_user = ANY($1::uuid[]) ORDER BY fk_id_user FOR UPDATE', [values]);
  await client.query(
    `DELETE FROM gamification.tb_fortcards_statement s USING gamification.tb_fortcards_statement kept
     WHERE s.fk_id_user = $1 AND kept.fk_id_user = $2 AND s.origin IN ('start', 'daily', 'quest')
       AND (kept.origin, kept.coin, kept.reference) = (s.origin, s.coin, s.reference)`, values);
  // Quem já gastou o crédito repetido ficaria devendo: o saldo para em zero, e o extrato continua mostrando a falta. A conferência das coleções
  // a transforma num item de Inconsistências, com os últimos cards pagos com a moeda, para a equipe decidir. Não é prova de má-fé.
  const sum = (coin: string) => `COALESCE(SUM(amount) FILTER (WHERE coin = '${coin}'), 0)::int`;
  await client.query(
    `UPDATE gamification.tb_fortcards_player p SET ${Object.entries(COINS).map(([coin, { column }]) => `${column} = GREATEST(0, p.${column} + extra.${coin})`).join(', ')}
     FROM (SELECT ${Object.keys(COINS).map((coin) => `${sum(coin)} AS ${coin}`).join(', ')} FROM gamification.tb_fortcards_statement WHERE fk_id_user = $1) extra
     WHERE p.fk_id_user = $2`, values);
  await client.query('UPDATE gamification.tb_fortcards_statement SET fk_id_user = $2 WHERE fk_id_user = $1', values);
  await client.query(
    `INSERT INTO gamification.tb_fortcards_album AS a (fk_id_user, fk_id_card, amount, is_for_trade, trade_amount, is_favorite, created_at)
     SELECT $2, fk_id_card, amount, is_for_trade, trade_amount, is_favorite, created_at FROM gamification.tb_fortcards_album WHERE fk_id_user = $1
     ON CONFLICT (fk_id_user, fk_id_card) DO UPDATE SET amount = a.amount + EXCLUDED.amount, is_for_trade = a.is_for_trade OR EXCLUDED.is_for_trade,
       is_favorite = a.is_favorite OR EXCLUDED.is_favorite, trade_amount = NULLIF(${FOR_TRADE} + ${FOR_TRADE.replaceAll('a.', 'EXCLUDED.')}, 0)`, values);
  await client.query(
    `INSERT INTO gamification.tb_fortcards_evolved AS e (fk_id_user, fk_id_card, stage, amount, created_at)
     SELECT $2, fk_id_card, stage, amount, created_at FROM gamification.tb_fortcards_evolved WHERE fk_id_user = $1
     ON CONFLICT (fk_id_user, fk_id_card, stage) DO UPDATE SET amount = e.amount + EXCLUDED.amount`, values);
  await client.query(
    `INSERT INTO gamification.tb_fortcards_wish (fk_id_user, fk_id_card, created_at) SELECT $2, fk_id_card, created_at FROM gamification.tb_fortcards_wish WHERE fk_id_user = $1 ON CONFLICT DO NOTHING`, values);
  await client.query('UPDATE gamification.tb_fortcards_removal SET fk_id_user = $2 WHERE fk_id_user = $1', values);
  await client.query('UPDATE gamification.tb_fortcards_evolution SET fk_id_user = $2 WHERE fk_id_user = $1', values);
  await client.query(
    `INSERT INTO gamification.tb_fortcards_quest_done AS d (fk_id_user, fk_id_quest, created_at, period_at, times, discarded_at, chat, left_at, taken, owed, checked_at, first_at)
     SELECT $2, fk_id_quest, created_at, period_at, times, discarded_at, chat, left_at, taken, owed, checked_at, first_at FROM gamification.tb_fortcards_quest_done WHERE fk_id_user = $1
     ON CONFLICT (fk_id_user, fk_id_quest) DO UPDATE SET period_at = GREATEST(d.period_at, EXCLUDED.period_at), times = GREATEST(d.times, EXCLUDED.times), first_at = COALESCE(d.first_at, EXCLUDED.first_at)`, values);
  // O que uma missão de seguir um canal segura continua seguro, e volta com ela.
  await client.query('UPDATE gamification.tb_fortcards_locked_card SET fk_id_user = $2 WHERE fk_id_user = $1', values);
  // Quem se curtiu com as duas contas não fica curtindo o próprio álbum.
  await client.query(
    `INSERT INTO gamification.tb_fortcards_album_like (fk_id_user, fk_id_owner, created_at, removed_at)
     SELECT mine.liker, mine.owner, MIN(mine.created_at), CASE WHEN BOOL_AND(mine.removed_at IS NOT NULL) THEN MAX(mine.removed_at) END FROM (
       SELECT CASE WHEN fk_id_user = $1 THEN $2 ELSE fk_id_user END AS liker, CASE WHEN fk_id_owner = $1 THEN $2 ELSE fk_id_owner END AS owner, created_at, removed_at
       FROM gamification.tb_fortcards_album_like WHERE $1 IN (fk_id_user, fk_id_owner)) mine
     WHERE mine.liker <> mine.owner GROUP BY 1, 2 ON CONFLICT DO NOTHING`, values);
  await client.query('UPDATE gamification.tb_fortcards_crew_claim SET fk_id_user = $2 WHERE fk_id_user = $1', values);
  await client.query('UPDATE gamification.tb_fortcards_delivery SET fk_id_user = $2 WHERE fk_id_user = $1', values);
  await client.query('UPDATE gamification.tb_fortcards_stream_redemption SET fk_id_user = $2 WHERE fk_id_user = $1', values);
  await client.query('UPDATE gamification.tb_fortcards_trade SET fk_id_user = $2 WHERE fk_id_user = $1', values);
  await client.query('UPDATE gamification.tb_fortcards_trade SET fk_id_partner = $2 WHERE fk_id_partner = $1', values);
  await client.query('UPDATE gamification.tb_fortcards_notice SET fk_id_user = $2 WHERE fk_id_user = $1', values);
  await client.query(
    `INSERT INTO gamification.tb_fortcards_notice_target (fk_id_notice, fk_id_user, read_at, bot_status, attempts, next_at, error_message)
     SELECT fk_id_notice, $2, read_at, bot_status, attempts, next_at, error_message FROM gamification.tb_fortcards_notice_target WHERE fk_id_user = $1 ON CONFLICT DO NOTHING`, values);
  await client.query('DELETE FROM gamification.tb_fortcards_player WHERE fk_id_user = $1', [from]);
}

/** O do Google continua como sempre foi guardado; os outros levam o nome do provedor. */
const identityHash = ({ provider, id }: Identity) => createHash('sha256').update(provider === 'google' ? id : `${provider}:${id}`).digest('hex');
interface Identity { provider: string; id: string }
/** As identidades que qualquer pessoa cria de graça. */
const freeIdentities = async (client: PoolClient, userId: string): Promise<string[]> => (await client.query<Identity>(
  `SELECT provider, provider_user_id AS id FROM iam.tb_user_identity WHERE fk_id_user = $1 AND provider IN ('google', 'twitch') ORDER BY provider`, [userId])).rows.map(identityHash);

/** Guarda que este Google ou esta Twitch já esteve numa conta do Telegram. Sem o Telegram na conta, ainda não há o que guardar. */
export async function rememberIdentities(client: PoolClient, userId: string): Promise<void> {
  if (!(await client.query(`SELECT 1 FROM iam.tb_user_identity WHERE fk_id_user = $1 AND provider = 'telegram'`, [userId])).rowCount) return;
  await client.query(
    `INSERT INTO gamification.tb_fortcards_merge (google_hash, fk_id_user, status) SELECT hash, $2, 'linked' FROM UNNEST($1::text[]) hash
     WHERE NOT EXISTS (SELECT 1 FROM gamification.tb_fortcards_merge WHERE google_hash = hash AND fk_id_user = $2)`, [await freeIdentities(client, userId), userId]);
}

/**
 * Junta as coleções uma vez para cada Google e cada Twitch, e cada conta recebe um de cada. Sem isso, apagar os dados do site, entrar de novo
 * com a mesma conta e ligar outra vez daria os cupons de boas-vindas sem fim. O que não é somado fica guardado, e a equipe decide em Inconsistências.
 */
export async function joinCollections(client: PoolClient, from: string, into: string): Promise<void> {
  const hashes = await freeIdentities(client, from);
  // Duas ligações da mesma conta ao mesmo tempo não passam as duas.
  for (const hash of [...hashes].sort()) await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`fortcards-merge:${hash}`]);
  // Não conta o que a própria conta já tinha juntado, nem o login que continua na que fica: o Google ligado antes não impede a primeira Twitch.
  const isRepeated = Boolean((await client.query(
    `SELECT 1 FROM gamification.tb_fortcards_merge WHERE (google_hash = ANY($1::text[]) AND fk_id_user <> $2)
       OR (fk_id_user = $3 AND status <> 'linked' AND google_hash <> ALL($4::text[])) LIMIT 1`, [hashes, from, into, await freeIdentities(client, into)])).rowCount);
  // As uniões anteriores seguem com a conta: sem elas, o mesmo login poderia ser somado de novo.
  await client.query('UPDATE gamification.tb_fortcards_merge SET fk_id_user = $2 WHERE fk_id_user = $1', [from, into]);
  const [hash, ...others] = hashes;
  // O item da união leva a primeira identidade; as outras só ficam marcadas como usadas.
  for (const other of others) await client.query(`INSERT INTO gamification.tb_fortcards_merge (google_hash, fk_id_user, status) VALUES ($1, $2, 'linked')`, [other, into]);
  const before = { from: await snapshotOf(client, from), into: await snapshotOf(client, into) };
  if (!isRepeated) {
    await mergeFortcards(client, from, into);
    const snapshot = before.from && JSON.stringify({ ...before, after: await snapshotOf(client, into) });
    await client.query('INSERT INTO gamification.tb_fortcards_merge (google_hash, fk_id_user, status, snapshot) VALUES ($1, $2, $3, $4)', [hash, into, before.from ? 'carried' : 'linked', snapshot]);
    return;
  }
  const cards = (before.from?.cards ?? []).filter(({ amount }) => amount > 0).sort((a, b) => a.cardId - b.cardId);
  // O jogador some com a conta que é apagada em seguida. Só há o que decidir se ele tinha cards; saldo, estilos e missões ficam no retrato.
  if (cards.length) {
    await client.query(`INSERT INTO gamification.tb_fortcards_merge (google_hash, fk_id_user, status, cards, snapshot) VALUES ($1, $2, 'held', $3, $4)`, [hash, into, JSON.stringify(cards), JSON.stringify({ ...before, after: null })]);
    if ((await client.query('SELECT 1 FROM gamification.tb_fortcards_player WHERE fk_id_user = $1', [into])).rowCount) {
      await notify(client, 'bonus', {
        title: 'Coleção em análise', link: '/conta/album',
        body: 'Você já tinha juntado outra conta à sua coleção. Os cards, as moedas e as evoluções desta outra conta não foram somados: a equipe vai conferir.',
      }, { userId: into });
    }
  }
}
