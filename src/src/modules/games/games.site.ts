import { randomInt } from 'crypto';
import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { Coin, COINS } from '../fortcards/fortcards.config';
import { credit, lockPlayer, visit } from '../fortcards/fortcards.wallet';
import { ENGINE_REVISION, GameRules, MAX_TICKS } from './engine';
import { assetUrls } from './games.assets';
import { CharacterKey, engineRules, GameRewards, openCharacters } from './games.config';
import { Checkpoint, FinishedRun, review } from './games.review';
import { textsOf } from './games.texts';
import { publishSoon } from './games.telegram';
import { bestRuns, DAY, findGame, Game, isTeam, keepRules, listGames, lockGamePlayer, pointsOfDay, RunStatus, THIS_WEEK } from './games.store';

const MAX_RUNS_PER_HOUR = 120;
/** Uma partida de 30 minutos com pausas ainda cabe aqui. */
const RUN_HOURS = 3;
const UI_ICON: Record<Coin, string> = { coupon: 'ui/coupon', star: 'ui/star', vbuck: 'ui/vbuck' };

interface RunRow {
  id: string; status: RunStatus; seed: number; startedAt: Date; checkpoints: Checkpoint[]; inputs: number[] | null; rules: GameRules; game: string;
  score: number | null; metres: number | null; coins: number | null; captured: number[] | null; points: number; launch: string | null; revision: number;
}
const RUN = `SELECT r.id_run AS id, r.status, r.seed::float8 AS seed, r.started_at AS "startedAt", r.checkpoints, r.inputs, k.rules, r.fk_game AS game, r.score, r.metres, r.coins, r.captured, r.points, r.fk_launch AS launch, r.engine_revision AS revision
  FROM gamification.tb_game_run r JOIN gamification.tb_game_rules k ON k.hash = r.fk_rules WHERE r.id_run = $1 AND r.fk_id_user = $2 FOR UPDATE OF r`;

/** Pontos da loja de um placar, com os limites da partida e do dia. */
export function pointsFor(score: number, earnedToday: number, { scorePerPoint, maxPointsPerRun, maxPointsPerDay }: GameRewards): number {
  return Math.max(0, Math.min(Math.floor(score / scorePerPoint), maxPointsPerRun, maxPointsPerDay - earnedToday));
}

const card = ({ code, title, description, imageUrl, isEnabled }: Game) => ({ code, title, description, imageUrl, isOpen: isEnabled });

/** Os jogos no Elementário. O placar que o navegador manda nunca é usado: a API refaz a partida com os toques. */
class GamesSite {
  async list() { return (await listGames()).map(card); }

  async detail(code: string) {
    const game = await findGame(code);
    const { config } = game;
    const { reviewAbove: _hidden, ...rewards } = config.rewards;
    const assets = assetUrls(config.assets);
    const texts = textsOf(config.texts);
    return {
      ...card(game), telegramUrl: await this.telegramUrl(game), engineRevision: ENGINE_REVISION, rules: engineRules(config), elementals: config.rules.elementals.map(({ key, name }) => ({ key, name })),
      characters: config.characters.filter(({ isEnabled }) => isEnabled).map(({ key, name, unlock, amount }) => ({ key, name, unlock, amount })), assets, texts, rewards,
      shop: {
        isEnabled: config.shop.isEnabled,
        // A imagem da moeda no FortCards vale mais que o ícone do jogo, a não ser que o painel tenha trocado o do jogo.
        items: config.shop.items.filter(({ isEnabled }) => isEnabled).map(({ coin, amount, price, perDay }) => ({
          coin, amount, price, perDay, name: texts[`shop.${coin}`] || (amount === 1 ? COINS[coin].label : COINS[coin].plural), imageUrl: config.assets[UI_ICON[coin]] ?? COINS[coin].imageUrl ?? assets[UI_ICON[coin]] ?? null })),
      },
    };
  }

