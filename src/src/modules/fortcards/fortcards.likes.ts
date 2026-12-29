import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { completeAndNotify, openAccount } from './fortcards.wallet';

/** Curtidas que o álbum de uma pessoa recebeu. As de contas desativadas não contam. */
export async function likesOf(ownerId: string): Promise<number> {
  return (await pool.query(
    `SELECT COUNT(*)::int AS likes FROM gamification.tb_fortcards_album_like l JOIN iam.vw_user_profile u ON u.id_user = l.fk_id_user AND u.status = 'active' WHERE l.fk_id_owner = $1 AND l.removed_at IS NULL`, [ownerId])).rows[0].likes;
}

export async function likeState(userId: string, ownerId: string): Promise<{ isMine: boolean; isLiked: boolean; likes: number }> {
  const [likes, mine] = await Promise.all([likesOf(ownerId), pool.query('SELECT 1 FROM gamification.tb_fortcards_album_like WHERE fk_id_user = $1 AND fk_id_owner = $2 AND removed_at IS NULL', [userId, ownerId])]);
  return { isMine: userId === ownerId, isLiked: Boolean(mine.rowCount), likes };
}

/** Repetir o pedido não muda nada. Quem descurte e curte de novo fica com a data da primeira vez: as missões não contam a mesma curtida duas vezes. */
export async function setLike(userId: string, ownerId: string, isLiked: boolean): Promise<void> {
  if (userId === ownerId) throw new HttpError(409, 'Você não pode curtir o seu próprio álbum.');
  await openAccount(userId);
  await (isLiked
    ? pool.query('INSERT INTO gamification.tb_fortcards_album_like (fk_id_user, fk_id_owner) VALUES ($1, $2) ON CONFLICT (fk_id_user, fk_id_owner) DO UPDATE SET removed_at = NULL', [userId, ownerId])
    : pool.query('UPDATE gamification.tb_fortcards_album_like SET removed_at = NOW() WHERE fk_id_user = $1 AND fk_id_owner = $2 AND removed_at IS NULL', [userId, ownerId]));
  if (!isLiked) return;
  // Uma transação para cada pessoa: duas que se curtem ao mesmo tempo não travam uma à outra.
  for (const person of [userId, ownerId]) await transaction((client) => completeAndNotify(client, person));
}
