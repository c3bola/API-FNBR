import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { personJson } from '../../shared/person';
import { supportersService } from '../supporters/supporters.service';
import { GameRules, OLDEST_REPLAY, Rival } from './engine';
import { rivalsOf } from './games.rivals';
import { COINS } from '../fortcards/fortcards.config';
import { assetProblem, DEFAULT_COVER, offsetProblem, sceneProblem, sizeProblem, slotsOf, TELEGRAM_COVER } from './games.assets';
import { configProblem, DEFAULT_CONFIG, GameConfig } from './games.config';
import { payAndNotify, takeBack } from './games.prizes';
import { giveSecret, takeSecret } from './games.secret';
import { LAYOUT_SLOTS, layoutProblem } from './games.layout';
import { changedTexts, textProblem, textSlots } from './games.texts';
import { publishSoon } from './games.telegram';
import { BOARD_BOT, BOARD_CHAT, DAY, findGame, listGames, lockGamePlayer, playUrl, RunStatus } from './games.store';

export interface GameInput { title: string; description: string; imageUrl: string | null; isEnabled: boolean; isOnSite?: boolean; config: Omit<GameConfig, 'texts' | 'sprites' | 'scenes' | 'gliders' | 'easy' | 'ranking'> & Partial<Pick<GameConfig, 'texts' | 'sprites' | 'scenes' | 'gliders' | 'easy'>> & { ranking?: Partial<GameConfig['ranking']> }; telegram?: Record<string, string> }

export const RUN = `r.id_run AS id, r.fk_game AS game, r.status, r.score, r.claimed_score AS "claimedScore", r.full_score AS "fullScore", r.original_score AS "originalScore", r.reading, r.metres, r.coins, r.captured, r.ticks, COALESCE(r.stage, 0) AS stage, r.points, r.reasons, r.note, r.started_at AS "startedAt",
  r.finished_at AS "finishedAt", r.decided_at AS "decidedAt", a.name AS author, COALESCE(g.is_blocked, FALSE) AS "isBlocked", COALESCE(g.is_reduced, FALSE) AS "isReduced", r.is_easy AS "isEasy",
  EXISTS (SELECT 1 FROM gamification.tb_game_easy_player y WHERE y.fk_game = r.fk_game AND y.fk_id_user = r.fk_id_user) AS "isEasyPlayer", ${personJson('p')} AS "user", (r.inputs IS NOT NULL AND r.engine_revision >= ${OLDEST_REPLAY}) AS "hasReplay", r.device, r.orientation, r.is_ranked AS "isRanked",
  CASE WHEN r.fk_launch IS NULL THEN 'site' ELSE 'telegram' END AS origin, place.name AS "groupName"`;
export const RUN_FROM = `FROM gamification.tb_game_run r JOIN iam.vw_user_profile p ON p.id_user = r.fk_id_user LEFT JOIN gamification.tb_game_player g ON g.fk_id_user = r.fk_id_user
  LEFT JOIN iam.vw_user_profile a ON a.id_user = r.fk_id_author LEFT JOIN gamification.tb_game_launch l ON l.id_launch = r.fk_launch
  LEFT JOIN community.tb_comunidade place ON place.platform = 'telegram' AND place.platform_id = l.chat_id::text`;
const FINISHED = `r.status IN ('approved', 'review', 'rejected')`;

/** Jogos no painel: ajustes, arquivos e a conferência das partidas. */
class GamesPanel {
  async list() {
    const open = (await pool.query<{ game: string; total: number }>(`SELECT fk_game AS game, COUNT(*)::int AS total FROM gamification.tb_game_run WHERE status = 'review' GROUP BY 1`)).rows;
    return (await listGames()).map(({ code, title, imageUrl, isEnabled }) => ({ code, title, imageUrl, isEnabled, inReview: open.find(({ game }) => game === code)?.total ?? 0 }));
  }

