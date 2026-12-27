import { Router } from 'express';
import { pool } from '../../infra/database/postgres.config';
import { HttpError, route } from '../../shared/http';
import { currentUserId } from '../../shared/middlewares/admin.middleware';
import { resolveImageField } from '../../shared/storage/image-store';

/** Quem usa o logo da comunidade, que vem dentro do próprio aplicativo, responde nulo. */
const APPS = ['panel', 'elementario', 'fortcards'] as const;
type App = typeof APPS[number];

async function logos(): Promise<Record<App, string | null>> {
  const result = await pool.query<{ app: App; url: string }>('SELECT app, image_url AS url FROM community.tb_app_logo');
  const saved = new Map(result.rows.map(({ app, url }) => [app, url]));
  return Object.fromEntries(APPS.map((app) => [app, saved.get(app) ?? null])) as Record<App, string | null>;
}

async function saveLogo(app: string, image: string | null, userId: string | null) {
  if (!(APPS as readonly string[]).includes(app)) throw new HttpError(404, 'Aplicativo não encontrado.');
  const url = await resolveImageField(image, userId);
  if (url) {
    await pool.query(
      `INSERT INTO community.tb_app_logo (app, image_url, fk_id_updated_by) VALUES ($1, $2, $3)
       ON CONFLICT (app) DO UPDATE SET image_url = EXCLUDED.image_url, fk_id_updated_by = EXCLUDED.fk_id_updated_by, updated_at = NOW()`, [app, url, userId]);
  } else await pool.query('DELETE FROM community.tb_app_logo WHERE app = $1', [app]);
  return logos();
}

const brandRoutes = Router();
/** Pública: os sites e a tela de login do painel mostram o logo antes de qualquer login. */
brandRoutes.get('/elementario/app-logos', route(() => logos()));
brandRoutes.put('/app-logos/:app', route((request) => saveLogo(request.params.app, request.body.imageUrl, currentUserId(request))));

export { brandRoutes };
