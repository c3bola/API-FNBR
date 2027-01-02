export type AuditArea = 'bots' | 'groups' | 'members' | 'vip' | 'announcements' | 'giveaways' | 'support' | 'elementario' | 'supporters' | 'awards' | 'fortcards' | 'stores' | 'images' | 'games' | 'system';

export const AREAS: Record<AuditArea, string> = {
  bots: 'Bots e comandos', groups: 'Grupos', members: 'Membros e punições', vip: 'Clubinho', announcements: 'Avisos', giveaways: 'Sorteios', support: 'Atendimento',
  elementario: 'Elementário', supporters: 'Apoiadores', awards: 'FNBR Awards', fortcards: 'FortCards', stores: 'Bots de loja', images: 'Fabric, mídias e sites', games: 'Jogos', system: 'Sistema',
};

/** Consulta do estado de um item: devolve `name` e `state`. Os parâmetros são os da rota; `=valor` é fixo e `?nome` vem da consulta ou do corpo. */
export interface AuditTarget { sql: string; params: string[] }
export interface AuditRule {
  method: string; path: string; area: AuditArea; summary: string; target?: AuditTarget;
  /** Campo do corpo com quem agiu, nas rotas do gateway. Sem ele no corpo, foi o próprio bot e nada é registrado. */
  actor?: string;
  /** Campos sem os quais a chamada é rotina do bot, e não uma mudança. */
  onlyWith?: string[];
}

const row = (table: string, key: string, name: string, param: string): AuditTarget =>
  ({ sql: `SELECT (${name})::text AS name, to_jsonb(t) AS state FROM ${table} t WHERE t.${key}::text = $1`, params: [param] });

const BOT = (param = 'botId') => row('bot_engine.tb_bot', 'id_bot', 't.name', param);
const FORTCARDS = BOT('=fortcards');
const EMOJI = row('bot_engine.tb_custom_emoji', 'id_emoji', 'COALESCE(t.title, t.emoji)', 'emojiId');
const EMOJI_PACK: AuditTarget = {
  sql: `SELECT MAX(set_title) AS name, jsonb_build_object('name', MAX(set_title), 'amount', COUNT(*)) AS state FROM bot_engine.tb_custom_emoji WHERE set_name = $1 GROUP BY set_name`, params: ['setName'] };
/** O placar de um jogo num grupo do Telegram. */
const GAME_GROUP: AuditTarget = {
  sql: `SELECT CASE WHEN l.chat_id IS NULL THEN 'Site' ELSE COALESCE((SELECT g.name FROM community.tb_comunidade g WHERE g.platform = 'telegram' AND g.platform_id = l.chat_id::text), 'Grupo ' || l.chat_id) END AS name,
          jsonb_build_object('reset_at', z.reset_at, 'restored_at', z.restored_at, 'reset_frequency', COALESCE(s.frequency, 'default'), 'reset_hour', s.hour, 'reset_day', s.day) AS state
    FROM (SELECT fk_game, fk_id_bot, chat_instance, chat_id, created_at FROM gamification.tb_game_launch WHERE chat_id < 0 UNION ALL SELECT code, 'site', 'site', NULL, NOW() FROM gamification.tb_game) l LEFT JOIN gamification.tb_game_chat_reset z ON z.fk_game = l.fk_game AND z.fk_id_bot = l.fk_id_bot AND z.chat_instance = l.chat_instance
    LEFT JOIN gamification.tb_game_chat_schedule s ON s.fk_game = l.fk_game AND s.fk_id_bot = l.fk_id_bot AND s.chat_instance = l.chat_instance
    WHERE l.fk_game = $1 AND l.fk_id_bot = $2 AND l.chat_instance = $3 ORDER BY l.created_at DESC LIMIT 1`, params: ['code', 'botId', 'chatInstance'] };
const GAME_SEASON: AuditTarget = {
  sql: `SELECT g.title AS name, jsonb_build_object('season_at', s.created_at, 'season_restored_at', s.restored_at, 'season_points', (SELECT SUM(p.points) FROM gamification.tb_game_season_points p WHERE p.fk_id_season = s.id_season)) AS state
    FROM gamification.tb_game g LEFT JOIN gamification.tb_game_season s ON s.fk_game = g.code WHERE g.code = $1 ORDER BY s.created_at DESC NULLS LAST LIMIT 1`, params: ['code'] };
const STORE = BOT('?botId');
const GROUP = row('community.tb_comunidade', 'id_comunidade', 't.name', 'groupId');
const COMMAND = row('bot_engine.tb_command', 'id_command', `t.command_trigger || ' (' || (SELECT m.fk_id_bot FROM bot_engine.tb_module m WHERE m.id_module = t.fk_id_module) || ')'`, 'commandId');
const MODULE = row('bot_engine.tb_module', 'id_module', `t.name || ' (' || t.fk_id_bot || ')'`, 'moduleId');
const CHANNEL = { sql: `SELECT t.purpose || ' (' || t.fk_id_bot || ')' AS name, to_jsonb(t) AS state FROM bot_engine.tb_bot_channel t WHERE t.fk_id_bot = $1 AND t.purpose = LOWER($2)`, params: ['botId', 'purpose'] };
/** Grupo com a configuração do bot nele; o estado de execução (aberto, fechado) muda sozinho e fica de fora. */
const GROUP_BOT = (match: string, params: string[]): AuditTarget => ({
  sql: `SELECT c.name, jsonb_build_object('is_enabled', s.is_enabled, 'config', s.config_data) AS state FROM community.tb_comunidade c
        LEFT JOIN bot_engine.tb_comunidade_bot_setting s ON s.fk_id_comunidade = c.id_comunidade AND s.fk_id_bot = $1 WHERE c.${match}::text = $2`, params });