  async get(code: string) {
    const [game, bots, codes, stats] = await Promise.all([findGame(code), this.bots(), supportersService.forGames(), pool.query(
      `SELECT COUNT(*) FILTER (WHERE today)::int AS "runsToday", COUNT(DISTINCT fk_id_user) FILTER (WHERE today)::int AS "playersToday", COALESCE(SUM(points) FILTER (WHERE today AND status = 'approved'), 0)::int AS "pointsToday",
              COUNT(*) FILTER (WHERE status = 'review')::int AS "inReview", COUNT(*) FILTER (WHERE status = 'rejected' AND finished_at > NOW() - INTERVAL '7 days')::int AS "rejectedWeek"
       FROM (SELECT *, ${DAY('finished_at')} = ${DAY('NOW()')} AS today FROM gamification.tb_game_run WHERE fk_game = $1 AND status IN ('approved', 'review', 'rejected')) r`, [code])]);
    const { telegram, updatedAt: _updatedAt, ...shown } = game;
    const { texts: _none, ...defaults } = DEFAULT_CONFIG;
    return { ...shown, playUrl: playUrl(code), telegramCoverUrl: TELEGRAM_COVER, bots: bots.map((bot) => ({ ...bot, shortName: telegram[bot.id] ?? null })), defaults: { ...defaults, imageUrl: DEFAULT_COVER }, slots: slotsOf(game.config), textSlots: textSlots(), layoutSlots: LAYOUT_SLOTS,
      coinNames: { coupon: COINS.coupon.plural, star: COINS.star.plural, vbuck: COINS.vbuck.plural }, supporterCodes: codes.map(({ id, code: name, ownerName }) => ({ id, code: name, ownerName })), stats: stats.rows[0] };
  }

  /** Os bots que respondem ao /games: o FortMe e as cópias dele. */
  private async bots() {
    return (await pool.query<{ id: string; name: string; username: string }>(
      `SELECT id_bot AS id, name, username FROM bot_engine.tb_bot WHERE category = 'Engajamento' AND is_active ORDER BY fk_id_source_bot IS NOT NULL, sort_order, name`)).rows;
  }

  async save(code: string, { title, description, imageUrl, isEnabled, isOnSite, config: input, telegram }: GameInput) {
    // Um painel anterior não manda tudo: o que falta fica como estava.
    const { config: old } = await findGame(code);
    const config: GameConfig = { ...input, rules: { ...old.rules, ...input.rules }, rewards: { ...old.rewards, ...input.rewards }, easy: input.easy ?? old.easy, ranking: { ...old.ranking, ...input.ranking }, gliders: input.gliders ?? old.gliders, sprites: input.sprites ?? old.sprites, sizes: input.sizes ?? old.sizes, layout: input.layout ?? old.layout, offsets: input.offsets ?? old.offsets, scenes: input.scenes ?? old.scenes, texts: input.texts ? changedTexts(input.texts) : old.texts };
    if (!title.trim()) throw new HttpError(400, 'Dê um título ao jogo.');
    if (imageUrl && !/^(\/uploads\/|https:\/\/)\S+$/.test(imageUrl)) throw new HttpError(400, 'A imagem do jogo precisa ser da biblioteca ou um endereço https.');
    const problem = configProblem(config) ?? assetProblem(config.assets, config) ?? sceneProblem(config) ?? sizeProblem(config) ?? offsetProblem(config) ?? layoutProblem(config.layout) ?? textProblem(input.texts ?? {});
    if (problem) throw new HttpError(400, problem);
    if (telegram) await this.checkNames(code, telegram);
    const saved = await pool.query(
      'UPDATE gamification.tb_game SET title = $2, description = $3, image_url = $4, is_enabled = $5, config = $6, telegram = COALESCE($7::jsonb, telegram), is_on_site = COALESCE($8, is_on_site), updated_at = NOW() WHERE code = $1',
      [code, title.trim(), description.trim(), imageUrl === DEFAULT_COVER ? null : imageUrl, isEnabled, JSON.stringify(config), telegram ? JSON.stringify(telegram) : null, isOnSite ?? null]);
    if (!saved.rowCount) throw new HttpError(404, 'Jogo não encontrado.');
    return this.get(code);
  }

