import { Injectable } from '@nestjs/common';
import { pool } from '../../infra/database/postgres.config';
import { announcementsService } from '../announcements/announcements.service';
import { botsService } from '../bots/bots.service';
import { GROUP_RULE_COLUMNS, groupDecision, groupRuleJoins } from '../bots/group-policy';
import { answer, button, columns, html, Keyboard, logMessage, markup, Notice, Reply, Session, text } from './fortme.session';
import { say } from './fortme.responses';

const ROLES: Record<string, string> = { owner: '🔱 Dono', admin: '👑 Administrador', moderator: '🛡️ Moderador' };

interface Admin { id: number; role: string; groupId: string | null; user: { name: string; telegramId: number | string } }

/** /help e os comandos de administração do próprio bot. */
@Injectable()
export class FortmeAdmin {
  async help(session: Session): Promise<Reply> {
    const { rows: found } = await pool.query(
      `SELECT m.name AS module, c.command_trigger AS trigger, c.description, c.access_level AS access, ${GROUP_RULE_COLUMNS}
       FROM bot_engine.tb_command c JOIN bot_engine.tb_module m ON m.id_module = c.fk_id_module ${groupRuleJoins('$3')}
       WHERE m.fk_id_bot = $1 AND c.is_active AND (m.status = 'active' OR (m.status = 'testing' AND $2)) AND (c.access_level <> 'admin' OR $2) ORDER BY m.id_module, c.id_command`,
      [session.context.botId, session.isAdmin, session.communityId]);
    const rows = found.filter((row) => !session.communityId || groupDecision(row).allowed);
    const line = (row: { trigger: string; description: string; access: string }) =>
      `${html(row.trigger)} - ${html(row.description)}${row.access === 'club' ? ' 💎' : ''}`;
    const common = rows.filter((row) => row.access !== 'admin');
    const sections = [...new Set(common.map((row) => row.module))].map((module) =>
      `<b>${html(module)}</b>\n${common.filter((row) => row.module === module).map(line).join('\n')}`);
    const admin = rows.filter((row) => row.access === 'admin');
    if (admin.length) sections.push(`<b>🔧 Administração</b>\n${admin.map(line).join('\n')}`);
    return text(say(session, 'help', { commands: sections.join('\n\n') }));
  }

  // /config ----------------------------------------------------------------------------------------------------

  async config(session: Session): Promise<Reply> {
    return text('⚙️ <b>Configurações do Bot</b>\n\nToque no comando para ver detalhes ou no ícone para ativar/desativar.', await this.commandKeyboard(session));
  }

  async toggleCommand(session: Session, commandId: number): Promise<Reply> {
    const result = await pool.query(
      `UPDATE bot_engine.tb_command c SET is_active = NOT c.is_active, updated_at = NOW() FROM bot_engine.tb_module m
       WHERE m.id_module = c.fk_id_module AND m.fk_id_bot = $1 AND c.id_command = $2 AND c.command_trigger <> '/config' RETURNING c.command_trigger, c.is_active`,
      [session.context.botId, commandId]);
    const command = result.rows[0];
    if (!command) throw new Notice('Comando não encontrado.');
    return answer(`O comando ${command.command_trigger} foi ${command.is_active ? 'ativado ✅' : 'desativado ❌'}.`, false,
      { replyMarkup: markup(await this.commandKeyboard(session)) });
  }

  async commandInfo(session: Session, commandId: number): Promise<Reply> {
    const command = (await this.commands(session)).find((row) => row.id === commandId);
    if (!command) throw new Notice('Comando não encontrado.');
    return answer(`📋 ${command.trigger}: ${command.description}`, true);
  }

  private async commandKeyboard(session: Session): Promise<Keyboard> {
    return columns((await this.commands(session)).flatMap((row) => [
      button(row.trigger, `cmd_info_${row.id}`), button(row.isActive ? '✅' : '☑️', `cmdt_${row.id}`)]), 4);
  }

  /** O próprio /config fica de fora: desligado, só voltaria pelo painel. */
  private async commands(session: Session): Promise<{ id: number; trigger: string; description: string; isActive: boolean }[]> {
    const result = await pool.query(
      `SELECT c.id_command AS id, c.command_trigger AS trigger, c.description, c.is_active AS "isActive"
       FROM bot_engine.tb_command c JOIN bot_engine.tb_module m ON m.id_module = c.fk_id_module
       WHERE m.fk_id_bot = $1 AND c.command_trigger <> '/config' ORDER BY c.command_trigger`, [session.context.botId]);
    return result.rows;
  }

