import { randomInt } from 'crypto';
import { Injectable } from '@nestjs/common';
import { pool } from '../../../infra/database/postgres.config';
import { TODAY } from '../../bots/bots.service';
import { answer, button, html, logMessage, markdownMention, markup, mediaSource, Notice, Reply, self, Session, text } from '../fortme.session';

export type SkinFeature = 'fortme' | 'fortgirl' | 'jonesyme';

interface Usage { id: string; messageId: number | null; percentage: number | null; hearts: number; hats: number }
interface Content { id: string; text: string; fileId: string | null; url: string | null }

/** Parâmetros do /registertryhardimage e a etiqueta que cada um grava. */
const TRYHARD_TAGS: Record<string, string> = {
  'tryhard!!normaly': 'tryhard', 'tryhard!!hundred': 'tryhard_100', 'banana!!normaly': 'banana', 'banana!!hundred': 'banana_100',
};

const VOTES = `
  (SELECT COUNT(*)::int FROM gamification.tb_fortme_vote v WHERE v.fk_daily_usage = u.id_usage AND v.vote = 'heart') AS hearts,
  (SELECT COUNT(*)::int FROM gamification.tb_fortme_vote v WHERE v.fk_daily_usage = u.id_usage AND v.vote = 'hat') AS hats`;

/** Skins e porcentagens do dia: uma por pessoa em cada grupo. No privado é só diversão e nada é gravado. */
@Injectable()
export class SkinService {
  async skin(session: Session, feature: SkinFeature): Promise<Reply> {
    const previous = await this.usage(session, feature);
    if (previous) return this.repeated(session, previous);
    const content = await this.randomContent(feature);
    const media = content && mediaSource(content.fileId, content.url);
    if (!content || !media) throw new Notice('❌ Nenhuma imagem disponível no momento. Tente novamente mais tarde.');
    const photo = { type: 'photo' as const, ...media, parseMode: 'Markdown' as const, caption: content.text.replace('{user}', () => markdownMention(session)) };
    if (!session.communityId) return { status: 'ok', response: photo };
    const usageId = await this.record(session, feature, content.id, null);
    if (!usageId) return this.repeated(session, (await this.usage(session, feature))!);
    return { status: 'ok', response: { ...photo, replyMarkup: markup([voteRow(feature, usageId)]) } };
  }

  async tryhard(session: Session): Promise<Reply> {
    const result = (value: number) => text(`⛏️ Hoje o ${self(session)} está ${value}% Try Hard 🌟 e ${100 - value}% Embananado 🍌`);
    const value = randomInt(101);
    if (!session.communityId) return result(value);
    if (await this.record(session, 'tryhardme', null, value)) return result(value);
    const previous = await this.usage(session, 'tryhardme');
    return text(`⛏️ ${self(session)}, você já usou o comando hoje! Você está ${previous?.percentage}% Try Hard 🌟\nAmanhã tem mais!`,
      undefined, previous?.messageId ? { replyToMessageId: previous.messageId } : {});
  }

  async vote(session: Session, feature: SkinFeature, vote: 'heart' | 'hat', usageId: string): Promise<Reply> {
    // A mensagem da skin só é conhecida aqui: guardá-la permite que o comando repetido responda a ela.
    const usage = await pool.query(
      `UPDATE gamification.tb_fortme_daily_usage u SET telegram_message_id = COALESCE($4, telegram_message_id)
       FROM gamification.tb_fortme_feature f
       WHERE f.id_feature = u.fk_id_feature AND f.code = $3 AND u.id_usage = $1 AND u.fk_id_comunidade = $2 RETURNING u.id_usage`,
      [usageId, session.communityId, feature, session.context.telegramMessageId ?? null]);
    if (!usage.rows[0]) throw new Notice('❌ Registro não encontrado.');
    const changed = await pool.query(
      `INSERT INTO gamification.tb_fortme_vote AS current (fk_daily_usage, fk_voter, vote) VALUES ($1, $2, $3)
       ON CONFLICT (fk_daily_usage, fk_voter) DO UPDATE SET vote = EXCLUDED.vote, updated_at = NOW() WHERE current.vote <> EXCLUDED.vote`,
      [usageId, session.userId, vote]);
    if (!changed.rowCount) throw new Notice(vote === 'heart' ? '❤️ Você já curtiu esta skin!' : '😡 Você já votou nesta opção!');
    const { rows: [counts] } = await pool.query(`SELECT ${VOTES} FROM gamification.tb_fortme_daily_usage u WHERE u.id_usage = $1`, [usageId]);
    return answer(vote === 'heart' ? '❤️ Você curtiu esta skin!' : '😡 Você não gostou desta skin!', true,
      { replyMarkup: markup([voteRow(feature, usageId, counts)]) });
  }

