import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { personJson } from '../../shared/person';
import { GameRules } from './engine';
import { assetProblem, ASSET_SLOTS, DEFAULT_COVER } from './games.assets';
import { configProblem, DEFAULT_CONFIG, GameConfig } from './games.config';
import { DAY, findGame, listGames, lockGamePlayer, playUrl, RunStatus } from './games.store';

export interface GameInput { title: string; description: string; imageUrl: string | null; isEnabled: boolean; config: GameConfig }

const RUN = `r.id_run AS id, r.fk_game AS game, r.status, r.score, r.claimed_score AS "claimedScore", r.metres, r.coins, r.captured, r.ticks, r.points, r.reasons, r.note, r.started_at AS "startedAt",
  r.finished_at AS "finishedAt", r.decided_at AS "decidedAt", a.name AS author, COALESCE(g.is_blocked, FALSE) AS "isBlocked", ${personJson('p')} AS "user", r.inputs IS NOT NULL AS "hasReplay"`;
const FROM = `FROM gamification.tb_game_run r JOIN iam.vw_user_profile p ON p.id_user = r.fk_id_user LEFT JOIN gamification.tb_game_player g ON g.fk_id_user = r.fk_id_user
  LEFT JOIN iam.vw_user_profile a ON a.id_user = r.fk_id_author`;
const FINISHED = `r.status IN ('approved', 'review', 'rejected')`;

/** Jogos no painel: ajustes, arquivos e a conferência das partidas. */
class GamesPanel {
  async list() {
    const open = (await pool.query<{ game: string; total: number }>(`SELECT fk_game AS game, COUNT(*)::int AS total FROM gamification.tb_game_run WHERE status = 'review' GROUP BY 1`)).rows;
    return (await listGames()).map(({ code, title, imageUrl, isEnabled }) => ({ code, title, imageUrl, isEnabled, inReview: open.find(({ game }) => game === code)?.total ?? 0 }));
  }

  async get(code: string) {
    const [game, stats] = await Promise.all([findGame(code), pool.query(
      `SELECT COUNT(*) FILTER (WHERE today)::int AS "runsToday", COUNT(DISTINCT fk_id_user) FILTER (WHERE today)::int AS "playersToday", COALESCE(SUM(points) FILTER (WHERE today AND status = 'approved'), 0)::int AS "pointsToday",
              COUNT(*) FILTER (WHERE status = 'review')::int AS "inReview", COUNT(*) FILTER (WHERE status = 'rejected' AND finished_at > NOW() - INTERVAL '7 days')::int AS "rejectedWeek"
       FROM (SELECT *, ${DAY('finished_at')} = ${DAY('NOW()')} AS today FROM gamification.tb_game_run WHERE fk_game = $1 AND status IN ('approved', 'review', 'rejected')) r`, [code])]);
    return { ...game, playUrl: playUrl(code), defaults: { ...DEFAULT_CONFIG, imageUrl: DEFAULT_COVER }, slots: ASSET_SLOTS, stats: stats.rows[0] };
  }

  async save(code: string, { title, description, imageUrl, isEnabled, config }: GameInput) {
    if (!title.trim()) throw new HttpError(400, 'Dê um título ao jogo.');
    if (imageUrl && !/^(\/uploads\/|https:\/\/)\S+$/.test(imageUrl)) throw new HttpError(400, 'A imagem do jogo precisa ser da biblioteca ou um endereço https.');
    const problem = configProblem(config) ?? assetProblem(config.assets);
    if (problem) throw new HttpError(400, problem);
    const saved = await pool.query(
      'UPDATE gamification.tb_game SET title = $2, description = $3, image_url = $4, is_enabled = $5, config = $6, updated_at = NOW() WHERE code = $1',
      [code, title.trim(), description.trim(), imageUrl === DEFAULT_COVER ? null : imageUrl, isEnabled, JSON.stringify(config)]);
    if (!saved.rowCount) throw new HttpError(404, 'Jogo não encontrado.');
    return this.get(code);
  }

