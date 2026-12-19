import { Injectable } from '@nestjs/common';
import { FortmeDirectMessage } from '../../generated/fortme/models';
import { pool } from '../../infra/database/postgres.config';
import { TODAY } from '../bots/bots.service';
import { html, logMessage, medal, mention, mediaSource, Notice, Reply, Session, text } from './fortme.session';

const SKINS: Record<string, { name: string; loved: string; hated: string }> = {
  fortme: { name: 'FortMe', loved: 'MAIS AMADO', hated: 'MAIS ODIADO' },
  fortgirl: { name: 'FortGirl', loved: 'MAIS AMADA', hated: 'MAIS ODIADA' },
  jonesyme: { name: 'JonesyMe', loved: 'JONESY FAVORITO', hated: 'JONESY MENOS FAVORITO' },
};
const ALIASES: Record<string, string> = { tryhardme: 'tryhard', sprites: 'elementais', fortgirls: 'fortgirl', jonesy: 'jonesyme' };
const LIST = '• /ranking x1 - Top X1\n• /ranking fortme - Mais amado/odiado\n• /ranking fortgirl - Mais amada/odiada\n'
  + '• /ranking jonesyme - Jonesy favorito/menos favorito\n• /ranking tryhard - Mais tryhard/banana\n• /ranking elementais - Top Colecionadores';
const RESETS = '\n\n💡 <i>Ranking reseta todo dia!</i>';

/** Grupos em que o bot ($1) está ativo. */
const GROUPS = `
  SELECT c.id_comunidade AS id, c.platform_id::bigint::float8 AS "chatId" FROM community.tb_comunidade c
  JOIN bot_engine.tb_comunidade_bot_setting s ON s.fk_id_comunidade = c.id_comunidade AND s.fk_id_bot = $1 AND s.is_enabled AND s.presence <> 'absent'
  WHERE c.status = 'active' AND c.platform = 'telegram'`;

const person = (row: { telegramId: number; name: string }) => mention(row.telegramId, row.name);

@Injectable()
export class FortmeRankings {
  async show(session: Session): Promise<Reply> {
    const type = rankingType(session.argument) || 'x1';
    if (type === 'elementais') return this.collectors();
    if (!session.communityId) throw new Notice('❌ Este comando só funciona em grupos!');
    if (type === 'x1') return this.duels(session.communityId);
    if (type === 'tryhard') return this.tryhard(session.communityId);
    if (SKINS[type]) return this.skins(session.communityId, type);
    return text(`❌ <b>Tipo de ranking inválido!</b>\n\n<i>Rankings disponíveis:</i>\n${LIST}`);
  }

  /** Publica o ranking do dia em todos os grupos ativos. Grupos sem movimento ficam de fora. */
  async send(session: Session): Promise<Reply> {
    if (session.communityId) throw new Notice('⚠️ Este comando só pode ser usado no privado do bot.');
    const type = rankingType(session.argument);
    if (type !== 'tryhard' && type !== 'x1' && !SKINS[type]) {
      return text('📊 <b>Comando /sendrank</b>\n\n<b>Uso:</b> <code>/sendrank &lt;tipo&gt;</code>\n\n<b>Tipos disponíveis:</b>\n'
        + '🔥 <code>tryhard</code> - Maior tryhard e maior embananado do dia\n🌸 <code>fortgirl</code> - Skin mais amada e mais odiada do dia\n'
        + '👤 <code>jonesyme</code> - Jonesy mais amado e mais odiado do dia\n🎮 <code>fortme</code> - FortMe mais amado e mais odiado do dia\n'
        + '⚔️ <code>x1</code> - Top 5 de vitórias em duelos do dia');
    }
    const { botId } = session.context;
    const messages = type === 'x1' ? await this.duelMessages(botId) : type === 'tryhard' ? await this.tryhardMessages(botId) : await this.skinMessages(botId, type);
    if (!messages.length) return text('ℹ️ Nenhum grupo teve movimento nesse ranking hoje. Nada foi enviado.');
    const groups = new Set(messages.map((message) => message.chatId)).size;
    const log = await logMessage(botId, `📊 <b>Comando /sendrank executado</b>\n\n👤 <b>Admin:</b> ${session.name}\n📝 <b>Tipo:</b> ${type}\n🏠 <b>Grupos:</b> ${groups}`);
    return text(`✅ Ranking de <b>${type}</b> a caminho de ${groups} grupo(s)!`, undefined, { directMessages: [...messages, ...log] });
  }