  /** O endereço que envia o jogo para uma conversa, pelo bot original. */
  private async telegramUrl({ telegram, isEnabled }: Game): Promise<string | null> {
    if (!isEnabled || !Object.keys(telegram).length) return null;
    const bot = (await pool.query<{ id: string; username: string }>(
      `SELECT id_bot AS id, username FROM bot_engine.tb_bot WHERE id_bot = ANY($1) AND is_active AND status = 'online' ORDER BY fk_id_source_bot IS NOT NULL, sort_order LIMIT 1`, [Object.keys(telegram)])).rows[0];
    return bot ? `https://t.me/${bot.username.replace(/^@/, '')}?game=${telegram[bot.id]}` : null;
  }

  /** Melhor partida de cada pessoa. Quem escolheu não aparecer fica de fora. */
  async ranking(code: string, period: string = 'week') {
    await findGame(code);
    return bestRuns(code, `($4 = 'all' OR ${THIS_WEEK})`, [period], 50);
  }

  async mine(userId: string, code: string) {
    const game = await findGame(code);
    const [totals, runs, bought, characters, today, team] = await Promise.all([
      pool.query(
        `SELECT COALESCE((SELECT points FROM gamification.tb_game_player WHERE fk_id_user = $1), 0) AS points,
                COALESCE((SELECT is_blocked FROM gamification.tb_game_player WHERE fk_id_user = $1), FALSE) AS "isBlocked",
                COALESCE(SUM(points) FILTER (WHERE status = 'review'), 0)::int AS "pendingPoints", COALESCE(MAX(score) FILTER (WHERE status = 'approved' AND fk_game = $2), 0)::int AS best,
                COALESCE(SUM(points) FILTER (WHERE status = 'approved' AND fk_game = $2), 0)::int AS "earnedPoints",
                ${[1, 2, 3, 4, 5, 6].map((index) => `COALESCE(SUM(captured[${index}]) FILTER (WHERE status = 'approved' AND fk_game = $2), 0)::int AS c${index}`).join(', ')}
         FROM gamification.tb_game_run WHERE fk_id_user = $1`, [userId, code]),
      pool.query(
        `SELECT id_run AS id, status, score, metres, points, finished_at AS "finishedAt" FROM gamification.tb_game_run
         WHERE fk_id_user = $1 AND fk_game = $2 AND status IN ('approved', 'review', 'rejected') ORDER BY finished_at DESC LIMIT 10`, [userId, code]),
      pool.query(`SELECT coin, COUNT(*)::int AS times FROM gamification.tb_game_purchase WHERE fk_id_user = $1 AND ${DAY('created_at')} = ${DAY('NOW()')} GROUP BY coin`, [userId]),
      pool.query<{ key: string }>('SELECT character_key AS key FROM gamification.tb_game_character WHERE fk_id_user = $1 AND fk_game = $2', [userId, code]),
      pointsOfDay(pool, userId, new Date()), isTeam(userId)]);
    const { c1, c2, c3, c4, c5, c6, ...summary } = totals.rows[0];
    return { ...summary, todayPoints: today, canPlay: !summary.isBlocked && (game.isEnabled || team), captured: [c1, c2, c3, c4, c5, c6], characters: openCharacters(game.config, summary.earnedPoints, characters.rows.map(({ key }) => key)), runs: runs.rows, boughtToday: bought.rows };
  }