  /** Mídias usadas pelo /sendrank tryhard. Cada etiqueta guarda só a mais recente. */
  async registerTryhardImage(session: Session): Promise<Reply> {
    const { telegramPhotoFileId: fileId, telegramMediaType: mediaType = 'photo' } = session.context;
    const options = Object.keys(TRYHARD_TAGS).join(', ');
    if (!fileId) return text(`Responda a uma imagem, GIF ou vídeo com o comando e um dos parâmetros: ${options}.`);
    const key = session.argument.toLowerCase();
    const tag = TRYHARD_TAGS[key];
    if (!tag) return text(`Parâmetro inválido! Use um dos seguintes: ${options}.`);
    await pool.query(
      `WITH feature AS (SELECT id_feature FROM gamification.tb_fortme_feature WHERE code = 'tryhardme'),
       replaced AS (UPDATE gamification.tb_fortme_content SET status = 'deleted', updated_at = NOW()
                    WHERE tag = $1 AND status <> 'deleted' AND fk_id_feature = (SELECT id_feature FROM feature))
       INSERT INTO gamification.tb_fortme_content (fk_id_feature, fk_created_by, name, tag, media_type, telegram_file_id)
       SELECT id_feature, $2, $3, $1, $4, $5 FROM feature`, [tag, session.userId, key, mediaType, fileId]);
    return text(`✅ Mídia registrada para <b>${html(key)}</b>.`, undefined, {
      directMessages: await logMessage(session.context.botId, `📥 <b>Mídia do TryhardMe registrada</b>\n\n🗂️ ${html(key)}\n👤 ${session.name}`, { type: mediaType, fileId }),
    });
  }

  private repeated(session: Session, usage: Usage): Reply {
    return text(`🎯 Ei ${self(session)}, sua skin tá aqui! Dá uma olhada e arrasa no lobby! 🕹️\n\nVotos: ❤️ ${usage.hearts} | 😡 ${usage.hats}`,
      undefined, usage.messageId ? { replyToMessageId: usage.messageId } : {});
  }

  private async randomContent(feature: string): Promise<Content | null> {
    const result = await pool.query(
      `SELECT c.id_content AS id, c.text, c.telegram_file_id AS "fileId", c.source_url AS url
       FROM gamification.tb_fortme_content c JOIN gamification.tb_fortme_feature f ON f.id_feature = c.fk_id_feature
       WHERE f.code = $1 AND f.is_active AND c.status = 'active' AND COALESCE(c.telegram_file_id, c.source_url, '') <> ''
       ORDER BY RANDOM() LIMIT 1`, [feature]);
    return result.rows[0] ?? null;
  }

  private async usage(session: Session, feature: string): Promise<Usage | null> {
    if (!session.communityId) return null;
    const result = await pool.query(
      `SELECT u.id_usage AS id, u.telegram_message_id::float8 AS "messageId", u.tryhard_percentage AS percentage, ${VOTES}
       FROM gamification.tb_fortme_daily_usage u JOIN gamification.tb_fortme_feature f ON f.id_feature = u.fk_id_feature
       WHERE f.code = $1 AND u.fk_id_user = $2 AND u.fk_id_comunidade = $3 AND u.usage_date = ${TODAY}`, [feature, session.userId, session.communityId]);
    return result.rows[0] ?? null;
  }

  /** `null` quando a pessoa já usou hoje. */
  private async record(session: Session, feature: string, contentId: string | null, percentage: number | null): Promise<string | null> {
    const { context } = session;
    const result = await pool.query(
      `INSERT INTO gamification.tb_fortme_daily_usage
         (fk_id_feature, fk_id_content, fk_id_user, fk_id_comunidade, bot_id, telegram_chat_id, telegram_message_id, tryhard_percentage, usage_date)
       SELECT id_feature, $2::uuid, $3::uuid, $4::uuid, $5, $6::bigint, $7::bigint, $8::smallint, ${TODAY} FROM gamification.tb_fortme_feature WHERE code = $1
       ON CONFLICT DO NOTHING RETURNING id_usage`,
      [feature, contentId, session.userId, session.communityId, context.botId, context.telegramChatId, context.telegramMessageId ?? null, percentage]);
    return result.rows[0]?.id_usage ?? null;
  }
}

function voteRow(feature: SkinFeature, usageId: string, counts?: { hearts: number; hats: number }) {
  return [
    button(counts ? `❤️ ${counts.hearts}` : '❤️', `${feature}_heart_${usageId}`),
    button(counts ? `😡 ${counts.hats}` : '😡', `${feature}_hat_${usageId}`),
  ];
}
