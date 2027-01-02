import { randomInt } from 'crypto';
import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { Coin, coinName, COINS } from '../fortcards/fortcards.config';
import { Quest } from '../fortcards/fortcards.quests';
import { supportersService } from '../supporters/supporters.service';
import { credit, lockPlayer, visit } from '../fortcards/fortcards.wallet';
import { ENGINE_REVISION, GameRules, MAX_TICKS, OLDEST_REPLAY, SECRET } from './engine';
import type { GameDevice } from './games.device';
import { isEasyPlayer } from './games.easy';
import { layoutOf } from './games.layout';
import { assetUrls, siteLayers, siteSprites } from './games.assets';
import { CharacterKey, easyRules, engineRules, GameConfig, GameRewards, openItems, secretOf } from './games.config';
import { keepPrizes, payRun, prizesLeft, prizesOf, PrizeShown } from './games.prizes';
import { Checkpoint, FinishedRun, review, Touches } from './games.review';
import { giveSecret, hasSecret } from './games.secret';
import { invasionsOf, keepGhost, keepInvasions, pickRivals, rivalsOf } from './games.rivals';
import { textsOf, withCoins } from './games.texts';
import { publishSoon } from './games.telegram';
import { afterReset, bestInChat, bestRuns, DAY, findGame, Game, isTeam, keepRules, listGames, lockGamePlayer, ownScore, pointsOfDay, RunStatus, telegramUrl, THIS_WEEK } from './games.store';

const MAX_RUNS_PER_HOUR = 120;
/** Uma partida de 30 minutos com pausas ainda cabe aqui. */
const RUN_HOURS = 3;
const UI_ICON: Record<Coin, string> = { coupon: 'ui/coupon', star: 'ui/star', vbuck: 'ui/vbuck' };

interface RunRow {
  id: string; status: RunStatus; seed: number; startedAt: Date; checkpoints: Checkpoint[]; inputs: number[] | null; rules: GameRules; game: string;
  score: number | null; metres: number | null; coins: number | null; captured: number[] | null; stage: number | null; haul: number; style: number; combo: number; letters: number; words: number; secret: number; points: number; launch: string | null; isEasy: boolean; device: GameDevice | null; isRanked: boolean; revision: number; rivals: string[]; invaded: number[];
}
const RUN = `SELECT r.id_run AS id, r.status, r.seed::float8 AS seed, r.started_at AS "startedAt", r.checkpoints, r.inputs, k.rules, r.fk_game AS game, ${ownScore('r')} AS score, r.metres, r.coins, r.captured, r.stage, r.haul, r.style, r.combo, r.letters, r.words, r.secret, r.points, r.fk_launch AS launch, r.is_easy AS "isEasy", r.device, r.is_ranked AS "isRanked", r.engine_revision AS revision, r.rivals, r.invaded
  FROM gamification.tb_game_run r JOIN gamification.tb_game_rules k ON k.hash = r.fk_rules WHERE r.id_run = $1 AND r.fk_id_user = $2 FOR UPDATE OF r`;

/** A folga evita que 0,29 × 100 vire 28. */
const part = (value: number, rate: number) => Math.floor(value * rate + 1e-9);
/** Pontos da loja de um placar, com os limites da partida e do dia. `rate` reduz também os limites: sem isso, bastaria jogar mais para chegar ao máximo. */
export function pointsFor(score: number, earnedToday: number, { scorePerPoint, maxPointsPerRun, maxPointsPerDay }: Pick<GameRewards, 'scorePerPoint' | 'maxPointsPerRun' | 'maxPointsPerDay'>, rate = 1): number {
  return Math.max(0, Math.min(part(score / scorePerPoint, rate), part(maxPointsPerRun, rate), part(maxPointsPerDay, rate) - earnedToday));
}
/** Quantas partidas recentes entram na leitura dos toques. */
const HISTORY = 20;

