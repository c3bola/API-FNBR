import { Injectable } from '@nestjs/common';
import { pool } from '../../../infra/database/postgres.config';
import { transaction } from '../../../infra/database/transaction';
import { answer, button, html, markup, mediaSource, Notice, Reply, Session, text } from '../fortme.session';
import { ElementalCatalog } from './elemental.catalog';
import { clubRightsService } from '../../vips/club-rights.service';
import { say } from '../fortme.responses';
import { closeRow, ElementalImages } from './elemental.images';
import { gardenValues } from './garden.response';

interface Cover { id: string; name: string | null; telegram_file_id: string | null; source_url: string | null; is_default: boolean }

const COVER = 'id_cover AS id, name, telegram_file_id, source_url, is_default';

/** Jardim dos elementais e a capa que o acompanha. */
@Injectable()
export class ElementalCovers {
  constructor(private readonly catalog: ElementalCatalog, private readonly images: ElementalImages) {}

  async garden(session: Session): Promise<Reply> {
    const [season, seasons, cover] = await Promise.all([this.catalog.season(), this.catalog.garden(session.userId), this.cover(session)]);
    const helps = await this.catalog.helpsGiven(session.userId, season.id);
    const values = gardenValues({ name: session.name, seasons, current: season, helps, isVip: session.isVip }, session.responseConfig?.rowText);
    const { owned, total, dominated } = values;
    const caption = say(session, 'jardim', values);
    const media = cover && mediaSource(cover.telegram_file_id, cover.source_url);
    // Uma foto guardada só no Telegram não pode ser desenhada no modelo: a capa escolhida pela pessoa vai como ela é.
    if (media && 'fileId' in media && !cover.source_url) return coverPhoto(media, caption);
    const rendered = await this.images.renderPublishedTemplate(session, 'garden_cover', 'jardim', {
      fields: {
        'garden.user': session.context.displayName || session.context.username || 'Colecionador',
        'garden.season': season.name,
        'garden.progress': `${owned}/${total}`,
        'garden.stats': `${owned}/${total} · ${dominated} dominados · ${helps} ajudas`,
      },
      images: { 'garden.cover': cover?.source_url ?? null },
    }, { caption });
    if (rendered) return rendered;
    return media ? coverPhoto(media, caption) : text(caption);
  }

  /** Respondendo a uma foto, ela vira a capa pessoal; sem foto, abre a galeria. */
  async choose(session: Session): Promise<Reply> {
    const fileId = session.context.telegramPhotoFileId;
    if (!fileId) return this.gallery(session, 0);
    await this.requireBenefit(session);
    await transaction(async (client) => {
      await client.query('DELETE FROM gamification.tb_elemental_cover WHERE fk_id_user = $1', [session.userId]);
      const created = await client.query(
        'INSERT INTO gamification.tb_elemental_cover (fk_id_user, telegram_file_id, name) VALUES ($1, $2, $3) RETURNING id_cover',
        [session.userId, fileId, session.argument.slice(0, 100) || null]);
      await client.query(SET_COVER, [session.userId, created.rows[0].id_cover]);
    });
    return text(say(session, 'addcapa/saved'));
  }

  async addGlobal(session: Session): Promise<Reply> {
    if (!session.context.telegramPhotoFileId) throw new Notice('⚠️ Responda a uma imagem com /addcapaglobal [nome da capa] para adicioná-la à galeria.');
    const name = session.argument.slice(0, 100) || 'Capa sem nome';
    await pool.query('INSERT INTO gamification.tb_elemental_cover (telegram_file_id, name) VALUES ($1, $2)', [session.context.telegramPhotoFileId, name]);
    return text(`✅ Capa <b>${html(name)}</b> adicionada à galeria!`);
  }

  async gallery(session: Session, index: number): Promise<Reply> {
    await this.requireBenefit(session);
    const { rows: covers } = await pool.query<Cover>(
      `SELECT ${COVER} FROM gamification.tb_elemental_cover WHERE fk_id_user IS NULL AND is_active ORDER BY is_default DESC, display_order, created_at`);
    if (!covers.length) throw new Notice('❌ Nenhuma capa disponível na galeria. Responda a uma foto com /addcapa para usar a sua.');
    const last = covers.length - 1;
    const position = Math.min(index, last);
    const cover = covers[position];
    const go = (label: string, target: number) => button(label, target === position || target < 0 || target > last ? 'noop' : `el_cnav_${target}`);
    const caption = say(session, 'addcapa', { cover: html(cover.name), is_default: cover.is_default ? '<i>(Capa padrão do bot)</i>' : '' });
    return {
      status: 'ok',
      response: {
        type: 'photo', ...mediaSource(cover.telegram_file_id, cover.source_url), caption, parseMode: 'HTML',
        replyMarkup: markup([
          [go('⏮️', 0), go('◀️', position - 1), button(`${position + 1}/${covers.length}`, 'noop'), go('▶️', position + 1), go('⏭️', last)],
          [button('✅ Definir', `el_cset_${cover.id}`)],
          closeRow(),
        ]),
      },
    };
  }

  async select(session: Session, coverId: string): Promise<Reply> {
    await this.requireBenefit(session);
    const cover = await pool.query('SELECT 1 FROM gamification.tb_elemental_cover WHERE id_cover = $1 AND fk_id_user IS NULL AND is_active', [coverId]);
    if (!cover.rows[0]) throw new Notice('❌ Capa não encontrada.');
    await pool.query(SET_COVER, [session.userId, coverId]);
    return answer('✅ Capa do Jardim atualizada com sucesso!', true);
  }

  /** A capa pessoal só vale enquanto a pessoa tiver o benefício `capaJardim` ou administrar o bot. */
  private async cover(session: Session): Promise<Cover | null> {
    const result = await pool.query<Cover>(
      `SELECT ${COVER} FROM gamification.tb_elemental_cover c
       WHERE is_active AND (fk_id_user IS NULL
         OR ($2 AND id_cover = (SELECT fk_id_cover FROM gamification.tb_elemental_user_config WHERE fk_id_user = $1)))
       ORDER BY ($2 AND id_cover IS NOT DISTINCT FROM (SELECT fk_id_cover FROM gamification.tb_elemental_user_config WHERE fk_id_user = $1)) DESC,
                is_default DESC, display_order, created_at LIMIT 1`, [session.userId, await this.mayChoose(session)]);
    return result.rows[0] ?? null;
  }

  private async mayChoose(session: Session): Promise<boolean> {
    return session.isAdmin || await clubRightsService.has(session.userId, 'capaJardim');
  }

  private async requireBenefit(session: Session): Promise<void> {
    if (await this.mayChoose(session)) return;
    throw new Notice(session.isVip ? '❌ A capa personalizada do Jardim não está incluída no seu plano do Clubinho.' : '❌ A personalização da capa do Jardim é exclusiva para membros do Clubinho Fortnite Brasil.');
  }
}

const SET_COVER = `
  INSERT INTO gamification.tb_elemental_user_config (fk_id_user, fk_id_cover) VALUES ($1, $2)
  ON CONFLICT (fk_id_user) DO UPDATE SET fk_id_cover = EXCLUDED.fk_id_cover, updated_at = NOW()`;

const coverPhoto = (media: { fileId: string } | { fileUrl: string }, caption: string): Reply => (
  { status: 'ok', response: { type: 'photo', ...media, caption, parseMode: 'HTML' } });
