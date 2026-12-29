import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { choose, learn, MODEL_REVISION, newWeights, Pick, ShopHistory, Skin, Weights } from './prediction.model';
import { dateOf, dayOf } from './shop.offers';

/** Noites do passado usadas para ensinar o modelo do zero, e quantas das últimas entram no placar como simulação. */
const TRAINING_NIGHTS = 450;
const SIMULATED_NIGHTS = 60;
export const WEEK = 7;
export const DEFAULT_SIZE = 10;

export interface PredictionItem { id: number; name: string; imageUrl: string | null; daysAway: number; returnedOn: string | null }
export interface Prediction { shopDate: string; isSimulated: boolean; hitsNight: number | null; hitsWeek: number | null; items: PredictionItem[] }
/** Placar de um período. As taxas "ao acaso" são as de quem escolhesse as skins por sorteio. */
export interface Score { nights: number; nightsWithHit: number; nightRate: number; nightChance: number; weeks: number; weeksWithHit: number; weekRate: number; weekChance: number; isSimulated: boolean }

interface Model { weights: Weights; trainedUntil: number; nights: number }
/** Uma noite inteira com as skins do histórico passa de alguns milissegundos: o laço solta a API a cada uma. */
const breathe = () => new Promise<void>((resolve) => { setImmediate(resolve); });

export async function loadHistory(): Promise<ShopHistory> {
  const { rows } = await pool.query<{ id: number; set: string | null; series: string | null; stays: [string, string][] }>(
    `SELECT c.id_cosmetic AS id, e.code AS "set", s.code AS series,
            JSON_AGG(JSON_BUILD_ARRAY((a.in_at AT TIME ZONE 'UTC')::date, ((a.out_at - INTERVAL '1 second') AT TIME ZONE 'UTC')::date) ORDER BY a.in_at) AS stays
     FROM cosmetics.tb_cosmetic c JOIN cosmetics.tb_cosmetic_type t ON t.id_type = c.fk_id_type AND t.code = 'outfit'
     JOIN cosmetics.tb_cosmetic_family f ON f.id_family = c.fk_id_family AND f.code = 'br'
     JOIN cosmetics.tb_cosmetic_shop_appearance a ON a.fk_id_cosmetic = c.id_cosmetic AND a.out_at IS NOT NULL
     LEFT JOIN cosmetics.tb_cosmetic_set e ON e.id_set = c.fk_id_set LEFT JOIN cosmetics.tb_cosmetic_series s ON s.id_series = c.fk_id_series
     GROUP BY 1, 2, 3 ORDER BY 1`);
  return new ShopHistory(rows.map(({ id, set, series, stays }): Skin => ({ id, set, series, stays: mergeStays(stays.map(([first, last]) => [dayOf(first), dayOf(last)])) })));
}

/** Períodos encostados são a mesma passagem pela loja. */
export function mergeStays(stays: [number, number][]): [number, number][] {
  const merged: [number, number][] = [];
  for (const [first, last] of stays) {
    const previous = merged.at(-1);
    if (previous && first <= previous[1] + 1) previous[1] = Math.max(previous[1], last);
    else merged.push([first, last]);
  }
  return merged;
}

class PredictionService {
  /**
   * Um passo da rotina: aprende com as noites novas, confere os palpites e, a partir da hora marcada, prevê a próxima loja.
   * `shopDay` é a última loja já copiada e estável.
   */
  async advance({ shopDay, predict, size }: { shopDay: number; predict: boolean; size: number }): Promise<void> {
    let model = await this.model();
    const target = shopDay + 1;
    const hasPrediction = !predict || (await pool.query('SELECT 1 FROM cosmetics.tb_shop_prediction WHERE shop_date = $1', [dateOf(target)])).rowCount;
    if (model && model.trainedUntil >= shopDay && hasPrediction) return;
    const history = await loadHistory();
    if (!history.skins.length) return;
    if (!model) model = await this.trainFromHistory(history, shopDay);
    for (let day = model.trainedUntil + 1; day <= shopDay; day++) {
      this.learnNight(history, model, day);
      await breathe();
    }
    await this.saveModel(model);
    await this.check(history, shopDay);
    if (!hasPrediction) await this.predict(history, model.weights, target, size, false);
  }