const card = ({ code, title, description, imageUrl, isEnabled, isOnSite }: Game) => ({ code, title, description: withCoins(description), imageUrl, isOpen: isEnabled, isOnSite });
/** O que faz um jogo aberto saber que ficou para trás. */
const versionOf = ({ release, updatedAt }: Game) => ({ release, settings: String(new Date(updatedAt).getTime()), engineRevision: ENGINE_REVISION });
const forSale = <T extends { key: string; name: string; isEnabled: boolean; unlock: string; amount: number }>(items: T[]) => items.filter(({ isEnabled }) => isEnabled);
/** Só o que esteve no ar conta como corrida que vale: o jogo mostra a missão paga junto com o resultado. */
const questShown = ({ title, rewardCoin, rewardAmount, isFirst }: Quest) => ({ title: isFirst ? `🏆 ${title}` : title, reward: `+${rewardAmount.toLocaleString('pt-BR')} ${coinName(rewardCoin, rewardAmount)}`, icon: COINS[rewardCoin].icon });
/** Os tipos de coisa que os pontos abrem no jogo: a lista dos ajustes, a tabela das compras e como o jogo fala delas. */
const GOODS = {
  characters: { table: 'gamification.tb_game_character', column: 'character_key', gone: 'Este personagem não está à venda agora.', owned: 'Você já tem este personagem.', one: 'este personagem' },
  tracks: { table: 'gamification.tb_game_track', column: 'track_key', gone: 'Esta música não está à venda agora.', owned: 'Você já tem esta música.', one: 'esta música' },
  gliders: { table: 'gamification.tb_game_glider', column: 'glider_key', gone: 'Este paraquedas não está à venda agora.', owned: 'Você já tem este paraquedas.', one: 'este paraquedas' },
} as const;

/** Os jogos no Elementário. O placar que o navegador manda nunca é usado: a API refaz a partida com os toques. */
class GamesSite {
  async list() { return (await listGames()).filter(({ isOnSite }) => isOnSite).map(card); }

  async version(code: string) { return versionOf(await findGame(code)); }

  async detail(code: string) {
    const game = await findGame(code);
    const { config } = game;
    const { reviewAbove: _hidden, reducedRate: _rate, reducedPrizes: _prizes, reducedQuests: _quests, ...rewards } = config.rewards;
    const assets = assetUrls(config.assets, config);
    const texts = textsOf(config.texts);
    // A subida do segredo só existe numa corrida que vale: o treino e quem olha de fora não ficam sabendo.
    return {
      ...card(game), telegramUrl: await telegramUrl(game), version: versionOf(game), engineRevision: ENGINE_REVISION, rules: { ...engineRules(config), climbGates: 0 }, elementals: config.rules.elementals.map(({ key, name }) => ({ key, name })),
      characters: forSale(config.characters).map(({ key, name, unlock, amount, animation, hint }) => ({ key, name: unlock === 'secret' ? texts['secret.name'] : name, unlock, amount, animation, hint: unlock === 'secret' ? hint.trim() : '' })),
      tracks: forSale(config.tracks).map(({ key, name, unlock, amount }) => ({ key, name, unlock, amount })), gliders: forSale(config.gliders).map(({ key, name, unlock, amount }) => ({ key, name, unlock, amount })), portraitOnly: config.ranking.portraitOnly, effects: config.effects, prizes: this.prizes(config, assets), supporters: await this.supporters(config), assets, sprites: siteSprites(config), sizes: config.sizes, layout: layoutOf(config.layout), offsets: config.offsets, scenes: siteLayers(config), texts, rewards,
      shop: {
        isEnabled: config.shop.isEnabled,
        // A imagem da moeda no FortCards vale mais que o ícone do jogo, a não ser que o painel tenha trocado o do jogo.
        items: config.shop.items.filter(({ isEnabled }) => isEnabled).map(({ coin, amount, price, perDay }) => ({
          coin, amount, price, perDay, name: texts[`shop.${coin}`] || (amount === 1 ? COINS[coin].label : COINS[coin].plural), imageUrl: config.assets[UI_ICON[coin]] ?? COINS[coin].imageUrl ?? assets[UI_ICON[coin]] ?? null })),
      },
    };
  }

