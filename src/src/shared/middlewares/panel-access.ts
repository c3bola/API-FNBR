import { NextFunction, Request, Response } from 'express';
import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../http';

/** O que a pessoa pode abrir no painel. SuperAdmin vê tudo; os demais, só o que foi liberado para eles. */
export interface PanelGrants { isOwner: boolean; permissions: string[]; bots: { id: string; category: string }[] }

/**
 * Quem pode chamar cada rota do painel. A primeira regra que combina decide e o que não está aqui fica só com o SuperAdmin.
 *   'x.y'      permissão da seção         '@bot'     acesso ao bot do endereço, do módulo ou do comando
 *   '@any'     qualquer liberação         '@owner'   só SuperAdmin
 *   '@<cat>'   algum bot desta categoria
 * As leituras com '@any' servem às listas de escolha usadas em várias telas.
 */
const RULES: [methods: string, path: RegExp, allowed: string[]][] = [
  ['GET', /^\/dashboard$/, ['dashboard.view']],
  ['GET', /^\/bots$/, ['@any']],
  ['GET', /^\/bots\/moderation$/, ['groups.view']],
  ['*', /^\/bots(\/[^/]+\/(copy-preview|activate))?$/, ['@owner']],
  ['*', /^\/(bots\/|modules|commands\/)/, ['@bot']],
  ['GET', /^\/dynamic-variables$/, ['@any']],
  ['GET', /^\/groups$/, ['@any']],
  ['*', /^\/groups(\/|$)/, ['groups.view']],
  ['*', /^\/members\/[^/]+\/access$/, ['@owner']],
  ['GET', /^\/members$/, ['members.view', 'vip.view', 'vip.payments', '@bots']],
  ['*', /^\/members(\/|$)/, ['members.view']],
  // Cada página do Clubinho tem a sua permissão. As leituras compartilhadas servem à lista de assinantes e ao registro de pagamentos.
  ['GET', /^\/(club-plans|club-benefits|vips)$/, ['vip.view', 'vip.plans', 'vip.payments', 'vip.cash', 'vip.promotions', 'vip.site']],
  ['*', /^\/club-(plans|benefits)(\/|$)/, ['vip.plans']],
  ['POST', /^\/vips\/payments$/, ['vip.view', 'vip.payments']],
  ['*', /^\/vips\/mp-(payments|accounts)(\/|$)/, ['vip.payments']],
  ['GET', /^\/vips\/cash\/config$/, ['vip.cash', 'vip.plans']],
  ['*', /^\/vips\/cash(\/|$)/, ['vip.cash']],
  ['*', /^\/vips\/promotions$/, ['vip.promotions']],
  ['*', /^\/vips\/site-page$/, ['vip.site']],
  ['*', /^\/vips(\/|$)/, ['vip.view']],
  ['*', /^\/announcements(\/|$)/, ['announcements.manage']],
  ['*', /^\/giveaways(\/|$)/, ['giveaways.view']],
  ['GET', /^\/contents\/supporter-codes$/, ['supporters.manage', 'elementario.manage', 'tools.fabric']],
  ['*', /^\/contents\/supporter-codes(\/|$)/, ['supporters.manage', 'elementario.manage']],
  ['*', /^\/contents\/supporter-(placements|bots)(\/|$)/, ['supporters.manage', 'elementario.manage']],
  ['*', /^\/contents\/skins(\/|$)/, ['elementario.manage', '@Engajamento']],
  ['GET', /^\/(contents(\/elementals\/[^/]+|\/covers)?|elemental-categories)$/,
    ['elementario.manage', 'elementario.catalog', 'elementario.covers', 'elementario.calendar', 'tools.fabric', '@Engajamento']],
  // Cada aba do Elementário tem a sua permissão; `elementario.manage` abre todas.
  ['*', /^\/contents\/combos(\/|$)/, ['elementario.combos', 'elementario.manage']],
  ['*', /^\/contents\/covers(\/|$)/, ['elementario.covers', 'elementario.manage']],
  ['*', /^\/elemental-(events|news)(\/|$)/, ['elementario.calendar', 'elementario.manage']],
  ['*', /^\/(contents|elemental-[a-z]+)(\/|$)/, ['elementario.catalog', 'elementario.manage']],
  ['GET', /^\/render-templates(\/|$)/, ['tools.fabric', '@bots']],
  ['*', /^\/render-templates(\/|$)/, ['tools.fabric']],
  // Enviar e escolher uma imagem serve a várias telas; renomear, trocar e excluir mexe no que é dos outros.
  ['*', /^\/render-assets(\/from-[a-z]+)?$/, ['@any']],
  ['*', /^\/render-assets\//, ['tools.media']],
  ['GET', /^\/cosmetics(\/|$)/, ['@any']],
  // Escolher um emoji serve a todo editor de texto; a lista é de quem cuida dela.
  ['GET', /^\/custom-emojis$/, ['@any']],
  ['*', /^\/custom-emojis(\/|$)/, ['tools.emojis']],
  ['*', /^\/tickets(\/|$)/, ['support.view']],
  ['*', /^\/extras(\/|$)/, ['support.view', '@Moderação']],
  ['GET', /^\/fortcards\/stories(\/\d+)?$/, ['vip.plans', 'fortcards.album', 'fortcards.album.fabric', '@Coleção de Cards']],
  ['PUT', /^\/fortcards\/stories\/\d+\/club$/, ['vip.plans', 'fortcards.album', 'fortcards.album.fabric', '@Coleção de Cards']],
  ['*', /^\/fortcards\/(stories|story-pages|story-audio)(\/|$)/, ['fortcards.album', 'fortcards.album.fabric', '@Coleção de Cards']],
  ['*', /^\/fortcards\/(effects|effect-rules|pack-animation)(\/|$)/, ['fortcards.effects', '@Coleção de Cards']],
  ['*', /^\/fortcards\/rarities(\/|$)/, ['fortcards.rarities', '@Coleção de Cards']],
  ['*', /^\/fortcards\/issues(\/|$)/, ['fortcards.issues', '@Coleção de Cards']],
  ['*', /^\/fortcards\/(notices|notice-settings)(\/|$)/, ['fortcards.notices', '@Coleção de Cards']],
  // O Fabric do álbum escolhe os cards nas mesmas listas da coleção.
  ['GET', /^\/fortcards\/(cards|seasons|groups)$/, ['vip.plans', 'fortcards.album', 'fortcards.album.fabric', '@Coleção de Cards']],
  // A central de planos do Clubinho reúne o que cada plano recebe no FortCards.
  ['*', /^\/fortcards\/(pack-cards|trade-limits|cards\/audience)$/, ['vip.plans', '@Coleção de Cards']],
  ['GET', /^\/fortcards\/audiences$/, ['vip.plans', '@Coleção de Cards']],
  ['*', /^\/fortcards(\/|$)/, ['@Coleção de Cards']],
  ['*', /^\/streamers(\/|$)/, ['streamers.manage']],
  ['*', /^\/game(s|-runs|-players|-audio)(\/|$)/, ['games.manage']],
  ['*', /^\/app-logos(\/|$)/, ['@owner']],
  ['*', /^\/site-templates(\/|$)/, ['tools.sites', 'tools.fabric']],
  ['*', /^\/awards(\/|$)/, ['awards.manage']],
  // Imagens da base de conhecimento: qualquer tela com seletor de mídias, como o catálogo de cosméticos.
  ['GET', /^\/knowledge\/(images|seasons)$/, ['@any']],
  ['*', /^\/knowledge\/sync(\/|$)/, ['tools.knowledge']],
  ['GET', /^\/audit\//, ['audit.view']],
  ['*', /^\/audit(\/|$)/, ['@owner']],
  ['*', /^\/patch-notes(\/|$)/, ['@owner']],
  ['GET', /^\/metrics(\/|$)/, ['metrics.view']],
  ['*', /^\/(lojarl|lojafortnite)(\/|$)/, ['@bot']],
];

/** Regra de uma rota. O teste de contrato usa isto para garantir que nenhuma ficou sem regra. */
export function panelRule(method: string, path: string): string[] | null {
  return RULES.find(([methods, pattern]) => (methods === '*' || methods === method.toUpperCase()) && pattern.test(path))?.[2] ?? null;
}

export async function panelGrants(userId: string): Promise<PanelGrants | null> {
  const result = await pool.query(
    `SELECT r.is_owner AS "isOwner",
            ARRAY(SELECT p.code::text FROM iam.tb_user_permission g JOIN iam.tb_permission p ON p.id_permission = g.fk_id_permission
                  WHERE g.fk_id_user = u.id_user AND g.target_type = 'global') AS permissions,
            (SELECT COALESCE(json_agg(json_build_object('id', b.id_bot, 'category', b.category)), '[]'::json) FROM bot_engine.tb_bot b
             WHERE b.is_active AND EXISTS (
               SELECT 1 FROM iam.tb_user_permission g JOIN iam.tb_permission p ON p.id_permission = g.fk_id_permission AND p.code = 'bots.manage'
               WHERE g.fk_id_user = u.id_user AND g.target_type = 'bot' AND g.target_id = b.id_bot)) AS bots
     FROM iam.tb_user u JOIN iam.tb_role r ON r.id_role = u.fk_id_role WHERE u.id_user = $1 AND u.status = 'active' AND r.is_admin`, [userId]);
  return result.rows[0] ?? null;
}

/** Bot dono do recurso pedido em /bots, /modules ou /commands. */
async function targetBot(path: string, request: Request): Promise<string | null> {
  const [, name, id] = path.split('/');
  const resource = name.toLowerCase();
  if (resource === 'bots') return decodeURIComponent(id);
  // As rotas da loja levam o bot na consulta: quem cuida só de uma cópia não mexe no original.
  if (!id || resource === 'lojarl' || resource === 'lojafortnite') return String(request.query.botId ?? request.body?.botId ?? '') || null;
  if (!/^\d{1,9}$/.test(id)) return null;
  const result = await pool.query(resource === 'modules'
    ? 'SELECT fk_id_bot AS bot FROM bot_engine.tb_module WHERE id_module = $1'
    : 'SELECT m.fk_id_bot AS bot FROM bot_engine.tb_command c JOIN bot_engine.tb_module m ON m.id_module = c.fk_id_module WHERE c.id_command = $1', [id]);
  return result.rows[0]?.bot ?? null;
}

async function isAllowed(rule: string[], grants: PanelGrants, path: string, request: Request): Promise<boolean> {
  for (const item of rule) {
    if (item === '@owner') continue;
    if (item === '@any') { if (grants.permissions.length || grants.bots.length) return true; continue; }
    if (item === '@bots') { if (grants.bots.length) return true; continue; }
    if (item === '@bot') {
      const botId = await targetBot(path, request);
      if (grants.bots.some((bot) => bot.id === botId)) return true;
      continue;
    }
    if (item.startsWith('@') ? grants.bots.some((bot) => bot.category === item.slice(1)) : grants.permissions.includes(item)) return true;
  }
  return false;
}

/** Vem depois do adminAuth e da leitura do corpo: criar um módulo informa o bot nele. */
export function panelAccess(prefixes: string[]) {
  return async (request: Request, _response: Response, next: NextFunction): Promise<void> => {
    try {
      const path = request.path.replace(/^\/api\/v1/i, '').replace(/(.)\/+$/, '$1');
      // O Express ignora maiúsculas nas rotas; as regras precisam ignorar também.
      const normalized = path.toLowerCase();
      if (!prefixes.some((prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`))) return next();
      const grants = Reflect.get(request, 'panelGrants') as PanelGrants | undefined;
      if (!grants) throw new HttpError(403, 'Acesso restrito a administradores.');
      if (grants.isOwner) return next();
      const rule = panelRule(request.method === 'HEAD' ? 'GET' : request.method, normalized);
      if (!rule || !await isAllowed(rule, grants, path, request)) {
        throw new HttpError(403, 'Esta parte do painel não foi liberada para você. Peça a um SuperAdmin.');
      }
      next();
    } catch (error) {
      next(error);
    }
  };
}