  /** Os jogos abertos recarregam na próxima vez que saírem de uma corrida. O que foi salvo já chega sem isto: serve para uma versão nova do site. */
  async release(code: string) {
    if (!(await pool.query('UPDATE gamification.tb_game SET release = release + 1, released_at = NOW() WHERE code = $1', [code])).rowCount) throw new HttpError(404, 'Jogo não encontrado.');
    return this.get(code);
  }

  /** Dois jogos do mesmo bot com um nome só abririam o jogo errado. */
  private async checkNames(code: string, telegram: Record<string, string>) {
    const known = (await this.bots()).map(({ id }) => id);
    const others = (await listGames()).filter((game) => game.code !== code);
    for (const [botId, name] of Object.entries(telegram)) {
      if (!known.includes(botId)) throw new HttpError(400, `O bot ${botId} não tem jogos.`);
      const other = others.find((game) => game.telegram[botId]?.toLowerCase() === name.toLowerCase());
      if (other) throw new HttpError(409, `O nome curto ${name} já é do jogo ${other.title} neste bot.`);
    }
  }

  /** `botId` e `chatInstance` andam juntos: são o grupo, ou o site. */
  async runs({ status, search, game, origin, botId, chatInstance, device, sort = 'recent', page = 1, pageSize = 20 }: { status?: string; search?: string; origin?: string; device?: string; game?: string; botId?: string; chatInstance?: string; sort?: string; page?: number; pageSize?: number }) {
    if (!botId !== !chatInstance) throw new HttpError(400, 'Para ver um grupo, informe o bot e a conversa.');
    const where = `WHERE ${FINISHED} AND ($1::text IS NULL OR r.status = $1) AND ($2 = '' OR POSITION(LOWER($2) IN LOWER(p.name || ' ' || COALESCE(p.username, ''))) > 0)
      AND ($3::text IS NULL OR r.fk_game = $3) AND ($4::text IS NULL OR (${BOARD_BOT('l')} = $4 AND ${BOARD_CHAT('l')} = $5)) AND ($6::text IS NULL OR (r.fk_launch IS NULL) = ($6 = 'site')) AND ($7::text IS NULL OR r.device = $7)`;
    const values = [status ?? null, search?.trim() ?? '', game ?? null, botId ?? null, chatInstance ?? null, origin ?? null, device ?? null];
    const [items, total] = await Promise.all([
      pool.query(`SELECT ${RUN} ${RUN_FROM} ${where} ORDER BY ${sort === 'score' ? 'r.score DESC, ' : ''}r.finished_at DESC, r.id_run LIMIT $8 OFFSET $9`, [...values, pageSize, (page - 1) * pageSize]),
      pool.query(`SELECT COUNT(*)::int AS total ${RUN_FROM} ${where}`, values)]);
    return { items: items.rows, total: total.rows[0].total };
  }

  private async run(runId: string) {
    const run = (await pool.query(`SELECT ${RUN} ${RUN_FROM} WHERE r.id_run = $1 AND ${FINISHED}`, [runId])).rows[0];
    if (!run) throw new HttpError(404, 'Partida não encontrada.');
    return run;
  }

  /** O que a página do jogo precisa para refazer a partida na tela. */
  async replay(runId: string): Promise<{ seed: number; rules: GameRules; inputs: number[]; ticks: number; engineRevision: number; rivals: Rival[] }> {
    const run = (await pool.query(
      `SELECT r.seed::float8 AS seed, k.rules, r.inputs, r.ticks, r.engine_revision AS "engineRevision", r.rivals FROM gamification.tb_game_run r JOIN gamification.tb_game_rules k ON k.hash = r.fk_rules
       WHERE r.id_run = $1 AND ${FINISHED}`, [runId])).rows[0];
    if (!run) throw new HttpError(404, 'Partida não encontrada.');
    if (!run.inputs) throw new HttpError(409, 'Os toques desta partida já foram apagados.');
    return { ...run, rivals: await rivalsOf(run.rivals) };
  }

