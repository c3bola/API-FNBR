import crypto from 'crypto';
import { promises as fs } from 'fs';
import path from 'path';
import { isDeepStrictEqual } from 'util';
import { PoolClient } from 'pg';
import { pool } from '../../infra/database/postgres.config';
import { Queryable, transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { storeImage, uploadsDirectory } from '../../shared/storage/image-store';
import { drawImage } from '../render/render-queue';
import { checkCanvas } from '../render/render.service';
import { FABRIC_VERSION } from '../render/template-parts';
import { Card, CARD_COLUMNS, CARD_FROM } from './fortcards.cards';
import { CHAPTER_ONE } from './fortcards.story-chapter1';
import { CHAPTER_TWO } from './fortcards.story-chapter2';
import { CHAPTER_THREE } from './fortcards.story-chapter3';
import { CHAPTER_FOUR } from './fortcards.story-chapter4';
import { CHAPTER_FIVE } from './fortcards.story-chapter5';
import { CHAPTER_SIX } from './fortcards.story-chapter6';
import { CHAPTER_SEVEN } from './fortcards.story-chapter7';
import { THE_LOOP } from './fortcards.story-loop';
import { blankCanvas, Layout, PAGE, PageContent, pageFields, seedCanvas, Slot, slotsOf, StoryPageSeed, StorySeed } from './fortcards.story-pages';

export interface StoryInput {
  title: string; description: string; chapter: number | null; chapterLabel: string; isPublished: boolean;
  effectsEnabled: boolean; soundEnabled: boolean; copyGuardEnabled?: boolean; musicUrl: string | null; turnSoundUrl: string | null;
}
/** `none`: liberado para todos. `percent`: as últimas páginas. `pages`: as escolhidas uma a uma. */
export interface StoryClub { access: 'none' | 'percent' | 'pages'; percent: number; text: string }
export interface PageDraft { content: PageContent; canvas: object }
/** O que o site mostra de uma página: tudo da mesma versão, para o card nunca sair do lugar da imagem. */
interface Live { imageUrl: string; slots: Slot[]; content: PageContent; veilUrl?: string }
interface PageRow {
  id: number; storyId: number; seedCode: string | null; isCover: boolean; isHidden: boolean; isClub: boolean; narrationUrl: string | null; position: number; publishedVersion: number | null; live: Live | null; liveKey: string | null;
  renderError: string | null; latestVersion: number; content: PageContent; slots: { cardCode: string }[]; key: string | null; order: number | null;
}

const SEEDS: StorySeed[] = [CHAPTER_ONE, CHAPTER_TWO, CHAPTER_THREE, CHAPTER_FOUR, CHAPTER_FIVE, CHAPTER_SIX, CHAPTER_SEVEN, THE_LOOP];
const ART_DIRECTORY = path.join(__dirname, '..', '..', '..', 'public', 'fortcards', 'album');
const MAX_SLOTS = 40;
/** Mudar quando o desenho das páginas mudar no image-worker: todas são refeitas. */
const RENDER_REVISION = 1;
const POLL_MS = 60_000;
const DRAW_BATCH = 10;
/** A versão borrada tem tão poucos pixels que nada da página original dá para recuperar dela. O site a estica e desfoca. */
const VEIL = { width: 48, height: 32 };

const STORY = `
  SELECT s.id_story AS id, s.code, s.title, s.description, s.chapter, s.chapter_label AS "chapterLabel", s.is_published AS "isPublished", s.effects_enabled AS "effectsEnabled",
         s.sound_enabled AS "soundEnabled", s.copy_guard_enabled AS "copyGuardEnabled", s.music_url AS "musicUrl", s.turn_sound_url AS "turnSoundUrl",
         JSON_BUILD_OBJECT('access', s.club_access, 'percent', s.club_percent, 'text', s.club_text) AS club FROM gamification.tb_fortcards_story s`;
/**
 * Cada página com a última versão salva. `hash` é o da versão publicada e `order`, a posição entre as duplas visíveis: junto com os
 * textos, é do que a imagem depende.
 */
const PAGES = `
  SELECT p.id_page AS id, p.fk_id_story AS "storyId", p.seed_code AS "seedCode", p.is_cover AS "isCover", p.is_hidden AS "isHidden", p.is_club AS "isClub", p.narration_url AS "narrationUrl", p.position, p.published_version AS "publishedVersion",
         p.live, p.live_key AS "liveKey", p.render_error AS "renderError", last.version AS "latestVersion", last.content,
         JSONB_PATH_QUERY_ARRAY(last.canvas_json, '$.objects[*] ? (@.customType == "card_slot")') AS slots,
         published.content AS "publishedContent", MD5(published.canvas_json::text) AS hash, s.chapter_label AS "chapterLabel",
         CASE WHEN p.is_cover OR p.is_hidden THEN NULL ELSE (COUNT(*) FILTER (WHERE NOT p.is_cover AND NOT p.is_hidden) OVER (PARTITION BY p.fk_id_story ORDER BY p.position, p.id_page))::int - 1 END AS "order"
  FROM gamification.tb_fortcards_story_page p JOIN gamification.tb_fortcards_story s ON s.id_story = p.fk_id_story
  JOIN LATERAL (SELECT * FROM gamification.tb_fortcards_story_version v WHERE v.fk_id_page = p.id_page ORDER BY v.version DESC LIMIT 1) last ON TRUE
  LEFT JOIN gamification.tb_fortcards_story_version published ON published.fk_id_page = p.id_page AND published.version = p.published_version`;

const sha1 = (value: string | Buffer) => crypto.createHash('sha1').update(value).digest('hex');
const seedOf = (code: string) => SEEDS.find((seed) => seed.code === code);
const seedContent = ({ season, section, title, scene, story, effect }: StoryPageSeed): PageContent => ({ season, section, title, scene, story, effect: effect ?? 'none' });

/** Os cards de códigos do jogo. Só há um card por skin, e a mesma skin não se repete entre os jogos da família. */
export async function cardsByCode(codes: string[]): Promise<Map<string, Card>> {
  const result = await pool.query<Card & { code: string }>(`SELECT LOWER(c.game_id) AS code, ${CARD_COLUMNS} ${CARD_FROM} WHERE LOWER(c.game_id) = ANY($1::text[])`, [codes.map((code) => code.toLowerCase())]);
  return new Map(result.rows.map(({ code, ...card }) => [code, card as Card]));
}

const cardBrief = ({ id, name, imageUrl }: Card, code: string) => ({ code, cardId: id, name, imageUrl });

/** Páginas que só o Clubinho vê, entre as visíveis e na ordem do álbum. A capa é de todos. O painel repete a conta em `stories.ts`. */
export function clubPages(pages: { id: number; isCover: boolean; isClub: boolean }[], { access, percent }: Pick<StoryClub, 'access' | 'percent'>): Set<number> {
  const inside = pages.filter((page) => !page.isCover);
  const chosen = access === 'pages' ? inside.filter((page) => page.isClub) : access === 'percent' ? inside.slice(inside.length - Math.ceil((inside.length * percent) / 100)) : [];
  return new Set(chosen.map((page) => page.id));
}

/** Os álbuns ilustrados: cada página é um modelo do Fabric, e o site mostra a imagem pronta com os cards por cima. */
class FortcardsStory {
  // Painel ------------------------------------------------------------------------------------------------------
  async list() {
    const [stories, pages] = await Promise.all([pool.query(`${STORY} ORDER BY s.display_order, s.id_story`), this.pages()]);
    return stories.rows.map((story) => this.summary(story, pages.filter((page) => page.storyId === story.id)));
  }

  async get(storyId: number) {
    const story = (await pool.query(`${STORY} WHERE s.id_story = $1`, [storyId])).rows[0];
    if (!story) throw new HttpError(404, 'Álbum não encontrado.');
    const pages = await this.pages(storyId);
    return { ...this.summary(story, pages), pages: pages.map(pageView), coverage: await this.coverage(story.chapter, pages) };
  }

  async create({ code, ...input }: StoryInput & { code: string }, userId: string) {
    const storyId = await transaction(async (client) => {
      const created = await client.query(
        `INSERT INTO gamification.tb_fortcards_story (code, title, description, chapter, chapter_label, is_published, effects_enabled, sound_enabled, music_url, turn_sound_url, copy_guard_enabled, fk_id_created_by, display_order)
         SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, COALESCE($11::boolean, FALSE), $12, COALESCE(MAX(display_order), 0) + 1 FROM gamification.tb_fortcards_story ON CONFLICT (code) DO NOTHING RETURNING id_story`,
        [code, ...storyValues(input), userId]);
      if (!created.rows[0]) throw new HttpError(409, 'Já existe um álbum com este endereço.');
      const id = created.rows[0].id_story as number;
      const content: PageContent = { season: '', section: input.chapterLabel, title: input.title, scene: 'Capa', story: input.description.slice(0, 120), effect: 'none' };
      await insertPage(client, id, { content, canvas: blankCanvas('capa', input.title) }, { isCover: true, position: 0, userId });
      return id;
    });
    return this.get(storyId);
  }

  async update(storyId: number, input: StoryInput) {
    const result = await pool.query(
      `UPDATE gamification.tb_fortcards_story SET title = $2, description = $3, chapter = $4, chapter_label = $5, is_published = $6, effects_enabled = $7, sound_enabled = $8, music_url = $9,
              turn_sound_url = $10, copy_guard_enabled = COALESCE($11::boolean, copy_guard_enabled), updated_at = NOW() WHERE id_story = $1`, [storyId, ...storyValues(input)]);
    if (!result.rowCount) throw new HttpError(404, 'Álbum não encontrado.');
    wake();
    return this.get(storyId);
  }

  async remove(storyId: number): Promise<void> {
    const { code } = await this.get(storyId);
    if (seedOf(code)) throw new HttpError(409, 'Este álbum vem com o sistema. Em vez de excluir, tire-o do ar.');
    await pool.query('DELETE FROM gamification.tb_fortcards_story WHERE id_story = $1', [storyId]);
  }

  /** A lista precisa ter todas as páginas, menos a capa, que é sempre a primeira. */
  async reorder(storyId: number, pageIds: number[]) {
    await transaction(async (client) => {
      const pages = await client.query('SELECT id_page FROM gamification.tb_fortcards_story_page WHERE fk_id_story = $1 AND NOT is_cover FOR UPDATE', [storyId]);
      const wanted = new Set(pageIds);
      if (wanted.size !== pageIds.length || pages.rowCount !== wanted.size || pages.rows.some((row) => !wanted.has(row.id_page))) throw new HttpError(409, 'As páginas mudaram. Atualize a tela e tente de novo.');
      await client.query(
        'UPDATE gamification.tb_fortcards_story_page p SET position = item.position FROM UNNEST($1::int[]) WITH ORDINALITY AS item(id, position) WHERE p.id_page = item.id', [pageIds]);
    });
    wake();
    return this.get(storyId);
  }

  /** O que é só do Clubinho. As páginas marcadas ficam guardadas mesmo com outra opção em uso. */
  async setClub(storyId: number, { access, percent, text, pageIds }: StoryClub & { pageIds: number[] }) {
    if (!text.trim()) throw new HttpError(400, 'Escreva o aviso que aparece nas páginas bloqueadas.');
    await transaction(async (client) => {
      const saved = await client.query('UPDATE gamification.tb_fortcards_story SET club_access = $2, club_percent = $3, club_text = $4, updated_at = NOW() WHERE id_story = $1', [storyId, access, percent, text.trim()]);
      if (!saved.rowCount) throw new HttpError(404, 'Álbum não encontrado.');
      await client.query('UPDATE gamification.tb_fortcards_story_page SET is_club = id_page = ANY($2::int[]) WHERE fk_id_story = $1 AND NOT is_cover', [storyId, pageIds]);
    });
    return this.get(storyId);
  }

  /** Página em branco com um dos desenhos prontos, ou cópia de outra, sem os cards dela. Nasce como rascunho. */
  async addPage(storyId: number, { layout, copyFrom, afterPageId }: { layout?: Exclude<Layout, 'capa'>; copyFrom?: number; afterPageId?: number }, userId: string) {
    const story = await this.get(storyId);
    const source = copyFrom ? await this.page(copyFrom) : null;
    if (source?.isCover) throw new HttpError(409, 'A capa não pode ser copiada como página.');
    const content: PageContent = source ? { ...source.content, title: `${source.content.title} (cópia)`.slice(0, 80) }
      : { season: '', section: '', title: 'Nova página', scene: '', story: 'Conte aqui o que acontece nesta página.', effect: 'none' };
    const canvas = source ? withoutCards(source.canvas) : blankCanvas(layout ?? 'faixa');
    const pageId = await transaction(async (client) => {
      const after = story.pages.find((page) => page.id === afterPageId);
      const position = after ? after.position + 1 : Math.max(0, ...story.pages.map((page) => page.position)) + 1;
      await client.query('UPDATE gamification.tb_fortcards_story_page SET position = position + 1 WHERE fk_id_story = $1 AND position >= $2 AND NOT is_cover', [storyId, position]);
      return insertPage(client, storyId, { content, canvas }, { position, userId });
    });
    return this.page(pageId);
  }

  async page(pageId: number) {
    const [page] = await this.pages(undefined, pageId);
    if (!page) throw new HttpError(404, 'Página não encontrada.');
    const versions = await pool.query(
      `SELECT v.version, v.created_at AS "createdAt", u.name AS "createdBy" FROM gamification.tb_fortcards_story_version v LEFT JOIN iam.vw_user_profile u ON u.id_user = v.fk_id_created_by
       WHERE v.fk_id_page = $1 ORDER BY v.version DESC LIMIT 100`, [pageId]);
    const { canvas, cards } = await this.version(pageId, page.latestVersion);
    const { chapterLabel } = (await pool.query(`${STORY} WHERE s.id_story = $1`, [page.storyId])).rows[0];
    return { ...pageView(page), storyId: page.storyId, chapterLabel, ...PAGE, content: page.content, canvas, cards, versions: versions.rows };
  }

  async version(pageId: number, version: number) {
    const found = (await pool.query(
      'SELECT version, content, canvas_json AS canvas FROM gamification.tb_fortcards_story_version WHERE fk_id_page = $1 AND version = $2', [pageId, version])).rows[0];
    if (!found) throw new HttpError(404, 'Versão não encontrada.');
    const codes = [...new Set(slotsOf(found.canvas).map((slot) => slot.code))];
    const cards = await cardsByCode(codes);
    return { ...found, cards: codes.flatMap((code) => cards.has(code.toLowerCase()) ? [cardBrief(cards.get(code.toLowerCase())!, code)] : []) };
  }

  async saveVersion(pageId: number, { content, canvas, publish }: PageDraft & { publish?: boolean }, userId: string) {
    const json = await checkPage(canvas);
    await transaction(async (client) => {
      const version = await insertVersion(client, pageId, content, json, userId);
      if (publish) await publishVersion(client, pageId, version);
    });
    if (publish) wake();
    return this.page(pageId);
  }

  async publish(pageId: number, version: number) {
    await publishVersion(pool, pageId, version);
    wake();
    return this.page(pageId);
  }

  /** O que não depende de publicar: se a página aparece e a narração dela. */
  async updatePage(pageId: number, { isHidden, narrationUrl }: { isHidden?: boolean; narrationUrl?: string | null }) {
    checkAudio(narrationUrl);
    const result = await pool.query(
      `UPDATE gamification.tb_fortcards_story_page SET is_hidden = COALESCE($2, is_hidden), narration_url = CASE WHEN $3::boolean THEN $4 ELSE narration_url END
       WHERE id_page = $1 AND NOT (is_cover AND $2 IS TRUE)`, [pageId, isHidden ?? null, narrationUrl !== undefined, narrationUrl ?? null]);
    if (!result.rowCount) throw new HttpError(404, 'Página não encontrada, ou é a capa, que está sempre visível.');
    if (isHidden !== undefined) wake();
    return this.page(pageId);
  }

  async removePage(pageId: number): Promise<void> {
    const page = await this.page(pageId);
    if (page.isCover) throw new HttpError(409, 'Todo álbum tem uma capa.');
    if (page.isBuiltin) throw new HttpError(409, 'Esta página vem com o sistema. Em vez de excluir, oculte-a.');
    await pool.query('DELETE FROM gamification.tb_fortcards_story_page WHERE id_page = $1', [pageId]);
    wake();
  }

  /** Traz de volta a página original como uma versão nova. Só vai ao ar quando for publicada. */
  async restore(pageId: number, userId: string) {
    const found = (await pool.query(
      `SELECT s.code, p.seed_code AS "seedCode" FROM gamification.tb_fortcards_story_page p JOIN gamification.tb_fortcards_story s ON s.id_story = p.fk_id_story WHERE p.id_page = $1`, [pageId])).rows[0];
    const seed: StorySeed | undefined = found && seedOf(found.code);
    const page = seed?.pages.find((item: StoryPageSeed) => item.code === found.seedCode);
    if (!seed || !page) throw new HttpError(409, 'Esta página foi criada no painel e não tem um original.');
    return this.saveVersion(pageId, { content: seedContent(page), canvas: seedCanvas(seed, page, await seedArt(seed, page.art)) }, userId);
  }

  /** Desenha sem salvar, com o mesmo código da imagem que vai ao site. */
  async preview(pageId: number, { content, canvas }: PageDraft) {
    const [page] = await this.pages(undefined, pageId);
    if (!page) throw new HttpError(404, 'Página não encontrada.');
    const { image } = await draw(await checkPage(canvas), pageFields(content, await this.chapterLabel(page.storyId), page.order));
    return { image: `data:image/jpeg;base64,${image.toString('base64')}`, ...PAGE, sizeBytes: image.length, warnings: [] };
  }

  private async chapterLabel(storyId: number): Promise<string> {
    return (await pool.query('SELECT chapter_label AS label FROM gamification.tb_fortcards_story WHERE id_story = $1', [storyId])).rows[0].label;
  }

  private summary(story: StoryInput & { id: number; code: string }, pages: PageRow[]) {
    const shown = pages.filter((page) => !page.isHidden);
    return {
      ...story, isBuiltin: Boolean(seedOf(story.code)), coverUrl: pages.find((page) => page.isCover)?.live?.imageUrl ?? null, pageCount: shown.filter((page) => !page.isCover).length,
      cardCount: new Set(shown.flatMap((page) => page.slots.map((slot) => slot.cardCode.toLowerCase()))).size, pendingPages: shown.filter(isPending).length,
      failedPages: shown.filter((page) => page.renderError).length, draftPages: shown.filter((page) => page.publishedVersion !== page.latestVersion).length,
    };
  }

  /** Confere o álbum com o catálogo: skins do capítulo que ficaram de fora, as que aparecem duas vezes e os espaços sem card. */
  private async coverage(chapter: number | null, pages: PageRow[]) {
    const uses = new Map<string, { code: string; pageIds: number[] }>();
    for (const page of pages.filter((item) => !item.isHidden)) for (const { cardCode: code } of page.slots) {
      const use = uses.get(code.toLowerCase()) ?? { code, pageIds: [] };
      use.pageIds.push(page.id);
      uses.set(code.toLowerCase(), use);
    }
    const cards = await cardsByCode([...uses.keys()]);
    const expected = chapter === null ? [] : (await pool.query<Card & { code: string }>(
      `SELECT c.game_id AS code, ${CARD_COLUMNS} ${CARD_FROM} WHERE c.intro_chapter = $1 AND k.status = 'available' ORDER BY k.id_card`, [chapter])).rows;
    return {
      total: expected.length, missing: expected.filter(({ code }) => !uses.has(code.toLowerCase())).map((card) => ({ ...cardBrief(card, card.code), season: card.season })),
      repeated: [...uses].filter(([key, use]) => use.pageIds.length > 1 && cards.has(key)).map(([key, use]) => ({ ...cardBrief(cards.get(key)!, use.code), pageIds: use.pageIds })),
      unknown: [...uses].filter(([key]) => !cards.has(key)).map(([, use]) => use),
    };
  }

  private async pages(storyId?: number, pageId?: number): Promise<PageRow[]> {
    // O filtro por página fica por fora: a numeração depende de todas as do álbum.
    const result = await pool.query(
      `SELECT * FROM (${PAGES} WHERE ($1::int IS NULL OR p.fk_id_story = $1) AND ($2::int IS NULL OR p.fk_id_story = (SELECT fk_id_story FROM gamification.tb_fortcards_story_page WHERE id_page = $2))) page
       WHERE $2::int IS NULL OR id = $2 ORDER BY "storyId", "isCover" DESC, position, id`, [storyId ?? null, pageId ?? null]);
    return result.rows.map(({ hash, publishedContent, chapterLabel, ...page }) => ({
      ...page, key: page.publishedVersion === null ? null : sha1(JSON.stringify([RENDER_REVISION, hash, pageFields(publishedContent, chapterLabel, page.order), publishedContent.effect])) }));
  }

  // Desenho -----------------------------------------------------------------------------------------------------
  /**
   * Refaz as imagens que ficaram para trás: página publicada, texto do álbum mudado ou número de página diferente. A anterior continua no
   * ar até a nova ficar pronta. Devolve quantas foram desenhadas.
   */
  async drawPending(limit = Infinity): Promise<number> {
    const waiting = (await this.pages()).filter((page) => !page.isHidden && isPending(page));
    let drawn = 0;
    for (const page of waiting) {
      if (drawn >= limit) break;
      const version = (await pool.query(
        `SELECT v.content, v.canvas_json AS canvas, s.chapter_label AS label FROM gamification.tb_fortcards_story_version v JOIN gamification.tb_fortcards_story_page p ON p.id_page = v.fk_id_page
         JOIN gamification.tb_fortcards_story s ON s.id_story = p.fk_id_story WHERE v.fk_id_page = $1 AND v.version = $2`, [page.id, page.publishedVersion])).rows[0];
      if (!version) continue;
      const { content, canvas, label } = version;
      try {
        const { image } = await draw(JSON.stringify(canvas), pageFields(content, label, page.order));
        const live: Live = { imageUrl: await storeFile('album', 'jpg', image), slots: slotsOf(canvas), content };
        await pool.query('UPDATE gamification.tb_fortcards_story_page SET live = $2::jsonb, live_key = $3, render_error = NULL WHERE id_page = $1', [page.id, JSON.stringify(live), page.key]);
        drawn += 1;
      } catch (error) {
        // Com o image-worker desligado não adianta tentar as outras; um modelo que não desenha só é tentado de novo quando mudar.
        if (!(error instanceof HttpError) || error.statusCode !== 409) throw error;
        await pool.query('UPDATE gamification.tb_fortcards_story_page SET live_key = $2, render_error = $3 WHERE id_page = $1', [page.id, page.key, error.message.slice(0, 500)]);
      }
    }
    return drawn;
  }

  /** Faz a versão borrada das páginas que ainda não têm. Até lá, quem não assina vê só o aviso, sem imagem. */
  async drawVeils(): Promise<void> {
    const pages = await pool.query<{ id: number; imageUrl: string }>(
      `SELECT id_page AS id, live->>'imageUrl' AS "imageUrl" FROM gamification.tb_fortcards_story_page WHERE live IS NOT NULL AND live->>'veilUrl' IS NULL ORDER BY id_page`);
    for (const { id, imageUrl } of pages.rows) {
      const canvas = JSON.stringify({ objects: [{ type: 'Image', src: imageUrl, originX: 'left', originY: 'top', left: 0, top: 0, ...PAGE, scaleX: VEIL.width / PAGE.width, scaleY: VEIL.height / PAGE.height }] });
      let image: Buffer;
      try { ({ image } = await drawImage({ kind: 'card', ...VEIL, canvas, payload: { fields: {}, images: {} }, output: 'jpeg' })); } catch (error) {
        if (!(error instanceof HttpError) || error.statusCode !== 409) throw error;
        console.warn(`[FortCards] Página ${id} sem a versão borrada:`, error.message);
        continue;
      }
      // A página pode ter sido redesenhada enquanto isso.
      await pool.query(`UPDATE gamification.tb_fortcards_story_page SET live = live || JSONB_BUILD_OBJECT('veilUrl', $3::text) WHERE id_page = $1 AND live->>'imageUrl' = $2`, [id, imageUrl, await storeFile('album', 'jpg', image)]);
    }
  }

  // Criação -----------------------------------------------------------------------------------------------------
  /** Cria os álbuns que vêm com o sistema. Um que já existe é do painel: só recebe as correções das páginas em que ninguém mexeu. */
  async ensureDefaults(): Promise<void> {
    for (const seed of SEEDS) {
      if ((await pool.query('SELECT 1 FROM gamification.tb_fortcards_story WHERE code = $1', [seed.code])).rowCount) {
        await this.correctPages(seed);
        continue;
      }
      const arts = new Map<number, Awaited<ReturnType<typeof seedArt>>>();
      for (const page of seed.pages) if (!arts.has(page.art)) arts.set(page.art, await seedArt(seed, page.art));
      await transaction(async (client) => {
        const created = await client.query(
          `INSERT INTO gamification.tb_fortcards_story (code, title, description, chapter, chapter_label, is_published) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (code) DO NOTHING RETURNING id_story`,
          [seed.code, seed.title, seed.description, seed.chapter, seed.chapterLabel, seed.isPublished]);
        if (!created.rows[0]) return;
        for (const [position, page] of seed.pages.entries()) {
          await insertPage(client, created.rows[0].id_story, { content: seedContent(page), canvas: seedCanvas(seed, page, arts.get(page.art)!) },
            { isCover: page.layout === 'capa', position, seedCode: page.code, publish: true, userId: null });
        }
      });
      console.log(`[FortCards] Álbum "${seed.title}" criado com ${seed.pages.length} páginas.`);
    }
  }

  /**
   * Leva as correções de texto do original às páginas em que toda versão é do sistema. A anterior continua no histórico, e a página que
   * alguém salvou no painel não muda.
   */
  private async correctPages(seed: StorySeed): Promise<void> {
    const untouched = await pool.query<{ id: number; code: string; content: PageContent }>(
      `SELECT p.id_page AS id, p.seed_code AS code, v.content FROM gamification.tb_fortcards_story_page p JOIN gamification.tb_fortcards_story s ON s.id_story = p.fk_id_story
       JOIN gamification.tb_fortcards_story_version v ON v.fk_id_page = p.id_page AND v.version = p.published_version
       WHERE s.code = $1 AND NOT EXISTS (SELECT 1 FROM gamification.tb_fortcards_story_version o WHERE o.fk_id_page = p.id_page AND o.fk_id_created_by IS NOT NULL)`, [seed.code]);
    let corrected = 0;
    for (const { id, code, content } of untouched.rows) {
      const page = seed.pages.find((item) => item.code === code);
      if (!page || isDeepStrictEqual(content, seedContent(page))) continue;
      const canvas = JSON.stringify(seedCanvas(seed, page, await seedArt(seed, page.art)));
      await transaction(async (client) => publishVersion(client, id, await insertVersion(client, id, seedContent(page), canvas, null)));
      corrected += 1;
    }
    if (corrected) console.log(`[FortCards] Álbum "${seed.title}": ${corrected} página(s) corrigida(s).`);
  }
}

export const fortcardsStory = new FortcardsStory();

const isPending = (page: PageRow) => page.key !== null && page.key !== page.liveKey;

const pageView = (page: PageRow) => ({
  id: page.id, isCover: page.isCover, isHidden: page.isHidden, isClub: page.isClub, isBuiltin: page.seedCode !== null, position: page.position, order: page.order, title: page.content.title, season: page.content.season,
  section: page.content.section, effect: page.content.effect, imageUrl: page.live?.imageUrl ?? null, publishedVersion: page.publishedVersion, latestVersion: page.latestVersion,
  isPending: isPending(page), renderError: page.renderError, cardCodes: page.slots.map((slot) => slot.cardCode),
  scene: page.content.scene, story: page.content.story, narrationUrl: page.narrationUrl,
});

/** Só entra o que veio de `storeAudio`. */
const checkAudio = (url: string | null | undefined) => { if (url && !url.startsWith('/uploads/audio/')) throw new HttpError(400, 'Envie o som pelo painel.'); };

const storyValues = ({ title, description, chapter, chapterLabel, isPublished, effectsEnabled, soundEnabled, copyGuardEnabled, musicUrl, turnSoundUrl }: StoryInput) => {
  checkAudio(musicUrl);
  checkAudio(turnSoundUrl);
  return [title.trim(), description.trim(), chapter, chapterLabel.trim(), isPublished, effectsEnabled, soundEnabled, musicUrl, turnSoundUrl, copyGuardEnabled ?? null];
};

const withoutCards = (canvas: object) => {
  const { objects = [], ...rest } = canvas as { objects?: { customType?: string }[] };
  return { ...rest, objects: objects.filter((node) => node.customType !== 'card_slot') };
};

async function checkPage(canvas: object): Promise<string> {
  const json = await checkCanvas(canvas);
  if (slotsOf(canvas).length > MAX_SLOTS) throw new HttpError(400, `Uma página pode ter até ${MAX_SLOTS} cards.`);
  return json;
}

const draw = (canvas: string, fields: Record<string, string>) => drawImage({ kind: 'card', ...PAGE, canvas, payload: { fields, images: {} }, output: 'jpeg' });

async function insertVersion(db: Queryable, pageId: number, content: PageContent, canvas: string, userId: string | null): Promise<number> {
  // A trava na página impede que dois salvamentos ao mesmo tempo recebam o mesmo número.
  if (!(await db.query('SELECT 1 FROM gamification.tb_fortcards_story_page WHERE id_page = $1 FOR UPDATE', [pageId])).rowCount) throw new HttpError(404, 'Página não encontrada.');
  return (await db.query(
    `INSERT INTO gamification.tb_fortcards_story_version (fk_id_page, version, content, canvas_json, fabric_version, fk_id_created_by)
     SELECT $1, COALESCE(MAX(version), 0) + 1, $2::jsonb, $3::jsonb, $4, $5 FROM gamification.tb_fortcards_story_version WHERE fk_id_page = $1 RETURNING version`,
    [pageId, JSON.stringify(content), canvas, FABRIC_VERSION, userId])).rows[0].version;
}

async function publishVersion(db: Queryable, pageId: number, version: number): Promise<void> {
  const result = await db.query(
    `UPDATE gamification.tb_fortcards_story_page p SET published_version = v.version, live_key = NULL, render_error = NULL FROM gamification.tb_fortcards_story_version v
     WHERE p.id_page = $1 AND v.fk_id_page = p.id_page AND v.version = $2`, [pageId, version]);
  if (!result.rowCount) throw new HttpError(404, 'Versão não encontrada.');
}

interface NewPage { position: number; userId: string | null; isCover?: boolean; seedCode?: string; publish?: boolean }
async function insertPage(client: PoolClient, storyId: number, { content, canvas }: PageDraft, { position, userId, isCover = false, seedCode, publish }: NewPage): Promise<number> {
  const { id } = (await client.query(
    'INSERT INTO gamification.tb_fortcards_story_page (fk_id_story, seed_code, is_cover, position) VALUES ($1, $2, $3, $4) RETURNING id_page AS id', [storyId, seedCode ?? null, isCover, position])).rows[0];
  const version = await insertVersion(client, id, content, JSON.stringify(canvas), userId);
  if (publish) await publishVersion(client, id, version);
  return id;
}

/** A arte vai para a biblioteca de imagens, de onde os modelos a usam. */
async function seedArt(seed: StorySeed, art: number) {
  const number = String(art).padStart(2, '0');
  return storeImage(await fs.readFile(path.join(ART_DIRECTORY, seed.artFolder, `cena-${number}.webp`)), `${seed.chapterLabel} - cena ${number}.webp`, null);
}

/** Arquivos que não são da biblioteca de imagens. O nome é o hash do conteúdo, então o endereço nunca muda de conteúdo. */
async function storeFile(folder: 'album' | 'audio', extension: string, data: Buffer): Promise<string> {
  const name = `${sha1(data)}.${extension}`;
  await fs.mkdir(path.join(uploadsDirectory(), folder), { recursive: true });
  await fs.writeFile(path.join(uploadsDirectory(), folder, name), data);
  return `/uploads/${folder}/${name}`;
}

/** Lê o formato do próprio conteúdo: nome e Content-Type enviados não são confiáveis. */
export function audioExtension(data: Buffer): string | null {
  if (data.toString('latin1', 0, 3) === 'ID3' || (data[0] === 0xff && (data[1] & 0xe6) === 0xe2)) return 'mp3';
  if (data.toString('latin1', 0, 4) === 'OggS') return 'ogg';
  return data.toString('latin1', 4, 8) === 'ftyp' ? 'm4a' : null;
}

export async function storeAudio(data: Buffer): Promise<{ url: string }> {
  const extension = audioExtension(data);
  if (!extension) throw new HttpError(415, 'Envie um áudio MP3, OGG ou M4A.');
  return { url: await storeFile('audio', extension, data) };
}

let timer: NodeJS.Timeout | null = null;
let isDrawing = false;
let again = false;

async function tick(): Promise<void> {
  if (isDrawing) { again = true; return; }
  isDrawing = true;
  try {
    do {
      again = false;
      // Em lotes, para o borrão de uma página não esperar o desenho de todos os álbuns.
      let drawn: number;
      do {
        drawn = await fortcardsStory.drawPending(DRAW_BATCH);
        if (drawn) console.log(`[FortCards] ${drawn} página(s) de álbum desenhada(s).`);
        await fortcardsStory.drawVeils();
      } while (drawn);
    } while (again);
  } catch (error) {
    console.warn('[FortCards] Páginas de álbum esperando o desenho:', error instanceof Error ? error.message : error);
  } finally {
    isDrawing = false;
  }
}

/** Desenha logo depois de uma mudança, sem esperar a próxima verificação. */
function wake(): void {
  if (timer) void tick();
}

export function startFortcardsStories(): void {
  if (timer) return;
  timer = setInterval(() => void tick(), POLL_MS);
  timer.unref();
  void tick();
}

export function stopFortcardsStories(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