  /** Os códigos liberados para os jogos, na ordem do painel. Um código novo entra no fim, com um dos personagens, sem ninguém configurar. */
  private async supporters({ supporters: { inFooter, hasScreen, footerMode, rotateMinutes, fixedCodeId, items }, characters }: GameConfig) {
    if (!inFooter && !hasScreen) return { inFooter, hasScreen, rotateMinutes, fixedCode: null, codes: [] };
    const people = characters.filter(({ isEnabled, unlock }) => isEnabled && unlock !== 'secret');
    const order = (id: number) => { const at = items.findIndex(({ codeId }) => codeId === id); return at < 0 ? items.length : at; };
    const codes = (await supportersService.forGames()).sort((a, b) => order(a.id) - order(b.id)).flatMap(({ id, code, ownerName, imageUrl, linkUrl }, index) => {
      const own = items.find(({ codeId }) => codeId === id);
      const character = people.some(({ key }) => key === own?.character) ? own!.character : people[index % people.length].key;
      return own && !own.isEnabled ? [] : [{ id, code, ownerName, imageUrl, linkUrl, character, animation: own?.animation ?? 'idle', message: own?.message ?? '' }];
    });
    // O fixo que foi desligado dá lugar ao primeiro da lista.
    const fixed = footerMode === 'fixed' ? codes.find(({ id }) => id === fixedCodeId) ?? codes[0] : null;
    return { inFooter, hasScreen, rotateMinutes, fixedCode: fixed?.code ?? null, codes: codes.map(({ id: _id, ...code }) => code) };
  }

  /** O que dá para achar na pista, para o guia e para a loja. */
  private prizes({ prizes, assets: own }: GameConfig, assets: Record<string, string>) {
    return !prizes.isEnabled ? [] : prizes.items.filter(({ isEnabled, chance }) => isEnabled && chance > 0).map(({ key, amount }) => key === 'card'
      ? { key, amount: 1, name: 'Card', imageUrl: assets['ui/card'] ?? null }
      : { key, amount, name: coinName(key, amount), imageUrl: own[UI_ICON[key]] ?? COINS[key].imageUrl ?? assets[UI_ICON[key]] ?? null });
  }

  /** Melhor partida de cada pessoa: de quem joga no site ou, com `telegram`, a de todas as conversas de lá. Quem escolheu não aparecer fica de fora. */
  async ranking(code: string, period: string = 'week', place: string = 'site') {
    await findGame(code);
    return bestRuns(code, `(fk_launch IS NULL) = ($5 = 'site') AND ($4 = 'all' OR ${THIS_WEEK})`, [period, place], 50);
  }

