import path from 'node:path';
import { PoolClient } from 'pg';
import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { fortcardsCatalog } from '../fortcards/fortcards.catalog';
import { fetchFortniteApi, FORTNITE_API_LANGUAGE, readEnvelope } from './fortnite-api.client';
import { mapBanners, mapNews, mapPlaylists, nextDailyRun } from './knowledge.mappers';

export const KNOWLEDGE_SOURCES = ['cosmetics', 'playlists', 'banners', 'news'] as const;
export type KnowledgeSource = typeof KNOWLEDGE_SOURCES[number];
export type KnowledgeImageSource = 'playlists' | 'seasons' | 'news' | 'banners';
type Origin = 'schedule' | 'manual';

const LABELS: Record<KnowledgeSource, { label: string; endpoint: string }> = {
  cosmetics: { label: 'Cosméticos', endpoint: '/v2/cosmetics' },
  playlists: { label: 'Modos de jogo', endpoint: '/v1/playlists' },
  banners: { label: 'Estandartes', endpoint: '/v1/banners' },
  news: { label: 'Notícias', endpoint: '/v2/news' },
};

/** Uma execução parada há mais que isto (queda do processo) é dada como falha, liberando a próxima. */
const STALE_AFTER = '2 hours';

interface SourceResult { status: 'ok' | 'error'; total?: number; inserted?: number; updated?: number; durationMs: number; error?: string }

interface CosmeticsImporter {
  run(client: PoolClient, content: string): Promise<{ inserted: number; updated: number; linked: number; rejected: unknown[] }>;
}

/** O importador do catálogo (`npm run db:import-cosmetics`) é reaproveitado: mesma regra para o arquivo e para a sincronização. */
function cosmeticsImporter(): CosmeticsImporter {
  // Mesmo caminho relativo a partir de src/ (ts-node-dev) e de dist/ (build).
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require(path.resolve(__dirname, '../../../database/import-cosmetics.cjs')) as CosmeticsImporter;
}

async function upsertPlaylists(client: PoolClient, content: string) {
  const rows = mapPlaylists(readEnvelope(content, LABELS.playlists.endpoint));
  const result = await client.query<{ inserted: boolean }>(
    `INSERT INTO cosmetics.tb_playlist AS p (game_id, name, sub_name, description, game_type, is_limited_time, is_tournament, showcase_url, mission_icon_url, added_at)
     SELECT x.game_id, x.name, x.sub_name, x.description, x.game_type, x.is_limited_time, x.is_tournament, x.showcase_url, x.mission_icon_url, x.added_at
       FROM jsonb_to_recordset($1::jsonb) AS x(game_id text, name text, sub_name text, description text, game_type text, is_limited_time boolean,
                                               is_tournament boolean, showcase_url text, mission_icon_url text, added_at timestamptz)
     ON CONFLICT (game_id) DO UPDATE SET name = EXCLUDED.name, sub_name = EXCLUDED.sub_name, description = EXCLUDED.description,
       game_type = EXCLUDED.game_type, is_limited_time = EXCLUDED.is_limited_time, is_tournament = EXCLUDED.is_tournament,
       showcase_url = EXCLUDED.showcase_url, mission_icon_url = EXCLUDED.mission_icon_url, added_at = EXCLUDED.added_at, updated_at = NOW()
     WHERE (p.name, p.sub_name, p.description, p.game_type, p.is_limited_time, p.is_tournament, p.showcase_url, p.mission_icon_url, p.added_at)
       IS DISTINCT FROM (EXCLUDED.name, EXCLUDED.sub_name, EXCLUDED.description, EXCLUDED.game_type, EXCLUDED.is_limited_time,
                         EXCLUDED.is_tournament, EXCLUDED.showcase_url, EXCLUDED.mission_icon_url, EXCLUDED.added_at)
     RETURNING (xmax = 0) AS inserted`,
    [JSON.stringify(rows)],
  );
  const inserted = result.rows.filter((row) => row.inserted).length;
  return { total: rows.length, inserted, updated: result.rowCount! - inserted };
}