  // /broadcast -------------------------------------------------------------------------------------------------

  /** Entra na mesma fila dos comunicados do painel, com repetição e acompanhamento por grupo. */
  async broadcast(session: Session): Promise<Reply> {
    const { context, argument } = session;
    if (!context.repliedMessageId && !argument) return text('📢 Use /broadcast [texto] ou responda uma mensagem para copiá-la em todos os grupos.');
    const { targets } = await announcementsService.broadcast(context.botId, session.userId, {
      title: `Broadcast de ${context.displayName || context.telegramUserId}`.slice(0, 100),
      ...(context.repliedMessageId
        ? { sourceChatId: context.telegramChatId, sourceMessageId: context.repliedMessageId }
        : { content: `📢 <b>MENSAGEM DO ADMINISTRADOR</b>\n\n${html(argument)}` }),
    });
    return text(`⏳ Broadcast a caminho de <b>${targets}</b> grupo(s). Acompanhe em Comunicados, no painel.`);
  }

  // Administradores --------------------------------------------------------------------------------------------

  async addAdmin(session: Session): Promise<Reply> {
    const { context, argument } = session;
    const [, id, name] = /^(\d{1,15})!!(.+)$/.exec(argument) ?? [];
    const person = context.repliedUserId && !context.repliedUserIsBot
      ? { id: context.repliedUserId, firstName: context.repliedDisplayName, username: context.repliedUsername }
      : id ? { id: Number(id), firstName: name.trim() } : null;
    if (!person) {
      return text('📋 <b>Como adicionar um administrador:</b>\n\n<b>Formato 1:</b> <code>/addadmin id!!nome</code>\nExemplo: <code>/addadmin 123456789!!João</code>\n\n'
        + `<b>Formato 2:</b> responda a mensagem da pessoa com <code>/addadmin</code>\n\n${await this.adminList(session)}`);
    }
    const current = await this.admin(session, person.id);
    if (current) throw new Notice(`⚠️ ${current.user.name} já faz parte da equipe: ${ROLES[current.role]}.`);
    const added = await botsService.addAdmin(context.botId, person, 'admin', null, session.userId);
    return this.staffChange(session, '✅ <b>Administrador adicionado com sucesso!</b>', added.user.name, person.id);
  }

  async removeAdmin(session: Session): Promise<Reply> {
    const { context, argument } = session;
    const id = context.repliedUserId ?? (/^\d{1,15}$/.test(argument) ? Number(argument) : null);
    if (!id) {
      return text('📋 <b>Como remover um administrador:</b>\n\n<b>Formato 1:</b> <code>/rmadmin id</code>\n'
        + `<b>Formato 2:</b> responda a mensagem da pessoa com <code>/rmadmin</code>\n\n${await this.adminList(session)}`);
    }
    const admin = await this.admin(session, id);
    if (!admin) throw new Notice('⚠️ Esta pessoa não administra o bot por aqui. Quem administra o painel é gerenciado por lá.');
    if (admin.role === 'owner') throw new Notice('🔱 Donos do bot não podem ser removidos por aqui.');
    await botsService.removeAdmin(context.botId, admin.id);
    return this.staffChange(session, '✅ <b>Administrador removido com sucesso!</b>', admin.user.name, id);
  }

  private async staffChange(session: Session, title: string, name: string, telegramId: number): Promise<Reply> {
    const summary = `${title}\n\n👤 <b>Nome:</b> ${html(name)}\n🆔 <b>ID:</b> <code>${telegramId}</code>`;
    return text(summary, undefined, { directMessages: await logMessage(session.context.botId, 'configuracao', `${summary}\n🛠️ <b>Por:</b> ${session.name}`) });
  }

  private async admin(session: Session, telegramId: number): Promise<Admin | undefined> {
    return (await this.globalAdmins(session)).find((admin) => Number(admin.user.telegramId) === telegramId);
  }

  private async adminList(session: Session): Promise<string> {
    const lines = (await this.globalAdmins(session)).map((admin) => `${ROLES[admin.role]}: ${html(admin.user.name)} - <code>${admin.user.telegramId}</code>`);
    return `<b>👥 Equipe do bot:</b>\n${lines.join('\n') || 'Apenas quem administra o painel.'}`;
  }

  private async globalAdmins(session: Session): Promise<Admin[]> {
    const admins: Admin[] = await botsService.admins(session.context.botId);
    return admins.filter((admin) => admin.groupId === null);
  }
}