const GROUP_POLICY: AuditTarget = {
  sql: `SELECT c.name || ' (' || $1 || ')' AS name, (SELECT COALESCE(jsonb_object_agg(COALESCE(k.command_trigger, 'módulo ' || m.name), CASE WHEN p.is_allowed THEN 'liberado' ELSE 'bloqueado' END), '{}')
          FROM bot_engine.tb_group_policy p LEFT JOIN bot_engine.tb_command k ON k.id_command = p.fk_id_command LEFT JOIN bot_engine.tb_module m ON m.id_module = p.fk_id_module
          WHERE p.fk_id_bot = $1 AND p.fk_id_comunidade = c.id_comunidade) AS state
        FROM community.tb_comunidade c WHERE c.id_comunidade::text = $2`, params: ['botId', 'groupId'] };
const COMMAND_GROUPS: AuditTarget = {
  sql: `SELECT t.command_trigger AS name, jsonb_build_object('access_level', t.access_level, 'group_scope', t.group_scope, 'grupos',
          (SELECT COALESCE(jsonb_agg(c.name ORDER BY c.name), '[]') FROM bot_engine.tb_command_authorized_group g JOIN community.tb_comunidade c ON c.id_comunidade = g.fk_id_comunidade
           WHERE g.fk_id_command = t.id_command)) AS state FROM bot_engine.tb_command t WHERE t.id_command::text = $1`, params: ['commandId'] };
const PERSON = (column: 'id_user' | 'telegram_id', param: string): AuditTarget => ({
  sql: `SELECT p.name, jsonb_build_object('status', p.status, 'cargo', p.role_name, 'permissões', (SELECT COALESCE(jsonb_agg(x.item ORDER BY x.item), '[]') FROM (
          SELECT CASE WHEN g.target_type = 'global' THEN q.label ELSE q.label || ' (' || g.target_id || ')' END AS item
          FROM iam.tb_user_permission g JOIN iam.tb_permission q ON q.id_permission = g.fk_id_permission WHERE g.fk_id_user = p.id_user) x)) AS state
        FROM iam.vw_user_profile p WHERE p.${column}::text = $1`, params: [param] });
const MEMBER = PERSON('id_user', 'memberId');
/** `is_legacy` e as datas de controle não interessam; a última assinatura e os benefícios desligados, sim. */
const SUBSCRIBER: AuditTarget = {
  sql: `SELECT p.name, jsonb_build_object('assinatura', (SELECT jsonb_build_object('plano', c.name, 'status', s.status, 'início', s.start_date, 'fim', s.end_date, 'motivo', s.cancel_reason)
            FROM economy.tb_subscription s LEFT JOIN economy.tb_club_plan_version v ON v.id_plan_version = s.fk_id_plan_version LEFT JOIN economy.tb_club_plan c ON c.id_plan = v.fk_id_plan
            WHERE s.fk_id_user = p.id_user ORDER BY s.end_date DESC, s.id_subscription DESC LIMIT 1),
          'perfil', (SELECT jsonb_build_object('benefícios', x.benefits, 'título', x.custom_tag) FROM economy.tb_vip_profile x WHERE x.fk_id_user = p.id_user)) AS state
        FROM iam.vw_user_profile p WHERE p.id_user::text = $1`, params: ['memberId'] };
const PLAN: AuditTarget = {
  sql: `SELECT t.name, to_jsonb(t) || COALESCE((SELECT to_jsonb(v) - 'id_plan_version' - 'fk_id_plan' - 'version' FROM economy.tb_club_plan_version v WHERE v.fk_id_plan = t.id_plan ORDER BY v.version DESC LIMIT 1), '{}') AS state
        FROM economy.tb_club_plan t WHERE t.id_plan::text = $1`, params: ['planId'] };
const CASH: AuditTarget = { sql: `SELECT 'Caixa do Clubinho' AS name, to_jsonb(t) AS state FROM economy.tb_cash_config t LIMIT 1`, params: [] };
const MODERATION = row('community.tb_moderation_action', 'id_action', '(SELECT p.name FROM iam.vw_user_profile p WHERE p.id_user = t.fk_id_user)', 'actionId');
const GIVEAWAY = (param: string) => row('economy.tb_giveaway', 'id_giveaway', 't.title', param);
const RULES: AuditTarget = { sql: `SELECT 'Regulamento' AS name, to_jsonb(t) - 'id_version' - 'fk_id_created_by' - 'created_at' AS state FROM economy.tb_giveaway_rules t ORDER BY t.id_version DESC LIMIT 1`, params: [] };
const TICKET = row('community.tb_ticket', 'id_ticket', '(SELECT p.name FROM iam.vw_user_profile p WHERE p.id_user = t.fk_id_user)', 'ticketId');
const EXTRA = row('community.tb_message_extra', 'keyword', 't.keyword', 'keyword');
const TEMPLATE = row('bot_engine.tb_render_template', 'id_template', `t.name || ' (' || COALESCE(t.fk_id_bot, 'geral') || ')'`, 'templateId');
const ASSET = row('bot_engine.tb_render_asset', 'id_asset', 't.file_name', 'assetId');
const CARD: AuditTarget = {
  sql: `SELECT '#' || t.id_card || ' ' || c.name AS name, to_jsonb(t) AS state FROM gamification.tb_fortcards_card t JOIN cosmetics.tb_cosmetic c ON c.id_cosmetic = t.fk_id_cosmetic
        WHERE t.id_card::text = $1`, params: ['cardId'] };