  // No grupo ---------------------------------------------------------------------------------------------------

  private async duels(communityId: string): Promise<Reply> {
    const { rows } = await pool.query(
      `SELECT p.telegram_id::float8 AS "telegramId", p.name, COUNT(*) FILTER (WHERE d.winner_id = p.id_user)::int AS wins, COUNT(*)::int AS total
       FROM gamification.tb_duel d JOIN iam.vw_user_profile p ON p.id_user IN (d.challenger_id, d.challenged_id)
       WHERE d.fk_id_comunidade = $1 AND (d.status = 'finished' OR d.winner_id IS NOT NULL)
       GROUP BY p.telegram_id, p.name HAVING COUNT(*) FILTER (WHERE d.winner_id = p.id_user) > 0 ORDER BY wins DESC, total, p.name LIMIT 10`, [communityId]);
    if (!rows.length) return text('🏆 <b>Ranking de X1s:</b>\n\n🤷‍♂️ Ninguém venceu um duelo ainda!\n💥 Use /x1 em resposta à mensagem de alguém para começar!');
    const lines = rows.map((row, index) => `${medal(index)} <b>${index + 1}.</b> ${person(row)} – ${row.wins} vitória(s) (${((row.wins / row.total) * 100).toFixed(1)}%)`);
    const title = rows[0].wins >= 10 ? '\n\n👑 <b>LENDA DO X1!</b> 👑' : rows[0].wins >= 5 ? '\n\n🔥 <b>DOMINANDO OS DUELOS!</b> 🔥' : '';
    return text(`🏆 <b>Top 10 X1 do Grupo:</b>\n\n${lines.join('\n')}${title}\n\n💡 <i>Use /ranking [tipo] para outros rankings:</i>\n${LIST}`);
  }

  private async skins(communityId: string, feature: string): Promise<Reply> {
    const { name, loved, hated } = SKINS[feature];
    const { rows } = await pool.query(
      `SELECT DISTINCT ON (v.vote) v.vote, p.telegram_id::float8 AS "telegramId", p.name, COUNT(*)::int AS total
       FROM gamification.tb_fortme_daily_usage u JOIN gamification.tb_fortme_feature f ON f.id_feature = u.fk_id_feature
       JOIN gamification.tb_fortme_vote v ON v.fk_daily_usage = u.id_usage JOIN iam.vw_user_profile p ON p.id_user = u.fk_id_user
       WHERE u.fk_id_comunidade = $1 AND f.code = $2 AND u.usage_date = ${TODAY}
       GROUP BY v.vote, p.telegram_id, p.name ORDER BY v.vote, total DESC, p.name`, [communityId, feature]);
    if (!rows.length) return text(`💖 <b>Ranking ${name}:</b>\n\n🤷‍♂️ Ninguém votou ainda hoje!\nUse /${feature} para começar!`);
    const top = (vote: string) => rows.find((row) => row.vote === vote);
    const [heart, hat] = [top('heart'), top('hat')];
    return text(`💖 <b>Ranking ${name} do Dia:</b>\n\n${[
      heart ? `💖 <b>${loved}:</b> ${person(heart)}\n   ${heart.total} voto(s) ❤️` : '',
      hat ? `😡 <b>${hated}:</b> ${person(hat)}\n   ${hat.total} voto(s) 😡` : '',
    ].filter(Boolean).join('\n\n')}${RESETS}`);
  }

