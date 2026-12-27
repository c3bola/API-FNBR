import { randomInt } from 'crypto';
import { Injectable } from '@nestjs/common';
import { pool } from '../../../infra/database/postgres.config';
import { TODAY } from '../../bots/bots.service';
import { rarityArt, rarityKey } from '../../cosmetics/rarity-art';
import { ElementalImages } from '../elementals/elemental.images';
import { answer, button, html, logMessage, markup, mediaSource, mention, Notice, Reply, Session, text } from '../fortme.session';
import { say } from '../fortme.responses';

export type SkinFeature = 'fortme' | 'fortgirl' | 'jonesyme';

interface Usage { id: string; messageId: number | null; percentage: number | null; hearts: number; hats: number }
interface Content { id: string; name: string; text: string; fileId: string | null; url: string | null }
const COMMAND_LABEL: Record<SkinFeature, string> = { fortme: 'FORTME DO DIA', fortgirl: 'FORTGIRL DO DIA', jonesyme: 'JONESYME DO DIA' };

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
  constructor(private readonly images: ElementalImages) {}

  async skin(session: Session, feature: SkinFeature): Promise<Reply> {
    const previous = await this.usage(session, feature);
    if (previous) return this.repeated(session, feature, previous);
    const content = await this.randomContent(feature);
    const media = content && mediaSource(content.fileId, content.url);
    if (!content || !media) throw new Notice('❌ Nenhuma imagem disponível no momento. Tente novamente mais tarde.');
    const caption = say(session, feature, { phrase: phraseHtml(content.text, session), skin: html(content.name) });
    const usageId = session.communityId ? await this.record(session, feature, content.id, null) : null;
    if (session.communityId && !usageId) return this.repeated(session, feature, (await this.usage(session, feature))!);
    const keyboard = usageId ? [voteRow(feature, usageId)] : undefined;
    if (content.url) {
      const { key, season } = await this.rarity(content.name);
      const { background, frame, gradient } = rarityArt(key);
      const rendered = await this.images.renderPublishedTemplate(session, 'fortme_skin', feature, {
        fields: {
          'skin.command': COMMAND_LABEL[feature],
          'skin.name': content.name,
          'skin.text': content.text.replace('{user}', session.context.displayName || session.context.username || 'Colecionador'),
          'skin.season': season,
        },
        images: { 'skin.image': content.url, 'skin.background': background, 'skin.frame': frame, 'skin.gradient': gradient },
        variant: key,
      }, { caption, keyboard });
      if (rendered) return rendered;
    }
    const photo = { type: 'photo' as const, ...media, parseMode: 'HTML' as const, caption };
    return { status: 'ok', response: keyboard ? { ...photo, replyMarkup: markup(keyboard) } : photo };
  }

  async tryhard(session: Session): Promise<Reply> {
    const respond = async (value: number): Promise<Reply> => {
      const caption = say(session, 'tryhardme', { tryhard: value, banana: 100 - value });
      const tag = value === 100 ? 'tryhard_100' : value === 0 ? 'banana_100' : value >= 50 ? 'tryhard' : 'banana';
      const art = await pool.query(
        `SELECT c.source_url AS url FROM gamification.tb_fortme_content c
         JOIN gamification.tb_fortme_feature f ON f.id_feature = c.fk_id_feature
         WHERE f.code = 'tryhardme' AND c.tag = $1 AND c.status = 'active' AND c.source_url IS NOT NULL
         ORDER BY c.created_at DESC LIMIT 1`,
        [tag],
      );
      const rendered = await this.images.renderPublishedTemplate(session, 'tryhardme_card', 'tryhardme', {
        fields: {
          'tryhard.percentage': `${value}% Try Hard`,
          'tryhard.banana': `${100 - value}% Embananado`,
          'tryhard.user': session.context.displayName || session.context.username || 'Colecionador',
        },
        images: { 'tryhard.image': art.rows[0]?.url ?? null },
      }, { caption });
      return rendered ?? text(caption);
    };
    const value = randomInt(101);
    if (!session.communityId) return respond(value);
    if (await this.record(session, 'tryhardme', null, value)) return respond(value);
    const previous = await this.usage(session, 'tryhardme');
    return text(say(session, 'tryhardme/repeated', { tryhard: previous?.percentage ?? 0 }),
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

  private repeated(session: Session, feature: SkinFeature, usage: Usage): Reply {
    return text(say(session, `${feature}/repeated`, { hearts: usage.hearts, hats: usage.hats }),
      undefined, usage.messageId ? { replyToMessageId: usage.messageId } : {});
  }

  private async randomContent(feature: string): Promise<Content | null> {
    const result = await pool.query(
      `SELECT c.id_content AS id, c.name, c.text, c.telegram_file_id AS "fileId", c.source_url AS url
       FROM gamification.tb_fortme_content c JOIN gamification.tb_fortme_feature f ON f.id_feature = c.fk_id_feature
       WHERE f.code = $1 AND f.is_active AND c.status = 'active' AND COALESCE(c.telegram_file_id, c.source_url, '') <> ''
       ORDER BY RANDOM() LIMIT 1`, [feature]);
    return result.rows[0] ?? null;
  }

  /** As skins do dia são cadastradas à mão: a raridade vem da skin de mesmo nome no catálogo. Sem ela, o roxo de sempre. */
  private async rarity(name: string) {
    const { rows: [skin] } = await pool.query(
      `SELECT s.code AS series, r.code AS rarity, c.intro_chapter AS chapter, c.intro_season AS season
       FROM cosmetics.tb_cosmetic c JOIN cosmetics.tb_cosmetic_family f ON f.id_family = c.fk_id_family AND f.code = 'br'
       JOIN cosmetics.tb_cosmetic_type t ON t.id_type = c.fk_id_type AND t.code = 'outfit'
       LEFT JOIN cosmetics.tb_cosmetic_series s ON s.id_series = c.fk_id_series LEFT JOIN cosmetics.tb_cosmetic_rarity r ON r.id_rarity = c.fk_id_rarity
       WHERE LOWER(c.name) = LOWER($1) ORDER BY c.id_cosmetic LIMIT 1`, [name.trim()]);
    return { key: rarityKey(skin?.series, skin?.rarity, 'Epic'), season: skin?.chapter && skin.season ? `C${skin.chapter}\nT${skin.season}` : '' };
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

/** As frases de Conteúdos são escritas no Markdown simples do Telegram, com `{user}`. O resto da resposta é HTML. */
export function phraseHtml(value: string, { context }: Session): string {
  const person = mention(context.telegramUserId, context.username || context.displayName || 'Colecionador');
  return html(value)
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>')
    .replace(/(^|[^\w*])\*([^*\n]+)\*(?![\w*])/g, '$1<b>$2</b>')
    .replace(/(^|[^\w/])_([^_\n]+)_(?!\w)/g, '$1<i>$2</i>')
    .replaceAll('{user}', () => person);
}

function voteRow(feature: SkinFeature, usageId: string, counts?: { hearts: number; hats: number }) {
  return [
    button(counts ? `❤️ ${counts.hearts}` : '❤️', `${feature}_heart_${usageId}`),
    button(counts ? `😡 ${counts.hats}` : '😡', `${feature}_hat_${usageId}`),
  ];
}