const FC = (table: string, key: string, name: string, param: string) => row(`gamification.tb_fortcards_${table}`, key, name, param);
const QUEST = FC('quest', 'id_quest', 't.title', 'questId');
const STORY = FC('story', 'id_story', 't.title', 'storyId');
const STORY_PAGE = FC('story_page', 'id_page', `(SELECT s.title FROM gamification.tb_fortcards_story s WHERE s.id_story = t.fk_id_story) || ', página ' || t.position`, 'pageId');
const RARITY = FC('rarity', 'rarity_key', 't.name', 'rarity');
const EL = (table: string, key: string, name: string, param: string) => row(`gamification.tb_elemental_${table}`, key, name, param);
const SEASON = EL('season', 'id_season', 't.name', 'seasonId');
const CODE = row('economy.tb_supporter_code', 'id_supporter_code', 't.code', 'codeId');
const AW = (table: string, key: string, name: string, param: string) => row(`fnbrawards.tb_${table}`, key, name, param);

/** Várias regras da mesma área, no formato `[método, caminho, resumo, alvo]`. */
const area = (name: AuditArea, rules: [method: string, path: string, summary: string, target?: AuditTarget][]): AuditRule[] =>
  rules.map(([method, path, summary, target]) => ({ area: name, method, path, summary, target }));