  async runs({ status, search, page = 1, pageSize = 20 }: { status?: string; search?: string; page?: number; pageSize?: number }) {
    const where = `WHERE ${FINISHED} AND ($1::text IS NULL OR r.status = $1) AND ($2 = '' OR POSITION(LOWER($2) IN LOWER(p.name || ' ' || COALESCE(p.username, ''))) > 0)`;
    const values = [status ?? null, search?.trim() ?? ''];
    const [items, total] = await Promise.all([
      pool.query(`SELECT ${RUN} ${FROM} ${where} ORDER BY r.finished_at DESC, r.id_run LIMIT $3 OFFSET $4`, [...values, pageSize, (page - 1) * pageSize]),
      pool.query(`SELECT COUNT(*)::int AS total ${FROM} ${where}`, values)]);
    return { items: items.rows, total: total.rows[0].total };
  }

  private async run(runId: string) {
    const run = (await pool.query(`SELECT ${RUN} ${FROM} WHERE r.id_run = $1 AND ${FINISHED}`, [runId])).rows[0];
    if (!run) throw new HttpError(404, 'Partida não encontrada.');
    return run;
  }

  /** O que a página do jogo precisa para refazer a partida na tela. */
  async replay(runId: string): Promise<{ seed: number; rules: GameRules; inputs: number[]; ticks: number; engineRevision: number }> {
    const run = (await pool.query(
      `SELECT r.seed::float8 AS seed, k.rules, r.inputs, r.ticks, r.engine_revision AS "engineRevision" FROM gamification.tb_game_run r JOIN gamification.tb_game_rules k ON k.hash = r.fk_rules
       WHERE r.id_run = $1 AND ${FINISHED}`, [runId])).rows[0];
    if (!run) throw new HttpError(404, 'Partida não encontrada.');
    if (!run.inputs) throw new HttpError(409, 'Os toques desta partida já foram apagados.');
    return run;
  }

  /** Aprovar paga os pontos guardados na partida; recusar uma já aprovada os retira, mesmo que o saldo fique negativo. */
  async decide(runId: string, { action, note }: { action: 'approve' | 'reject'; note?: string | null }, authorId: string) {
    await transaction(async (client) => {
      const run = (await client.query<{ status: RunStatus; points: number; userId: string }>('SELECT status, points, fk_id_user AS "userId" FROM gamification.tb_game_run WHERE id_run = $1 FOR UPDATE', [runId])).rows[0];
      if (!run || !['approved', 'review', 'rejected'].includes(run.status)) throw new HttpError(404, 'Partida não encontrada.');
      const status = action === 'approve' ? 'approved' : 'rejected';
      if (run.status === status) throw new HttpError(409, 'Esta partida já está assim.');
      const change = status === 'approved' ? run.points : run.status === 'approved' ? -run.points : 0;
      await lockGamePlayer(client, run.userId);
      if (change) await client.query('UPDATE gamification.tb_game_player SET points = points + $2 WHERE fk_id_user = $1', [run.userId, change]);
      await client.query('UPDATE gamification.tb_game_run SET status = $2, note = $3, fk_id_author = $4, decided_at = NOW() WHERE id_run = $1', [runId, status, note?.trim() || null, authorId]);
    });
    return this.run(runId);
  }

  /** Quem está bloqueado não começa partidas nem troca pontos. Os pontos ficam guardados. */
  async setBlocked(userId: string, isBlocked: boolean) {
    if (!(await pool.query('SELECT 1 FROM iam.tb_user WHERE id_user = $1', [userId])).rowCount) throw new HttpError(404, 'Pessoa não encontrada.');
    await transaction(async (client) => {
      await lockGamePlayer(client, userId);
      await client.query('UPDATE gamification.tb_game_player SET is_blocked = $2, blocked_at = CASE WHEN $2 THEN NOW() END WHERE fk_id_user = $1', [userId, isBlocked]);
    });
    return { userId, isBlocked };
  }
}

export const gamesPanel = new GamesPanel();