  async mine(userId: string, code: string, launchId?: string) {
    const game = await findGame(code);
    const isEasy = await isEasyPlayer(pool, userId, code);
    const [totals, runs, bought, characters, tracks, gliders, today, team, chatBest, invasions] = await Promise.all([
      pool.query(
        `SELECT COALESCE((SELECT points FROM gamification.tb_game_player WHERE fk_id_user = $1), 0) AS points,
                COALESCE((SELECT is_blocked FROM gamification.tb_game_player WHERE fk_id_user = $1), FALSE) AS "isBlocked",
                COALESCE(SUM(points) FILTER (WHERE status = 'review'), 0)::int AS "pendingPoints", COALESCE(MAX(${ownScore('r')}) FILTER (WHERE status = 'approved' AND fk_game = $2 AND r.is_easy = $3 AND r.fk_launch IS NULL AND ${afterReset('r')}), 0)::int AS best,
                COALESCE(SUM(points) FILTER (WHERE status = 'approved' AND fk_game = $2), 0)::int AS "earnedPoints",
                ${[1, 2, 3, 4, 5, 6].map((index) => `COALESCE(SUM(captured[${index}]) FILTER (WHERE status = 'approved' AND fk_game = $2), 0)::int AS c${index}`).join(', ')}
         FROM gamification.tb_game_run r WHERE fk_id_user = $1`, [userId, code, isEasy]),
      pool.query(
        `SELECT id_run AS id, status, ${ownScore('r')} AS score, metres, points, finished_at AS "finishedAt" FROM gamification.tb_game_run r
         WHERE fk_id_user = $1 AND fk_game = $2 AND status IN ('approved', 'review', 'rejected') ORDER BY finished_at DESC LIMIT 10`, [userId, code]),
      pool.query(`SELECT coin, COUNT(*)::int AS times FROM gamification.tb_game_purchase WHERE fk_id_user = $1 AND ${DAY('created_at')} = ${DAY('NOW()')} GROUP BY coin`, [userId]),
      pool.query<{ key: string }>('SELECT character_key AS key FROM gamification.tb_game_character WHERE fk_id_user = $1 AND fk_game = $2', [userId, code]),
      pool.query<{ key: string }>('SELECT track_key AS key FROM gamification.tb_game_track WHERE fk_id_user = $1 AND fk_game = $2', [userId, code]),
      pool.query<{ key: string }>('SELECT glider_key AS key FROM gamification.tb_game_glider WHERE fk_id_user = $1 AND fk_game = $2', [userId, code]),
      pointsOfDay(pool, userId, new Date()), isTeam(userId), launchId ? bestInChat(userId, code, launchId, isEasy) : null, invasionsOf(userId, code)]);
    const { c1, c2, c3, c4, c5, c6, ...summary } = totals.rows[0];
    const open = (items: Parameters<typeof openItems>[0], rows: { key: string }[]) => openItems(items, summary.earnedPoints, rows.map(({ key }) => key));
    // O que saiu do jogo e é da pessoa: só ela continua vendo. O segredo que ela descobriu também vem daqui, já com o nome.
    const kept = <Item extends { key: string; isEnabled: boolean; unlock: string }>(items: Item[], rows: { key: string }[]) => items.filter(({ key, isEnabled, unlock }) => (!isEnabled || unlock === 'secret') && rows.some((row) => row.key === key));
    const { characters: people, tracks: songs, gliders: wings } = game.config;
    // Aberto num chat do Telegram, o recorde é o da pessoa nele; no site, o de lá. Os dois recomeçam junto com o placar.
    return { ...summary, best: chatBest ?? summary.best, todayPoints: today, canPlay: !summary.isBlocked && (game.isEnabled || team), captured: [c1, c2, c3, c4, c5, c6], characters: open(game.config.characters, characters.rows), tracks: open(game.config.tracks, tracks.rows), gliders: open(game.config.gliders, gliders.rows),
      kept: {
        characters: kept(people, characters.rows).map(({ key, name, unlock, amount, animation }) => ({ key, name, unlock, amount, animation, hint: '' })),
        tracks: kept(songs, tracks.rows).map(({ key, name, unlock, amount }) => ({ key, name, unlock, amount })), gliders: kept(wings, gliders.rows).map(({ key, name, unlock, amount }) => ({ key, name, unlock, amount })),
      },
      // O treino usa as mesmas regras, sem a subida do segredo, como o de todos.
      easy: isEasy ? { hasRewards: game.config.easy.hasRewards, rules: { ...easyRules(engineRules(game.config), game.config.easy), climbGates: 0 } } : null,
      invasions, runs: runs.rows, boughtToday: bought.rows };
  }

