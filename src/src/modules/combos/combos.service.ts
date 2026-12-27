import { pool } from '../../infra/database/postgres.config';
import { Queryable, transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { personJson } from '../../shared/person';
import { storeImage } from '../../shared/storage/image-store';
import { isRarityKey, rarityArt, rarityKey, RARITY_LABELS, RarityKey } from '../cosmetics/rarity-art';
import { drawImage } from '../render/render-queue';
import { PublishedTemplate, publishedTemplates, siteTemplate } from '../render/site-templates';
import { SupportChoice, supportersService } from '../supporters/supporters.service';
import { holdsBenefit } from '../vips/club-rights.service';

export const SLOTS = ['outfit', 'backpack', 'pickaxe', 'glider', 'wrap', 'pet'] as const;
export type Slot = typeof SLOTS[number];
export const SLOT_LABELS: Record<Slot, string> = {
  outfit: 'Skin', backpack: 'Acessório', pickaxe: 'Picareta', glider: 'Asa-delta', wrap: 'Envelopamento', pet: 'Mascote',
};
const ITEM_SLOTS = SLOTS.filter((slot) => slot !== 'outfit');
/** O bot completa estes espaços quando a pessoa não escolhe. O mascote só entra se for pedido. */
const AUTO_SLOTS = ITEM_SLOTS.filter((slot) => slot !== 'pet');
/** Posição gravada em `tb_combo_item`, a mesma de `SLOTS`. */
const POSITION = new Map(SLOTS.map((slot, index) => [slot, index + 1]));
/**
 * Mascote é o companheiro (`sidekick`). Os bichos levados nas costas (`petcarrier`, e `pet`, a variante deles) são acessórios:
 * no catálogo em pt-BR os três se chamam "Mascote", mas só o companheiro ocupa o espaço do mascote.
 * `pet` repete os nomes de `petcarrier`, então não entra na busca; um combo antigo com ele continua lido como acessório.
 */
const PET_TYPES = ['sidekick'];
const BACK_TYPES = ['backpack', 'petcarrier'];
const slotOf = (type: string): Slot => (PET_TYPES.includes(type) ? 'pet' : [...BACK_TYPES, 'pet'].includes(type) ? 'backpack' : type) as Slot;
const typesOf = (slot: Slot) => (slot === 'pet' ? PET_TYPES : slot === 'backpack' ? BACK_TYPES : [slot]);

export interface ComboItem {
  id: number; name: string; slot: Slot; imageUrl: string; setId: number | null; seriesId: number | null; rarityId: number | null;
  series: string | null; rarity: string | null; isAuto: boolean;
}
export interface Rating { average: number | null; count: number }
export interface Combo {
  id: string; name: string; rarityKey: RarityKey; publishedAt: string | null; hiddenAt: string | null; userId: string; items: ComboItem[];
  /** Grupo onde foi gerado: decide os códigos de apoiador da imagem. */
  communityId?: string | null;
}
interface Origin { userId: string; botId: string | null; communityId: string | null; source?: 'bot' | 'site' }

const MAX_IMAGE_ATTEMPTS = 20;
/** Imagens por volta, uma volta por minuto. */
const MAX_DRAWN = 8;
const IMAGE = 'COALESCE(c.featured_url, c.icon_url, c.small_icon_url)';
const ITEM = `
  c.id_cosmetic AS id, c.name, t.code AS type, ${IMAGE} AS "imageUrl", c.fk_id_set AS "setId", c.fk_id_series AS "seriesId", c.fk_id_rarity AS "rarityId",
  s.code AS series, r.code AS rarity`;
const CATALOG = `
  cosmetics.tb_cosmetic c
  JOIN cosmetics.tb_cosmetic_family f ON f.id_family = c.fk_id_family AND f.code = 'br'
  JOIN cosmetics.tb_cosmetic_type t ON t.id_type = c.fk_id_type
  LEFT JOIN cosmetics.tb_cosmetic_series s ON s.id_series = c.fk_id_series
  LEFT JOIN cosmetics.tb_cosmetic_rarity r ON r.id_rarity = c.fk_id_rarity`;
/** Busca sem diferenciar maiúsculas nem acentos. */
const plain = (value: string) => `TRANSLATE(LOWER(${value}), 'áàâãäéèêëíìîïóòôõöúùûüçñ', 'aaaaaeeeeiiiiooooouuuucn')`;

type Row = Omit<ComboItem, 'slot' | 'isAuto'> & { type: string };
const toItem = ({ type, ...row }: Row, isAuto: boolean): ComboItem => ({ ...row, slot: slotOf(type), isAuto });

const byPosition = (items: ComboItem[]) => [...items].sort((a, b) => POSITION.get(a.slot)! - POSITION.get(b.slot)!);
/** Média e quantidade das notas; sem nota nenhuma, a média é nula. */
const RATING = `(SELECT JSON_BUILD_OBJECT('average', ROUND(AVG(rating.stars)::numeric, 1)::float, 'count', COUNT(*)::int)
  FROM cosmetics.tb_combo_rating rating WHERE rating.fk_id_combo = combo.id_combo) AS rating`;
/**
 * "Mais bem avaliados": média ajustada pela quantidade (bayesiana, com 3 votos de nota 3),
 * para um único 5 não passar à frente de vinte notas 4,8.
 */
const TOP_FIRST = `(SELECT (SUM(rating.stars) + 9.0) / (COUNT(*) + 3) FROM cosmetics.tb_combo_rating rating WHERE rating.fk_id_combo = combo.id_combo) DESC NULLS LAST, `;
/** No site ficam só os combos de quem tem agora o benefício de publicar: perdido o benefício, somem até ele voltar. */
const PUBLISHED = `combo.published_at IS NOT NULL AND combo.hidden_at IS NULL AND combo.image_url IS NOT NULL AND ${holdsBenefit('combo.fk_id_user', 'publicarCombos')}`;

class CombosService {
  /** `Skin | item | item`. O primeiro nome é a skin; cada item ocupa o espaço do seu tipo e o bot completa o que faltar. */
  async create(request: string, origin: Origin): Promise<Combo> {
    const [skinName, ...names] = request.split(/[|;\n]+/).map((name) => name.trim()).filter(Boolean);
    if (!skinName) throw new HttpError(400, 'Informe o nome da skin.');
    if (names.length > ITEM_SLOTS.length) throw new HttpError(400, `Um combo tem uma skin e até ${ITEM_SLOTS.length} itens.`);
    const skin = await this.find(skinName, ['outfit']);
    if (!skin) throw new HttpError(404, `Não encontrei a skin "${skinName.slice(0, 60)}".`);
    const items = [skin];
    for (const name of names) {
      const free = ITEM_SLOTS.filter((slot) => !items.some((item) => item.slot === slot));
      const item = await this.find(name, free.flatMap(typesOf));
      if (!item) {
        const taken = await this.find(name, ITEM_SLOTS.flatMap(typesOf));
        throw new HttpError(404, taken ? `O combo já tem ${SLOT_LABELS[taken.slot].toLowerCase()}. Tire um deles e tente de novo.`
          : `Não encontrei "${name.slice(0, 60)}" entre acessórios, picaretas, asas-deltas, envelopamentos e mascotes.`);
      }
      items.push(item);
    }
    return this.save(await this.complete(items, []), origin);
  }

  /**
   * Montado no site: entram só os itens escolhidos, sem completar os vazios, e a imagem mostra só eles.
   * Publicar depende do benefício `publicarCombos` do Clubinho; sem publicar, a resposta traz a imagem desenhada com o modelo do site.
   */
  async createFromSite(userId: string, itemIds: number[], publish: boolean) {
    if (publish) await this.requirePublisher(userId);
    const combo = await this.save(await this.chosen(itemIds), { userId, botId: null, communityId: null, source: 'site' });
    const image = publish ? null : await this.draw(combo);
    if (publish) await this.publish(combo.id, userId);
    const { id, name, rarityKey: key, publishedAt, items } = (await this.get(combo.id))!;
    return { id, name, rarityKey: key, publishedAt, image,
      items: items.map(({ id: itemId, name: itemName, slot, imageUrl, isAuto }) => ({ id: itemId, name: itemName, slot, imageUrl, isAuto })) };
  }

  /**
   * Prévia do site enquanto a pessoa escolhe: a imagem final, com o modelo publicado, sem gravar nada.
   * A mesma escolha volta do cache; desenhos novos são limitados por endereço e no total.
   */
  async preview(itemIds: number[], client: string): Promise<{ image: string }> {
    const items = await this.chosen(itemIds);
    const template = await publishedTemplate();
    const key = `${template.id}:${items.map((item) => item.id).sort((x, y) => x - y).join(',')}`;
    const cached = previews.get(key);
    if (cached) { previews.delete(key); previews.set(key, cached); return { image: cached }; }
    limitPreview(client);
    if (drawing >= MAX_DRAWING) throw new HttpError(503, 'Muitas prévias sendo desenhadas agora. Tente de novo em instantes.');
    drawing += 1;
    try {
      const skin = items.find((item) => item.slot === 'outfit')!;
      const combo: Combo = { id: '', userId: '', publishedAt: null, hiddenAt: null, name: skin.name, rarityKey: rarityKey(skin.series, skin.rarity), items };
      const image = await this.draw(combo, template);
      previews.set(key, image);
      if (previews.size > MAX_PREVIEWS) previews.delete(previews.keys().next().value!);
      return { image };
    } finally {
      drawing -= 1;
    }
  }

  /** Itens escolhidos no site, pelo id: uma skin e no máximo um de cada tipo. */
  private async chosen(itemIds: number[]): Promise<ComboItem[]> {
    const ids = [...new Set((Array.isArray(itemIds) ? itemIds : []).map(Number).filter(Number.isInteger))];
    if (!ids.length || ids.length > SLOTS.length) throw new HttpError(400, `Escolha uma skin e até ${ITEM_SLOTS.length} itens.`);
    const rows = (await pool.query<Row>(`SELECT ${ITEM} FROM ${CATALOG} WHERE c.id_cosmetic = ANY($1) AND ${IMAGE} IS NOT NULL`, [ids])).rows;
    if (rows.length !== ids.length) throw new HttpError(404, 'Algum dos itens escolhidos não está mais no catálogo.');
    const items = rows.map((row) => toItem(row, false));
    if (items.some((item) => !SLOTS.includes(item.slot))) throw new HttpError(400, 'Só entram skins, acessórios, picaretas, asas-deltas, envelopamentos e mascotes.');
    if (items.filter((item) => item.slot === 'outfit').length !== 1) throw new HttpError(400, 'Escolha uma skin.');
    if (new Set(items.map((item) => item.slot)).size !== items.length) throw new HttpError(400, 'Escolha só um item de cada tipo.');
    return byPosition(items);
  }

  /** Imagem do combo com o modelo publicado, como data URL. Não fica gravada. */
  private async draw(combo: Combo, template?: PublishedTemplate): Promise<string> {
    const chosen = template ?? await publishedTemplate();
    const { width, height, canvas } = chosen;
    const { image } = await drawImage({ kind: 'card', width, height, canvas: JSON.stringify(canvas), payload: await this.payload(combo, chosen), output: 'jpeg' });
    return `data:image/jpeg;base64,${image.toString('base64')}`;
  }

  /** Itens do catálogo para montar o combo no site, de um tipo por vez. */
  async searchItems({ slot, search = '', limit = 24 }: { slot: string; search?: string; limit?: number }) {
    if (!SLOTS.includes(slot as Slot)) throw new HttpError(400, 'Tipo de item inválido.');
    const column = plain('c.name');
    const term = search.trim().slice(0, 100);
    const result = await pool.query<Row>(
      `SELECT ${ITEM} FROM ${CATALOG}
       WHERE t.code = ANY($1) AND ${IMAGE} IS NOT NULL AND ($2 = '' OR POSITION(${plain('$2')} IN ${column}) > 0)
       ORDER BY ($2 <> '' AND ${column} = ${plain('$2')}) DESC, ($2 <> '' AND POSITION(${plain('$2')} IN ${column}) = 1) DESC,
                c.added_at DESC NULLS LAST, c.name, c.id_cosmetic
       LIMIT $3`, [typesOf(slot as Slot), term, Math.min(Math.max(limit, 1), 48)]);
    return result.rows.map((row) => {
      const key = rarityKey(row.series, row.rarity);
      return { id: row.id, name: row.name, slot: slotOf(row.type), imageUrl: row.imageUrl, rarityKey: key, rarity: RARITY_LABELS[key] };
    });
  }

  /** Qualquer conta do site avalia um combo publicado, menos o próprio. Avaliar de novo troca a nota. */
  async rate(comboId: string, userId: string, stars: number): Promise<{ stars: number; rating: Rating }> {
    if (!Number.isInteger(stars) || stars < 1 || stars > 5) throw new HttpError(400, 'A nota vai de 1 a 5 estrelas.');
    const combo = (await pool.query(`SELECT combo.fk_id_user AS "userId" FROM cosmetics.tb_combo combo WHERE combo.id_combo = $1 AND ${PUBLISHED}`, [comboId])).rows[0];
    if (!combo) throw new HttpError(404, 'Combo não encontrado.');
    if (combo.userId === userId) throw new HttpError(403, 'Você não pode avaliar o seu próprio combo.');
    await pool.query(
      `INSERT INTO cosmetics.tb_combo_rating (fk_id_combo, fk_id_user, stars) VALUES ($1, $2, $3)
       ON CONFLICT (fk_id_combo, fk_id_user) DO UPDATE SET stars = EXCLUDED.stars, updated_at = NOW()`, [comboId, userId, stars]);
    return { stars, rating: await this.rating(comboId) };
  }

  async unrate(comboId: string, userId: string): Promise<{ stars: null; rating: Rating }> {
    await pool.query('DELETE FROM cosmetics.tb_combo_rating WHERE fk_id_combo = $1 AND fk_id_user = $2', [comboId, userId]);
    return { stars: null, rating: await this.rating(comboId) };
  }

  /** As notas que a pessoa deu e os combos dela no site, para a página marcar tudo sem uma consulta por combo. */
  async mine(userId: string): Promise<{ ratings: { comboId: string; stars: number }[]; ownComboIds: string[] }> {
    const [ratings, own] = await Promise.all([
      pool.query('SELECT fk_id_combo AS "comboId", stars FROM cosmetics.tb_combo_rating WHERE fk_id_user = $1', [userId]),
      pool.query('SELECT id_combo AS id FROM cosmetics.tb_combo WHERE fk_id_user = $1 AND published_at IS NOT NULL', [userId]),
    ]);
    return { ratings: ratings.rows, ownComboIds: own.rows.map((row) => row.id) };
  }

  private async rating(comboId: string): Promise<Rating> {
    return (await pool.query(`SELECT ${RATING} FROM (SELECT $1::uuid AS id_combo) combo`, [comboId])).rows[0].rating;
  }

  private async requirePublisher(userId: string): Promise<void> {
    const allowed = await pool.query(`SELECT ${holdsBenefit('$1::uuid', 'publicarCombos')} AS ok`, [userId]);
    if (!allowed.rows[0].ok) throw new HttpError(403, 'Publicar combos no site é um benefício do Clubinho que você não tem agora.');
  }

  /** Outro combo com a mesma skin e os mesmos itens escolhidos: o anterior continua no histórico. */
  async shuffle(comboId: string, origin: Origin): Promise<Combo> {
    const combo = await this.own(comboId, origin.userId);
    const replaced = combo.items.filter((item) => item.isAuto);
    if (!replaced.length) throw new HttpError(409, 'Todos os itens deste combo foram escolhidos por você.');
    return this.save(await this.complete(combo.items.filter((item) => !item.isAuto), replaced.map((item) => item.id)), origin);
  }

  async own(comboId: string, userId: string, db: Queryable = pool): Promise<Combo> {
    const combo = await this.get(comboId, db);
    if (!combo || combo.userId !== userId) throw new HttpError(404, 'Combo não encontrado.');
    return combo;
  }

  async get(comboId: string, db: Queryable = pool): Promise<Combo | null> {
    const row = (await db.query(
      `SELECT id_combo AS id, name, rarity_key AS "rarityKey", published_at AS "publishedAt", hidden_at AS "hiddenAt", fk_id_user AS "userId",
              fk_id_comunidade AS "communityId"
       FROM cosmetics.tb_combo WHERE id_combo = $1`, [comboId])).rows[0];
    if (!row) return null;
    const items = await db.query(
      `SELECT ${ITEM}, ci.is_auto AS "isAuto" FROM cosmetics.tb_combo_item ci JOIN ${CATALOG} ON TRUE
       WHERE ci.fk_id_combo = $1 AND c.id_cosmetic = ci.fk_id_cosmetic ORDER BY ci.position`, [comboId]);
    return { ...row, rarityKey: isRarityKey(row.rarityKey) ? row.rarityKey : 'Common', items: items.rows.map(({ isAuto, ...item }) => toItem(item, isAuto)) };
  }

  /** Só quem tem agora o benefício de publicar. A imagem do site é desenhada em seguida, sem segurar a resposta. */
  async publish(comboId: string, userId: string): Promise<void> {
    const combo = await this.own(comboId, userId);
    if (combo.hiddenAt) throw new HttpError(409, 'Este combo foi retirado do site pela equipe.');
    await this.requirePublisher(userId);
    await pool.query('UPDATE cosmetics.tb_combo SET published_at = COALESCE(published_at, NOW()), image_attempts = 0, updated_at = NOW() WHERE id_combo = $1', [comboId]);
    void this.drawPending(comboId).catch(warn);
  }

  async unpublish(comboId: string, userId: string): Promise<void> {
    await this.own(comboId, userId);
    await pool.query('UPDATE cosmetics.tb_combo SET published_at = NULL, updated_at = NOW() WHERE id_combo = $1', [comboId]);
  }

  /** Dados dos modelos de combo. Sem nada de quem pediu: a mesma imagem serve para todos. `template` é o do site; o bot não o informa. */
  async payload(combo: Combo, template?: PublishedTemplate): Promise<{ fields: Record<string, string>; images: Record<string, string | null>; variant: RarityKey }> {
    // A imagem do site é a mesma para todos: só usa códigos liberados para todos os grupos.
    const codes = await supportersService.cardCodes(combo.publishedAt ? null : combo.communityId ?? null, await supportChoice(template));
    const fields: Record<string, string> = {
      'combo.name': combo.name, 'combo.title': combo.name.toLocaleUpperCase('pt-BR'), 'combo.rarity': RARITY_LABELS[combo.rarityKey].toUpperCase(),
      'combo.supportLabel': !codes.length ? '' : codes.length === 1 ? 'APOIE UM CRIADOR' : 'APOIE OS CRIADORES',
      'combo.support': codes.map((code) => code.toUpperCase()).join(' · '),
    };
    const images: Record<string, string | null> = { 'combo.background': rarityArt(combo.rarityKey).background };
    for (const item of combo.items) {
      images[item.slot === 'outfit' ? 'combo.skin' : `combo.${item.slot}`] = item.imageUrl;
      if (item.slot === 'outfit') continue;
      fields[`combo.${item.slot}Label`] = SLOT_LABELS[item.slot].toUpperCase();
      fields[`combo.${item.slot}Name`] = item.name;
    }
    return { fields, images, variant: combo.rarityKey };
  }

  /** Exemplo da prévia do painel. Não grava nada. */
  async samplePayload() {
    const skin = await this.find('Ninja', ['outfit']) ?? await this.find('', ['outfit']);
    if (!skin) throw new HttpError(409, 'Importe o catálogo de cosméticos para ver a prévia deste modelo.');
    // Com um mascote, para a prévia mostrar todos os espaços do modelo.
    const pet = await this.find('', PET_TYPES);
    const items = byPosition([...await this.complete([skin], []), ...(pet ? [pet] : [])]);
    return this.payload({ id: '', userId: '', publishedAt: null, hiddenAt: null, name: skin.name, rarityKey: rarityKey(skin.series, skin.rarity), items });
  }

  /** Desenha a imagem de um combo publicado, ou das que ficaram para trás quando o image-worker estava desligado. */
  async drawPending(comboId?: string): Promise<number> {
    const pending = await pool.query(
      `UPDATE cosmetics.tb_combo SET image_attempts = image_attempts + 1, updated_at = NOW()
       WHERE id_combo IN (SELECT id_combo FROM cosmetics.tb_combo
         WHERE published_at IS NOT NULL AND hidden_at IS NULL AND (image_url IS NULL OR needs_redraw) AND image_attempts < ${MAX_IMAGE_ATTEMPTS}
           AND (id_combo = $1::uuid OR ($1::uuid IS NULL AND updated_at < NOW() - INTERVAL '1 minute'))
         ORDER BY image_url IS NOT NULL, published_at LIMIT ${MAX_DRAWN} FOR UPDATE SKIP LOCKED)
       RETURNING id_combo AS id`, [comboId ?? null]);
    if (!pending.rowCount) return 0;
    const template = await publishedTemplate();
    const canvas = JSON.stringify(template.canvas);
    let drawn = 0;
    for (const { id } of pending.rows) {
      try {
        const combo = (await this.get(id))!;
        const { image } = await drawImage({ kind: 'card', width: template.width, height: template.height, canvas, payload: await this.payload(combo, template), output: 'jpeg' });
        const stored = await storeImage(image, `combo-${id}.jpg`, null, { origin: 'fabric', templateVersionId: template.id });
        // O modelo pode ter sido trocado durante o desenho: nesse caso, a imagem é refeita na próxima volta.
        const isStale = (await publishedTemplate()).id !== template.id;
        await pool.query('UPDATE cosmetics.tb_combo SET image_url = $2, needs_redraw = $3, updated_at = NOW() WHERE id_combo = $1', [id, stored.url, isStale]);
        drawn += 1;
      } catch (error) {
        warn(error);
      }
    }
    return drawn;
  }

  // Site --------------------------------------------------------------------------------------------------------
  /** Enquanto a assinatura vigora. Quem desligou a participação no ranking aparece sem nome. */
  async published({ page = 1, pageSize = 12, search, order = 'recent' }: { page?: number; pageSize?: number; search?: string; order?: string }) {
    const values = [search?.trim() ?? ''];
    const where = `${PUBLISHED} AND ($1 = '' OR POSITION(${plain('$1')} IN ${plain('combo.name')}) > 0)`;
    const [total, rows] = await Promise.all([
      pool.query(`SELECT COUNT(*)::int AS total FROM cosmetics.tb_combo combo WHERE ${where}`, values),
      pool.query(
        `SELECT combo.id_combo AS id, combo.name, combo.rarity_key AS "rarityKey", combo.image_url AS "imageUrl", combo.published_at AS "publishedAt", ${RATING},
                CASE WHEN COALESCE(config.ranking_enabled, TRUE) THEN JSON_BUILD_OBJECT('name', COALESCE(config.display_name, person.name),
                  'avatarUrl', COALESCE(config.avatar_url, person.avatar_url), 'handle', CASE WHEN config.is_public THEN config.handle END) END AS author,
                (SELECT JSON_AGG(JSON_BUILD_OBJECT('type', t.code, 'name', c.name, 'imageUrl', COALESCE(c.small_icon_url, c.icon_url)) ORDER BY ci.position)
                 FROM cosmetics.tb_combo_item ci JOIN cosmetics.tb_cosmetic c ON c.id_cosmetic = ci.fk_id_cosmetic
                 JOIN cosmetics.tb_cosmetic_type t ON t.id_type = c.fk_id_type WHERE ci.fk_id_combo = combo.id_combo) AS items
         FROM cosmetics.tb_combo combo
         JOIN iam.vw_user_profile person ON person.id_user = combo.fk_id_user
         LEFT JOIN gamification.tb_elemental_user_config config ON config.fk_id_user = combo.fk_id_user
         WHERE ${where} ORDER BY ${order === 'top' ? TOP_FIRST : ''}combo.published_at DESC, combo.id_combo LIMIT $2 OFFSET $3`, [...values, pageSize, (page - 1) * pageSize]),
    ]);
    return { total: total.rows[0].total, items: rows.rows.map(describe) };
  }

  // Painel ------------------------------------------------------------------------------------------------------
  async history({ page = 1, pageSize = 24, status = 'all', search }: { page?: number; pageSize?: number; status?: string; search?: string }) {
    const states: Record<string, string> = {
      all: 'TRUE', published: 'combo.published_at IS NOT NULL AND combo.hidden_at IS NULL', hidden: 'combo.hidden_at IS NOT NULL',
      private: 'combo.published_at IS NULL AND combo.hidden_at IS NULL',
    };
    const where = `${states[status] ?? states.all} AND ($1 = '' OR POSITION(LOWER($1) IN LOWER(CONCAT_WS(' ', combo.name, person.name, person.username))) > 0)`;
    const from = 'FROM cosmetics.tb_combo combo JOIN iam.vw_user_profile person ON person.id_user = combo.fk_id_user';
    const values = [search?.trim() ?? ''];
    const [total, rows] = await Promise.all([
      pool.query(`SELECT COUNT(*)::int AS total ${from} WHERE ${where}`, values),
      pool.query(
        `SELECT combo.id_combo AS id, combo.name, combo.rarity_key AS "rarityKey", combo.image_url AS "imageUrl", combo.created_at AS "createdAt",
                combo.published_at AS "publishedAt", combo.hidden_at AS "hiddenAt", ${holdsBenefit('combo.fk_id_user', 'publicarCombos')} AS "isMember", ${personJson('person')} AS user,
                combo.source, ${RATING},
                (SELECT g.name FROM community.tb_comunidade g WHERE g.id_comunidade = combo.fk_id_comunidade) AS "groupName",
                (SELECT JSON_AGG(JSON_BUILD_OBJECT('type', t.code, 'name', c.name, 'imageUrl', COALESCE(c.small_icon_url, c.icon_url)) ORDER BY ci.position)
                 FROM cosmetics.tb_combo_item ci JOIN cosmetics.tb_cosmetic c ON c.id_cosmetic = ci.fk_id_cosmetic
                 JOIN cosmetics.tb_cosmetic_type t ON t.id_type = c.fk_id_type WHERE ci.fk_id_combo = combo.id_combo) AS items
         ${from} WHERE ${where} ORDER BY combo.created_at DESC, combo.id_combo LIMIT $2 OFFSET $3`, [...values, pageSize, (page - 1) * pageSize]),
    ]);
    return { total: total.rows[0].total, items: rows.rows.map(describe) };
  }

  /** Ocultar vale mesmo contra uma nova publicação do autor. */
  async setHidden(comboId: string, isHidden: boolean, userId: string): Promise<{ isHidden: boolean }> {
    const result = await pool.query(
      `UPDATE cosmetics.tb_combo SET hidden_at = CASE WHEN $2 THEN COALESCE(hidden_at, NOW()) END, fk_id_hidden_by = CASE WHEN $2 THEN $3::uuid END, updated_at = NOW()
       WHERE id_combo = $1`, [comboId, isHidden, userId]);
    if (!result.rowCount) throw new HttpError(404, 'Combo não encontrado.');
    return { isHidden };
  }

  // Catálogo ----------------------------------------------------------------------------------------------------
  private async find(name: string, types: string[]): Promise<ComboItem | null> {
    if (!types.length) return null;
    const column = plain('c.name');
    const result = await pool.query<Row>(
      `SELECT ${ITEM} FROM ${CATALOG}
       WHERE t.code = ANY($2) AND ${IMAGE} IS NOT NULL AND POSITION(${plain('$1')} IN ${column}) > 0
       ORDER BY (${column} = ${plain('$1')}) DESC, (POSITION(${plain('$1')} IN ${column}) = 1) DESC, LENGTH(c.name), c.id_cosmetic LIMIT 1`, [name.slice(0, 150), types]);
    return result.rows[0] ? toItem(result.rows[0], false) : null;
  }

  /** Preenche os espaços vazios: primeiro o mesmo conjunto da skin, depois a mesma série e a mesma raridade. */
  private async complete(chosen: ComboItem[], avoid: number[]): Promise<ComboItem[]> {
    const skin = chosen.find((item) => item.slot === 'outfit')!;
    const free = AUTO_SLOTS.filter((slot) => !chosen.some((item) => item.slot === slot));
    const found = await Promise.all(free.map(async (slot) => (await pool.query<Row>(
      `SELECT ${ITEM} FROM ${CATALOG} WHERE t.code = ANY($1) AND ${IMAGE} IS NOT NULL
       ORDER BY (c.id_cosmetic = ANY($5)), (c.fk_id_set IS NOT NULL AND c.fk_id_set = $2) DESC, (c.fk_id_series IS NOT DISTINCT FROM $3) DESC, (c.fk_id_rarity = $4) DESC NULLS LAST, RANDOM()
       LIMIT 1`, [typesOf(slot), skin.setId, skin.seriesId, skin.rarityId, avoid])).rows[0]));
    return byPosition([...chosen, ...found.filter(Boolean).map((row) => toItem(row, true))]);
  }

  private async save(items: ComboItem[], { userId, botId, communityId, source = 'bot' }: Origin): Promise<Combo> {
    const skin = items.find((item) => item.slot === 'outfit')!;
    const key = rarityKey(skin.series, skin.rarity);
    return transaction(async (client) => {
      const { rows: [combo] } = await client.query(
        `INSERT INTO cosmetics.tb_combo (fk_id_user, name, template_code, fk_id_bot, fk_id_comunidade, rarity_key, source) VALUES ($1, $2, 'skin_combo', $3, $4, $5, $6)
         RETURNING id_combo AS id, published_at AS "publishedAt", hidden_at AS "hiddenAt"`, [userId, skin.name.slice(0, 100), botId, communityId, key, source]);
      await client.query(
        `INSERT INTO cosmetics.tb_combo_item (fk_id_combo, fk_id_cosmetic, position, is_auto)
         SELECT $1, item.id, item.position, item.is_auto FROM UNNEST($2::int[], $3::smallint[], $4::boolean[]) AS item(id, position, is_auto)`,
        [combo.id, items.map((item) => item.id), items.map((item) => POSITION.get(item.slot)), items.map((item) => item.isAuto)]);
      return { ...combo, userId, name: skin.name, rarityKey: key, items, communityId };
    });
  }
}

const describe = ({ items, rarityKey: key, ...row }: Record<string, unknown> & { items: { type: string }[] | null; rarityKey: string }) => ({
  ...row, rarity: RARITY_LABELS[isRarityKey(key) ? key : 'Common'],
  items: (items ?? []).map(({ type, ...item }) => ({ ...item, type: SLOT_LABELS[slotOf(type)] ?? type })),
});

/** Modelo dos combos do site, escolhido em Ferramentas > Sites. Sem escolha, o mesmo `skin_combo` do bot. */
async function publishedTemplate(): Promise<PublishedTemplate> {
  const template = await siteTemplate('elementario_combo');
  if (!template) throw new HttpError(409, 'O modelo dos combos ainda não foi publicado no Fabric.');
  return template;
}

/** Modo da camada do código (`supportMode` e `supportCode`, gravados pelo editor do Fabric): do modelo do site ou, no bot, do `skin_combo`. */
async function supportChoice(template?: PublishedTemplate): Promise<SupportChoice> {
  const canvas = (template ?? (await publishedTemplates('fortme', ['skin_combo'])).get('skin_combo'))?.canvas;
  const find = (objects: unknown): Record<string, unknown> | undefined => {
    for (const object of Array.isArray(objects) ? objects as Record<string, unknown>[] : []) {
      if (object.bindField === 'combo.support') return object;
      const inner = find(object.objects);
      if (inner) return inner;
    }
    return undefined;
  };
  const layer = find(canvas?.objects);
  return { mode: layer?.supportMode as string | undefined, code: layer?.supportCode as string | undefined };
}

// Prévias do site ----------------------------------------------------------------------------------------------
/** Imagens recentes por escolha e versão do modelo (a mais antiga sai primeiro). */
const previews = new Map<string, string>();
const MAX_PREVIEWS = 300;
const MAX_DRAWING = 4;
const PER_MINUTE = 30;
let drawing = 0;
const recent = new Map<string, number[]>();

/** Desenhos novos por endereço, por minuto. Prévias que já estão no cache não contam. */
function limitPreview(client: string): void {
  const now = Date.now();
  const times = (recent.get(client) ?? []).filter((time) => now - time < 60_000);
  if (times.length >= PER_MINUTE) throw new HttpError(429, 'Muitas prévias em pouco tempo. Espere um minuto e tente de novo.');
  times.push(now);
  recent.set(client, times);
  if (recent.size > 5_000) for (const [address, list] of recent) if (!list.some((time) => now - time < 60_000)) recent.delete(address);
}

const warn = (error: unknown) => console.warn('[Combos] A imagem do site não foi desenhada e será tentada de novo:', error instanceof Error ? error.message : error);

export const combosService = new CombosService();

let timer: NodeJS.Timeout | null = null;
let running = false;

export function startComboImages(): void {
  timer ??= setInterval(() => {
    if (running) return;
    running = true;
    void combosService.drawPending().catch(warn).finally(() => { running = false; });
  }, 60_000).unref();
}

export function stopComboImages(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
