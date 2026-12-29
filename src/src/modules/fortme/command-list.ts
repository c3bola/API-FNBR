import { pool } from '../../infra/database/postgres.config';
import { GROUP_RULE_COLUMNS, groupDecision, groupRuleJoins } from '../bots/group-policy';
import { html, Session } from './fortme.session';

/**
 * Os comandos que a pessoa pode usar neste chat, por módulo: a lista do /help de todos os bots desta API. Um comando criado, desligado ou restrito no
 * painel aparece ou some sozinho. `isShort` deixa só os nomes, para o que precisa caber na legenda de uma foto.
 */
export async function commandList(session: Session, isShort = false): Promise<string> {
  const { rows: found } = await pool.query(
    `SELECT m.name AS module, c.command_trigger AS trigger, c.description, c.access_level AS access, ${GROUP_RULE_COLUMNS}
     FROM bot_engine.tb_command c JOIN bot_engine.tb_module m ON m.id_module = c.fk_id_module ${groupRuleJoins('$3')}
     WHERE m.fk_id_bot = $1 AND c.is_active AND (m.status = 'active' OR (m.status = 'testing' AND $2)) AND (c.access_level <> 'admin' OR $2) ORDER BY m.id_module, c.id_command`,
    [session.context.botId, session.isAdmin, session.communityId]);
  const rows: { module: string; trigger: string; description: string | null; access: string }[] = found.filter((row) => !session.communityId || groupDecision(row).allowed);
  const list = (items: typeof rows) => isShort ? items.map((row) => html(row.trigger)).join(' · ')
    : items.map((row) => `${html(row.trigger)}${row.description ? ` - ${html(row.description)}` : ''}${row.access === 'club' ? ' 💎' : ''}`).join('\n');
  const common = rows.filter((row) => row.access !== 'admin');
  const sections = [...new Set(common.map((row) => row.module))].map((module) => `<b>${html(module)}</b>\n${list(common.filter((row) => row.module === module))}`);
  const admin = rows.filter((row) => row.access === 'admin');
  if (admin.length) sections.push(`<b>🔧 Administração</b>\n${list(admin)}`);
  return sections.join('\n\n');
}