  async start(userId: string, code: string, engineRevision: number, launchId?: string, character?: string, device?: GameDevice | null) {
    const game = await findGame(code);
    if (engineRevision !== ENGINE_REVISION) throw new HttpError(409, 'O jogo foi atualizado. Recarregue a página para jogar.');
    if (!game.isEnabled && !(await isTeam(userId))) throw new HttpError(409, 'Este jogo está fechado no momento.');
    if (!game.isOnSite && !launchId && !(await isTeam(userId))) throw new HttpError(409, 'Este jogo é jogado no Telegram.');
    // Aberto no Telegram, o placar volta para a conversa de onde o jogo veio.
    if (launchId && !(await pool.query('SELECT 1 FROM gamification.tb_game_launch WHERE id_launch = $1 AND fk_id_user = $2 AND fk_game = $3', [launchId, userId, code])).rowCount) {
      throw new HttpError(409, 'Este acesso não vale mais. Volte ao Telegram e toque em Jogar de novo.');
    }
    const secret = secretOf(game.config);
    const isEasy = await isEasyPlayer(pool, userId, code);
    const isReduced = Boolean((await pool.query('SELECT 1 FROM gamification.tb_game_player WHERE fk_id_user = $1 AND is_reduced', [userId])).rowCount);
    const all = engineRules(game.config, await prizesLeft(userId, game.config));
    const normal = isReduced ? { ...all, prizes: all.prizes.map((chance) => chance * game.config.rewards.reducedPrizes) } : all;
    const usual = isEasy ? easyRules(normal, game.config.easy) : normal;
    const rules: GameRules = secret && usual.climbGates ? { ...usual, isSecretKnown: await hasSecret(pool, userId, code, secret.key) } : { ...usual, climbGates: 0 };
    if (character) await this.keep(userId, game, 'characters', character);
    const seed = randomInt(2 ** 32);
    const rivals = await pickRivals(userId, code, rules, launchId);
    const id = await transaction(async (client) => {
      // 409, e não 403: o site encerra a sessão de quem recebe 403.
      if ((await lockGamePlayer(client, userId)).isBlocked) throw new HttpError(409, 'Sua conta não pode jogar valendo pontos. Fale com a equipe.');
      const recent = await client.query(`SELECT COUNT(*)::int AS total FROM gamification.tb_game_run WHERE fk_id_user = $1 AND started_at > NOW() - INTERVAL '1 hour'`, [userId]);
      if (recent.rows[0].total >= MAX_RUNS_PER_HOUR) throw new HttpError(429, 'Foram muitas partidas em pouco tempo. Descanse um pouco e volte.');
      await client.query(`UPDATE gamification.tb_game_run SET status = 'abandoned' WHERE fk_id_user = $1 AND status = 'playing'`, [userId]);
      const hash = await keepRules(client, rules);
      return (await client.query(
        `INSERT INTO gamification.tb_game_run (fk_game, fk_id_user, seed, fk_rules, engine_revision, inputs, started_at, fk_launch, character_key, rivals, is_easy, device) VALUES ($1, $2, $3, $4, $5, '{}', $6, $7, $8, $9, $10, $11) RETURNING id_run`,
        [code, userId, seed, hash, ENGINE_REVISION, new Date(), launchId ?? null, game.config.characters.some(({ key }) => key === character) ? character : null, rivals.map((rival) => rival.id), isEasy, device ?? null])).rows[0].id_run as string;
    });
    return { id, seed, rules, rivals: rivals.map(({ id: _id, ...rival }) => rival) };
  }

  /** Guarda com a pessoa, sem preço, o que ela pode usar agora. Falso quando ainda está bloqueado. */
  private async keep(userId: string, { code, config }: Game, kind: keyof typeof GOODS, key: string): Promise<boolean> {
    const { table, column } = GOODS[kind];
    const item = config[kind].find((option) => option.key === key && option.isEnabled && (option.unlock === 'free' || option.unlock === 'total'));
    if (!item) return false;
    if (item.unlock === 'total') {
      const { rows } = await pool.query<{ earned: number }>(`SELECT COALESCE(SUM(points), 0)::int AS earned FROM gamification.tb_game_run WHERE fk_id_user = $1 AND fk_game = $2 AND status = 'approved'`, [userId, code]);
      if (rows[0].earned < item.amount) return false;
    }
    await pool.query(`INSERT INTO ${table} (fk_game, fk_id_user, ${column}, price) VALUES ($1, $2, $3, 0) ON CONFLICT DO NOTHING`, [code, userId, key]);
    return true;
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
    if (outcome.status !== 'approved') return { ...outcome, prizes: outcome.status === 'review' ? await prizesOf(runId) : [] as PrizeShown[], quests: [] };
    publishSoon(runId);
    void keepGhost(runId).catch((error) => console.warn(`[Jogos] A partida ${runId} não ficou para as invasões:`, error instanceof Error ? error.message : error));
    // A partida já vale: se a entrega falhar aqui, ela é feita na próxima volta (`payPending`).
    const { prizes, quests } = await payRun(runId).catch((error) => { console.warn(`[Jogos] Prêmios da partida ${runId} adiados:`, error instanceof Error ? error.message : error); return { prizes: [] as PrizeShown[], quests: [] as Quest[] }; });
    return { ...outcome, prizes, quests: quests.map(questShown) };
  }