  private async tryhard(communityId: string): Promise<Reply> {
    const { rows } = await pool.query(
      `SELECT p.telegram_id::float8 AS "telegramId", p.name, u.tryhard_percentage AS value
       FROM gamification.tb_fortme_daily_usage u JOIN iam.vw_user_profile p ON p.id_user = u.fk_id_user
       WHERE u.fk_id_comunidade = $1 AND u.usage_date = ${TODAY} AND u.tryhard_percentage IS NOT NULL ORDER BY u.tryhard_percentage DESC, u.created_at`, [communityId]);
    if (!rows.length) return text('⛏️ <b>Ranking Tryhard:</b>\n\n🤷‍♂️ Ninguém usou /tryhardme hoje!\nUse /tryhardme para começar!');
    const [most, least] = [rows[0], rows[rows.length - 1]];
    return text(`⛏️ <b>Ranking Tryhard do Dia:</b>\n\n🌟 <b>MAIS TRYHARD:</b> ${person(most)}\n   ${most.value}% tryhard!\n\n`
      + `🍌 <b>MAIS EMBANANADO:</b> ${person(least)}\n   ${100 - least.value}% banana!${RESETS}`);
  }

  private async collectors(): Promise<Reply> {
    const { rows } = await pool.query(
      `SELECT p.telegram_id::float8 AS "telegramId", p.name, COUNT(*)::int AS total
       FROM gamification.tb_elemental_collection c JOIN gamification.tb_elemental_season s ON s.id_season = c.fk_id_season AND s.is_active
       JOIN iam.vw_user_profile p ON p.id_user = c.fk_id_user AND p.status = 'active'
       WHERE NOT EXISTS (SELECT 1 FROM gamification.tb_elemental_user_config config WHERE config.fk_id_user = p.id_user AND NOT config.ranking_enabled)
       GROUP BY p.telegram_id, p.name ORDER BY total DESC, p.name LIMIT 10`);
    if (!rows.length) return text('📦 <b>Ranking de Colecionadores:</b>\n\n🤷‍♂️ Ninguém começou uma coleção ainda!\nUse /elementais para começar a coletar!');
    const lines = rows.map((row, index) => `${medal(index)} <b>${index + 1}.</b> ${person(row)} – ${row.total} elemental(is)`);
    return text(`📦 <b>Top 10 Colecionadores (Global):</b>\n\n${lines.join('\n')}\n\n💡 <i>Este ranking soma os colecionadores do bot inteiro na temporada atual.</i>`);
  }

  // Para todos os grupos ---------------------------------------------------------------------------------------

  private async duelMessages(botId: string): Promise<FortmeDirectMessage[]> {
    const { rows } = await pool.query(
      `SELECT g."chatId", p.name, COUNT(*)::int AS wins FROM (${GROUPS}) g
       JOIN gamification.tb_duel d ON d.fk_id_comunidade = g.id AND (d.created_at AT TIME ZONE 'America/Sao_Paulo')::date = ${TODAY}
       JOIN iam.vw_user_profile p ON p.id_user = d.winner_id GROUP BY g."chatId", p.id_user, p.name ORDER BY g."chatId", wins DESC, p.name`, [botId]);
    const medals = ['🥇', '🥈', '🥉', '4️⃣', '5️⃣'];
    return byChat(rows).map(([chatId, winners]) => ({
      chatId, type: 'text', parseMode: 'HTML',
      text: `⚔️ <b>TOP 5 X1 DO DIA</b> ⚔️\n\n${winners.slice(0, 5).map((row, index) => `${medals[index]} ${html(row.name)} - ${row.wins} vitória(s)`).join('\n')}`,
    }));
  }