async function upsertBanners(client: PoolClient, content: string) {
  const rows = mapBanners(readEnvelope(content, LABELS.banners.endpoint));
  const result = await client.query<{ inserted: boolean }>(
    `INSERT INTO cosmetics.tb_banner AS b (game_id, dev_name, name, description, category, intro_chapter, intro_season, icon_url, small_icon_url)
     SELECT x.game_id, x.dev_name, x.name, x.description, x.category, x.intro_chapter, x.intro_season, x.icon_url, x.small_icon_url
       FROM jsonb_to_recordset($1::jsonb) AS x(game_id text, dev_name text, name text, description text, category text, intro_chapter smallint,
                                               intro_season text, icon_url text, small_icon_url text)
     ON CONFLICT (game_id) DO UPDATE SET dev_name = EXCLUDED.dev_name, name = EXCLUDED.name, description = EXCLUDED.description,
       category = EXCLUDED.category, intro_chapter = EXCLUDED.intro_chapter, intro_season = EXCLUDED.intro_season,
       icon_url = EXCLUDED.icon_url, small_icon_url = EXCLUDED.small_icon_url, updated_at = NOW()
     WHERE (b.dev_name, b.name, b.description, b.category, b.intro_chapter, b.intro_season, b.icon_url, b.small_icon_url)
       IS DISTINCT FROM (EXCLUDED.dev_name, EXCLUDED.name, EXCLUDED.description, EXCLUDED.category, EXCLUDED.intro_chapter,
                         EXCLUDED.intro_season, EXCLUDED.icon_url, EXCLUDED.small_icon_url)
     RETURNING (xmax = 0) AS inserted`,
    [JSON.stringify(rows)],
  );
  const inserted = result.rows.filter((row) => row.inserted).length;
  return { total: rows.length, inserted, updated: result.rowCount! - inserted };
}

/** As notícias saem da origem quando trocam; aqui elas ficam, e `last_seen_at` diz até quando estiveram no ar. */
async function upsertNews(client: PoolClient, content: string) {
  const rows = mapNews(readEnvelope(content, LABELS.news.endpoint));
  const result = await client.query<{ inserted: boolean }>(
    `INSERT INTO cosmetics.tb_news_item AS n (mode, source_key, title, tab_title, body, image_url, tile_image_url)
     SELECT x.mode, x.source_key, x.title, x.tab_title, x.body, x.image_url, x.tile_image_url
       FROM jsonb_to_recordset($1::jsonb) AS x(mode text, source_key text, title text, tab_title text, body text, image_url text, tile_image_url text)
     ON CONFLICT (mode, source_key) DO UPDATE SET title = EXCLUDED.title, tab_title = EXCLUDED.tab_title, body = EXCLUDED.body,
       image_url = COALESCE(EXCLUDED.image_url, n.image_url), tile_image_url = COALESCE(EXCLUDED.tile_image_url, n.tile_image_url), last_seen_at = NOW()
     RETURNING (xmax = 0) AS inserted`,
    [JSON.stringify(rows)],
  );
  const inserted = result.rows.filter((row) => row.inserted).length;
  return { total: rows.length, inserted, updated: result.rowCount! - inserted };
}