  async start(userId: string, code: string, engineRevision: number, launchId?: string) {
    const game = await findGame(code);
    if (engineRevision !== ENGINE_REVISION) throw new HttpError(409, 'O jogo foi atualizado. Recarregue a página para jogar.');
    if (!game.isEnabled && !(await isTeam(userId))) throw new HttpError(409, 'Este jogo está fechado no momento.');
    // Aberto no Telegram, o placar volta para a conversa de onde o jogo veio.
    if (launchId && !(await pool.query('SELECT 1 FROM gamification.tb_game_launch WHERE id_launch = $1 AND fk_id_user = $2 AND fk_game = $3', [launchId, userId, code])).rowCount) {
      throw new HttpError(409, 'Este acesso não vale mais. Volte ao Telegram e toque em Jogar de novo.');
    }
    const rules = engineRules(game.config);
    const seed = randomInt(2 ** 32);
    const id = await transaction(async (client) => {
      // 409, e não 403: o site encerra a sessão de quem recebe 403.
      if ((await lockGamePlayer(client, userId)).isBlocked) throw new HttpError(409, 'Sua conta não pode jogar valendo pontos. Fale com a equipe.');
      const recent = await client.query(`SELECT COUNT(*)::int AS total FROM gamification.tb_game_run WHERE fk_id_user = $1 AND started_at > NOW() - INTERVAL '1 hour'`, [userId]);
      if (recent.rows[0].total >= MAX_RUNS_PER_HOUR) throw new HttpError(429, 'Foram muitas partidas em pouco tempo. Descanse um pouco e volte.');
      await client.query(`UPDATE gamification.tb_game_run SET status = 'abandoned' WHERE fk_id_user = $1 AND status = 'playing'`, [userId]);
      const hash = await keepRules(client, rules);
      return (await client.query(
        `INSERT INTO gamification.tb_game_run (fk_game, fk_id_user, seed, fk_rules, engine_revision, inputs, started_at, fk_launch) VALUES ($1, $2, $3, $4, $5, '{}', $6, $7) RETURNING id_run`,
        [code, userId, seed, hash, ENGINE_REVISION, new Date(), launchId ?? null])).rows[0].id_run as string;
    });
    return { id, seed, rules };
  }

  /** Toques novos desde o último envio. `from` é quantos o site já tinha mandado; o que chega repetido, por uma resposta perdida, não entra de novo. */
  async checkpoint(userId: string, runId: string, { from, tick, inputs }: { from: number; tick: number; inputs: number[] }): Promise<void> {
    await transaction(async (client) => {
      const run = (await client.query<RunRow>(RUN, [runId, userId])).rows[0];
      if (!run || run.status !== 'playing') throw new HttpError(409, 'Esta partida já acabou.');
      const known = run.inputs ?? [];
      const last = run.checkpoints[run.checkpoints.length - 1];
      if (from > known.length || (last && tick <= last.tick) || tick > MAX_TICKS) throw new HttpError(409, 'Envio fora de ordem.');
      const received = [...known, ...inputs.slice(known.length - from)];
      await client.query('UPDATE gamification.tb_game_run SET inputs = $2, checkpoints = checkpoints || $3::jsonb WHERE id_run = $1',
        [runId, received, JSON.stringify([{ tick, count: received.length, at: new Date().toISOString() }])]);
    });
  }

  /** Chamar de novo, por uma resposta perdida, devolve o mesmo resultado sem pagar outra vez. */
  async finish(userId: string, runId: string, input: FinishedRun) {
    const outcome = await this.settle(userId, runId, input);
    if (outcome.status === 'approved') publishSoon(runId);
    return outcome;
  }

  private settle(userId: string, runId: string, input: FinishedRun) {
    return transaction(async (client) => {
      const run = (await client.query<RunRow>(RUN, [runId, userId])).rows[0];
      if (!run) throw new HttpError(404, 'Partida não encontrada.');
      const outcome = ({ status, score, metres, coins, captured, points }: Pick<RunRow, 'status' | 'score' | 'metres' | 'coins' | 'captured' | 'points'>) => ({ status, score: score ?? 0, metres: metres ?? 0, coins: coins ?? 0, captured: captured ?? [], points });
      if (['approved', 'review', 'rejected'].includes(run.status)) return outcome(run);
      const now = new Date();
      if (run.status !== 'playing' || now.getTime() - run.startedAt.getTime() > RUN_HOURS * 3_600_000) throw new HttpError(409, 'Esta partida não vale mais: outra foi começada ou o prazo passou.');
      // Publicada uma pista nova no meio da corrida, a partida refeita seria outra e pareceria trapaça.
      if (run.revision !== ENGINE_REVISION) throw new HttpError(409, 'O jogo foi atualizado durante a sua corrida, e ela não vale pontos. Recarregue a página para jogar.');
      const { rewards } = (await findGame(run.game, client)).config;
      const { status, result, reasons } = review({ rules: run.rules, seed: run.seed, startedAt: run.startedAt, checkpoints: run.checkpoints, received: run.inputs ?? [] }, input, rewards.reviewAbove, now);
      await lockGamePlayer(client, userId);
      const points = pointsFor(result.score, await pointsOfDay(client, userId, now), rewards);
      await client.query(
        `UPDATE gamification.tb_game_run SET status = $2, inputs = $3, ticks = $4, claimed_score = $5, score = $6, metres = $7, coins = $8, captured = $9, points = $10, reasons = $11, finished_at = $12, score_next_at = $13 WHERE id_run = $1`,
        [runId, status, input.inputs, result.ticks, input.score, result.score, result.metres, result.coins, result.captured, points, JSON.stringify(reasons), now, run.launch && status === 'approved' && result.score > 0 ? now : null]);
      if (status === 'approved' && points) await client.query('UPDATE gamification.tb_game_player SET points = points + $2 WHERE fk_id_user = $1', [userId, points]);
      return outcome({ status, ...result, points });
    });
  }