const PANEL: AuditRule[] = [
  ...area('bots', [
    ['POST', '/bots', 'Criou uma cópia de bot'], ['POST', '/bots/:botId/activate', 'Ativou o bot', BOT()], ['PATCH', '/bots/:botId', 'Alterou o bot', BOT()],
    ['POST', '/bots/:botId/admins', 'Adicionou administrador do bot', BOT()], ['DELETE', '/bots/:botId/admins/:adminId', 'Removeu administrador do bot',
      row('bot_engine.tb_bot_admin', 'id_bot_admin', `(SELECT p.name FROM iam.vw_user_profile p WHERE p.id_user = t.fk_id_user) || ' (' || t.fk_id_bot || ')'`, 'adminId')],
    ['PUT', '/bots/:botId/channels/:purpose', 'Definiu um destino do bot', CHANNEL], ['DELETE', '/bots/:botId/channels/:purpose', 'Removeu um destino do bot', CHANNEL], ['POST', '/bots/:botId/topics', 'Criou um tópico pelo bot', BOT()],
    ['PUT', '/bots/:botId/groups/:groupId/permissions', 'Alterou as permissões do bot no grupo', GROUP_POLICY], ['PATCH', '/bots/:botId/events/:eventId', 'Editou uma mensagem de log', BOT()],
    ['POST', '/modules', 'Criou um módulo'], ['DELETE', '/modules/:moduleId', 'Excluiu um módulo', MODULE], ['PATCH', '/modules/:moduleId/status', 'Mudou o estado do módulo', MODULE],
    ['POST', '/modules/:moduleId/commands', 'Criou um comando'], ['PUT', '/commands/:commandId', 'Alterou o comando', COMMAND], ['DELETE', '/commands/:commandId', 'Excluiu o comando', COMMAND],
    ['PUT', '/commands/:commandId/permissions', 'Alterou quem pode usar o comando', COMMAND_GROUPS]]),
  ...area('groups', [
    ['POST', '/groups', 'Cadastrou um grupo'], ['POST', '/groups/blocked', 'Bloqueou um grupo'],
    ['DELETE', '/groups/blocked/:chatId', 'Desbloqueou um grupo', row('community.tb_blocked_chat', 'chat_id', 't.chat_id', 'chatId')],
    ['PUT', '/groups/:groupId', 'Alterou o grupo', GROUP], ['DELETE', '/groups/:groupId', 'Removeu o grupo', GROUP],
    ['POST', '/groups/:groupId/blacklist', 'Adicionou um termo proibido'], ['DELETE', '/groups/:groupId/blacklist/:itemId', 'Removeu um termo proibido', row('community.tb_blacklist_item', 'id_item', 't.pattern', 'itemId')],
    ['PUT', '/groups/:groupId/moderation-bots/:botId/status', 'Ligou ou desligou a moderação do grupo', GROUP_BOT('id_comunidade', ['botId', 'groupId'])],
    ['PUT', '/groups/:groupId/moderation-bots/:botId/config', 'Alterou a moderação do grupo', GROUP_BOT('id_comunidade', ['botId', 'groupId'])],
    ['POST', '/groups/:groupId/open-close', 'Abriu ou fechou o grupo', GROUP]]),
  ...area('members', [
    ['PATCH', '/members/:memberId', 'Alterou o membro', MEMBER], ['PUT', '/members/:memberId/access', 'Alterou o acesso ao painel', MEMBER],
    ['POST', '/members/:memberId/actions', 'Aplicou uma punição', MEMBER], ['PATCH', '/members/:memberId/actions/:actionId', 'Corrigiu o motivo de uma punição', MODERATION],
    ['DELETE', '/members/:memberId/actions/:actionId', 'Retirou uma punição', MODERATION], ['POST', '/members/:memberId/release-ban', 'Desfez um banimento', MEMBER], ['POST', '/members/:memberId/notes', 'Escreveu uma anotação', MEMBER],
    ['DELETE', '/members/:memberId/notes/:noteId', 'Excluiu uma anotação', row('community.tb_member_note', 'id_note', '(SELECT p.name FROM iam.vw_user_profile p WHERE p.id_user = t.fk_id_user)', 'noteId')]]),
  ...area('vip', [
    ['POST', '/vips/payments', 'Registrou um pagamento'], ['POST', '/vips/sync-telegram', 'Sincronizou o Clubinho com o Telegram'], ['PUT', '/vips/cash/config', 'Alterou a configuração do caixa', CASH],
    ['PUT', '/vips/site-page', 'Mudou a página do Clubinho nos sites', CASH],
    ['PUT', '/club-benefits', 'Mudou os nomes dos benefícios do Clubinho', CASH],
    ['POST', '/club-plans', 'Criou um plano do Clubinho'], ['PUT', '/club-plans/:planId', 'Alterou um plano do Clubinho', PLAN],
    ['POST', '/vips/mp-payments/:paymentId/dismiss', 'Descartou um pagamento do Mercado Pago'],
    ['PUT', '/vips/mp-accounts/:accountId', 'Transferiu uma conta pagadora', row('economy.tb_mp_payer_account', 'id_payer_account', '(SELECT p.name FROM iam.vw_user_profile p WHERE p.id_user = t.fk_id_user)', 'accountId')],
    ['DELETE', '/vips/mp-accounts/:accountId', 'Desvinculou uma conta pagadora', row('economy.tb_mp_payer_account', 'id_payer_account', '(SELECT p.name FROM iam.vw_user_profile p WHERE p.id_user = t.fk_id_user)', 'accountId')],
    ['PUT', '/vips/:memberId', 'Alterou uma assinatura', SUBSCRIBER], ['POST', '/vips/:memberId/cancel', 'Cancelou uma assinatura', SUBSCRIBER], ['PATCH', '/vips/:memberId/benefits', 'Alterou os benefícios de um assinante', SUBSCRIBER]]),
  ...area('announcements', [
    ['POST', '/announcements', 'Criou um aviso'], ['PUT', '/announcements/:id', 'Alterou um aviso', row('bot_engine.tb_announcement', 'id_announcement', 't.title', 'id')],
    ['DELETE', '/announcements/:id', 'Excluiu um aviso', row('bot_engine.tb_announcement', 'id_announcement', 't.title', 'id')]]),
  ...area('giveaways', [
    ['POST', '/giveaways', 'Criou um sorteio'], ['PUT', '/giveaways/chances', 'Mudou as chances padrão dos sorteios', CASH], ['POST', '/giveaways/rules', 'Publicou o regulamento', RULES], ['PATCH', '/giveaways/:id', 'Alterou um sorteio', GIVEAWAY('id')], ['DELETE', '/giveaways/:id', 'Cancelou um sorteio', GIVEAWAY('id')], ['POST', '/giveaways/:id/draw', 'Sorteou os vencedores', GIVEAWAY('id')]]),
  ...area('support', [
    ['POST', '/tickets/invites/revoke', 'Revogou os links do grupo de atendimento'], ['POST', '/tickets/:ticketId/close', 'Fechou um atendimento', TICKET], ['POST', '/tickets/:ticketId/messages', 'Respondeu um atendimento', TICKET],
    ['PUT', '/extras/:keyword', 'Salvou uma resposta rápida', EXTRA], ['DELETE', '/extras/:keyword', 'Excluiu uma resposta rápida', EXTRA]]),
  ...area('supporters', [
    ['POST', '/contents/supporter-codes', 'Criou um código de apoiador'], ['PUT', '/contents/supporter-codes/:codeId', 'Alterou um código de apoiador', CODE], ['DELETE', '/contents/supporter-codes/:codeId', 'Excluiu um código de apoiador', CODE],
    ['PUT', '/contents/supporter-bots/:botId', 'Alterou o código de apoiador do bot', row('economy.tb_supporter_bot', 'fk_id_bot', 't.fk_id_bot', 'botId')],
    ['PUT', '/contents/supporter-placements/:placement', 'Alterou onde os códigos aparecem', row('economy.tb_supporter_placement', 'placement', 't.placement', 'placement')]]),
  ...area('elementario', [
    ['POST', '/contents/elementals', 'Criou um elemental'], ['PUT', '/contents/elementals/:elementalId', 'Alterou um elemental', EL('sprite', 'id_elemental_sprite', 't.name', 'elementalId')],
    ['DELETE', '/contents/elementals/:elementalId', 'Excluiu um elemental', EL('sprite', 'id_elemental_sprite', 't.name', 'elementalId')],
    ['POST', '/contents/elementals/:elementalId/activate', 'Ativou um elemental', EL('sprite', 'id_elemental_sprite', 't.name', 'elementalId')],
    ['DELETE', '/contents/elementals/:elementalId/image', 'Removeu a imagem de um elemental', EL('sprite', 'id_elemental_sprite', 't.name', 'elementalId')],
    ['POST', '/contents/skins', 'Criou uma skin do dia'], ['PUT', '/contents/skins/:skinId', 'Alterou uma skin do dia', row('gamification.tb_fortme_content', 'id_content', 't.name', 'skinId')],
    ['DELETE', '/contents/skins/:skinId', 'Excluiu uma skin do dia', row('gamification.tb_fortme_content', 'id_content', 't.name', 'skinId')],
    ['POST', '/contents/covers', 'Adicionou uma capa'], ['POST', '/contents/covers/:coverId/default', 'Definiu a capa padrão', EL('cover', 'id_cover', 't.name', 'coverId')], ['DELETE', '/contents/covers/:coverId', 'Excluiu uma capa', EL('cover', 'id_cover', 't.name', 'coverId')],
    ['POST', '/elemental-categories', 'Criou uma categoria de elementais'], ['PUT', '/elemental-categories/:categoryId', 'Alterou uma categoria de elementais', EL('category', 'id_elemental_category', 't.name', 'categoryId')],
    ['POST', '/elemental-seasons', 'Criou uma temporada'], ['PUT', '/elemental-seasons/:seasonId', 'Alterou uma temporada', SEASON], ['POST', '/elemental-seasons/:seasonId/activate', 'Ativou uma temporada', SEASON],
    ['POST', '/elemental-seasons/:seasonId/themes', 'Salvou o tema de uma temporada', SEASON], ['PUT', '/elemental-seasons/:seasonId/themes/published', 'Publicou o tema de uma temporada', SEASON],
    ['PUT', '/elemental-seasons/:seasonId/variants/:variantId', 'Alterou um elemental na temporada', {
      sql: `SELECT s.name, to_jsonb(t) AS state FROM gamification.tb_elemental_season s LEFT JOIN gamification.tb_elemental_season_variant t ON t.fk_id_season = s.id_season AND t.fk_id_variant::text = $2 WHERE s.id_season::text = $1`, params: ['seasonId', 'variantId'] }],
    ['POST', '/elemental-variants/bulk-seasons', 'Mudou as temporadas de vários elementais'], ['POST', '/elemental-schedules', 'Agendou uma ativação de elementais'],
    ['POST', '/elemental-schedules/:scheduleId/execute', 'Executou uma ativação agendada', EL('activation_schedule', 'id_schedule', 't.title', 'scheduleId')], ['DELETE', '/elemental-schedules/:scheduleId', 'Excluiu uma ativação agendada', EL('activation_schedule', 'id_schedule', 't.title', 'scheduleId')],
    ['POST', '/elemental-news', 'Criou uma notícia'], ['PUT', '/elemental-news/:newsId', 'Alterou uma notícia', EL('news', 'id_news', 't.title', 'newsId')], ['DELETE', '/elemental-news/:newsId', 'Excluiu uma notícia', EL('news', 'id_news', 't.title', 'newsId')],
    ['POST', '/elemental-events', 'Criou um evento do calendário'], ['PUT', '/elemental-events/:eventId', 'Alterou um evento do calendário', EL('event', 'id_event', 't.title', 'eventId')], ['DELETE', '/elemental-events/:eventId', 'Excluiu um evento do calendário', EL('event', 'id_event', 't.title', 'eventId')],
    ['PUT', '/contents/combos/:comboId', 'Alterou um combo', row('cosmetics.tb_combo', 'id_combo', 't.name', 'comboId')]]),
  ...area('games', [
    ['PUT', '/games/:code', 'Alterou um jogo', row('gamification.tb_game', 'code', 't.title', 'code')],
    ['POST', '/games/:code/release', 'Mandou atualizar um jogo aberto', row('gamification.tb_game', 'code', 't.title', 'code')],
    ['POST', '/games/:code/groups/:botId/:chatInstance/reset', 'Zerou o placar de um grupo', GAME_GROUP],
    ['POST', '/games/:code/groups/:botId/:chatInstance/history/:seasonId/restore', 'Restaurou o placar de um grupo', GAME_GROUP],
    ['PUT', '/games/:code/groups/:botId/:chatInstance/schedule', 'Mudou o reinício automático do placar de um grupo', GAME_GROUP],
    ['DELETE', '/games/:code/groups/:botId/:chatInstance/schedule', 'Voltou o reinício do placar de um grupo ao padrão', GAME_GROUP],
    ['PUT', '/games/:code/group-schedule', 'Mudou o reinício automático dos placares dos grupos', {
      sql: `SELECT g.title AS name, jsonb_build_object('reset_frequency', COALESCE(s.frequency, 'none'), 'reset_hour', s.hour, 'reset_day', s.day) AS state
        FROM gamification.tb_game g LEFT JOIN gamification.tb_game_chat_schedule s ON s.fk_game = g.code AND s.fk_id_bot IS NULL WHERE g.code = $1`, params: ['code'] }],
    ['POST', '/games/:code/seasons', 'Começou uma nova temporada de um jogo', GAME_SEASON],
    ['POST', '/games/:code/seasons/:seasonId/restore', 'Desfez a nova temporada de um jogo', GAME_SEASON],
    ['POST', '/games/:code/easy-players', 'Pôs pessoas no modo fácil de um jogo', row('gamification.tb_game', 'code', 't.title', 'code')],
    ['DELETE', '/games/:code/easy-players/:userId', 'Tirou alguém do modo fácil de um jogo', {
      sql: `SELECT p.name, jsonb_build_object('easy', TRUE) AS state FROM gamification.tb_game_easy_player t JOIN iam.vw_user_profile p ON p.id_user = t.fk_id_user WHERE t.fk_game = $1 AND t.fk_id_user::text = $2`, params: ['code', 'userId'] }],
    ['POST', '/game-runs/:runId/decision', 'Decidiu uma partida suspeita', {
      sql: `SELECT p.name, jsonb_build_object('status', t.status, 'score', t.score, 'points', t.points, 'note', t.note) AS state FROM gamification.tb_game_run t JOIN iam.vw_user_profile p ON p.id_user = t.fk_id_user WHERE t.id_run::text = $1`, params: ['runId'] }],
    ['PATCH', '/game-players/:userId', 'Bloqueou, reduziu os pontos ou liberou alguém nos jogos', { sql: `SELECT p.name, jsonb_build_object('is_blocked', COALESCE(t.is_blocked, FALSE), 'is_reduced', COALESCE(t.is_reduced, FALSE)) AS state FROM iam.vw_user_profile p
        LEFT JOIN gamification.tb_game_player t ON t.fk_id_user = p.id_user WHERE p.id_user::text = $1`, params: ['userId'] }]]),
  ...area('awards', [
    ['POST', '/awards/events', 'Criou uma edição do Awards'], ['PATCH', '/awards/events/:eventId', 'Alterou uma edição do Awards', AW('event', 'id_event', 't.title', 'eventId')], ['DELETE', '/awards/events/:eventId', 'Excluiu uma edição do Awards', AW('event', 'id_event', 't.title', 'eventId')],
    ['POST', '/awards/events/:eventId/categories', 'Criou uma categoria do Awards'], ['PATCH', '/awards/categories/:categoryId', 'Alterou uma categoria do Awards', AW('category', 'id_category', 't.title', 'categoryId')], ['DELETE', '/awards/categories/:categoryId', 'Excluiu uma categoria do Awards', AW('category', 'id_category', 't.title', 'categoryId')],
    ['POST', '/awards/categories/:categoryId/sync-skins', 'Atualizou as skins de uma categoria do Awards', AW('category', 'id_category', 't.title', 'categoryId')],
    ['POST', '/awards/categories/:categoryId/nominees', 'Adicionou um indicado'], ['PATCH', '/awards/nominees/:nomineeId', 'Alterou um indicado', AW('nominee', 'id_nominee', 't.name', 'nomineeId')], ['DELETE', '/awards/nominees/:nomineeId', 'Excluiu um indicado', AW('nominee', 'id_nominee', 't.name', 'nomineeId')]]),
  ...area('fortcards', [
    ['PUT', '/streamers/settings', 'Alterou a integração com a Twitch', FORTCARDS],
    ['PATCH', '/streamers/:streamerId', 'Bloqueou ou liberou um canal da Twitch', FC('streamer', 'fk_id_user', 't.channel_name', 'streamerId')],
    ['PUT', '/fortcards/settings', 'Alterou as configurações da coleção', FORTCARDS], ['PUT', '/fortcards/draw-chances', 'Alterou as chances do sorteio', FORTCARDS], ['PUT', '/fortcards/trade-limits', 'Alterou os limites de trocas', FORTCARDS],
    ['PUT', '/fortcards/trade-options', 'Alterou as opções das trocas', FORTCARDS], ['PUT', '/fortcards/album-levels', 'Alterou os níveis do álbum', FORTCARDS],
    ['PUT', '/fortcards/pack-cards', 'Alterou os cards por pacotinho', FORTCARDS], ['PUT', '/fortcards/pack-animation', 'Alterou a animação do pacotinho', FORTCARDS],
    ['PUT', '/fortcards/card-origins', 'Alterou os ícones de origem dos cards', FORTCARDS], ['PUT', '/fortcards/coins', 'Alterou as moedas da coleção', FORTCARDS], ['PUT', '/fortcards/site-options', 'Alterou a página inicial ou os menus do site', FORTCARDS], ['PUT', '/fortcards/guide', 'Alterou a página Como jogar', FORTCARDS], ['PUT', '/fortcards/quest-order', 'Mudou a ordem das missões', FORTCARDS],
    ['POST', '/fortcards/cards', 'Criou um card'], ['PUT', '/fortcards/cards/:cardId', 'Alterou um card', CARD], ['POST', '/fortcards/cards/status', 'Mudou a disponibilidade ou a origem de cards'], ['POST', '/fortcards/cards/audience', 'Mudou quem pode receber cards'],
    ['POST', '/fortcards/cards/rarity', 'Mudou a raridade de cards'], ['POST', '/fortcards/cards/only', 'Deixou só uma parte dos cards'], ['POST', '/fortcards/cards/sync', 'Sincronizou os cards com o catálogo'],
    ['POST', '/fortcards/changes/:changeId/undo', 'Desfez uma alteração de cards', FC('change', 'id_change', 't.summary', 'changeId')],
    ['POST', '/fortcards/schedules', 'Agendou uma mudança de cards'], ['DELETE', '/fortcards/schedules/:scheduleId', 'Excluiu um agendamento de cards', FC('schedule', 'id_schedule', 't.name', 'scheduleId')],
    ['POST', '/fortcards/groups', 'Criou um grupo de cards'], ['PUT', '/fortcards/groups/:groupId', 'Alterou um grupo de cards', FC('group', 'id_group', 't.name', 'groupId')], ['DELETE', '/fortcards/groups/:groupId', 'Excluiu um grupo de cards', FC('group', 'id_group', 't.name', 'groupId')],
    ['POST', '/fortcards/groups/:groupId/cards', 'Mudou os cards de um grupo', FC('group', 'id_group', 't.name', 'groupId')],
    ['POST', '/fortcards/audiences', 'Criou um grupo de jogadores'], ['PUT', '/fortcards/audiences/:audienceId', 'Alterou um grupo de jogadores', FC('audience', 'id_audience', 't.name', 'audienceId')], ['DELETE', '/fortcards/audiences/:audienceId', 'Excluiu um grupo de jogadores', FC('audience', 'id_audience', 't.name', 'audienceId')],
    ['POST', '/fortcards/audiences/:audienceId/members', 'Mudou as pessoas de um grupo de jogadores', FC('audience', 'id_audience', 't.name', 'audienceId')],
    ['POST', '/fortcards/covers', 'Adicionou uma capa do FortCards'], ['PUT', '/fortcards/covers/:coverId', 'Alterou uma capa do FortCards', FC('cover', 'id_cover', 't.name', 'coverId')], ['DELETE', '/fortcards/covers/:coverId', 'Excluiu uma capa do FortCards', FC('cover', 'id_cover', 't.name', 'coverId')],
    ['POST', '/fortcards/quests', 'Criou uma missão'], ['PUT', '/fortcards/quests/:questId', 'Alterou uma missão', QUEST], ['DELETE', '/fortcards/quests/:questId', 'Excluiu uma missão', QUEST],
    ['POST', '/fortcards/players/:userId/bonus', 'Deu um bônus a um jogador', PERSON('id_user', 'userId')], ['POST', '/fortcards/deliveries', 'Entregou um card a um jogador'], ['POST', '/fortcards/trades/:tradeId/cancel', 'Cancelou uma troca'],
    ['POST', '/fortcards/issues/:issueId/decision', 'Decidiu uma inconsistência da coleção', { sql: `SELECT p.name, to_jsonb(t) - 'seen_at' - 'fingerprint' AS state FROM gamification.tb_fortcards_issue t JOIN iam.vw_user_profile p ON p.id_user = t.fk_id_user WHERE t.id_issue::text = $1`, params: ['issueId'] }],
    ['POST', '/fortcards/effects', 'Criou um efeito'], ['PUT', '/fortcards/effects/:effectId', 'Alterou um efeito', FC('effect', 'id_effect', 't.name', 'effectId')], ['DELETE', '/fortcards/effects/:effectId', 'Excluiu um efeito', FC('effect', 'id_effect', 't.name', 'effectId')],
    ['PUT', '/fortcards/effect-rules', 'Alterou quando cada efeito aparece'], ['PUT', '/fortcards/rarities/:rarity', 'Alterou uma raridade', RARITY], ['DELETE', '/fortcards/rarities/:rarity', 'Voltou uma raridade ao original', RARITY],
    ['POST', '/fortcards/notices', 'Enviou uma notificação'], ['DELETE', '/fortcards/notices/:noticeId', 'Excluiu uma notificação', FC('notice', 'id_notice', 't.title', 'noticeId')], ['PUT', '/fortcards/notice-settings', 'Alterou as notificações automáticas'],
    ['POST', '/fortcards/stories', 'Criou um álbum'], ['PUT', '/fortcards/stories/:storyId', 'Alterou um álbum', STORY], ['DELETE', '/fortcards/stories/:storyId', 'Excluiu um álbum', STORY], ['PUT', '/fortcards/stories/:storyId/order', 'Mudou a ordem das páginas de um álbum', STORY],
    ['PUT', '/fortcards/stories/:storyId/club', 'Mudou o acesso do Clubinho a um álbum', STORY], ['POST', '/fortcards/stories/:storyId/pages', 'Criou uma página de álbum', STORY],
    ['PATCH', '/fortcards/story-pages/:pageId', 'Alterou uma página de álbum', STORY_PAGE], ['DELETE', '/fortcards/story-pages/:pageId', 'Excluiu uma página de álbum', STORY_PAGE], ['POST', '/fortcards/story-pages/:pageId/versions', 'Salvou o desenho de uma página de álbum', STORY_PAGE],
    ['POST', '/fortcards/story-pages/:pageId/publish', 'Publicou uma página de álbum', STORY_PAGE], ['POST', '/fortcards/story-pages/:pageId/restore', 'Voltou uma página de álbum ao original', STORY_PAGE]]),
  ...area('stores', [
    ['PUT', '/lojarl/settings', 'Alterou a loja do Rocket League', STORE], ['POST', '/lojarl/post-now', 'Postou a loja do Rocket League', STORE],
    ['PUT', '/lojafortnite/settings', 'Alterou a loja do Fortnite', STORE], ['POST', '/lojafortnite/post-now', 'Postou a loja do Fortnite', STORE]]),
  ...area('images', [
    ['POST', '/render-templates', 'Criou um modelo no Fabric'], ['POST', '/render-templates/:templateId/versions', 'Salvou um modelo no Fabric', TEMPLATE], ['POST', '/render-templates/:templateId/publish', 'Publicou um modelo do Fabric', TEMPLATE],
    ['POST', '/render-templates/:templateId/reset-default', 'Voltou um modelo ao padrão', TEMPLATE], ['POST', '/render-templates/:templateId/copy', 'Copiou um modelo do Fabric', TEMPLATE], ['DELETE', '/render-templates/:templateId', 'Excluiu um modelo do Fabric', TEMPLATE],
    ['PATCH', '/render-assets/:assetId', 'Renomeou uma imagem da biblioteca', ASSET], ['PUT', '/render-assets/:assetId/file', 'Substituiu uma imagem da biblioteca', ASSET], ['DELETE', '/render-assets/:assetId', 'Excluiu uma imagem da biblioteca', ASSET],
    ['PATCH', '/custom-emojis/:emojiId', 'Renomeou um emoji premium', EMOJI], ['DELETE', '/custom-emojis/:emojiId', 'Excluiu um emoji premium', EMOJI], ['DELETE', '/custom-emojis/packs/:setName', 'Excluiu um pacote de emojis premium', EMOJI_PACK],
    ['PUT', '/site-templates/:place', 'Mudou o modelo usado num site', row('bot_engine.tb_site_template', 'place', 't.place', 'place')], ['PUT', '/app-logos/:app', 'Mudou o logo de um site', row('community.tb_app_logo', 'app', 't.app', 'app')]]),
  ...area('system', [['POST', '/knowledge/sync', 'Sincronizou a base de conhecimento'], ['PUT', '/audit/settings', 'Mudou o que a auditoria envia ao Telegram'],
    ['PUT', '/patch-notes/:noteId', 'Corrigiu um patch note', row('audit.tb_patch_note', 'id_note', 't.title', 'noteId')]]),
];

