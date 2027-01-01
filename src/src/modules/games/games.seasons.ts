import { PoolClient } from 'pg';
import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { closeBoard, Place, publishBoards, reopenBoard } from './games.groups';
import { findGame, GROUP_HISTORY_DAYS, SITE } from './games.store';

const SEASONS = `SELECT s.id_season AS id, s.created_at AS "startedAt", s.created_at + INTERVAL '${GROUP_HISTORY_DAYS} days' AS "expiresAt", a.name AS author, s.boards, s.clears_points AS "clearsPoints", s.restored_at AS "restoredAt",
    COUNT(p.fk_id_user)::int AS people, COALESCE(SUM(p.points), 0)::int AS points
  FROM gamification.tb_game_season s LEFT JOIN iam.vw_user_profile a ON a.id_user = s.fk_id_author LEFT JOIN gamification.tb_game_season_points p ON p.fk_id_season = s.id_season
  WHERE s.fk_game = $1 AND ($2::uuid IS NULL OR s.id_season = $2) AND s.created_at > NOW() - INTERVAL '${GROUP_HISTORY_DAYS} days' GROUP BY s.id_season, a.name ORDER BY s.created_at DESC`;

/**
 * Uma nova temporada recomeça a competição do jogo inteiro: todos os placares, os recordes e, se a equipe quiser, os pontos da loja ainda não gastos.
 * O que foi ganho de verdade fica: prêmios entregues, compras, missões concluídas e o total que libera personagens.
 */
class GamesSeasons {
  async list(code: string) {
    await findGame(code);
    return (await pool.query(SEASONS, [code, null])).rows;
  }

  private async one(code: string, id: string) {
    const season = (await pool.query(SEASONS, [code, id])).rows[0];
    if (!season) throw new HttpError(404, 'Esta temporada não pode mais ser desfeita.');
    return season;
  }

  async start(code: string, clearsPoints: boolean, authorId: string) {
    await findGame(code);
    const id = await transaction(async (client) => {
      const season = (await client.query<{ id: string }>('INSERT INTO gamification.tb_game_season (fk_game, clears_points, fk_id_author) VALUES ($1, $2, $3) RETURNING id_season AS id', [code, clearsPoints, authorId])).rows[0].id;
      // Também as conversas privadas e as abertas por um link, que não aparecem na lista do painel.
      const chats = (await client.query<{ botId: string; chatInstance: string }>(
        'SELECT DISTINCT fk_id_bot AS "botId", chat_instance AS "chatInstance" FROM gamification.tb_game_launch WHERE fk_game = $1 ORDER BY 1, 2', [code])).rows;
      for (const chat of [...chats, { botId: SITE, chatInstance: SITE }]) await closeBoard(client, { code, ...chat }, null, authorId, season);
      await client.query('UPDATE gamification.tb_game_season SET boards = (SELECT COUNT(*) FROM gamification.tb_game_chat_season WHERE fk_id_season = $1) WHERE id_season = $1', [season]);
      if (clearsPoints) await this.takePoints(client, season);
      return season;
    });
    publishBoards();
    return this.one(code, id);
  }

  /** Quem está devendo, por uma partida recusada depois de gasta, continua devendo. */
  private async takePoints(client: PoolClient, season: string): Promise<void> {
    await client.query(
      `WITH taken AS (SELECT fk_id_user, points FROM gamification.tb_game_player WHERE points > 0 FOR UPDATE),
            kept AS (INSERT INTO gamification.tb_game_season_points (fk_id_season, fk_id_user, points) SELECT $1, fk_id_user, points FROM taken)
       UPDATE gamification.tb_game_player p SET points = 0 FROM taken WHERE p.fk_id_user = taken.fk_id_user`, [season]);
  }

  /** As partidas voltam a contar junto com as de agora, e os pontos tirados se somam aos de agora. No Telegram, cada placar sobe quando a pessoa jogar de novo. */
  async restore(code: string, id: string) {
    await this.one(code, id);
    await transaction(async (client) => {
      const isOpen = (await client.query('UPDATE gamification.tb_game_season SET restored_at = NOW() WHERE id_season = $1 AND restored_at IS NULL', [id])).rowCount;
      if (!isOpen) throw new HttpError(409, 'Esta temporada já foi desfeita.');
      const boards = (await client.query<Place & { id: string }>(
        'SELECT id_season AS id, fk_game AS code, fk_id_bot AS "botId", chat_instance AS "chatInstance" FROM gamification.tb_game_chat_season WHERE fk_id_season = $1 ORDER BY 3, 4', [id])).rows;
      for (const { id: board, ...place } of boards) await reopenBoard(client, place, board, false);
      await client.query(
        `INSERT INTO gamification.tb_game_player AS p (fk_id_user, points) SELECT fk_id_user, points FROM gamification.tb_game_season_points WHERE fk_id_season = $1
         ON CONFLICT (fk_id_user) DO UPDATE SET points = p.points + EXCLUDED.points`, [id]);
    });
    return this.one(code, id);
  }
}

export const gamesSeasons = new GamesSeasons();
