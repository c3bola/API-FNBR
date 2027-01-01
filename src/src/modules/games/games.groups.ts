import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { RUN, RUN_FROM } from './games.panel';
import { afterReset, findGame, isVisible, THIS_WEEK } from './games.store';
import { publishScores } from './games.telegram';

/** Um bot numa conversa: cada bot tem o seu placar no mesmo grupo, como no Telegram. */
interface Place { code: string; botId: string; chatInstance: string }

const TOP = 100;
/** As partidas que valem no placar da conversa. Sem `place`, as de todas. */
const COUNTED = `r.status = 'approved' AND r.score > 0 AND ${afterReset('r')}`;
const ACTIVE = `JOIN iam.vw_user_profile p ON p.id_user = r.fk_id_user AND p.status = 'active'`;
const GROUPS = `WITH chats AS (
    SELECT DISTINCT ON (fk_id_bot, chat_instance) fk_game, fk_id_bot, chat_instance, chat_id FROM gamification.tb_game_launch
    WHERE fk_game = $1 AND chat_id < 0 AND ($2::text IS NULL OR (fk_id_bot = $2 AND chat_instance = $3)) ORDER BY fk_id_bot, chat_instance, created_at DESC)
  SELECT c.fk_id_bot AS "botId", b.name AS "botName", c.chat_instance AS "chatInstance", c.chat_id::text AS "chatId", place.name, stats.players, stats.runs, stats.best AS "bestScore", stats.last AS "lastRunAt",
         z.reset_at AS "resetAt", a.name AS "resetBy"
  FROM chats c JOIN bot_engine.tb_bot b ON b.id_bot = c.fk_id_bot
  LEFT JOIN community.tb_comunidade place ON place.platform = 'telegram' AND place.platform_id = c.chat_id::text
  LEFT JOIN gamification.tb_game_chat_reset z ON z.fk_game = c.fk_game AND z.fk_id_bot = c.fk_id_bot AND z.chat_instance = c.chat_instance
  LEFT JOIN iam.vw_user_profile a ON a.id_user = z.fk_id_author
  CROSS JOIN LATERAL (SELECT COUNT(DISTINCT r.fk_id_user)::int AS players, COUNT(*)::int AS runs, MAX(r.score) AS best, MAX(r.finished_at) AS last
    FROM gamification.tb_game_run r JOIN gamification.tb_game_launch l ON l.id_launch = r.fk_launch ${ACTIVE}
    WHERE r.fk_game = c.fk_game AND l.fk_id_bot = c.fk_id_bot AND l.chat_instance = c.chat_instance AND ${COUNTED}) stats
  ORDER BY stats.last DESC NULLS LAST, place.name, c.chat_id`;

/** O placar de cada grupo do Telegram, para a equipe ver, assistir e zerar. Conversas privadas não aparecem aqui. */
class GamesGroups {
  async list(code: string) {
    await findGame(code);
    return (await pool.query(GROUPS, [code, null, null])).rows;
  }

  private async find({ code, botId, chatInstance }: Place) {
    const group = (await pool.query(GROUPS, [code, botId, chatInstance])).rows[0];
    if (!group) throw new HttpError(404, 'Ninguém abriu este jogo neste grupo.');
    return group;
  }

  /** A melhor partida de cada pessoa. Quem escolheu não aparecer vem sem posição: o grupo não a vê, mas a equipe precisa saber. */
  async ranking(place: Place, period = 'all') {
    const group = await this.find(place);
    const { rows } = await pool.query(
      `WITH best AS (SELECT DISTINCT ON (r.fk_id_user) r.id_run, r.fk_id_user, r.score, r.finished_at FROM gamification.tb_game_run r JOIN gamification.tb_game_launch l ON l.id_launch = r.fk_launch ${ACTIVE}
         WHERE r.fk_game = $1 AND l.fk_id_bot = $2 AND l.chat_instance = $3 AND ${COUNTED} AND ($4 = 'all' OR r.${THIS_WEEK}) ORDER BY r.fk_id_user, r.score DESC, r.finished_at),
       shown AS (SELECT best.*, ${isVisible('best.fk_id_user')} AS is_shown FROM best LEFT JOIN gamification.tb_elemental_user_config c ON c.fk_id_user = best.fk_id_user),
       placed AS (SELECT id_run, CASE WHEN is_shown THEN (ROW_NUMBER() OVER (PARTITION BY is_shown ORDER BY score DESC, finished_at))::int END AS position FROM shown)
       SELECT placed.position, ${RUN} ${RUN_FROM} JOIN placed ON placed.id_run = r.id_run ORDER BY r.score DESC, r.finished_at LIMIT ${TOP}`, [place.code, place.botId, place.chatInstance, period]);
    return { group, entries: rows.map(({ position, ...run }) => ({ position, run })) };
  }

  /** O placar recomeça do zero, aqui e no Telegram. Partidas, pontos, prêmios e o ranking de todos continuam como estão. */
  async reset(place: Place, authorId: string) {
    await this.find(place);
    const values = [place.code, place.botId, place.chatInstance];
    await transaction(async (client) => {
      await client.query(
        `INSERT INTO gamification.tb_game_chat_reset (fk_game, fk_id_bot, chat_instance, fk_id_author, reset_at) VALUES ($1, $2, $3, $4, CLOCK_TIMESTAMP())
         ON CONFLICT (fk_game, fk_id_bot, chat_instance) DO UPDATE SET fk_id_author = EXCLUDED.fk_id_author, reset_at = EXCLUDED.reset_at`, [...values, authorId]);
      // Uma partida por pessoa que está no placar do Telegram basta para tirá-la de lá. As que estavam a caminho voltam à fila: levariam o placar antigo.
      await client.query(
        `WITH here AS (SELECT r.id_run, r.fk_id_user, r.score_next_at, r.score_sent_at, r.finished_at FROM gamification.tb_game_run r JOIN gamification.tb_game_launch l ON l.id_launch = r.fk_launch
           WHERE r.fk_game = $1 AND l.fk_id_bot = $2 AND l.chat_instance = $3 AND r.status IN ('approved', 'rejected'))
         UPDATE gamification.tb_game_run SET score_next_at = NOW(), score_attempts = 0 WHERE id_run IN (
           SELECT id_run FROM here WHERE score_next_at IS NOT NULL
           UNION (SELECT DISTINCT ON (fk_id_user) id_run FROM here WHERE score_sent_at IS NOT NULL ORDER BY fk_id_user, finished_at DESC))`, values);
    });
    void publishScores().catch((error) => console.warn('[Jogos] Placar zerado ainda não enviado:', error instanceof Error ? error.message : error));
    return this.find(place);
  }
}

export const gamesGroups = new GamesGroups();
