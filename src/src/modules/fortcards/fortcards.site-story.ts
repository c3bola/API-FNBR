import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../../shared/http';
import { clubRightsService } from '../vips/club-rights.service';
import { fortcardsSite, siteCard } from './fortcards.site';
import { cardsByCode, clubPages, StoryClub } from './fortcards.story';
import { PageContent, Slot } from './fortcards.story-pages';

/**
 * Um álbum só aparece quando está no ar e a capa e todas as páginas publicadas já têm imagem, para ninguém abrir um pela metade.
 * As que falharam ficam de fora e não seguram as outras.
 */
export const STORY_READY = `s.is_published AND NOT EXISTS (
  SELECT 1 FROM gamification.tb_fortcards_story_page p WHERE p.fk_id_story = s.id_story AND NOT p.is_hidden AND p.published_version IS NOT NULL AND p.live IS NULL AND p.render_error IS NULL)
  AND EXISTS (SELECT 1 FROM gamification.tb_fortcards_story_page p WHERE p.fk_id_story = s.id_story AND p.is_cover AND p.live IS NOT NULL)`;
const SHOWN = 'NOT p.is_hidden AND p.published_version IS NOT NULL AND p.live IS NOT NULL';

interface Live { imageUrl: string; slots: Slot[]; content: PageContent; veilUrl?: string }
interface LivePage { id: number; isCover: boolean; isClub: boolean; narrationUrl: string | null; live: Live }
const CLUB = 's.club_access AS access, s.club_percent AS percent, s.club_text AS text';

/** Os álbuns ilustrados no site: a imagem pronta de cada página e o lugar de cada card. */
class FortcardsSiteStory {
  async list() {
    const { rows } = await pool.query(
      `SELECT ${CLUB}, s.code, s.title, s.description, s.chapter_label AS "chapterLabel", cover.live->>'imageUrl' AS "coverUrl", totals.pages, totals.cards,
              (SELECT JSON_AGG(JSON_BUILD_OBJECT('id', p.id_page, 'isCover', p.is_cover, 'isClub', p.is_club) ORDER BY p.position, p.id_page) FROM gamification.tb_fortcards_story_page p
               WHERE p.fk_id_story = s.id_story AND ${SHOWN}) AS shown
       FROM gamification.tb_fortcards_story s JOIN gamification.tb_fortcards_story_page cover ON cover.fk_id_story = s.id_story AND cover.is_cover
       CROSS JOIN LATERAL (SELECT (COUNT(DISTINCT p.id_page) FILTER (WHERE NOT p.is_cover))::int AS pages, COUNT(DISTINCT LOWER(slot->>'code'))::int AS cards
         FROM gamification.tb_fortcards_story_page p LEFT JOIN LATERAL JSONB_ARRAY_ELEMENTS(p.live->'slots') slot ON TRUE WHERE p.fk_id_story = s.id_story AND ${SHOWN}) totals
       WHERE ${STORY_READY} ORDER BY s.display_order, s.id_story`);
    return rows.map(({ access, percent, text: _text, shown, ...story }) => ({ ...story, clubPages: clubPages(shown, { access, percent }).size }));
  }

  /** Para quem não é do Clubinho, uma página bloqueada sai sem a imagem, os textos e os cards: nada dela chega ao navegador. */
  async get(code: string, userId: string | null = null) {
    const { club, pages, ...view } = await this.live(code);
    const only = clubPages(pages, club);
    const locked = only.size && !(userId && await clubRightsService.has(userId, 'paginasAlbum')) ? only : new Set<number>();
    const open = pages.filter((page) => !locked.has(page.id));
    const cards = await cardsByCode(open.flatMap((page) => page.live.slots.map((slot) => slot.code)));
    return {
      ...view, clubText: locked.size ? club.text : null, cards: [...cards.values()].map(siteCard),
      pages: pages.map(({ id, isCover, narrationUrl, live: { imageUrl, veilUrl, content, slots } }) => locked.has(id)
        ? { id, isCover, isLocked: true, imageUrl: veilUrl ?? null, ...content, scene: '', story: '', effect: 'none', narrationUrl: null, slots: [] }
        : { id, isCover, isLocked: false, imageUrl, ...content, narrationUrl: view.soundEnabled ? narrationUrl : null, slots: slots.map(({ code: cardCode, ...slot }) => ({ cardId: cards.get(cardCode.toLowerCase())?.id ?? null, ...slot })) }),
    };
  }

  private async live(code: string) {
    const story = (await pool.query<StoryClub & { id: number; code: string; title: string; description: string; chapterLabel: string; effectsEnabled: boolean; soundEnabled: boolean; copyGuardEnabled: boolean; musicUrl: string | null; turnSoundUrl: string | null }>(
      `SELECT ${CLUB}, s.id_story AS id, s.code, s.title, s.description, s.chapter_label AS "chapterLabel", s.effects_enabled AS "effectsEnabled", s.sound_enabled AS "soundEnabled", s.copy_guard_enabled AS "copyGuardEnabled",
              CASE WHEN s.sound_enabled THEN s.music_url END AS "musicUrl", CASE WHEN s.sound_enabled THEN s.turn_sound_url END AS "turnSoundUrl"
       FROM gamification.tb_fortcards_story s WHERE s.code = $1 AND ${STORY_READY}`, [code])).rows[0];
    if (!story) throw new HttpError(404, 'Este álbum não existe ou ainda não está no ar.');
    const { id, access, percent, text, ...view } = story;
    const pages = (await pool.query<LivePage>(
      `SELECT p.id_page AS id, p.is_cover AS "isCover", p.is_club AS "isClub", p.narration_url AS "narrationUrl", p.live FROM gamification.tb_fortcards_story_page p
       WHERE p.fk_id_story = $1 AND ${SHOWN} ORDER BY p.is_cover DESC, p.position, p.id_page`, [id])).rows;
    return { ...view, club: { access, percent, text }, pages };
  }

  /** Os cards deste álbum que a pessoa tem, também os das páginas bloqueadas: a coleção é dela. */
  async owned(code: string, userId: string) {
    const codes = (await this.live(code)).pages.flatMap((page) => page.live.slots.map((slot) => slot.code));
    const ids = [...(await cardsByCode(codes)).values()].map((card) => card.id);
    return { cards: (await pool.query('SELECT fk_id_card AS id, GREATEST(amount, 1) AS amount FROM gamification.tb_fortcards_album WHERE fk_id_user = $1 AND fk_id_card = ANY($2::int[])', [userId, ids])).rows };
  }

  /** O álbum de outra pessoa, se o perfil dela for público. */
  async collector(handle: string, code: string) {
    const { userId, person } = await fortcardsSite.publicPlayer(handle);
    return { person, ...await this.owned(code, userId) };
  }
}

export const fortcardsSiteStory = new FortcardsSiteStory();
