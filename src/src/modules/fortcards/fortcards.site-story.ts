import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../../shared/http';
import { fortcardsSite, siteCard } from './fortcards.site';
import { cardsByCode } from './fortcards.story';
import { PageContent, Slot } from './fortcards.story-pages';

/**
 * Um álbum só aparece quando está no ar e a capa e todas as páginas publicadas já têm imagem, para ninguém abrir um pela metade.
 * As que falharam ficam de fora e não seguram as outras.
 */
export const STORY_READY = `s.is_published AND NOT EXISTS (
  SELECT 1 FROM gamification.tb_fortcards_story_page p WHERE p.fk_id_story = s.id_story AND NOT p.is_hidden AND p.published_version IS NOT NULL AND p.live IS NULL AND p.render_error IS NULL)
  AND EXISTS (SELECT 1 FROM gamification.tb_fortcards_story_page p WHERE p.fk_id_story = s.id_story AND p.is_cover AND p.live IS NOT NULL)`;
const SHOWN = 'NOT p.is_hidden AND p.published_version IS NOT NULL AND p.live IS NOT NULL';

interface Live { imageUrl: string; slots: Slot[]; content: PageContent }

/** Os álbuns ilustrados no site: a imagem pronta de cada página e o lugar de cada card. */
class FortcardsSiteStory {
  async list() {
    return (await pool.query(
      `SELECT s.code, s.title, s.description, s.chapter_label AS "chapterLabel", cover.live->>'imageUrl' AS "coverUrl", totals.pages, totals.cards
       FROM gamification.tb_fortcards_story s JOIN gamification.tb_fortcards_story_page cover ON cover.fk_id_story = s.id_story AND cover.is_cover
       CROSS JOIN LATERAL (SELECT (COUNT(DISTINCT p.id_page) FILTER (WHERE NOT p.is_cover))::int AS pages, COUNT(DISTINCT LOWER(slot->>'code'))::int AS cards
         FROM gamification.tb_fortcards_story_page p LEFT JOIN LATERAL JSONB_ARRAY_ELEMENTS(p.live->'slots') slot ON TRUE WHERE p.fk_id_story = s.id_story AND ${SHOWN}) totals
       WHERE ${STORY_READY} ORDER BY s.display_order, s.id_story`)).rows;
  }

  async get(code: string) {
    const story = (await pool.query(
      `SELECT s.id_story AS id, s.code, s.title, s.description, s.chapter_label AS "chapterLabel", s.effects_enabled AS "effectsEnabled", s.sound_enabled AS "soundEnabled",
              CASE WHEN s.sound_enabled THEN s.music_url END AS "musicUrl", CASE WHEN s.sound_enabled THEN s.turn_sound_url END AS "turnSoundUrl"
       FROM gamification.tb_fortcards_story s WHERE s.code = $1 AND ${STORY_READY}`, [code])).rows[0];
    if (!story) throw new HttpError(404, 'Este álbum não existe ou ainda não está no ar.');
    const { id, ...view } = story;
    const pages = (await pool.query<{ id: number; isCover: boolean; live: Live }>(
      `SELECT p.id_page AS id, p.is_cover AS "isCover", p.live FROM gamification.tb_fortcards_story_page p WHERE p.fk_id_story = $1 AND ${SHOWN} ORDER BY p.is_cover DESC, p.position, p.id_page`, [id])).rows;
    const cards = await cardsByCode(pages.flatMap((page) => page.live.slots.map((slot) => slot.code)));
    return {
      ...view, cards: [...cards.values()].map(siteCard),
      pages: pages.map(({ id: pageId, isCover, live: { imageUrl, content, slots } }) => ({
        id: pageId, isCover, imageUrl, ...content, slots: slots.map(({ code: cardCode, ...slot }) => ({ cardId: cards.get(cardCode.toLowerCase())?.id ?? null, ...slot })) })),
    };
  }

  /** Só os cards deste álbum que a pessoa tem. */
  async owned(code: string, userId: string) {
    const { cards } = await this.get(code);
    return { cards: (await pool.query('SELECT fk_id_card AS id, GREATEST(amount, 1) AS amount FROM gamification.tb_fortcards_album WHERE fk_id_user = $1 AND fk_id_card = ANY($2::int[])', [userId, cards.map((card: { id: number }) => card.id)])).rows };
  }

  /** O álbum de outra pessoa, se o perfil dela for público. */
  async collector(handle: string, code: string) {
    const { userId, person } = await fortcardsSite.publicPlayer(handle);
    return { person, ...await this.owned(code, userId) };
  }
}

export const fortcardsSiteStory = new FortcardsSiteStory();
