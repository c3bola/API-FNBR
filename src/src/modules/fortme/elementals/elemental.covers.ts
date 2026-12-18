import { Injectable } from '@nestjs/common';
import { pool } from '../../../infra/database/postgres.config';
import { transaction } from '../../../infra/database/transaction';
import { answer, button, html, markup, mediaSource, Notice, Reply, Session, text, withAnswer } from '../fortme.session';
import { ElementalCatalog } from './elemental.catalog';
import { closeRow, ElementalImages } from './elemental.images';

interface Cover { id: string; name: string | null; telegram_file_id: string | null; source_url: string | null; is_default: boolean }

const COVER = 'id_cover AS id, name, telegram_file_id, source_url, is_default';

/** Jardim dos elementais e a capa que o acompanha. */
@Injectable()
export class ElementalCovers {
  constructor(private readonly catalog: ElementalCatalog, private readonly images: ElementalImages) {}

  async garden(session: Session): Promise<Reply> {
    const [season, seasons, cover] = await Promise.all([this.catalog.season(), this.catalog.garden(session.userId), this.cover(session)]);
    const helps = await this.catalog.helpsGiven(session.userId, season.id);
    const lines = seasons.map((row) => {
      const filled = row.available ? Math.round((row.owned / row.available) * 10) : 0;
      return `${seasonMedal(row)} ${html(row.code)}: ${'█'.repeat(filled)}${'░'.repeat(10 - filled)} ${row.owned}/${row.available}`;
    });
    const currentSeason = seasons.find((row) => row.code === season.code);
    const dominated = currentSeason?.dominated ?? 0;
    const caption = `Jardim dos elementais de <b>${session.name}</b>\n\n${lines.join('\n')}\n\n`
      + `<b>${session.name}</b> dominou ${dominated} elementais e ajudou ${helps} vez(es) na temporada ${html(season.name)}.`
      + (session.isVip ? '' : '\n\n<blockquote>Quer personalizar a capa do seu Jardim? Entre no Clubinho Fortnite Brasil!</blockquote>');
    const rendered = await this.images.renderPublishedTemplate(session, 'garden_cover', 'jardim', {
      fields: {
        'garden.user': session.context.displayName || session.context.username || 'Colecionador',
        'garden.season': season.name,
        'garden.progress': `${currentSeason?.owned ?? 0}/${currentSeason?.available ?? 0}`,
        'garden.stats': `${currentSeason?.owned ?? 0}/${currentSeason?.available ?? 0} · ${dominated} dominados · ${helps} ajudas`,
      },
      images: { 'garden.cover': cover?.source_url ?? null },
    }, { caption });
    if (rendered) return rendered;
    const media = cover && mediaSource(cover.telegram_file_id, cover.source_url);
    return media ? { status: 'ok', response: { type: 'photo', ...media, caption, parseMode: 'HTML' } } : text(caption);
  }

  /** Respondendo a uma foto, ela vira a capa pessoal; sem foto, abre a galeria. */
  async choose(session: Session): Promise<Reply> {
    const fileId = session.context.telegramPhotoFileId;
    if (!fileId) return this.gallery(session, 0);
    await transaction(async (client) => {
      await client.query('DELETE FROM gamification.tb_elemental_cover WHERE fk_id_user = $1', [session.userId]);
      const created = await client.query(
        'INSERT INTO gamification.tb_elemental_cover (fk_id_user, telegram_file_id, name) VALUES ($1, $2, $3) RETURNING id_cover',
        [session.userId, fileId, session.argument.slice(0, 100) || null]);
      await client.query(SET_COVER, [session.userId, created.rows[0].id_cover]);
    });
    return text('✅ <b>Capa personalizada salva!</b>\n\nUse /jardim para ver como ficou.');
  }

  async addGlobal(session: Session): Promise<Reply> {
    if (!session.context.telegramPhotoFileId) throw new Notice('⚠️ Responda a uma imagem com /addcapaglobal [nome da capa] para adicioná-la à galeria.');
    const name = session.argument.slice(0, 100) || 'Capa sem nome';
    await pool.query('INSERT INTO gamification.tb_elemental_cover (telegram_file_id, name) VALUES ($1, $2)', [session.context.telegramPhotoFileId, name]);
    return text(`✅ Capa <b>${html(name)}</b> adicionada à galeria!`);
  }