const service = (name: AuditArea, method: string, path: string, summary: string, rest: Partial<AuditRule> = {}): AuditRule =>
  ({ area: name, method, path: `/bot-runtime/:botId${path}`, summary, ...rest });
const CHAT_BOT = GROUP_BOT('platform_id', ['botId', 'chatId']);

/** O que a equipe faz pelos comandos. O que os jogadores fazem e as rotinas do bot não entram. */
const BOTS: AuditRule[] = [
  service('groups', 'PATCH', '/communities/:chatId', 'Alterou o grupo pelo bot', { target: CHAT_BOT, onlyWith: ['config', 'isEnabled'] }),
  service('bots', 'POST', '/admins', 'Adicionou administrador do bot', { actor: 'requestedBy' }),
  service('bots', 'DELETE', '/admins/:telegramUserId', 'Removeu administrador do bot', { target: PERSON('telegram_id', 'telegramUserId') }),
  service('bots', 'PATCH', '/commands/:commandId', 'Alterou o comando pelo bot', { target: COMMAND }),
  service('bots', 'PUT', '/channels/:purpose', 'Definiu um destino pelo bot', { target: CHANNEL }),
  service('members', 'POST', '/moderation', 'Aplicou uma punição pelo bot', { actor: 'moderatorId' }),
  service('members', 'POST', '/moderation/revoke', 'Retirou uma punição pelo bot', { actor: 'moderatorId', target: PERSON('telegram_id', '?userId') }),
  service('groups', 'POST', '/blacklist', 'Adicionou um termo proibido pelo bot', { actor: 'requestedBy' }),
  service('groups', 'DELETE', '/blacklist', 'Removeu um termo proibido pelo bot', { target: row('community.tb_blacklist_item', 'pattern', 't.pattern', '?pattern') }),
  service('support', 'PUT', '/extras/:keyword', 'Salvou uma resposta rápida pelo bot', { target: EXTRA }),
  service('support', 'DELETE', '/extras/:keyword', 'Excluiu uma resposta rápida pelo bot', { target: EXTRA }),
  service('images', 'POST', '/custom-emojis', 'Registrou emojis premium pelo bot'),
  service('announcements', 'POST', '/broadcasts', 'Enviou um aviso pelo bot', { actor: 'requestedBy' }),
  service('giveaways', 'POST', '/giveaways', 'Criou um sorteio pelo bot', { actor: 'requestedBy' }),
  service('giveaways', 'POST', '/giveaways/import', 'Importou um sorteio pelo bot', { actor: 'requestedBy' }),
  service('giveaways', 'POST', '/giveaways/:reference/cancel', 'Cancelou um sorteio pelo bot', { target: GIVEAWAY('reference') }),
  service('vip', 'POST', '/subscriptions/payments', 'Registrou um pagamento pelo bot', { actor: 'requestedBy' }),
  service('vip', 'PATCH', '/cash/config', 'Alterou o caixa do Clubinho pelo bot', { target: CASH }),
  service('vip', 'POST', '/promotions/:promotionId/approve', 'Aprovou uma divulgação', { actor: 'reviewerId' }),
  service('vip', 'POST', '/promotions/:promotionId/reject', 'Recusou uma divulgação', { actor: 'reviewerId' }),
];

