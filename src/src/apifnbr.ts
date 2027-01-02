import express, { Application, Request, Response, NextFunction } from 'express';
import helmet from 'helmet';
import { pool } from './infra/database/postgres.config';
import { authRoutes } from './modules/auth/auth.routes';
import { groupsRoutes } from './modules/groups/groups.routes';
import { botsRoutes } from './modules/bots/bots.routes';
import { botRuntimeRoutes } from './modules/bot-runtime/bot-runtime.routes';
import { announcementsRoutes } from './modules/announcements/announcements.routes';
import { cosmeticsRoutes } from './modules/cosmetics/cosmetics.routes';
import { contentsRoutes } from './modules/contents/contents.routes';
import { elementarioRoutes } from './modules/elementario/elementario.routes';
import { fortcardsRoutes } from './modules/fortcards/fortcards.routes';
import { fortcardsSiteRoutes } from './modules/fortcards/fortcards.site.routes';
import { giveawaysRoutes } from './modules/giveaways/giveaways.routes';
import { membersRoutes } from './modules/members/members.routes';
import { renderRoutes } from './modules/render/render.routes';
import { siteTemplatesRoutes } from './modules/render/site-templates.routes';
import { supportRoutes } from './modules/support/support.routes';
import { vipsRoutes } from './modules/vips/vips.routes';
import { clubSiteRoutes } from './modules/vips/club-site.routes';
import { mercadoPagoWebhookRoutes } from './modules/mercado-pago/mercado-pago.routes';
import { resourcesRoutes } from './modules/resources/resources.routes';
import { customEmojisRoutes } from './modules/resources/custom-emojis.routes';
import { analyticsRoutes } from './modules/analytics/analytics.routes';
import { awardsRoutes } from './modules/awards/awards.routes';
import { lojafortniteRoutes } from './modules/lojafortnite/lojafortnite.routes';
import { lojarlRoutes } from './modules/lojarl/lojarl.routes';
import { auditTrail } from './modules/audit/audit.middleware';
import { auditRoutes } from './modules/audit/audit.routes';
import { metricsRoutes } from './modules/metrics/metrics.routes';
import { patchNotesRoutes } from './modules/patch-notes/patch-notes.routes';
import { gamesRoutes } from './modules/games/games.routes';
import { twitchRoutes, twitchWebhookRoutes } from './modules/twitch/twitch.routes';
import { brandRoutes } from './modules/brand/brand.routes';
import { knowledgeRoutes } from './modules/knowledge/knowledge.routes';
import { adminAuth, memberAuth } from './shared/middlewares/admin.middleware';
import { authMiddleware } from './shared/middlewares/auth.middleware';
import { panelAccess } from './shared/middlewares/panel-access';
import { contractErrors, contractValidation } from './shared/middlewares/contract.middleware';
import path from 'path';
import { corsPolicy } from './shared/cors-origins';
import { findAssetFile, uploadsDirectory } from './shared/storage/image-store';
import { HttpError } from './shared/http';
import { appVersion } from './shared/version';
import { fortmeServiceAuth } from './modules/fortme/fortme.auth';
import { recordMalformedReplayDiagnostic } from './modules/replays/replays.repository';
import { replayContainerRoutes, replayDiagnosticsRoutes } from './modules/replays/replay-diagnostics.routes';

const app: Application = express();
// O Express 5 passou a ler a query com o parser "simple"; os clientes e o contrato foram feitos com o "extended" (qs) do Express 4.
app.set('query parser', 'extended');

/** Tudo o que o painel administra. Rotas novas do painel precisam entrar aqui para exigir login e validar o contrato, e em panel-access.ts. */
export const PANEL_PREFIXES = [
  '/dashboard', '/bots', '/modules', '/commands', '/dynamic-variables', '/groups', '/members', '/vips', '/club-plans', '/club-benefits', '/announcements', '/giveaways',
  '/contents', '/elemental-categories', '/elemental-seasons', '/elemental-variants', '/elemental-schedules', '/elemental-news', '/elemental-events', '/render-templates', '/render-assets', '/tickets', '/extras', '/cosmetics', '/awards', '/knowledge',
  '/fortcards', '/app-logos', '/site-templates', '/lojarl', '/lojafortnite', '/audit', '/metrics', '/patch-notes', '/streamers', '/games', '/game-runs', '/game-players', '/game-audio', '/custom-emojis',
];
/** Operações do bot_gateway e do deploy (`/deploy-notes`), com o token de serviço. */
export const SERVICE_PREFIXES = ['/deploy-notes', '/bot-runtime', '/bot-deliveries', '/fortcards-bot', '/lojarl-bot', '/lojafortnite-bot', '/bot-games'];
/** Site Elementário: a leitura é pública; só o que está em `/me` exige login, de qualquer conta ativa. */
export const SITE_PREFIX = '/elementario';
/** Site FNBR Awards: a leitura é pública; só `/me` exige login, de qualquer conta ativa. */
export const AWARDS_SITE_PREFIX = '/fnbrawards';
/** Site fortcards.me: a leitura é pública; só `/me` exige login, de qualquer conta ativa. */
export const FORTCARDS_SITE_PREFIX = '/fortcards-site';
/** Página do Clubinho dos dois sites: a leitura é pública; só `/me` exige login, de qualquer conta ativa. */
export const CLUB_SITE_PREFIX = '/clubinho';