  async gallery(session: Session, index: number): Promise<Reply> {
    this.requireVip(session);
    const { rows: covers } = await pool.query<Cover>(
      `SELECT ${COVER} FROM gamification.tb_elemental_cover WHERE fk_id_user IS NULL AND is_active ORDER BY is_default DESC, display_order, created_at`);
    if (!covers.length) throw new Notice('❌ Nenhuma capa disponível na galeria. Responda a uma foto com /addcapa para usar a sua.');
    const last = covers.length - 1;
    const position = Math.min(index, last);
    const cover = covers[position];
    const go = (label: string, target: number) => button(label, target === position || target < 0 || target > last ? 'noop' : `el_cnav_${target}`);
    const caption = `🖼️ <b>Galeria de Capas</b>\n\n<b>Nome:</b> ${html(cover.name)}\n${cover.is_default ? '<i>(Capa padrão do bot)</i>\n' : ''}`
      + '\n<blockquote>Para usar uma imagem sua, responda a ela com /addcapa.</blockquote>';
    return {
      status: 'ok',
      response: {
        type: 'photo', ...mediaSource(cover.telegram_file_id, cover.source_url), caption, parseMode: 'HTML',
        replyMarkup: markup([
          [go('⏮️', 0), go('◀️', position - 1), button(`${position + 1}/${covers.length}`, 'noop'), go('▶️', position + 1), go('⏭️', last)],
          [button('✅ Definir', `el_cset_${cover.id}`)],
          ...(session.isAdmin ? [[button('🌟 Definir como padrão', `el_cdef_${cover.id}`)]] : []),
          closeRow(),
        ]),
      },
    };
  }

  async select(session: Session, coverId: string): Promise<Reply> {
    this.requireVip(session);
    const cover = await pool.query('SELECT 1 FROM gamification.tb_elemental_cover WHERE id_cover = $1 AND fk_id_user IS NULL AND is_active', [coverId]);
    if (!cover.rows[0]) throw new Notice('❌ Capa não encontrada.');
    await pool.query(SET_COVER, [session.userId, coverId]);
    return answer('✅ Capa do Jardim atualizada com sucesso!', true);
  }

  async setDefault(session: Session, coverId: string): Promise<Reply> {
    await transaction(async (client) => {
      await client.query('UPDATE gamification.tb_elemental_cover SET is_default = FALSE WHERE fk_id_user IS NULL AND is_default');
      const updated = await client.query('UPDATE gamification.tb_elemental_cover SET is_default = TRUE WHERE id_cover = $1 AND fk_id_user IS NULL AND is_active', [coverId]);
      if (!updated.rowCount) throw new Notice('❌ Capa não encontrada.');
    });
    // A capa padrão é sempre a primeira da galeria.
    return withAnswer(await this.gallery(session, 0), '🌟 Capa definida como padrão do bot!');
  }

  /** A capa pessoal só vale enquanto a pessoa for assinante ou administradora. */
  private async cover(session: Session): Promise<Cover | null> {
    const result = await pool.query<Cover>(
      `SELECT ${COVER} FROM gamification.tb_elemental_cover c
       WHERE is_active AND (fk_id_user IS NULL
         OR ($2 AND id_cover = (SELECT fk_id_cover FROM gamification.tb_elemental_user_config WHERE fk_id_user = $1)))
       ORDER BY ($2 AND id_cover IS NOT DISTINCT FROM (SELECT fk_id_cover FROM gamification.tb_elemental_user_config WHERE fk_id_user = $1)) DESC,
                is_default DESC, display_order, created_at LIMIT 1`, [session.userId, session.isVip]);
    return result.rows[0] ?? null;
  }

  private requireVip(session: Session): void {
    if (!session.isVip) throw new Notice('❌ A personalização da capa do Jardim é exclusiva para membros do Clubinho Fortnite Brasil.');
  }
}

const SET_COVER = `
  INSERT INTO gamification.tb_elemental_user_config (fk_id_user, fk_id_cover) VALUES ($1, $2)
  ON CONFLICT (fk_id_user) DO UPDATE SET fk_id_cover = EXCLUDED.fk_id_cover, updated_at = NOW()`;

function seasonMedal({ available, owned, dominated }: { available: number; owned: number; dominated: number }): string {
  if (!available) return '🏅';
  if (owned === available) return dominated === available ? '🏆' : '🥇';
  const percentage = (owned / available) * 100;
  return percentage >= 80 ? '🥈' : percentage >= 70 ? '🥉' : '🏅';
}