  /** Compra um personagem, que fica com a pessoa mesmo que o preço mude depois. */
  async buyCharacter(userId: string, code: string, key: CharacterKey) {
    const game = await findGame(code);
    const item = game.isEnabled || await isTeam(userId) ? game.config.characters.find((option) => option.key === key && option.isEnabled && option.unlock === 'price') : undefined;
    if (!item) throw new HttpError(409, 'Este personagem não está à venda agora.');
    await transaction(async (client) => {
      const { points, isBlocked } = await lockGamePlayer(client, userId);
      if (isBlocked) throw new HttpError(409, 'Sua conta não pode trocar pontos. Fale com a equipe.');
      if ((await client.query('SELECT 1 FROM gamification.tb_game_character WHERE fk_id_user = $1 AND fk_game = $2 AND character_key = $3', [userId, code, key])).rowCount) throw new HttpError(409, 'Você já tem este personagem.');
      if (points < item.amount) throw new HttpError(409, `Faltam ${(item.amount - points).toLocaleString('pt-BR')} pontos para este personagem.`);
      await client.query('INSERT INTO gamification.tb_game_character (fk_game, fk_id_user, character_key, price) VALUES ($1, $2, $3, $4)', [code, userId, key, item.amount]);
      await client.query('UPDATE gamification.tb_game_player SET points = points - $2 WHERE fk_id_user = $1', [userId, item.amount]);
    });
    return this.mine(userId, code);
  }

  /** Troca pontos por moedas do FortCards. */
  async buy(userId: string, code: string, coin: Coin) {
    const game = await findGame(code);
    const item = game.config.shop.isEnabled && (game.isEnabled || await isTeam(userId)) ? game.config.shop.items.find((option) => option.coin === coin && option.isEnabled) : undefined;
    if (!item) throw new HttpError(409, 'Esta troca não está disponível agora.');
    // Quem nunca usou o FortCards ganha a conta aqui.
    await visit(userId);
    await transaction(async (client) => {
      const { points, isBlocked } = await lockGamePlayer(client, userId);
      if (isBlocked) throw new HttpError(409, 'Sua conta não pode trocar pontos. Fale com a equipe.');
      if (points < item.price) throw new HttpError(409, `Faltam ${(item.price - points).toLocaleString('pt-BR')} pontos para esta troca.`);
      const { times } = (await client.query(
        `SELECT COUNT(*)::int AS times FROM gamification.tb_game_purchase WHERE fk_id_user = $1 AND coin = $2 AND ${DAY('created_at')} = ${DAY('NOW()')}`, [userId, coin])).rows[0];
      if (times >= item.perDay) throw new HttpError(409, 'Você já fez todas as trocas desta moeda hoje. Amanhã tem mais!');
      await lockPlayer(client, userId);
      const purchase = (await client.query('INSERT INTO gamification.tb_game_purchase (fk_id_user, coin, amount, price) VALUES ($1, $2, $3, $4) RETURNING id_purchase', [userId, coin, item.amount, item.price])).rows[0];
      await client.query('UPDATE gamification.tb_game_player SET points = points - $2 WHERE fk_id_user = $1', [userId, item.price]);
      await credit(client, userId, coin, item.amount, 'game', { reference: `jogo:${purchase.id_purchase}`, note: game.title });
    });
    return this.mine(userId, code);
  }
}

export const gamesSite = new GamesSite();