app.use(helmet({
  crossOriginResourcePolicy: false, 
}));
app.use(corsPolicy);

app.use('/api/v1/replay-files', authMiddleware);
app.use('/api/v1/matches/:match_id/processing-attempts', authMiddleware);
app.use(['/fortme', ...SERVICE_PREFIXES].map((prefix) => `/api/v1${prefix}`), fortmeServiceAuth);
app.use(PANEL_PREFIXES.map((prefix) => `/api/v1${prefix}`), adminAuth);
app.use(`/api/v1${SITE_PREFIX}/me`, memberAuth);
app.use(`/api/v1${AWARDS_SITE_PREFIX}/me`, memberAuth);
app.use(`/api/v1${FORTCARDS_SITE_PREFIX}/me`, memberAuth);
app.use(`/api/v1${CLUB_SITE_PREFIX}/me`, memberAuth);

app.use(express.json({
  limit: '50mb',
  verify: (request, _response, body) => {
    const url = request.url ?? '';
    const isReplayIngestion = request.method === 'POST'
      && /^\/api\/v1\/replay-files\/[a-f0-9]{64}\/processing-attempts(?:\?|$)/.test(url);
    // A assinatura do webhook da Twitch é conferida sobre os bytes recebidos.
    const isSigned = request.method === 'POST' && /^\/api\/v1\/webhooks\/twitch(?:\?|$)/.test(url);
    if ((isReplayIngestion || isSigned) && !Reflect.set(request, 'rawBody', Buffer.from(body))) {
      throw new Error('Request body could not be preserved.');
    }
  },
}));
app.use(express.urlencoded({ limit: '50mb', extended: true }));
// No Express 5, `req.body` fica `undefined` quando nenhum parser lê o corpo; as rotas esperam `{}`, como no Express 4.
app.use((request: Request, _response: Response, next: NextFunction) => {
  if (request.body === undefined) request.body = {};
  next();
});


app.get('/uploads/assets/:id', (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
  findAssetFile(req.params.id).then((asset) => {
    if (!asset) { res.status(404).end(); return; }
    // O conteúdo de um asset nunca muda: um arquivo diferente recebe outro ID.
    res.sendFile(asset.file, { headers: { 'content-type': asset.mimeType }, maxAge: '365d', immutable: true });
  }).catch(next);
});
// Fundos, molduras e degradês de cada raridade: vêm com a API, não do painel.
app.use('/uploads/rarities', express.static(path.join(__dirname, '..', 'public', 'rarities'), { maxAge: '7d' }));
// O troféu do FNBR Awards, usado no card dos indicados.
app.use('/uploads/awards', express.static(path.join(__dirname, '..', 'public', 'awards'), { maxAge: '7d' }));
// Ícones de origem e arte das trocas do FortCards.
app.use('/uploads/fortcards', express.static(path.join(__dirname, '..', 'public', 'fortcards'), { maxAge: '7d' }));
// Cabeçalho e brilhos das imagens da loja do Rocket League.
app.use('/uploads/lojarl', express.static(path.join(__dirname, '..', 'public', 'lojarl'), { maxAge: '7d' }));
// Fundo e artes de cada tema na imagem da coleção do Elementário.
app.use('/uploads/elementario', express.static(path.join(__dirname, '..', 'public', 'elementario'), { maxAge: '7d' }));
// Personagens, cenários e sons originais dos jogos do Elementário.
app.use('/uploads/games', express.static(path.join(__dirname, '..', 'public', 'games'), { maxAge: '7d' }));
app.use('/uploads/lojafortnite', express.static(path.join(__dirname, '..', 'public', 'lojafortnite'), { maxAge: '7d' }));
// Páginas prontas e sons dos álbuns: o nome é o hash do conteúdo, que por isso nunca muda.
for (const folder of ['album', 'audio', 'cards']) app.use(`/uploads/${folder}`, express.static(path.join(uploadsDirectory(), folder), { maxAge: '365d', immutable: true }));
app.use('/uploads', express.static(uploadsDirectory()));

