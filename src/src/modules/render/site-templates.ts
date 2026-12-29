import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../../shared/http';

/** Lugares dos sites que mostram um desenho do Fabric. `fallback` é o modelo usado sem escolha; nulo é o desenho do próprio site. */
export const SITE_PLACES = {
  fortcards_card: { app: 'fortcards', botId: 'fortcards', baseCode: 'fortcards_card', fallback: null, name: 'Cards do FortCards' },
  elementario_combo: { app: 'elementario', botId: 'fortme', baseCode: 'skin_combo', fallback: 'skin_combo', name: 'Combos do Elementário' },
  elementario_collection: { app: 'elementario', botId: 'fortme', baseCode: 'elementario_collection', fallback: 'elementario_collection', name: 'Imagem da coleção do Elementário' },
} as const;
export type SitePlace = keyof typeof SITE_PLACES;
export interface PublishedTemplate { id: string; code: string; width: number; height: number; canvas: { objects?: unknown[] } }

const PUBLISHED = `SELECT v.id_version AS id, t.code, v.width, v.height, v.canvas_json AS canvas FROM bot_engine.tb_render_template t
  JOIN bot_engine.tb_render_template_version v ON v.id_version = t.fk_id_published_version`;
const COMBO: SitePlace = 'elementario_combo';

/** Versões no ar destes modelos de um bot, pelo código. */
export async function publishedTemplates(botId: string, codes: string[]): Promise<Map<string, PublishedTemplate>> {
  const result = await pool.query<PublishedTemplate>(`${PUBLISHED} WHERE t.fk_id_bot = $1 AND t.code = ANY($2::text[])`, [botId, codes]);
  return new Map(result.rows.map((template) => [template.code, template]));
}

/** Modelo que o site mostra agora. Um escolhido que deixou de existir volta ao padrão. */
export async function siteTemplate(place: SitePlace): Promise<PublishedTemplate | null> {
  const { botId, fallback } = SITE_PLACES[place];
  const chosen = (await pool.query('SELECT template_code AS code FROM bot_engine.tb_site_template WHERE place = $1', [place])).rows[0]?.code as string | undefined;
  const found = await publishedTemplates(botId, [chosen, fallback].filter((code): code is string => Boolean(code)));
  return (chosen && found.get(chosen)) || (fallback && found.get(fallback)) || null;
}

/** Os combos publicados são desenhados de novo aos poucos; até lá, a imagem atual continua no site. */
async function redrawCombos(): Promise<void> {
  await pool.query('UPDATE cosmetics.tb_combo SET needs_redraw = TRUE, image_attempts = 0 WHERE published_at IS NOT NULL AND image_url IS NOT NULL');
}

class SiteTemplatesService {
  async list() {
    const [chosen, templates, combos] = await Promise.all([
      pool.query('SELECT place, template_code AS code FROM bot_engine.tb_site_template'),
      pool.query(`SELECT t.id_template AS id, t.fk_id_bot AS "botId", t.code, t.name, COALESCE(t.base_code, t.code) AS "baseCode" FROM bot_engine.tb_render_template t
                  WHERE t.fk_id_published_version IS NOT NULL ORDER BY t.base_code IS NOT NULL, t.name`),
      pool.query('SELECT COUNT(*)::int AS total FROM cosmetics.tb_combo WHERE published_at IS NOT NULL AND hidden_at IS NULL AND (needs_redraw OR image_url IS NULL)'),
    ]);
    return (Object.entries(SITE_PLACES) as [SitePlace, typeof SITE_PLACES[SitePlace]][]).map(([place, { app, botId, baseCode, fallback, name }]) => {
      const options = templates.rows.filter((item) => item.botId === botId && item.baseCode === baseCode).map(({ id, code, name: label }) => ({ id, code, name: label }));
      const code = chosen.rows.find((row) => row.place === place)?.code ?? null;
      return {
        place, app, name, baseCode, botId, defaultName: options.find((item) => item.code === fallback)?.name ?? null,
        templateCode: options.some((item) => item.code === code) ? code : null, options, pending: place === COMBO ? combos.rows[0].total as number : 0,
      };
    });
  }

  async choose(place: string, templateCode: string | null, userId: string | null): Promise<void> {
    if (!Object.hasOwn(SITE_PLACES, place)) throw new HttpError(404, 'Este lugar do site não existe.');
    const { botId, baseCode } = SITE_PLACES[place as SitePlace];
    const before = await siteTemplate(place as SitePlace);
    if (templateCode) {
      const found = await pool.query(
        `SELECT fk_id_published_version IS NOT NULL AS "isPublished" FROM bot_engine.tb_render_template WHERE fk_id_bot = $1 AND code = $2 AND COALESCE(base_code, code) = $3`,
        [botId, templateCode, baseCode]);
      if (!found.rowCount) throw new HttpError(400, 'Este modelo não existe ou não serve para este lugar do site.');
      if (!found.rows[0].isPublished) throw new HttpError(409, 'Publique o modelo no Fabric antes de mostrá-lo no site.');
      await pool.query(
        `INSERT INTO bot_engine.tb_site_template (place, template_code, fk_id_updated_by) VALUES ($1, $2, $3)
         ON CONFLICT (place) DO UPDATE SET template_code = EXCLUDED.template_code, fk_id_updated_by = EXCLUDED.fk_id_updated_by, updated_at = NOW()`, [place, templateCode, userId]);
    } else await pool.query('DELETE FROM bot_engine.tb_site_template WHERE place = $1', [place]);
    if (place === COMBO && before?.id !== (await siteTemplate(COMBO))?.id) await redrawCombos();
  }

  /** Uma versão nova no ar também vale para os combos já publicados. Os cards conferem a versão sozinhos. */
  async onPublish(botId: string, code: string): Promise<void> {
    if (botId === SITE_PLACES[COMBO].botId && (await siteTemplate(COMBO))?.code === code) await redrawCombos();
  }

  /** Nome dos lugares que mostram este modelo, para não o excluir em uso. */
  async usedBy(botId: string, code: string): Promise<string[]> {
    const rows = (await pool.query('SELECT place FROM bot_engine.tb_site_template WHERE template_code = $1', [code])).rows as { place: SitePlace }[];
    return rows.map((row) => SITE_PLACES[row.place]).filter((place) => place?.botId === botId).map((place) => place.name);
  }
}

export const siteTemplatesService = new SiteTemplatesService();