  private settle(userId: string, runId: string, input: FinishedRun) {
    return transaction(async (client) => {
      const run = (await client.query<RunRow>(RUN, [runId, userId])).rows[0];
      if (!run) throw new HttpError(404, 'Partida não encontrada.');
      const { config } = await findGame(run.game, client);
      const hidden = secretOf(config);
      const outcome = ({ status, score, metres, coins, captured, stage, points, haul, style, combo, letters, words, invaded, secret, isRanked }: Pick<RunRow, 'isRanked' | 'invaded' | 'secret' | 'status' | 'score' | 'metres' | 'coins' | 'captured' | 'stage' | 'points' | 'haul' | 'style' | 'combo' | 'letters' | 'words'>) => ({
        status, score: score ?? 0, distance: (score ?? 0) - haul - style, haul, style, combo, letters, words, invaded, metres: metres ?? 0, coins: coins ?? 0, captured: captured ?? [], stage: stage ?? 0, points, isRanked,
        // Quem já tinha o personagem subiu de novo, e não ganha nada.
        secret: secret === SECRET.done && hidden && !run.rules.isSecretKnown && status !== 'rejected' ? { key: hidden.key, name: hidden.name } : null });
      if (['approved', 'review', 'rejected'].includes(run.status)) return outcome(run);
      const now = new Date();
      if (run.status !== 'playing' || now.getTime() - run.startedAt.getTime() > RUN_HOURS * 3_600_000) throw new HttpError(409, 'Esta partida não vale mais: outra foi começada ou o prazo passou.');
      // Publicada uma pista nova no meio da corrida, a partida refeita seria outra e pareceria trapaça.
      if (run.revision !== ENGINE_REVISION) throw new HttpError(409, 'O jogo foi atualizado durante a sua corrida, e ela não vale pontos. Recarregue a página para jogar.');
      const { rewards, easy } = config;
      const hasRewards = !run.isEasy || easy.hasRewards;
      const inRanking = !run.isEasy || easy.inRanking;
      const history = (await client.query<Touches>(
        `SELECT leads, inputs FROM gamification.tb_game_run WHERE fk_id_user = $1 AND fk_game = $2 AND engine_revision >= $3 AND status IN ('approved', 'review', 'rejected') AND leads IS NOT NULL AND inputs IS NOT NULL
         AND finished_at > NOW() - INTERVAL '14 days' ORDER BY finished_at DESC LIMIT ${HISTORY - 1}`, [userId, run.game, OLDEST_REPLAY])).rows;
      const checked = review({ history, rules: run.rules, seed: run.seed, startedAt: run.startedAt, checkpoints: run.checkpoints, received: run.inputs ?? [], rivals: await rivalsOf(run.rivals, client) }, input, hasRewards || inRanking ? rewards.reviewAbove : 0, now);
      const { result, reasons, leads, reading, near } = checked;
      // Uma corrida que não vale nada não ocupa a equipe nem faz a pessoa esperar.
      const status = checked.status === 'review' && !hasRewards && !inRanking ? 'approved' : checked.status;
      const { isReduced } = await lockGamePlayer(client, userId);
      const rate = isReduced ? rewards.reducedRate : 1;
      const points = !hasRewards ? 0 : pointsFor(result.score, await pointsOfDay(client, userId, now), rewards, rate);
      const counted = inRanking ? part(result.score, rate) : 0;
      // Um teclado ou um mouse no meio da corrida vale mais que o que o aparelho disse no começo.
      const device = input.device === 'desktop' ? 'desktop' : run.device ?? input.device ?? null;
      const isRanked = !run.launch || device !== 'desktop' || config.ranking.groupDevice === 'all';
      const countsQuests = hasRewards && (!isReduced || rewards.reducedQuests);
      await client.query(
        `UPDATE gamification.tb_game_run SET status = $2, inputs = $3, ticks = $4, claimed_score = $5, score = $6, metres = $7, coins = $8, captured = $9, points = $10, reasons = $11, finished_at = $12, score_next_at = $13, stage = $14, haul = $15, style = $16, combo = $17, letters = $18, words = $19, invaded = $20, secret = $21, full_score = $22, leads = $23, reading = $24, counts_quests = $25, secret_gates = $26, secret_height = $27, device = $28, is_ranked = $29, orientation = $30 WHERE id_run = $1`,
        [runId, status, input.inputs, result.ticks, input.score, counted, result.metres, result.coins, result.captured, points, JSON.stringify(reasons), now, run.launch && isRanked && status === 'approved' && counted > 0 ? now : null, result.stage, result.haul, result.style, result.combo, result.letters, result.words, result.invaded, result.secret, isReduced || !inRanking ? result.score : null, leads, JSON.stringify(reading), countsQuests, near.gates, near.height, device, isRanked, input.orientation ?? null]);
      if (status !== 'rejected') await keepInvasions(client, runId, userId, run.rivals, result.invaded);
      if (status !== 'rejected' && hasRewards) await keepPrizes(client, runId, userId, result.prizes, config);
      if (status === 'approved' && points) await client.query('UPDATE gamification.tb_game_player SET points = points + $2 WHERE fk_id_user = $1', [userId, points]);
      if (status === 'approved') await giveSecret(client, runId, config);
      return outcome({ ...result, status, points, isRanked });
    });
  }