app.get('/health', async (_req: Request, res: Response) => {
  try {
    await pool.query('SELECT 1');
    res.status(200).json({ status: 'UP', ...appVersion, database: 'ok', timestamp: new Date().toISOString() });
  } catch {
    res.status(503).json({ status: 'DOWN', ...appVersion, database: 'unavailable', timestamp: new Date().toISOString() });
  }
});

// ============================================================================
// INJEÇÃO DE ROTAS DA API
// ============================================================================
app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/analytics', analyticsRoutes);
app.use('/api/v1/webhooks', mercadoPagoWebhookRoutes, twitchWebhookRoutes);
app.use('/api/v1/admin/replays', replayDiagnosticsRoutes);
app.use('/api/v1/matches', replayContainerRoutes);
app.use(panelAccess(PANEL_PREFIXES));
app.use(contractValidation([...PANEL_PREFIXES, ...SERVICE_PREFIXES, SITE_PREFIX, AWARDS_SITE_PREFIX, FORTCARDS_SITE_PREFIX, CLUB_SITE_PREFIX]));
// Depois do acesso e do contrato: só o que foi aceito entra na auditoria.
app.use(auditTrail);
app.use('/api/v1', botsRoutes, resourcesRoutes, customEmojisRoutes, cosmeticsRoutes, groupsRoutes, membersRoutes, vipsRoutes, clubSiteRoutes, announcementsRoutes, giveawaysRoutes,
  contentsRoutes, renderRoutes, supportRoutes, botRuntimeRoutes, elementarioRoutes, awardsRoutes, knowledgeRoutes, fortcardsRoutes, fortcardsSiteRoutes, brandRoutes, siteTemplatesRoutes, lojarlRoutes, lojafortniteRoutes, auditRoutes, metricsRoutes, patchNotesRoutes, twitchRoutes, gamesRoutes);

app.use(contractErrors);
app.use(async (err: Error, req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof HttpError) {
    res.status(err.statusCode).json(err.toJSON());
    return;
  }
  const constraint = databaseConflict(err);
  if (constraint) {
    res.status(constraint.statusCode).json(constraint.toJSON());
    return;
  }
  const isJsonParseError = typeof err === 'object'
    && err !== null
    && 'type' in err
    && err.type === 'entity.parse.failed';
  const isTooLarge = typeof err === 'object'
    && err !== null
    && 'type' in err
    && err.type === 'entity.too.large';
  const statusCode = isJsonParseError ? 400 : isTooLarge ? 413 : 500;
  const message = isJsonParseError
    ? 'Invalid JSON request body.'
    : isTooLarge ? 'Request body exceeds the maximum permitted size.' : 'Internal server error.';

  if (isJsonParseError) {
    try {
      await persistMalformedReplay(req);
    } catch (diagnosticError) {
      console.error('[Replay] Malformed request diagnostic could not be persisted.', {
        errorName: diagnosticError instanceof Error ? diagnosticError.name : 'UnknownError',
      });
    }
  }

  console.error('[Error] Unhandled request error.', {
    errorName: err instanceof Error ? err.name : 'UnknownError',
    // A mensagem pode conter dados pessoais; só aparece no ambiente local.
    ...(process.env.NODE_ENV === 'development' ? { detail: err instanceof Error ? err.message : err } : {}),
  });
  res.status(statusCode).json({
    statusCode,
    message,
    error: isJsonParseError ? 'Bad Request' : isTooLarge ? 'Payload Too Large' : 'Internal Server Error',
  });
});

/** Violações de integridade causadas por dados do cliente, e não por falha do servidor. */
function databaseConflict(error: unknown): HttpError | null {
  const code = typeof error === 'object' && error !== null ? Reflect.get(error, 'code') : null;
  if (code === '23505') return new HttpError(409, 'Já existe um registro com estes dados.');
  if (code === '23503') return new HttpError(409, 'A operação usa um registro que não existe ou que ainda está em uso.');
  if (code === '22P02' || code === '22007' || code === '22008') return new HttpError(400, 'Há um dado em formato inválido.');
  return null;
}

async function persistMalformedReplay(request: Request): Promise<void> {
  const match = /^\/api\/v1\/replay-files\/([a-f0-9]{64})\/processing-attempts$/.exec(request.path);
  const rawBody = Reflect.get(request, 'rawBody');
  if (!match || !Buffer.isBuffer(rawBody) || rawBody.length === 0 || rawBody.length > 1024 * 1024) return;
  const applicationIdHeader = request.get('x-application-id');
  const idempotencyHeader = request.get('idempotency-key');
  await recordMalformedReplayDiagnostic(
    match[1],
    rawBody,
    applicationIdHeader && applicationIdHeader.length <= 150 ? applicationIdHeader : null,
    idempotencyHeader && idempotencyHeader.length <= 200 ? idempotencyHeader : null,
  );
}

export default app;
