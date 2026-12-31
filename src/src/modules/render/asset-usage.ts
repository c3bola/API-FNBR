import type { PoolClient } from 'pg';
import { pool } from '../../infra/database/postgres.config';

/**
 * Onde uma imagem da biblioteca é usada. Nenhuma tabela aponta para ela por chave: o endereço fica em colunas de texto e dentro de JSON.
 * Por isso a busca passa por todas elas, e um campo novo já é encontrado sem mudar nada aqui; `PLACES` só dá nome ao lugar.
 */
export interface AssetPlace { kind: string; name: string; route: string | null; isOld: boolean }
type Db = Pick<PoolClient, 'query'>;
interface Column { name: string; type: string; isNullable: boolean; isGenerated: boolean }
interface Table { name: string; columns: Column[] }

/** Registros do que já passou: trocar ou excluir uma imagem não reescreve o histórico. */
const UNTOUCHED_SCHEMAS = ['pg_catalog', 'information_schema', 'audit', 'metrics', 'fortnite_replay'];
const UNTOUCHED = ['bot_engine.tb_render_asset', 'bot_engine.tb_bot_event'];
/** Filas e cópias que acompanham a troca, mas não são um lugar onde alguém escolheu a imagem. */
const NOT_A_PLACE = ['bot_engine.tb_render_preview', 'gamification.tb_fortme_async_job', 'gamification.tb_render_cache', 'gamification.tb_fortcards_change', 'gamification.tb_fortcards_merge',
  'gamification.tb_fortcards_issue', 'gamification.tb_fortcards_story_page', 'gamification.tb_game_run', 'gamification.tb_game_rules'];
/** Colunas de onde sai a mídia guardada no Telegram: sem a imagem antiga, o `file_id` dela também não vale. */
const SOURCES = ['image_url', 'source_url'];