  /** Compra um personagem, uma música ou um paraquedas, ou resgata um que já está liberado. Fica com a pessoa mesmo que o preço mude ou que ele saia do jogo. */
  async unlock(userId: string, code: string, kind: keyof typeof GOODS, key: CharacterKey, launchId?: string) {
    const { table, column, gone, owned, one } = GOODS[kind];
    const game = await findGame(code);
    if ((game.isEnabled || await isTeam(userId)) && await this.keep(userId, game, kind, key)) return this.mine(userId, code, launchId);
    const item = game.isEnabled || await isTeam(userId) ? game.config[kind].find((option) => option.key === key && option.isEnabled && option.unlock === 'price') : undefined;
    if (!item) throw new HttpError(409, gone);
    await transaction(async (client) => {
      const { points, isBlocked } = await lockGamePlayer(client, userId);
      if (isBlocked) throw new HttpError(409, 'Sua conta não pode trocar pontos. Fale com a equipe.');
      if ((await client.query(`SELECT 1 FROM ${table} WHERE fk_id_user = $1 AND fk_game = $2 AND ${column} = $3`, [userId, code, key])).rowCount) throw new HttpError(409, owned);
      if (points < item.amount) throw new HttpError(409, `Faltam ${(item.amount - points).toLocaleString('pt-BR')} pontos para ${one}.`);
      await client.query(`INSERT INTO ${table} (fk_game, fk_id_user, ${column}, price) VALUES ($1, $2, $3, $4)`, [code, userId, key, item.amount]);
      await client.query('UPDATE gamification.tb_game_player SET points = points - $2 WHERE fk_id_user = $1', [userId, item.amount]);
    });
    return this.mine(userId, code, launchId);
  }

  /** Troca pontos por moedas do FortCards. */
  async buy(userId: string, code: string, coin: Coin, launchId?: string) {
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
    return this.mine(userId, code, launchId);
  }
}

export const gamesSite = new GamesSite();
