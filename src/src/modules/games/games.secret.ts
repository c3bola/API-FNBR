import { pool } from '../../infra/database/postgres.config';
import { Queryable } from '../../infra/database/transaction';
import { SECRET } from './engine';
import { GameConfig, secretOf } from './games.config';
import { findGame } from './games.store';

/**
 * O personagem secreto: quem chega ao alto da subida (`climb` no motor) numa corrida aprovada fica com ele. Ele não se compra nem abre com pontos, e
 * a partida refeita pela API é quem diz que a pessoa chegou.
 */
export const hasSecret = async (db: Queryable, userId: string, code: string, key: string): Promise<boolean> =>
  Boolean((await db.query('SELECT 1 FROM gamification.tb_game_character WHERE fk_id_user = $1 AND fk_game = $2 AND character_key = $3', [userId, code, key])).rowCount);

/** Entrega o personagem de uma corrida aprovada que chegou ao alto. Repetir não muda nada. */
export async function giveSecret(db: Queryable, runId: string, config: GameConfig): Promise<void> {
  const secret = secretOf(config);
  if (!secret) return;
  await db.query(`INSERT INTO gamification.tb_game_character (fk_game, fk_id_user, character_key, price)
    SELECT fk_game, fk_id_user, $2, 0 FROM gamification.tb_game_run WHERE id_run = $1 AND status = 'approved' AND secret = ${SECRET.done} ON CONFLICT DO NOTHING`, [runId, secret.key]);
}

/** A equipe recusou a corrida que tinha dado o personagem. Ele só sai se nenhuma outra aprovada chegou ao alto, e se não era da pessoa antes dela. */
export async function takeSecret(db: Queryable, runId: string): Promise<void> {
  const run = (await db.query<{ game: string }>(`SELECT fk_game AS game FROM gamification.tb_game_run WHERE id_run = $1 AND secret = ${SECRET.done}`, [runId])).rows[0];
  const secret = run && secretOf((await findGame(run.game)).config);
  if (!secret) return;
  await db.query(`DELETE FROM gamification.tb_game_character c USING gamification.tb_game_run r
    WHERE r.id_run = $1 AND c.fk_id_user = r.fk_id_user AND c.fk_game = r.fk_game AND c.character_key = $2 AND c.price = 0 AND c.created_at >= r.started_at
      AND NOT EXISTS (SELECT 1 FROM gamification.tb_game_run o WHERE o.fk_id_user = r.fk_id_user AND o.fk_game = r.fk_game AND o.id_run <> r.id_run AND o.status = 'approved' AND o.secret = ${SECRET.done})`, [runId, secret.key]);
}

/** O nome do personagem que esta corrida deu, ou nulo. Quem já o tinha subiu sem ganhar nada. */
export async function secretFrom(runId: string): Promise<string | null> {
  const run = (await pool.query<{ game: string }>(`SELECT r.fk_game AS game FROM gamification.tb_game_run r JOIN gamification.tb_game_rules k ON k.hash = r.fk_rules
    WHERE r.id_run = $1 AND r.status = 'approved' AND r.secret = ${SECRET.done} AND NOT COALESCE((k.rules->>'isSecretKnown')::boolean, FALSE)`, [runId])).rows[0];
  return (run && secretOf((await findGame(run.game)).config)?.name) ?? null;
}