/** `t` é a linha que usa a imagem. */
const PLACES: Record<string, { kind: string; name: string; route?: string; isOld?: string }> = {
  'bot_engine.tb_render_template_version': {
    kind: 'Modelo do Fabric', route: `'/ferramentas/fabric'`,
    name: `(SELECT r.name || ' (' || COALESCE(r.fk_id_bot, 'geral') || '), versão ' || t.version FROM bot_engine.tb_render_template r WHERE r.id_template = t.fk_id_template)`,
    isOld: `NOT EXISTS (SELECT 1 FROM bot_engine.tb_render_template r WHERE r.fk_id_published_version = t.id_version)
            AND t.version < (SELECT MAX(v.version) FROM bot_engine.tb_render_template_version v WHERE v.fk_id_template = t.fk_id_template)` },
  'gamification.tb_fortcards_story_version': {
    kind: 'Página de álbum',
    name: `(SELECT s.title || ', página ' || p.position || ', versão ' || t.version FROM gamification.tb_fortcards_story_page p JOIN gamification.tb_fortcards_story s ON s.id_story = p.fk_id_story WHERE p.id_page = t.fk_id_page)`,
    route: `(SELECT '/fortcards/albuns/' || p.fk_id_story FROM gamification.tb_fortcards_story_page p WHERE p.id_page = t.fk_id_page)`,
    isOld: `t.version IS DISTINCT FROM (SELECT p.published_version FROM gamification.tb_fortcards_story_page p WHERE p.id_page = t.fk_id_page)
            AND t.version < (SELECT MAX(v.version) FROM gamification.tb_fortcards_story_version v WHERE v.fk_id_page = t.fk_id_page)` },
  'bot_engine.tb_bot': { kind: 'Ajustes do bot', name: 't.name', route: `'/bots/' || t.id_bot || '/configuracoes'` },
  'bot_engine.tb_command': { kind: 'Resposta de comando', name: `'/' || t.command_trigger`, route: `(SELECT '/bots/' || m.fk_id_bot || '/comandos' FROM bot_engine.tb_module m WHERE m.id_module = t.fk_id_module)` },
  'bot_engine.tb_comunidade_bot_setting': { kind: 'Mensagens do grupo', name: '(SELECT c.name FROM community.tb_comunidade c WHERE c.id_comunidade = t.fk_id_comunidade)', route: `'/groups/' || t.fk_id_comunidade` },
  'bot_engine.tb_announcement': { kind: 'Aviso', name: 't.title', route: `'/announcements'` },
  'community.tb_comunidade': { kind: 'Capa do grupo', name: 't.name', route: `'/groups/' || t.id_comunidade` },
  'community.tb_message_extra': { kind: 'Extra', name: `'#' || t.keyword`, route: `'/support'` },
  'community.tb_app_logo': { kind: 'Logo de site', name: 't.app', route: `'/ferramentas/sites'` },
  'cosmetics.tb_combo': { kind: 'Combo', name: `COALESCE(t.name, 'Sem nome')`, route: `'/elementario'` },
  'economy.tb_cash_config': { kind: 'Clubinho', name: `'Página do Clubinho nos sites'`, route: `'/vip/site'` },
  'economy.tb_club_plan': { kind: 'Selo de plano', name: 't.name', route: `'/vip/planos'` },
  'economy.tb_giveaway': { kind: 'Sorteio', name: 't.title', route: `'/vip/sorteios'` },
  'economy.tb_supporter_code': { kind: 'Apoiador', name: 't.code', route: `'/apoiadores'` },
  'fnbrawards.tb_event': { kind: 'FNBR Awards', name: 't.title', route: `'/awards/' || t.id_event` },
  'fnbrawards.tb_category': { kind: 'Categoria do FNBR Awards', name: 't.title', route: `'/awards/' || t.fk_id_event` },
  'fnbrawards.tb_nominee': { kind: 'Indicado do FNBR Awards', name: 't.name', route: `(SELECT '/awards/' || c.fk_id_event FROM fnbrawards.tb_category c WHERE c.id_category = t.fk_id_category)` },
  'gamification.tb_elemental_category': { kind: 'Categoria de elementais', name: 't.name', route: `'/elementario'` },
  'gamification.tb_elemental_cover': { kind: 'Capa de elementais', name: `COALESCE(t.name, 'Sem nome')`, route: `'/elementario'` },
  'gamification.tb_elemental_news': { kind: 'Notícia do Elementário', name: 't.title', route: `'/elementario'` },
  'gamification.tb_elemental_season': { kind: 'Temporada de elementais', name: 't.name', route: `'/elementario'` },
  'gamification.tb_elemental_season_theme': { kind: 'Aparência da temporada', name: `(SELECT s.name || ', versão ' || t.version FROM gamification.tb_elemental_season s WHERE s.id_season = t.fk_id_season)`, route: `'/elementario'`, isOld: 'NOT t.is_published' },
  'gamification.tb_elemental_sprite': { kind: 'Elemental', name: 't.name', route: `'/elementario'` },
  'gamification.tb_elemental_variant': { kind: 'Elemental', name: 't.name', route: `'/elementario'` },
  'gamification.tb_elemental_user_config': { kind: 'Foto de perfil', name: `COALESCE(t.display_name, 'Membro')`, route: `'/members/' || t.fk_id_user` },
  'gamification.tb_fortme_content': { kind: 'Conteúdo do FortMe', name: 't.name', route: `'/bots/fortme/conteudo'`, isOld: `t.status = 'deleted'` },
  'gamification.tb_fortcards_card': { kind: 'Card do FortCards', name: `'#' || t.id_card`, route: `'/bots/fortcards/colecao/cards'` },
  'gamification.tb_fortcards_cover': { kind: 'Capa do FortCards', name: `COALESCE(t.name, 'Sem nome')`, route: `'/bots/fortcards/colecao/covers'` },
  'gamification.tb_fortcards_rarity': { kind: 'Raridade do FortCards', name: 'COALESCE(t.name, t.rarity_key)', route: `'/fortcards/raridades'` },
  'gamification.tb_fortcards_notice': { kind: 'Notificação', name: 't.title', route: `'/fortcards/notificacoes'` },
  'gamification.tb_game': { kind: 'Jogo', name: 't.title', route: `'/jogos/' || t.code` },
};
const PER_TABLE = 6;