  /** Aprovar paga os pontos guardados na partida; recusar uma já aprovada os retira, mesmo que o saldo fique negativo. */
  async decide(runId: string, { action, note }: { action: 'approve' | 'reject'; note?: string | null }, authorId: string) {
    const place = `fk_launch IS NOT NULL AND is_ranked AND ((status = 'approved' AND score > 0) OR score_sent_at IS NOT NULL)`;
    await transaction(async (client) => {
      const run = (await client.query<{ status: RunStatus; points: number; userId: string; game: string }>('SELECT status, points, fk_id_user AS "userId", fk_game AS game FROM gamification.tb_game_run WHERE id_run = $1 FOR UPDATE', [runId])).rows[0];
      if (!run || !['approved', 'review', 'rejected'].includes(run.status)) throw new HttpError(404, 'Partida não encontrada.');
      const status = action === 'approve' ? 'approved' : 'rejected';
      if (run.status === status) throw new HttpError(409, 'Esta partida já está assim.');
      const change = status === 'approved' ? run.points : run.status === 'approved' ? -run.points : 0;
      await lockGamePlayer(client, run.userId);
      if (change) await client.query('UPDATE gamification.tb_game_player SET points = points + $2 WHERE fk_id_user = $1', [run.userId, change]);
      await client.query('UPDATE gamification.tb_game_run SET status = $2, note = $3, fk_id_author = $4, decided_at = NOW() WHERE id_run = $1', [runId, status, note?.trim() || null, authorId]);
      if (run.status === 'approved') { await takeBack(client, runId); await takeSecret(client, runId); }
      if (status === 'approved') await giveSecret(client, runId, (await findGame(run.game, client)).config);
      // Aprovada de novo, volta a valer o que tinha sido retirado.
      if (status === 'approved') await client.query('UPDATE gamification.tb_game_prize SET taken_at = NULL, paid_at = NULL, fk_id_card = NULL WHERE fk_id_run = $1 AND taken_at IS NOT NULL', [runId]);
      // O placar do grupo acompanha a decisão: entra com a aprovação e sai com a recusa do que já tinha ido.
      await client.query(`UPDATE gamification.tb_game_run SET score_next_at = CASE WHEN ${place} THEN NOW() END, score_attempts = 0 WHERE id_run = $1`, [runId]);
    });
    publishSoon(runId);
    if (action === 'approve') await payAndNotify(runId);
    return this.run(runId);
  }

  /**
   * Quem está bloqueado não começa partidas nem troca pontos, e os pontos ficam guardados. Quem está com pontos reduzidos joga sem saber, e as partidas que
   * terminarem dali em diante valem só uma parte (`rewards.reducedRate`): as que já terminaram não mudam. O que não vier fica como está.
   */
  async updatePlayer(userId: string, { isBlocked, isReduced }: { isBlocked?: boolean; isReduced?: boolean }) {
    if (!(await pool.query('SELECT 1 FROM iam.tb_user WHERE id_user = $1', [userId])).rowCount) throw new HttpError(404, 'Pessoa não encontrada.');
    return transaction(async (client) => {
      const now = await lockGamePlayer(client, userId);
      const next = { isBlocked: isBlocked ?? now.isBlocked, isReduced: isReduced ?? now.isReduced };
      await client.query(
        `UPDATE gamification.tb_game_player SET is_blocked = $2, blocked_at = CASE WHEN $2 THEN COALESCE(blocked_at, NOW()) END, is_reduced = $3, reduced_at = CASE WHEN $3 THEN COALESCE(reduced_at, NOW()) END WHERE fk_id_user = $1`,
        [userId, next.isBlocked, next.isReduced]);
      return { userId, ...next };
    });
  }
}

export const gamesPanel = new GamesPanel();
