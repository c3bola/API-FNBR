import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { drawAwardsCard } from './awards.card';

/**
 * Categorias com `nominee_source = 'year_skins'` não têm cadastro: os indicados são todos os trajes do catálogo
 * lançados no ano do evento, e a imagem de cada um é o card do FNBR Awards desenhado pelo Fabric.
 *
 * Lançado no ano = `released_at`, ou na falta dele `added_at` (quando a Fortnite-API recebeu o item), no fuso de Brasília.
 * Estilos LEGO e variantes (`fk_id_parent`) e itens sem arte ficam de fora.
 */
const YEAR_SKINS_SQL = `
  SELECT c.id_cosmetic, c.name,
         ROW_NUMBER() OVER (ORDER BY c.intro_order ASC NULLS LAST, COALESCE(c.released_at, c.added_at) ASC, c.name ASC)::int AS position
    FROM cosmetics.tb_cosmetic c
    JOIN cosmetics.tb_cosmetic_type t ON t.id_type = c.fk_id_type
    JOIN cosmetics.tb_cosmetic_family f ON f.id_family = c.fk_id_family
   WHERE f.code = 'br' AND t.code = 'outfit' AND c.fk_id_parent IS NULL
     AND COALESCE(c.featured_url, c.icon_url, c.small_icon_url) IS NOT NULL
     AND EXTRACT(YEAR FROM COALESCE(c.released_at, c.added_at) AT TIME ZONE 'America/Sao_Paulo') = $1`;

/** Só edições ainda em preparação ou abertas mudam: uma votação encerrada guarda a lista com que foi votada. */
const LIVE_EVENT = `e.status IN ('draft', 'open')`;

export interface YearSkinsSync { added: number; removed: number; total: number }

/** "Capítulo 6 · Temporada 1" a partir da introdução do catálogo; null quando o item não informa. */
export function seasonLabel(chapter: number | null | undefined, season: string | null | undefined): string | null {
  const s = (season ?? '').trim();
  if (!chapter && !s) return null;
  if (!s) return `Capítulo ${chapter}`;
  if (!chapter) return /^\d+$/.test(s) ? `Temporada ${s}` : s;
  return /^\d+$/.test(s) ? `Capítulo ${chapter} · Temporada ${s}` : `Capítulo ${chapter} · ${s}`;
}

/**
 * Deixa os indicados da categoria iguais aos trajes do ano. Repetível.
 * Um indicado que já recebeu voto nunca é apagado, mesmo que tenha saído da lista; um indicado cadastrado à mão com o
 * mesmo nome de um traje passa a ser esse traje, para os votos dados a ele continuarem valendo.
 */
export async function syncYearSkins(categoryId: number): Promise<YearSkinsSync> {
  return transaction(async (client) => {
    const { rows: [category] } = await client.query<{ year: number; source: string; live: boolean }>(
      `SELECT e.year, c.nominee_source AS source, ${LIVE_EVENT} AS live
         FROM fnbrawards.tb_category c JOIN fnbrawards.tb_event e ON e.id_event = c.fk_id_event
        WHERE c.id_category = $1
          FOR UPDATE OF c`,
      [categoryId],
    );
    if (!category) throw new HttpError(404, 'Categoria não encontrada.');
    if (category.source !== 'year_skins') throw new HttpError(409, 'Esta categoria tem indicados cadastrados à mão.');
    if (!category.live) throw new HttpError(409, 'A votação desta edição foi encerrada: a lista de skins não muda mais.');

    await client.query(`CREATE TEMP TABLE awards_year_skins ON COMMIT DROP AS ${YEAR_SKINS_SQL}`, [category.year]);

    // Indicados à mão com o nome de um traje do ano viram esse traje (o primeiro do ano com aquele nome).
    // Dois indicados com o mesmo nome: fica com o traje o mais votado; o outro segue a regra de baixo.
    await client.query(
      `UPDATE fnbrawards.tb_nominee n
          SET fk_id_cosmetic = m.id_cosmetic, updated_at = CURRENT_TIMESTAMP
         FROM (
           SELECT DISTINCT ON (s.id_cosmetic) x.id_nominee, s.id_cosmetic
             FROM fnbrawards.tb_nominee x
             JOIN (SELECT DISTINCT ON (LOWER(name)) id_cosmetic, name, position FROM awards_year_skins ORDER BY LOWER(name), position) s
               ON LOWER(BTRIM(x.name)) = LOWER(s.name)
            WHERE x.fk_id_category = $1 AND x.fk_id_cosmetic IS NULL
              AND NOT EXISTS (SELECT 1 FROM fnbrawards.tb_nominee o WHERE o.fk_id_category = $1 AND o.fk_id_cosmetic = s.id_cosmetic)
            ORDER BY s.id_cosmetic,
                     x.legacy_votes + (SELECT COUNT(*) FROM fnbrawards.tb_vote v WHERE v.fk_id_nominee = x.id_nominee) DESC,
                     x.id_nominee
         ) m
        WHERE n.id_nominee = m.id_nominee`,
      [categoryId],
    );

    const removed = await client.query(
      `DELETE FROM fnbrawards.tb_nominee n
        WHERE n.fk_id_category = $1
          AND (n.fk_id_cosmetic IS NULL OR n.fk_id_cosmetic NOT IN (SELECT id_cosmetic FROM awards_year_skins))
          AND NOT EXISTS (SELECT 1 FROM fnbrawards.tb_vote v WHERE v.fk_id_nominee = n.id_nominee)
          AND n.legacy_votes = 0`,
      [categoryId],
    );

    const added = await client.query(
      `INSERT INTO fnbrawards.tb_nominee (fk_id_category, slug, name, fk_id_cosmetic, sort_order)
       SELECT $1, 'skin-' || s.id_cosmetic, LEFT(s.name, 180), s.id_cosmetic, s.position
         FROM awards_year_skins s
        WHERE NOT EXISTS (SELECT 1 FROM fnbrawards.tb_nominee n WHERE n.fk_id_category = $1 AND n.fk_id_cosmetic = s.id_cosmetic)
       ON CONFLICT DO NOTHING`,
      [categoryId],
    );

    // O nome e a ordem seguem o catálogo; o grupo do cadastro antigo sai, senão o site separa o indicado dos outros.
    const total = await client.query(
      `UPDATE fnbrawards.tb_nominee n
          SET name = LEFT(s.name, 180), sort_order = s.position, group_label = NULL, updated_at = CURRENT_TIMESTAMP
         FROM awards_year_skins s
        WHERE n.fk_id_category = $1 AND n.fk_id_cosmetic = s.id_cosmetic`,
      [categoryId],
    );

    return { added: added.rowCount ?? 0, removed: removed.rowCount ?? 0, total: total.rowCount ?? 0 };
  });
}