async function syncSource(source: KnowledgeSource): Promise<SourceResult> {
  const started = Date.now();
  const client = await pool.connect();
  try {
    const content = await fetchFortniteApi(LABELS[source].endpoint);
    let counts: { total: number; inserted: number; updated: number };
    if (source === 'cosmetics') {
      // O importador abre uma transação por lote e continua de onde parou se cair no meio.
      const summary = await cosmeticsImporter().run(client, content);
      const total = (await client.query<{ total: number }>('SELECT COUNT(*)::int AS total FROM cosmetics.tb_cosmetic')).rows[0].total;
      await client.query('UPDATE cosmetics.tb_cosmetic_sync_setting SET last_catalog_sync_at = NOW(), updated_at = NOW()');
      counts = { total, inserted: summary.inserted, updated: summary.updated };
    } else {
      await client.query('BEGIN');
      try {
        counts = source === 'playlists' ? await upsertPlaylists(client, content)
          : source === 'banners' ? await upsertBanners(client, content)
            : await upsertNews(client, content);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }
    return { status: 'ok', ...counts, durationMs: Date.now() - started };
  } catch (error) {
    return { status: 'error', error: (error as Error).message.slice(0, 500), durationMs: Date.now() - started };
  } finally {
    client.release();
  }
}

const RUN_COLUMNS = `id_run AS id, origin, language, sources, status, results, error, started_at AS "startedAt", finished_at AS "finishedAt",
  (SELECT COALESCE(p.name, p.username) FROM iam.vw_user_profile p WHERE p.id_user = r.fk_id_user) AS "startedBy"`;

class KnowledgeService {
  /** Abre a execução e devolve o id; a gravação de cada fonte roda depois, em `execute`. */
  private async open(origin: Origin, sources: KnowledgeSource[], userId: string | null): Promise<number> {
    return transaction(async (client) => {
      await client.query(
        `UPDATE cosmetics.tb_knowledge_sync_run SET status = 'failed', finished_at = NOW(),
                error = COALESCE(error, 'Interrompida: o processo da API parou antes do fim.')
          WHERE status = 'running' AND started_at < NOW() - INTERVAL '${STALE_AFTER}'`,
      );
      try {
        const { rows: [run] } = await client.query<{ id_run: number }>(
          `INSERT INTO cosmetics.tb_knowledge_sync_run (origin, language, sources, fk_id_user) VALUES ($1, $2, $3, $4) RETURNING id_run`,
          [origin, FORTNITE_API_LANGUAGE, sources, userId],
        );
        return run.id_run;
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new HttpError(409, 'Já existe uma sincronização em andamento.');
        throw error;
      }
    });
  }

  private async execute(runId: number, sources: KnowledgeSource[]): Promise<void> {
    const results: Partial<Record<KnowledgeSource, SourceResult>> = {};
    for (const source of sources) {
      results[source] = await syncSource(source);
      await pool.query('UPDATE cosmetics.tb_knowledge_sync_run SET results = $2 WHERE id_run = $1', [runId, JSON.stringify(results)]);
    }
    // As skins novas viram cards do FortCards na hora.
    if (results.cosmetics?.status === 'ok') await fortcardsCatalog.sync().catch((error) => console.error('[FortCards] Não foi possível sincronizar os cards:', error));
    const failed = sources.filter((source) => results[source]?.status !== 'ok');
    const status = failed.length === 0 ? 'success' : failed.length === sources.length ? 'failed' : 'partial';
    await pool.query(
      `UPDATE cosmetics.tb_knowledge_sync_run SET status = $2, results = $3, finished_at = NOW(), error = $4 WHERE id_run = $1`,
      [runId, status, JSON.stringify(results), failed.length ? failed.map((source) => `${LABELS[source].label}: ${results[source]?.error}`).join(' | ') : null],
    );
    console.log(`[Base de conhecimento] Sincronização ${runId}: ${status}.`);
  }

  /** Pedida no painel: responde na hora e grava em segundo plano; a tela acompanha pelo estado. */
  async startManual(userId: string, requested?: string[]) {
    const sources = this.pickSources(requested);
    const runId = await this.open('manual', sources, userId);
    void this.execute(runId, sources).catch((error) => this.fail(runId, error));
    return this.getRun(runId);
  }

  /** Usada pelo agendamento diário; espera terminar. */
  async runScheduled(): Promise<void> {
    const runId = await this.open('schedule', [...KNOWLEDGE_SOURCES], null);
    await this.execute(runId, [...KNOWLEDGE_SOURCES]).catch((error) => this.fail(runId, error));
  }

  /** Uma execução que estava em andamento quando a API reiniciou nunca vai terminar. */
  async abandonInterrupted(): Promise<void> {
    await pool.query(
      `UPDATE cosmetics.tb_knowledge_sync_run SET status = 'failed', finished_at = NOW(),
              error = COALESCE(error, 'Interrompida: a API reiniciou antes do fim.')
        WHERE status = 'running'`,
    );
  }

  /** Execuções agendadas desde `since`, para o agendador decidir se ainda deve rodar hoje. */
  async scheduledSince(since: Date) {
    const { rows } = await pool.query<{ status: string; started_at: Date }>(
      `SELECT status, started_at FROM cosmetics.tb_knowledge_sync_run WHERE origin = 'schedule' AND started_at >= $1 ORDER BY started_at DESC`,
      [since],
    );
    return rows;
  }

  private async fail(runId: number, error: unknown) {
    console.error(`[Base de conhecimento] Sincronização ${runId} falhou:`, error);
    await pool.query(
      `UPDATE cosmetics.tb_knowledge_sync_run SET status = 'failed', finished_at = NOW(), error = $2 WHERE id_run = $1 AND status = 'running'`,
      [runId, String((error as Error)?.message ?? error).slice(0, 500)],
    ).catch(() => undefined);
  }

  private pickSources(requested?: string[]): KnowledgeSource[] {
    if (!requested?.length) return [...KNOWLEDGE_SOURCES];
    const valid = KNOWLEDGE_SOURCES.filter((source) => requested.includes(source));
    if (!valid.length) throw new HttpError(400, 'Escolha ao menos uma fonte válida.');
    return valid;
  }

  async getRun(runId: number) {
    const { rows: [run] } = await pool.query(`SELECT ${RUN_COLUMNS} FROM cosmetics.tb_knowledge_sync_run r WHERE id_run = $1`, [runId]);
    if (!run) throw new HttpError(404, 'Sincronização não encontrada.');
    return run;
  }

  async status() {
    const [counts, lastOk, runs] = await Promise.all([
      pool.query<{ cosmetics: number; cosmetics_images: number; playlists: number; playlists_images: number; banners: number; banners_images: number; news: number; news_images: number }>(
        `SELECT (SELECT COUNT(*)::int FROM cosmetics.tb_cosmetic) AS cosmetics,
                (SELECT COUNT(*)::int FROM cosmetics.tb_cosmetic WHERE COALESCE(icon_url, small_icon_url, featured_url) IS NOT NULL) AS cosmetics_images,
                (SELECT COUNT(*)::int FROM cosmetics.tb_playlist) AS playlists,
                (SELECT COUNT(*)::int FROM cosmetics.tb_playlist WHERE showcase_url IS NOT NULL) AS playlists_images,
                (SELECT COUNT(*)::int FROM cosmetics.tb_banner) AS banners,
                (SELECT COUNT(*)::int FROM cosmetics.tb_banner WHERE icon_url IS NOT NULL) AS banners_images,
                (SELECT COUNT(*)::int FROM cosmetics.tb_news_item) AS news,
                (SELECT COUNT(*)::int FROM cosmetics.tb_news_item WHERE image_url IS NOT NULL) AS news_images`,
      ),
      pool.query<{ source: KnowledgeSource; at: Date }>(
        `SELECT s.source, MAX(r.finished_at) AS at
           FROM cosmetics.tb_knowledge_sync_run r CROSS JOIN LATERAL jsonb_each(r.results) AS s(source, result)
          WHERE s.result->>'status' = 'ok' GROUP BY s.source`,
      ),
      pool.query(`SELECT ${RUN_COLUMNS} FROM cosmetics.tb_knowledge_sync_run r ORDER BY started_at DESC LIMIT 20`),
    ]);
    const count = counts.rows[0];
    const lastSync = new Map(lastOk.rows.map((row) => [row.source, row.at]));
    return {
      provider: 'Fortnite-API',
      language: FORTNITE_API_LANGUAGE,
      schedule: { enabled: schedulerEnabled(), time: '00:01 UTC', nextRunAt: nextDailyRun(new Date()).toISOString() },
      runningId: runs.rows.find((run) => run.status === 'running')?.id ?? null,
      sources: KNOWLEDGE_SOURCES.map((source) => ({
        source,
        label: LABELS[source].label,
        endpoint: LABELS[source].endpoint,
        total: count[source],
        withImage: count[`${source}_images` as keyof typeof count],
        lastSyncAt: lastSync.get(source) ?? null,
      })),
      runs: runs.rows,
    };
  }

  /** Imagens da base para o seletor de mídias. Temporadas são as telas de carregamento de cada capítulo/temporada. */
  async images(query: { source?: string; search?: string; chapter?: string | number; season?: string; page?: string | number; limit?: string | number }) {
    const source = query.source as KnowledgeImageSource;
    const size = Math.min(100, Math.max(1, Number(query.limit ?? 24)));
    const page = Math.max(1, Number(query.page ?? 1));
    const values: unknown[] = [query.search?.trim() || null];
    const matches = (columns: string) => `($1::text IS NULL OR POSITION(LOWER($1) IN LOWER(CONCAT_WS(' ', ${columns}))) > 0)`;
    let select: string;
    let from: string;
    let order: string;
    if (source === 'playlists') {
      select = `id_playlist::text AS id, COALESCE(name, game_id) AS name,
                COALESCE(sub_name, CASE WHEN is_limited_time THEN 'Tempo limitado' ELSE 'Modo de jogo' END) AS detail,
                COALESCE(mission_icon_url, showcase_url) AS "thumbnailUrl", showcase_url AS "imageUrl"`;
      from = `cosmetics.tb_playlist WHERE showcase_url IS NOT NULL AND ${matches('name, sub_name, game_id')}`;
      order = 'name, sub_name NULLS FIRST, id_playlist';
    } else if (source === 'banners') {
      select = `id_banner::text AS id, COALESCE(name, dev_name, game_id) AS name, COALESCE(dev_name, category) AS detail,
                COALESCE(small_icon_url, icon_url) AS "thumbnailUrl", icon_url AS "imageUrl"`;
      from = `cosmetics.tb_banner WHERE icon_url IS NOT NULL AND ${matches('name, dev_name, game_id')}`;
      order = 'intro_chapter DESC NULLS LAST, id_banner DESC';
    } else if (source === 'news') {
      select = `id_news::text AS id, COALESCE(title, tab_title, 'Notícia') AS name,
                (CASE mode WHEN 'stw' THEN 'Salve o Mundo · ' ELSE '' END) || to_char(first_seen_at AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YYYY') AS detail,
                COALESCE(tile_image_url, image_url) AS "thumbnailUrl", image_url AS "imageUrl"`;
      from = `cosmetics.tb_news_item WHERE image_url IS NOT NULL AND ${matches('title, tab_title, body')}`;
      order = 'first_seen_at DESC, id_news DESC';
    } else if (source === 'seasons') {
      const chapter = query.chapter === undefined || query.chapter === '' ? null : Number(query.chapter);
      values.push(Number.isInteger(chapter) ? chapter : null, query.season?.trim() || null);
      select = `c.id_cosmetic::text AS id, c.name, CONCAT_WS(' · ', 'Capítulo ' || c.intro_chapter, 'Temporada ' || c.intro_season) AS detail,
                COALESCE(c.small_icon_url, c.icon_url, c.featured_url) AS "thumbnailUrl", COALESCE(c.featured_url, c.icon_url, c.small_icon_url) AS "imageUrl"`;
      from = `cosmetics.tb_cosmetic c JOIN cosmetics.tb_cosmetic_type t ON t.id_type = c.fk_id_type
              WHERE t.code = 'loadingscreen' AND COALESCE(c.icon_url, c.featured_url, c.small_icon_url) IS NOT NULL AND ${matches('c.name')}
                AND ($2::int IS NULL OR c.intro_chapter = $2) AND ($3::text IS NULL OR c.intro_season = $3)`;
      order = 'c.intro_order DESC NULLS LAST, c.added_at DESC NULLS LAST, c.id_cosmetic DESC';
    } else {
      throw new HttpError(400, 'Fonte de imagens inválida.');
    }
    const [total, result] = await Promise.all([
      pool.query<{ total: number }>(`SELECT COUNT(*)::int AS total FROM ${from}`, values),
      pool.query(`SELECT ${select} FROM ${from} ORDER BY ${order} LIMIT $${values.length + 1} OFFSET $${values.length + 2}`, [...values, size, (page - 1) * size]),
    ]);
    return { data: result.rows.map((row) => ({ ...row, source })), pagination: { page, limit: size, total: total.rows[0].total } };
  }

  /** Capítulos e temporadas que têm telas de carregamento, da mais nova para a mais antiga. */
  async seasons() {
    const { rows } = await pool.query<{ chapter: number; season: string; total: number }>(
      `SELECT c.intro_chapter AS chapter, c.intro_season AS season, COUNT(*)::int AS total
         FROM cosmetics.tb_cosmetic c JOIN cosmetics.tb_cosmetic_type t ON t.id_type = c.fk_id_type
        WHERE t.code = 'loadingscreen' AND c.intro_chapter IS NOT NULL AND c.intro_season IS NOT NULL
        GROUP BY 1, 2 ORDER BY MAX(c.intro_order) DESC NULLS LAST, 1 DESC, 2 DESC`,
    );
    return rows.map((row) => ({ ...row, label: `Capítulo ${row.chapter} · Temporada ${row.season}` }));
  }

  /** Endereço e nome de uma imagem da base. Vem sempre do banco, nunca de quem pede. */
  async imageFor(source: KnowledgeImageSource, id: number): Promise<{ name: string; url: string | null }> {
    const queries: Record<KnowledgeImageSource, string> = {
      playlists: `SELECT COALESCE(name, game_id) AS name, showcase_url AS url FROM cosmetics.tb_playlist WHERE id_playlist = $1`,
      banners: `SELECT COALESCE(name, dev_name, game_id) AS name, icon_url AS url FROM cosmetics.tb_banner WHERE id_banner = $1`,
      news: `SELECT COALESCE(title, 'noticia') AS name, image_url AS url FROM cosmetics.tb_news_item WHERE id_news = $1`,
      seasons: `SELECT name, COALESCE(featured_url, icon_url, small_icon_url) AS url FROM cosmetics.tb_cosmetic WHERE id_cosmetic = $1`,
    };
    if (!queries[source]) throw new HttpError(400, 'Fonte de imagens inválida.');
    const { rows: [row] } = await pool.query<{ name: string; url: string | null }>(queries[source], [id]);
    if (!row) throw new HttpError(404, 'Imagem não encontrada na base de conhecimento.');
    return row;
  }
}

/** Ligado em produção; em desenvolvimento só com KNOWLEDGE_SYNC_SCHEDULE=on (o catálogo completo passa de 20 MB). */
export function schedulerEnabled(): boolean {
  const flag = process.env.KNOWLEDGE_SYNC_SCHEDULE?.trim().toLowerCase();
  if (flag === 'on' || flag === 'true' || flag === '1') return true;
  if (flag === 'off' || flag === 'false' || flag === '0') return false;
  return process.env.NODE_ENV === 'production';
}

export const knowledgeService = new KnowledgeService();