  private learnNight(history: ShopHistory, model: Model, day: number): void {
    learn(model.weights, history.candidates(day).map(({ index, features }) => ({ features, returned: history.returnOf(index, day) === day })));
    model.trainedUntil = day;
    model.nights++;
  }

  /** Percorre o passado noite a noite, sempre prevendo antes de aprender: o placar simulado não usa nada que ainda não se sabia. */
  private async trainFromHistory(history: ShopHistory, shopDay: number): Promise<Model> {
    const model: Model = { weights: newWeights(), trainedUntil: shopDay - TRAINING_NIGHTS, nights: 0 };
    await pool.query('DELETE FROM cosmetics.tb_shop_prediction WHERE is_simulated');
    for (let day = model.trainedUntil + 1; day <= shopDay; day++) {
      if (day > shopDay - SIMULATED_NIGHTS) await this.predict(history, model.weights, day, DEFAULT_SIZE, true);
      this.learnNight(history, model, day);
      await breathe();
    }
    return model;
  }

  private async predict(history: ShopHistory, weights: Weights, day: number, size: number, isSimulated: boolean): Promise<void> {
    const candidates = history.candidates(day);
    const picks: Pick[] = choose(history, weights, candidates, size);
    if (!picks.length) return;
    await transaction(async (client) => {
      const created = await client.query(
        'INSERT INTO cosmetics.tb_shop_prediction (shop_date, is_simulated, candidates) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [dateOf(day), isSimulated, candidates.length]);
      if (!created.rowCount) return;
      await client.query(
        `INSERT INTO cosmetics.tb_shop_prediction_item (shop_date, position, fk_id_cosmetic, probability, days_away)
         SELECT $1, p.position, p.id, p.probability, p.days FROM UNNEST($2::int[], $3::int[], $4::real[], $5::int[]) AS p(position, id, probability, days)`,
        [dateOf(day), picks.map((_pick, index) => index + 1), picks.map(({ index }) => history.skins[index].id), picks.map(({ probability }) => probability),
          picks.map(({ index }) => history.daysAway(index, day))]);
    });
  }

  /** Confere os palpites: na noite da loja e, por sete lojas, se a skin voltou depois. */
  private async check(history: ShopHistory, shopDay: number): Promise<void> {
    const { rows } = await pool.query<{ date: string; ids: number[] }>(
      `SELECT p.shop_date::text AS date, ARRAY_AGG(i.fk_id_cosmetic) AS ids FROM cosmetics.tb_shop_prediction p JOIN cosmetics.tb_shop_prediction_item i USING (shop_date)
       WHERE p.week_checked_at IS NULL AND p.shop_date <= $1 GROUP BY 1 ORDER BY 1`, [dateOf(shopDay)]);
    const indexes = new Map(history.skins.map(({ id }, index) => [id, index]));
    for (const { date, ids } of rows) {
      const day = dayOf(date);
      const isOver = shopDay >= day + WEEK - 1;
      const within = (index: number, days: number) => { const back = history.returnOf(index, day); return back !== null && back < day + days && back <= shopDay ? back : null; };
      const candidates = history.candidates(day);
      const returned = (days: number) => candidates.filter(({ index }) => within(index, days) !== null).length;
      const back = ids.map((id) => ({ id, day: indexes.has(id) ? within(indexes.get(id)!, WEEK) : null })).filter((item): item is { id: number; day: number } => item.day !== null);
      await transaction(async (client) => {
        await client.query(
          `UPDATE cosmetics.tb_shop_prediction_item i SET returned_on = b.day FROM UNNEST($2::int[], $3::date[]) AS b(id, day)
           WHERE i.shop_date = $1 AND i.fk_id_cosmetic = b.id`, [date, back.map(({ id }) => id), back.map((item) => dateOf(item.day))]);
        await client.query(
          `UPDATE cosmetics.tb_shop_prediction SET hits_night = $2, returned_night = $3, checked_at = COALESCE(checked_at, NOW()), candidates = $4,
             hits_week = $5, returned_week = $6, week_checked_at = CASE WHEN $7 THEN NOW() END WHERE shop_date = $1`,
          [date, back.filter((item) => item.day === day).length, returned(1), candidates.length, back.length, returned(WEEK), isOver]);
      });
      await breathe();
    }
  }

  private async model(): Promise<Model | null> {
    const row = (await pool.query('SELECT weights, trained_until::text AS until, nights FROM cosmetics.tb_shop_model WHERE revision = $1', [MODEL_REVISION])).rows[0];
    return row ? { weights: row.weights, trainedUntil: dayOf(row.until), nights: row.nights } : null;
  }

  private async saveModel({ weights, trainedUntil, nights }: Model): Promise<void> {
    await pool.query(
      `INSERT INTO cosmetics.tb_shop_model (id_model, revision, weights, trained_until, nights) VALUES (1, $1, $2::jsonb, $3, $4)
       ON CONFLICT (id_model) DO UPDATE SET revision = EXCLUDED.revision, weights = EXCLUDED.weights, trained_until = EXCLUDED.trained_until, nights = EXCLUDED.nights, updated_at = NOW()`,
      [MODEL_REVISION, JSON.stringify(weights), dateOf(trainedUntil), nights]);
  }

  /** As previsões mais recentes, com as skins. */
  async list({ limit = 1, shopDate, includeSimulated = false }: { limit?: number; shopDate?: string; includeSimulated?: boolean } = {}): Promise<Prediction[]> {
    const { rows } = await pool.query<Prediction>(
      `SELECT p.shop_date::text AS "shopDate", p.is_simulated AS "isSimulated", p.hits_night AS "hitsNight", p.hits_week AS "hitsWeek",
              JSON_AGG(JSON_BUILD_OBJECT('id', c.id_cosmetic, 'name', c.name, 'imageUrl', COALESCE(c.featured_url, c.icon_url), 'daysAway', i.days_away, 'returnedOn', i.returned_on)
                ORDER BY i.position) AS items
       FROM cosmetics.tb_shop_prediction p JOIN cosmetics.tb_shop_prediction_item i USING (shop_date) JOIN cosmetics.tb_cosmetic c ON c.id_cosmetic = i.fk_id_cosmetic
       WHERE ($2::date IS NULL OR p.shop_date = $2) AND ($3 OR NOT p.is_simulated)
       GROUP BY p.shop_date ORDER BY p.shop_date DESC LIMIT $1`, [limit, shopDate ?? null, includeSimulated]);
    return rows;
  }

  /** Placar das últimas noites. Enquanto houver menos de uma semana de previsões de verdade, vale o simulado. */
  async score(nights = 30): Promise<Score | null> {
    const read = async (isSimulated: boolean): Promise<Score | null> => {
      const { rows: [row] } = await pool.query(
        `WITH picks AS (SELECT shop_date, COUNT(*)::int AS size FROM cosmetics.tb_shop_prediction_item GROUP BY 1),
              recent AS (SELECT p.*, picks.size FROM cosmetics.tb_shop_prediction p JOIN picks USING (shop_date)
                         WHERE p.is_simulated = $2 AND p.checked_at IS NOT NULL ORDER BY p.shop_date DESC LIMIT $1)
         SELECT COUNT(*)::int AS nights, COUNT(*) FILTER (WHERE hits_night > 0)::int AS "nightsWithHit",
                COALESCE(SUM(hits_night)::float8 / NULLIF(SUM(size), 0), 0) AS "nightRate", COALESCE(AVG(returned_night::float8 / NULLIF(candidates, 0)), 0) AS "nightChance",
                COUNT(week_checked_at)::int AS weeks, COUNT(*) FILTER (WHERE week_checked_at IS NOT NULL AND hits_week > 0)::int AS "weeksWithHit",
                COALESCE(SUM(hits_week) FILTER (WHERE week_checked_at IS NOT NULL)::float8 / NULLIF(SUM(size) FILTER (WHERE week_checked_at IS NOT NULL), 0), 0) AS "weekRate",
                COALESCE(AVG(returned_week::float8 / NULLIF(candidates, 0)) FILTER (WHERE week_checked_at IS NOT NULL), 0) AS "weekChance"
         FROM recent`, [nights, isSimulated]);
      return row.nights ? { ...row, isSimulated } : null;
    };
    const real = await read(false);
    return real && real.weeks > 0 ? real : await read(true) ?? real;
  }

  async trainedNights(): Promise<number> {
    return (await pool.query('SELECT nights FROM cosmetics.tb_shop_model')).rows[0]?.nights ?? 0;
  }
}

export const predictionService = new PredictionService();