/** Sincroniza todas as categorias automáticas de edições em preparação ou abertas. */
export async function syncAllYearSkins(): Promise<void> {
  const { rows } = await pool.query<{ id_category: number }>(
    `SELECT c.id_category FROM fnbrawards.tb_category c JOIN fnbrawards.tb_event e ON e.id_event = c.fk_id_event
      WHERE c.nominee_source = 'year_skins' AND ${LIVE_EVENT}`,
  );
  for (const row of rows) await syncYearSkins(row.id_category);
}

/**
 * Desenha os cards que faltam, um por vez: indicados ainda sem imagem e os desenhados por uma versão do modelo que
 * não é mais a publicada. Para no primeiro erro do serviço de desenho (worker desligado, modelo não publicado) e tenta
 * de novo na próxima rodada. Devolve quantos desenhou.
 */
export async function drawPendingSkinCards(limit = 50): Promise<number> {
  const { rows } = await pool.query<{ id_nominee: number; fk_id_cosmetic: number }>(
    `SELECT n.id_nominee, n.fk_id_cosmetic
       FROM fnbrawards.tb_nominee n
       JOIN fnbrawards.tb_category c ON c.id_category = n.fk_id_category
       JOIN fnbrawards.tb_event e ON e.id_event = c.fk_id_event
       LEFT JOIN bot_engine.tb_render_asset a
              ON '/uploads/assets/' || a.id_asset = n.media_url
       LEFT JOIN bot_engine.tb_render_template t ON t.fk_id_bot = 'fortme' AND t.code = 'awards_skin'
      WHERE c.nominee_source = 'year_skins' AND ${LIVE_EVENT} AND n.fk_id_cosmetic IS NOT NULL
        AND (n.media_type <> 'image' OR a.fk_id_template_version IS DISTINCT FROM t.fk_id_published_version)
      ORDER BY (n.media_type <> 'image') DESC, c.id_category, n.sort_order
      LIMIT $1`,
    [limit],
  );
  let drawn = 0;
  for (const row of rows) {
    let card;
    try {
      card = await drawAwardsCard(row.fk_id_cosmetic, null);
    } catch (error) {
      // Sem worker ou sem modelo publicado nada vai dar certo nesta rodada; um item com problema não segura os outros.
      if (error instanceof HttpError && (error.statusCode === 503 || /modelo/i.test(error.message))) throw error;
      warn(error);
      continue;
    }
    await pool.query(
      `UPDATE fnbrawards.tb_nominee SET media_type = 'image', media_url = $2, media_caption = NULL, updated_at = CURRENT_TIMESTAMP
        WHERE id_nominee = $1`,
      [row.id_nominee, card.url],
    );
    drawn++;
  }
  return drawn;
}

let timer: NodeJS.Timeout | null = null;
let running = false;
let lastSync = 0;
const SYNC_EVERY_MS = 6 * 60 * 60 * 1000;
const warn = (error: unknown) => console.warn('[Awards] Skins do ano:', error instanceof Error ? error.message : error);

async function tick(): Promise<void> {
  if (Date.now() - lastSync >= SYNC_EVERY_MS) {
    await syncAllYearSkins();
    lastSync = Date.now();
  }
  // Uma rodada desenha até 50; a próxima continua de onde parou.
  await drawPendingSkinCards();
}

/** Roda já e depois a cada minuto: a lista é revista a cada 6 horas e os cards que faltam são desenhados. */
export function startAwardsSkins(): void {
  const run = () => {
    if (running) return;
    running = true;
    void tick().catch(warn).finally(() => { running = false; });
  };
  timer ??= setInterval(run, 60_000).unref();
  setTimeout(run, 5_000).unref();
}

/** Uma categoria acabou de virar automática ou foi sincronizada à mão: desenha os cards sem esperar o minuto. */
export function kickAwardsSkins(): void {
  if (running) return;
  running = true;
  void drawPendingSkinCards().catch(warn).finally(() => { running = false; });
}

export function stopAwardsSkins(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