  private async skinMessages(botId: string, feature: string): Promise<FortmeDirectMessage[]> {
    const { rows } = await pool.query(
      `SELECT DISTINCT ON (g."chatId", v.vote) g."chatId", v.vote, c.name, c.telegram_file_id AS "fileId", c.source_url AS url, COUNT(*)::int AS total
       FROM (${GROUPS}) g
       JOIN gamification.tb_fortme_daily_usage u ON u.fk_id_comunidade = g.id AND u.usage_date = ${TODAY}
       JOIN gamification.tb_fortme_feature f ON f.id_feature = u.fk_id_feature AND f.code = $2
       JOIN gamification.tb_fortme_content c ON c.id_content = u.fk_id_content
       JOIN gamification.tb_fortme_vote v ON v.fk_daily_usage = u.id_usage
       GROUP BY g."chatId", v.vote, c.id_content ORDER BY g."chatId", v.vote DESC, total DESC, c.name`, [botId, feature]);
    return rows.map((row) => withMedia(row.chatId, 'photo', mediaSource(row.fileId, row.url), row.vote === 'heart'
      ? `❤️ <b>${SKINS[feature].name} com mais amor do dia:</b>\n${html(row.name)} (${row.total} curtida(s))`
      : `😡 <b>${SKINS[feature].name} com mais ódio do dia:</b>\n${html(row.name)} (${row.total} voto(s))`));
  }

  private async tryhardMessages(botId: string): Promise<FortmeDirectMessage[]> {
    const [{ rows }, { rows: media }] = await Promise.all([
      pool.query(
        `SELECT g."chatId", p.name, u.tryhard_percentage AS value FROM (${GROUPS}) g
         JOIN gamification.tb_fortme_daily_usage u ON u.fk_id_comunidade = g.id AND u.usage_date = ${TODAY} AND u.tryhard_percentage IS NOT NULL
         JOIN iam.vw_user_profile p ON p.id_user = u.fk_id_user ORDER BY g."chatId", u.tryhard_percentage DESC, u.created_at`, [botId]),
      pool.query(
        `SELECT DISTINCT ON (tag) tag, media_type AS type, telegram_file_id AS "fileId", source_url AS url FROM gamification.tb_fortme_content
         WHERE tag IS NOT NULL AND status = 'active' ORDER BY tag, created_at DESC`),
    ]);
    const message = (chatId: number, tag: string, content: string) => {
      const item = media.find((row) => row.tag === tag);
      return withMedia(chatId, item?.type, item && mediaSource(item.fileId, item.url), content);
    };
    return byChat(rows).flatMap(([chatId, people]) => {
      const [most, least] = [people[0], people[people.length - 1]];
      const banana = 100 - least.value;
      return [
        most.value === 100 ? message(chatId, 'tryhard_100', `🔥 ${html(most.name)} atingiu 100% Try Hard! 🔥`)
          : message(chatId, 'tryhard', `🌟 ${html(most.name)} foi o mais Try Hard do dia com ${most.value}%! 🌟`),
        banana === 100 ? message(chatId, 'banana_100', `😂 ${html(least.name)} atingiu 100% Embananado! 😂`)
          : message(chatId, 'banana', `🍌 ${html(least.name)} foi o mais Embananado do dia com ${banana}%! 🍌`),
      ];
    });
  }
}

function rankingType(argument: string): string {
  const type = argument.toLowerCase().split(/\s+/)[0];
  return ALIASES[type] ?? type;
}

function withMedia(chatId: number, type: FortmeDirectMessage['type'], media: ReturnType<typeof mediaSource> | undefined, content: string): FortmeDirectMessage {
  return { chatId, type: media ? type : 'text', ...media, text: content, parseMode: 'HTML' };
}

function byChat<T extends { chatId: number }>(rows: T[]): [number, T[]][] {
  const groups = new Map<number, T[]>();
  for (const row of rows) groups.set(row.chatId, [...groups.get(row.chatId) ?? [], row]);
  return [...groups];
}