async function tables(db: Db): Promise<Table[]> {
  const { rows } = await db.query(
    `SELECT c.table_schema || '.' || c.table_name AS name, json_agg(json_build_object('name', c.column_name, 'type', c.data_type, 'isNullable', c.is_nullable = 'YES', 'isGenerated', c.is_generated = 'ALWAYS')) AS columns
     FROM information_schema.columns c JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
     WHERE c.table_schema <> ALL($1) AND c.table_schema || '.' || c.table_name <> ALL($2) AND c.data_type IN ('text', 'character varying', 'json', 'jsonb')
     GROUP BY 1 ORDER BY 1`, [UNTOUCHED_SCHEMAS, UNTOUCHED]);
  return rows;
}
const usable = ({ columns }: Table) => columns.filter(({ isGenerated }) => !isGenerated);
const uses = (columns: Column[]) => columns.map(({ name }) => `STRPOS(t."${name}"::text, $1) > 0`).join(' OR ');

/** Os lugares de agora primeiro. De cada tipo vêm os primeiros; `total` conta todos. */
export async function assetUsage(id: string, db: Db = pool): Promise<{ total: number; places: AssetPlace[] }> {
  let total = 0;
  const places: AssetPlace[] = [];
  for (const table of await tables(db)) {
    if (NOT_A_PLACE.includes(table.name) || !usable(table).length) continue;
    const { kind, name, route, isOld } = PLACES[table.name] ?? { kind: 'Outro lugar', name: `'${table.name}'` };
    const { rows } = await db.query(
      `SELECT COALESCE((${name})::text, 'Sem nome') AS name, (${route ?? 'NULL'})::text AS route, COALESCE(${isOld ?? 'FALSE'}, FALSE) AS "isOld", (COUNT(*) OVER ())::int AS total
       FROM ${table.name} t WHERE ${uses(usable(table))} ORDER BY 3, 1 LIMIT ${PER_TABLE}`, [id]);
    total += rows[0]?.total ?? 0;
    places.push(...rows.map((row) => ({ kind, name: row.name, route: row.route, isOld: row.isOld })));
  }
  return { total, places: places.sort((a, b) => Number(a.isOld) - Number(b.isOld)) };
}

/** Sem a imagem de origem, a mídia que o Telegram guardou dela também sai. */
const fileIdOf = ({ columns }: Table) => {
  const sources = columns.filter(({ name }) => SOURCES.includes(name));
  return columns.some(({ name }) => name === 'telegram_file_id') && sources.length ? { sources } : null;
};

/** Troca a imagem em todos os lugares, também nas versões antigas: a anterior deixa de existir. */
export async function moveAsset(db: Db, from: string, to: string): Promise<void> {
  for (const table of await tables(db)) {
    const file = fileIdOf(table);
    const columns = usable(table).filter(({ name }) => !(file && name === 'telegram_file_id'));
    if (!columns.length) continue;
    const changes = columns.map(({ name, type }) => `"${name}" = REPLACE(t."${name}"::text, $1, $2)::${type}`);
    if (file) changes.push(`telegram_file_id = CASE WHEN ${uses(file.sources)} THEN NULL ELSE t.telegram_file_id END`);
    await db.query(`UPDATE ${table.name} t SET ${changes.join(', ')} WHERE ${uses(columns)}`, [from, to]);
  }
}

/** Esvazia os campos que só tinham esta imagem, para o lugar voltar ao que mostra sem nenhuma. Um campo obrigatório fica como está, sem a imagem. */
export async function clearAsset(db: Db, id: string): Promise<void> {
  for (const table of await tables(db)) {
    const file = fileIdOf(table);
    for (const { name } of usable(table).filter(({ type, isNullable }) => isNullable && !type.startsWith('json'))) {
      await db.query('SAVEPOINT campo');
      try {
        await db.query(`UPDATE ${table.name} t SET "${name}" = NULL${file && SOURCES.includes(name) ? ', telegram_file_id = NULL' : ''} WHERE t."${name}" = '/uploads/assets/' || $1`, [id]);
      } catch (error) {
        // A linha não pode ficar sem imagem nenhuma. Outro erro não é daqui.
        if (!String((error as { code?: string }).code).startsWith('23')) throw error;
        await db.query('ROLLBACK TO SAVEPOINT campo');
      }
      await db.query('RELEASE SAVEPOINT campo');
    }
  }
}
