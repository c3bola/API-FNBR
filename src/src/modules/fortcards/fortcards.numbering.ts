import { promises as fs } from 'fs';
import path from 'path';
import { transaction } from '../../infra/database/transaction';
import { uploadsDirectory } from '../../shared/storage/image-store';
import { IS_RELEASED } from './fortcards.catalog';
import { CHAPTER_ONE } from './fortcards.story-chapter1';
import { CHAPTER_TWO } from './fortcards.story-chapter2';
import { CHAPTER_THREE } from './fortcards.story-chapter3';
import { CHAPTER_FOUR } from './fortcards.story-chapter4';
import { CHAPTER_FIVE } from './fortcards.story-chapter5';
import { CHAPTER_SIX } from './fortcards.story-chapter6';
import { CHAPTER_SEVEN } from './fortcards.story-chapter7';

/** Lugar de cada skin no álbum do capítulo dela: dentro de um capítulo, os números seguem as páginas. */
const PLACES = [CHAPTER_ONE, CHAPTER_TWO, CHAPTER_THREE, CHAPTER_FOUR, CHAPTER_FIVE, CHAPTER_SIX, CHAPTER_SEVEN].flatMap(({ chapter, pages }) =>
  pages.flatMap((page) => page.cards?.split(' ') ?? []).map((gameId, index) => ({ chapter, gameId: gameId.toLowerCase(), index })));

/** Longe de qualquer número em uso, para a troca não esbarrar em outro card no meio do caminho. */
const AWAY = 1_000_000;

/**
 * Renumera os cards uma única vez: do primeiro capítulo ao mais novo, na ordem das páginas dos álbuns, e as skins ainda não lançadas no fim.
 * Antes o número seguia a data do catálogo, que é a mesma para quase todo o Capítulo 1 e deixava os álbuns fora de ordem. Os cards criados
 * depois recebem o número seguinte. As tabelas ligadas ao card o acompanham (`ON UPDATE CASCADE`, migração `030`).
 * Roda ao iniciar a API, antes de ela atender alguém.
 */
export async function renumberCards(): Promise<number> {
  const images: string[] = [];
  const total = await transaction(async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('fortcards_card'))`);
    if ((await client.query('SELECT 1 FROM gamification.tb_fortcards_renumbering LIMIT 1')).rowCount) return 0;
    await client.query('LOCK TABLE gamification.tb_fortcards_card IN ACCESS EXCLUSIVE MODE');
    const planned = await client.query(
      `INSERT INTO gamification.tb_fortcards_renumbering (old_number, new_number)
       SELECT k.id_card, ROW_NUMBER() OVER (ORDER BY NOT (${IS_RELEASED}), c.intro_chapter NULLS LAST, place.index IS NULL, place.index,
         CASE WHEN c.intro_season ~ '^\\d+$' THEN c.intro_season::int ELSE 1000 END, c.added_at NULLS LAST, LOWER(c.game_id), k.id_card)
       FROM gamification.tb_fortcards_card k JOIN cosmetics.tb_cosmetic c ON c.id_cosmetic = k.fk_id_cosmetic
       LEFT JOIN UNNEST($1::int[], $2::text[], $3::int[]) AS place(chapter, game_id, index) ON place.game_id = LOWER(c.game_id) AND place.chapter = c.intro_chapter`,
      [PLACES.map((place) => place.chapter), PLACES.map((place) => place.gameId), PLACES.map((place) => place.index)]);
    if (!planned.rowCount) return 0;
    const changed = 'FROM gamification.tb_fortcards_renumbering n WHERE n.old_number <> n.new_number';
    await client.query(`UPDATE gamification.tb_fortcards_card k SET id_card = k.id_card + ${AWAY} ${changed} AND k.id_card = n.old_number`);
    images.push(...(await client.query(`SELECT site_image_url AS url FROM gamification.tb_fortcards_card k JOIN gamification.tb_fortcards_renumbering n ON n.old_number = k.id_card - ${AWAY}
      WHERE site_image_url IS NOT NULL AND n.old_number <> n.new_number`)).rows.map((row) => row.url as string));
    // O número está escrito na imagem do site. Até a nova ficar pronta, o site desenha o card sozinho, já com o número certo.
    await client.query(`UPDATE gamification.tb_fortcards_card k SET id_card = n.new_number, site_image_url = NULL, site_image_key = NULL ${changed} AND k.id_card = n.old_number + ${AWAY}`);
    await client.query(`UPDATE gamification.tb_fortcards_schedule s SET card_ids = ARRAY(
      SELECT COALESCE(n.new_number, item.id) FROM UNNEST(s.card_ids) WITH ORDINALITY AS item(id, position) LEFT JOIN gamification.tb_fortcards_renumbering n ON n.old_number = item.id ORDER BY item.position)`);
    await client.query(`UPDATE gamification.tb_fortcards_statement s SET reference = n.new_number::text ${changed} AND s.origin IN ('card', 'shop') AND s.reference = n.old_number::text`);
    return planned.rowCount;
  });
  if (total) {
    for (const url of images) await fs.rm(path.join(uploadsDirectory(), 'cards', path.basename(url)), { force: true });
    console.log(`[FortCards] ${total} cards renumerados em ordem de lançamento.`);
  }
  return total;
}
