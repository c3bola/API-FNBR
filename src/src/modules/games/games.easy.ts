import { pool } from '../../infra/database/postgres.config';
import { Queryable, transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { personJson } from '../../shared/person';
import { findGame } from './games.store';

/** Quem joga no modo fácil deste jogo. */
export const isEasyPlayer = async (db: Queryable, userId: string, code: string): Promise<boolean> =>
  Boolean((await db.query('SELECT 1 FROM gamification.tb_game_easy_player WHERE fk_game = $1 AND fk_id_user = $2', [code, userId])).rowCount);

/** As pessoas que a equipe pôs no modo fácil. O que muda para elas está em `config.easy`. */
class GamesEasy {
  async list(code: string) {
    await findGame(code);
    return (await pool.query(
      `SELECT ${personJson('p')} AS "user", e.created_at AS "addedAt", a.name AS author FROM gamification.tb_game_easy_player e JOIN iam.vw_user_profile p ON p.id_user = e.fk_id_user
       LEFT JOIN iam.vw_user_profile a ON a.id_user = e.fk_id_author WHERE e.fk_game = $1 ORDER BY e.created_at DESC, p.name`, [code])).rows;
  }

  /** Cada um pelo ID do Telegram, pelo @usuário ou pelo ID da conta. Quem não for encontrado volta em `notFound`, e os outros entram. */
  async add(code: string, people: string[], authorId: string) {
    await findGame(code);
    const notFound: string[] = [];
    await transaction(async (client) => {
      for (const person of new Set(people.map((item) => item.trim()).filter(Boolean))) {
        const { rows } = await client.query<{ id: string }>(
          `SELECT id_user AS id FROM iam.vw_user_profile WHERE id_user::text = LOWER($1) OR telegram_id::text = $1 OR LOWER(LTRIM(username, '@')) = LOWER(LTRIM($1, '@')) LIMIT 2`, [person]);
        // Dois com o mesmo nome de usuário: melhor pedir o ID do que escolher o errado.
        if (rows.length !== 1) { notFound.push(person); continue; }
        await client.query('INSERT INTO gamification.tb_game_easy_player (fk_game, fk_id_user, fk_id_author) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [code, rows[0].id, authorId]);
      }
    });
    return { players: await this.list(code), notFound };
  }

  async remove(code: string, userId: string) {
    if (!(await pool.query('DELETE FROM gamification.tb_game_easy_player WHERE fk_game = $1 AND fk_id_user = $2', [code, userId])).rowCount) throw new HttpError(404, 'Esta pessoa não está no modo fácil.');
    return { players: await this.list(code), notFound: [] };
  }
}

export const gamesEasy = new GamesEasy();