/** Escritas do painel que não mudam nada para ninguém: prévias, testes, envio de arquivo e conferências. */
export const NOT_AUDITED = [
  'POST /fortcards/issues/scan', 'POST /games/:code/score-trial', 'POST /giveaways/chances/preview',
  'POST /bots/:botId/groups/reconcile', 'POST /bots/:botId/events/test', 'POST /commands/:commandId/preview', 'POST /awards/cards/cosmetic', 'POST /render-templates/:templateId/preview',
  'POST /render-assets', 'POST /render-assets/from-cosmetic', 'POST /render-assets/from-knowledge', 'POST /fortcards/story-pages/:pageId/preview', 'POST /fortcards/story-audio', 'POST /game-audio',
];

const compiled = [...PANEL, ...BOTS].map((rule) => ({
  rule, names: [...rule.path.matchAll(/:(\w+)/g)].map((match) => match[1]), pattern: new RegExp(`^${rule.path.replace(/:\w+/g, '([^/]+)')}$`, 'i') }));

const decode = (value: string): string => { try { return decodeURIComponent(value); } catch { return value; } };

/** Regra e parâmetros de uma chamada. A mais específica vem antes: `/groups/blocked` antes de `/groups/:groupId`. */
export function auditRule(method: string, path: string): { rule: AuditRule; params: Record<string, string> } | null {
  for (const { rule, names, pattern } of compiled) {
    const match = rule.method === method ? pattern.exec(path) : null;
    if (match) return { rule, params: Object.fromEntries(names.map((name, index) => [name, decode(match[index + 1])])) };
  }
  return null;
}

/** Todas as regras, para os testes conferirem com as rotas e com o banco. */
export const AUDIT_RULES: readonly AuditRule[] = [...PANEL, ...BOTS];
