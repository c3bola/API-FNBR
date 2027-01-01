import { pool } from '../../infra/database/postgres.config';
import { Queryable, transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { personJson } from '../../shared/person';
import { resolveImageField } from '../../shared/storage/image-store';
import { html, Notice } from '../fortme/fortme.session';
import { canCheckChannel } from '../twitch/twitch.follows';
import { Card, CARD_COLUMNS, CARD_FROM, CARD_TEMPLATE, cardFilter, CardFilter, cardLine, cardRarity, cardScope, CardScope, findCards } from './fortcards.cards';
import { describeScope, recordChange, statusName } from './fortcards.changes';
import { Coin, coinName, COINS, CREW, CREW_SERIES, FORTCARDS_BOT, saveSettings, Source, SOURCES } from './fortcards.config';
import { questOrderSql, readQuestOrder } from './fortcards.site-options';
import { Filter, Page } from './fortcards.filter';
import { messagePlayer, notify } from './fortcards.notices';
import { MAX_ACCOUNTS, ONCE_KINDS, QuestKind, RepeatUnit, REPEATED_CARDS, SINGLE_KINDS } from './fortcards.quests';
import { checkRarity } from './fortcards.rarities';
import { fortcardsSiteImages } from './fortcards.site-images';
import { cancelTrade } from './fortcards.trades';
import { addCard, completeAndNotify, credit, lockPlayer, visit } from './fortcards.wallet';

interface CardInput { source: Source; status: string; price?: number | null; imageUrl?: string | null; templateCode?: string | null; rarity?: string | null }
interface DeliveryInput { userId: string; cardId: number; amount?: number; note?: string | null; notify?: boolean }
interface CoverInput { name: string; imageUrl: string; isActive?: boolean; displayOrder?: number }
interface QuestInput {
  kind: QuestKind; title: string; description?: string; target?: number; chat?: string | null; rewardCoin: Coin; rewardAmount: number; isActive?: boolean; displayOrder?: number;
  repeatUnit?: RepeatUnit | null; repeatEvery?: number; startsAt?: string | null; endsAt?: string | null; isRetroactive?: boolean;
  firstCount?: number; firstCoin?: Coin; firstAmount?: number;
}

const PANEL_CARD = `${CARD_COLUMNS}, c.id_cosmetic AS "cosmeticId", c.game_id AS "gameId", k.image_url AS "customImageUrl",
  k.rarity_key IS NOT NULL AS "hasCustomRarity", r.code AS "catalogCode", s.code AS "catalogSeries",
  (SELECT COALESCE(SUM(a.amount), 0)::int FROM gamification.tb_fortcards_album a WHERE a.fk_id_card = k.id_card) AS "owned",
  k.needs_review AS "needsReview", (SELECT MIN(t.starts_at) FROM gamification.tb_fortcards_schedule t WHERE t.started_at IS NULL AND k.id_card = ANY(t.card_ids)) AS "scheduledFor",
  ARRAY(SELECT m.fk_id_group FROM gamification.tb_fortcards_group_card m WHERE m.fk_id_card = k.id_card AND m.is_member ORDER BY 1) AS "groupIds",
  ARRAY(SELECT x.fk_id_audience FROM gamification.tb_fortcards_card_audience x WHERE x.fk_id_card = k.id_card ORDER BY 1) AS "audienceIds"`;
type PanelCard = Card & { catalogCode: string | null; catalogSeries: string | null };
/** A raridade de agora e a do catálogo, para o painel oferecer a volta. */
const panelCard = ({ catalogCode, catalogSeries, ...card }: PanelCard) => ({ ...card, rarityKey: cardRarity(card), catalogRarity: cardRarity({ rarity: catalogCode, series: catalogSeries }) });
const COVER = `id_cover AS id, name, image_url AS "imageUrl", is_active AS "isActive", display_order AS "displayOrder",
  (SELECT COUNT(*)::int FROM gamification.tb_fortcards_player p WHERE p.fk_id_cover = id_cover) AS "usedBy"`;
const QUEST = `id_quest AS id, kind, title, description, target, chat, reward_coin AS "rewardCoin", reward_amount AS "rewardAmount", is_active AS "isActive",
  display_order AS "displayOrder", repeat_unit AS "repeatUnit", repeat_every AS "repeatEvery", starts_at AS "startsAt", ends_at AS "endsAt",
  activated_at AS "activatedAt", is_retroactive AS "isRetroactive", first_count AS "firstCount", first_coin AS "firstCoin", first_amount AS "firstAmount", first_given AS "firstGiven",
  COALESCE((SELECT JSONB_AGG(JSONB_BUILD_OBJECT('id', w.fk_id_user, 'name', w.name, 'at', w.first_at) ORDER BY w.first_at)
    FROM (SELECT d.fk_id_user, u.name, d.first_at FROM gamification.tb_fortcards_quest_done d JOIN iam.vw_user_profile u ON u.id_user = d.fk_id_user WHERE d.fk_id_quest = id_quest AND d.first_at IS NOT NULL ORDER BY d.first_at LIMIT 20) w), '[]') AS "firstPeople",
  (SELECT COUNT(*)::int FROM gamification.tb_fortcards_quest_done d WHERE d.fk_id_quest = id_quest) AS "completedBy",
  (SELECT COALESCE(SUM(d.times), 0)::int FROM gamification.tb_fortcards_quest_done d WHERE d.fk_id_quest = id_quest) AS "completions"`;
const PLAYER = `${personJson('u')} AS "user", p.coupons, p.stars, p.vbucks, p.album_at AS "albumAt", p.created_at AS "createdAt",
  (SELECT COUNT(*)::int FROM gamification.tb_fortcards_album a WHERE a.fk_id_user = p.fk_id_user) AS "cards",
  (SELECT COALESCE(SUM(a.amount), 0)::int FROM gamification.tb_fortcards_album a WHERE a.fk_id_user = p.fk_id_user) AS "totalCards"`;
const PLAYER_FROM = 'FROM gamification.tb_fortcards_player p JOIN iam.vw_user_profile u ON u.id_user = p.fk_id_user';

/** O que era feito por comandos administrativos no chat do bot antigo. */
class FortcardsPanel {
  async summary() {
    const result = await pool.query(
      `SELECT (SELECT COUNT(*)::int FROM gamification.tb_fortcards_card WHERE status = 'available') AS "availableCards",
              (SELECT COUNT(*)::int FROM gamification.tb_fortcards_card WHERE status = 'pending') AS "pendingCards",
              (SELECT COUNT(*)::int FROM gamification.tb_fortcards_card WHERE needs_review) AS "reviewCards",
              (SELECT COUNT(*)::int FROM gamification.tb_fortcards_player) AS players,
              (SELECT COUNT(*)::int FROM gamification.tb_fortcards_statement WHERE origin = 'card' AND created_at > NOW() - INTERVAL '7 days') AS "packsWeek",
              (SELECT COUNT(*)::int FROM gamification.tb_fortcards_trade WHERE status = 'done' AND finished_at > NOW() - INTERVAL '7 days') AS "tradesWeek"`);
    return result.rows[0];
  }

  // Cards -------------------------------------------------------------------------------------------------------
  async cards({ page, pageSize, ...filter }: CardFilter & Page) {
    const { items, total } = await cardFilter(filter).page<PanelCard>(PANEL_CARD, CARD_FROM, 'k.id_card DESC', { page, pageSize });
    return { items: items.map(panelCard), total };
  }

  /** Temporadas que têm cards, para os filtros. */
  async seasons() {
    return (await pool.query(
      `SELECT COALESCE(c.intro_chapter, 0) AS chapter, c.intro_season AS season, COUNT(*)::int AS cards,
              (COUNT(*) FILTER (WHERE k.status = 'available'))::int AS "availableCards", (COUNT(*) FILTER (WHERE k.status = 'pending'))::int AS "pendingCards"
       FROM gamification.tb_fortcards_card k JOIN cosmetics.tb_cosmetic c ON c.id_cosmetic = k.fk_id_cosmetic
       GROUP BY 1, 2 ORDER BY 1 DESC, MIN(c.added_at) DESC NULLS LAST, 2`)).rows;
  }

  async card(cardId: number) {
    const result = await pool.query<PanelCard>(`SELECT ${PANEL_CARD} ${CARD_FROM} WHERE k.id_card = $1`, [cardId]);
    if (!result.rows[0]) throw new HttpError(404, 'Card não encontrado.');
    return panelCard(result.rows[0]);
  }

  /** O catálogo diz quais são do Clube. Com outra origem, uma delas sairia no pacotinho de quem não assina. */
  private async requireSource(db: Queryable, column: 'c.id_cosmetic' | 'k.id_card', id: number, source: Source): Promise<void> {
    if (source === CREW) return;
    const crew = await db.query(`SELECT 1 FROM cosmetics.tb_cosmetic c JOIN cosmetics.tb_cosmetic_series s ON s.id_series = c.fk_id_series AND s.code = '${CREW_SERIES}'
      LEFT JOIN gamification.tb_fortcards_card k ON k.fk_id_cosmetic = c.id_cosmetic WHERE ${column} = $1`, [id]);
    if (crew.rowCount) throw new HttpError(409, 'Esta skin é da Série do Clube: a origem precisa ser "Clube do Fortnite".');
  }

  /** Só os modelos que recebem os dados de um card. Sem o campo, um painel anterior não apaga o que estava escolhido. */
  private async requireTemplate(code: string | null | undefined): Promise<void> {
    if (!code) return;
    const found = await pool.query(
      `SELECT fk_id_published_version IS NOT NULL AS "isPublished" FROM bot_engine.tb_render_template WHERE fk_id_bot = $1 AND code = $2 AND COALESCE(base_code, code) = $3`,
      [FORTCARDS_BOT, code, CARD_TEMPLATE]);
    if (!found.rowCount) throw new HttpError(400, 'Este modelo não existe ou não é de card.');
    if (!found.rows[0].isPublished) throw new HttpError(409, 'Publique o modelo no Fabric antes de usá-lo num card.');
  }

  /** O número novo vem depois do maior: o de um card que já existe nunca muda. */
  async createCard({ cosmeticId, ...input }: CardInput & { cosmeticId: number }, userId: string | null) {
    const rarity = checkRarity(input.rarity);
    await this.requireTemplate(input.templateCode);
    const image = await resolveImageField(input.imageUrl, userId) ?? null;
    const cardId = await transaction(async (client) => {
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('fortcards_card'))`);
      const cosmetic = await client.query('SELECT 1 FROM cosmetics.tb_cosmetic WHERE id_cosmetic = $1', [cosmeticId]);
      if (!cosmetic.rowCount) throw new HttpError(404, 'Skin não encontrada no catálogo de cosméticos.');
      await this.requireSource(client, 'c.id_cosmetic', cosmeticId, input.source);
      const created = await client.query(
        `INSERT INTO gamification.tb_fortcards_card (id_card, fk_id_cosmetic, source, status, price, image_url, is_auto, template_code, rarity_key)
         SELECT COALESCE(MAX(id_card), 0) + 1, $1, $2, $3, $4, $5, FALSE, $6, $7 FROM gamification.tb_fortcards_card
         ON CONFLICT (fk_id_cosmetic) DO NOTHING RETURNING id_card`, [cosmeticId, input.source, input.status, input.price ?? null, image, input.templateCode ?? null, rarity]);
      if (!created.rows[0]) throw new HttpError(409, 'Esta skin já tem um card.');
      return created.rows[0].id_card as number;
    });
    return this.card(cardId);
  }

  async updateCard(cardId: number, input: CardInput, userId: string | null) {
    const rarity = checkRarity(input.rarity);
    await this.requireSource(pool, 'k.id_card', cardId, input.source);
    await this.requireTemplate(input.templateCode);
    const image = await resolveImageField(input.imageUrl, userId) ?? null;
    await transaction((client) => recordChange(client, { action: 'card', summary: `Edição do card #${cardId}`, userId }, cardScope({ cardIds: [cardId] }), () => client.query(
      `UPDATE gamification.tb_fortcards_card SET source = $2, status = $3, price = $4, image_url = $5, is_auto = FALSE, needs_review = FALSE, updated_at = NOW(),
         template_code = CASE WHEN $6 THEN $7 ELSE template_code END, rarity_key = CASE WHEN $8 THEN $9 ELSE rarity_key END
       WHERE id_card = $1`,
      [cardId, input.source, input.status, input.price ?? null, image, input.templateCode !== undefined, input.templateCode ?? null, input.rarity !== undefined, rarity])));
    fortcardsSiteImages.wake();
    return this.card(cardId);
  }

  /** Muda a situação, a origem ou as duas nos cards marcados ou em todos os de um filtro. As skins da Série do Clube não mudam de origem. */
  async change({ status, source, ...scope }: CardScope & { status?: string; source?: Source }, userId: string | null) {
    if (!status && !source) throw new HttpError(400, 'Escolha a situação ou a origem.');
    const { ids, values } = cardScope(scope);
    const chosen = { ids, values: [...values] };
    const [newStatus, newSource] = [`$${values.push(status ?? null)}::text`, `$${values.push(source ?? null)}::text`];
    const summary = `${[status && `Situação para “${statusName(status)}”`, source && `Origem para “${SOURCES[source]}”`].filter(Boolean).join(' e ')}: ${describeScope(scope)}`;
    const { result, changeId } = await transaction((client) => recordChange(client, { action: source ? 'source' : 'status', summary, userId }, chosen, () => client.query(
      `UPDATE gamification.tb_fortcards_card SET status = COALESCE(${newStatus}, status), source = COALESCE(${newSource}, source), is_auto = FALSE,
         needs_review = needs_review AND ${newSource} IS NULL, updated_at = NOW()
       WHERE id_card IN (${ids}) AND (status <> ${newStatus} OR source <> ${newSource} OR (${newSource} IS NOT NULL AND needs_review))
         AND (${newSource} IS NULL OR ${newSource} = '${CREW}' OR NOT EXISTS (SELECT 1 FROM cosmetics.tb_cosmetic c JOIN cosmetics.tb_cosmetic_series s ON s.id_series = c.fk_id_series
           WHERE c.id_cosmetic = fk_id_cosmetic AND s.code = '${CREW_SERIES}'))`, values)));
    return { updated: result.rowCount ?? 0, changeId };
  }

  /**
   * Deixa disponíveis só os cards de um capítulo ou temporada. Os pendentes continuam pendentes, porque há personagens sem lançamento e
   * nomes provisórios entre eles, e a liberação automática é desligada: as skins novas trariam de volta os outros capítulos.
   */
  async only({ chapter, season, keepCrew }: { chapter: number; season?: string; keepCrew?: boolean }, userId: string | null) {
    return transaction(async (client) => {
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('fortcards_card'))`);
      const { ids, values } = cardScope({ filter: { chapter, season } });
      const chosen = await client.query(`SELECT 1 FROM gamification.tb_fortcards_card WHERE id_card IN (${ids}) AND status <> 'pending' LIMIT 1`, values);
      if (!chosen.rowCount) throw new HttpError(409, 'Nenhuma skin lançada neste capítulo ou temporada: todos os cards sairiam dos pacotinhos.');
      const change = (from: string, to: string, where: string) => client.query(
        `UPDATE gamification.tb_fortcards_card SET status = '${to}', is_auto = FALSE, updated_at = NOW() WHERE status = '${from}' AND ${where}`, values);
      const { result, changeId } = await recordChange(
        client, { action: 'only', summary: `Deixar só: ${describeScope({ filter: { chapter, season } })}`, userId }, { ids: 'SELECT id_card FROM gamification.tb_fortcards_card', values: [] }, async () => {
          const released = await change('hidden', 'available', `id_card IN (${ids})`);
          const hidden = await change('available', 'hidden', `id_card NOT IN (${ids})${keepCrew ? ` AND source <> '${CREW}'` : ''}`);
          await saveSettings({ autoRelease: keepCrew ? 'crew' : 'none' }, client);
          return { released: released.rowCount ?? 0, hidden: hidden.rowCount ?? 0 };
        });
      return { ...result, changeId };
    });
  }

  // Capas -------------------------------------------------------------------------------------------------------
  async covers() {
    return (await pool.query(`SELECT ${COVER} FROM gamification.tb_fortcards_cover ORDER BY display_order, id_cover`)).rows;
  }

  async saveCover(coverId: number | null, input: CoverInput, userId: string | null) {
    const image = await resolveImageField(input.imageUrl, userId);
    if (!image) throw new HttpError(400, 'Envie a imagem da capa.');
    const values = [input.name.trim(), image, input.isActive ?? true, input.displayOrder ?? 0];
    if (!values[0]) throw new HttpError(400, 'Informe o nome da capa.');
    const result = coverId === null
      ? await pool.query(
        `INSERT INTO gamification.tb_fortcards_cover (name, image_url, is_active, display_order, fk_id_created_by) VALUES ($1, $2, $3, $4, $5) RETURNING ${COVER}`, [...values, userId])
      : await pool.query(
        `UPDATE gamification.tb_fortcards_cover SET name = $1, image_url = $2, is_active = $3, display_order = $4 WHERE id_cover = $5 RETURNING ${COVER}`, [...values, coverId]);
    if (!result.rows[0]) throw new HttpError(404, 'Capa não encontrada.');
    return result.rows[0];
  }

  /** Quem usava a capa continua com o álbum, sem capa. */
  async deleteCover(coverId: number): Promise<void> {
    if (!(await pool.query('DELETE FROM gamification.tb_fortcards_cover WHERE id_cover = $1', [coverId])).rowCount) throw new HttpError(404, 'Capa não encontrada.');
  }

  // Missões -----------------------------------------------------------------------------------------------------
  async quests() {
    return (await pool.query(`SELECT ${QUEST} FROM gamification.tb_fortcards_quest ORDER BY ${questOrderSql(await readQuestOrder())}`)).rows;
  }

  /** Canais e grupos da comunidade que uma missão pode pedir. Os da equipe (logs e atendimento) ficam de fora. */
  async chats() {
    return (await pool.query(
      `SELECT c.platform_id AS chat, c.name, c.username, CASE WHEN c.type = 'channel' THEN 'channel' ELSE 'group' END AS type, c.is_official AS "isOfficial",
              EXISTS (SELECT 1 FROM bot_engine.tb_comunidade_bot_setting s JOIN bot_engine.tb_bot b ON b.id_bot = s.fk_id_bot AND COALESCE(b.fk_id_source_bot, b.id_bot) = $1
                      WHERE s.fk_id_comunidade = c.id_comunidade AND s.presence = 'present' AND s.bot_status IN ('administrator', 'creator')) AS "isBotAdmin"
       FROM community.tb_comunidade c
       WHERE c.platform = 'telegram' AND c.status = 'active' AND c.type <> 'community' AND c.platform_id LIKE '-%' AND NOT EXISTS (
         SELECT 1 FROM bot_engine.tb_bot_channel ch WHERE ch.chat_id::text = c.platform_id AND (ch.purpose LIKE 'log%' OR ch.purpose LIKE 'ticket:%'))
       ORDER BY c.is_official DESC, LOWER(c.name)`, [FORTCARDS_BOT])).rows;
  }

  async saveQuest(questId: number | null, input: QuestInput) {
    const isFollow = input.kind === 'follow';
    const chat = input.kind === 'join' || isFollow ? input.chat?.trim() || null : null;
    if (input.kind === 'join' && !/^(@[A-Za-z]\w{3,31}|-\d{5,20})$/.test(chat ?? '')) throw new HttpError(400, 'Informe o canal ou grupo como @usuario ou pelo ID, que começa com "-".');
    if (isFollow && chat && !/^twitch:\d{1,20}$/.test(chat)) throw new HttpError(400, 'Escolha o canal da Twitch na lista.');
    if (isFollow && chat && (input.isActive ?? true) && !await canCheckChannel(chat)) {
      throw new HttpError(409, 'Este canal ainda não permitiu conferir os seguidores, e ninguém concluiria a missão. O streamer libera isso em Conta > Streamer, no site. Até lá, salve a missão desligada.');
    }
    const title = input.title.trim();
    if (!title) throw new HttpError(400, 'Informe o título da missão.');
    if (input.repeatUnit && ONCE_KINDS.includes(input.kind)) throw new HttpError(400, 'Este tipo de missão só pode valer uma vez: repetida, ela pagaria de novo sem a pessoa fazer nada.');
    if (input.kind === 'accounts' && (input.target ?? 1) > MAX_ACCOUNTS) throw new HttpError(400, `Só há ${MAX_ACCOUNTS} contas para conectar: Telegram, Google e Twitch.`);
    const [startsAt, endsAt] = [input.startsAt, input.endsAt].map((date) => date ? new Date(date) : null);
    if (endsAt && endsAt <= (startsAt ?? new Date(0))) throw new HttpError(400, 'O fim da missão precisa ser depois do início.');
    // Um painel anterior não envia o prêmio dos primeiros: ele fica como estava.
    const old = questId !== null && input.firstCount === undefined ? (await pool.query<{ count: number }>('SELECT first_count AS count FROM gamification.tb_fortcards_quest WHERE id_quest = $1', [questId])).rows[0]?.count : 0;
    const firstCount = input.firstCount ?? old ?? 0;
    if (!input.rewardAmount && !firstCount) throw new HttpError(400, 'Diga quanto a pessoa ganha.');
    if (!input.rewardAmount && input.repeatUnit) throw new HttpError(400, 'Uma missão que só premia os primeiros vale uma vez só: escolha uma recompensa para as demais pessoas ou tire a repetição.');
    // Um painel anterior não envia a repetição nem as datas: o que estava salvo continua.
    const values = [input.kind, title, input.description?.trim() ?? '', SINGLE_KINDS.includes(input.kind) || (isFollow && chat) ? 1 : input.target ?? 1, chat, input.rewardCoin, input.rewardAmount,
      input.isActive ?? true, input.displayOrder ?? 0, input.repeatUnit ?? null, input.repeatUnit ? input.repeatEvery ?? 1 : 1, startsAt, endsAt];
    const result = questId === null
      ? await pool.query(
        `INSERT INTO gamification.tb_fortcards_quest (kind, title, description, target, chat, reward_coin, reward_amount, is_active, display_order, repeat_unit, repeat_every, starts_at, ends_at, is_retroactive, first_count, first_coin, first_amount, activated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, CASE WHEN $8 THEN NOW() END) RETURNING ${QUEST}`, [...values, input.isRetroactive ?? false, firstCount, input.firstCoin ?? 'star', input.firstAmount ?? 1])
      : await pool.query(
        `UPDATE gamification.tb_fortcards_quest SET kind = $1, title = $2, description = $3, target = $4, chat = $5, reward_coin = $6, reward_amount = $7, is_active = $8,
           display_order = $9, repeat_unit = CASE WHEN $15 THEN $10 ELSE repeat_unit END, repeat_every = CASE WHEN $15 THEN $11 ELSE repeat_every END,
           starts_at = CASE WHEN $15 THEN $12::timestamptz ELSE starts_at END, ends_at = CASE WHEN $15 THEN $13::timestamptz ELSE ends_at END,
           is_retroactive = COALESCE($16, is_retroactive), first_count = $17, first_coin = COALESCE($18, first_coin), first_amount = COALESCE($19, first_amount), activated_at = COALESCE(activated_at, CASE WHEN $8 THEN NOW() END)
         WHERE id_quest = $14 RETURNING ${QUEST}`, [...values, questId, input.repeatUnit !== undefined, input.isRetroactive ?? null, firstCount, input.firstCoin ?? null, input.firstAmount ?? null]);
    if (!result.rows[0]) throw new HttpError(404, 'Missão não encontrada.');
    return result.rows[0];
  }

  async deleteQuest(questId: number): Promise<void> {
    const used = await pool.query('SELECT 1 FROM gamification.tb_fortcards_quest_done WHERE fk_id_quest = $1 LIMIT 1', [questId]);
    if (used.rowCount) throw new HttpError(409, 'Alguém já concluiu esta missão. Desative-a para que pare de aparecer.');
    if (!(await pool.query('DELETE FROM gamification.tb_fortcards_quest WHERE id_quest = $1', [questId])).rowCount) throw new HttpError(404, 'Missão não encontrada.');
  }

  // Jogadores ---------------------------------------------------------------------------------------------------
  players({ search, ...page }: { search?: string } & Page) {
    return new Filter().add(search?.trim().replace(/^@/, ''), (value) =>
      `(POSITION(LOWER(${value}) IN LOWER(u.name)) > 0 OR POSITION(LOWER(${value}) IN LOWER(COALESCE(u.username, ''))) > 0 OR u.telegram_id::text = ${value})`)
      .page(PLAYER, PLAYER_FROM, '"totalCards" DESC, p.created_at', page);
  }

  async player(userId: string) {
    const [player, album, statement, deliveries] = await Promise.all([
      pool.query(`SELECT ${PLAYER} ${PLAYER_FROM} WHERE p.fk_id_user = $1`, [userId]),
      pool.query(
        `SELECT ${CARD_COLUMNS}, a.amount ${CARD_FROM} JOIN gamification.tb_fortcards_album a ON a.fk_id_card = k.id_card WHERE a.fk_id_user = $1 ORDER BY k.id_card`, [userId]),
      pool.query(
        `SELECT s.id_statement::float8 AS id, s.coin, s.amount, s.origin, s.note, s.created_at AS "createdAt", author.name AS author
         FROM gamification.tb_fortcards_statement s LEFT JOIN iam.vw_user_profile author ON author.id_user = s.fk_id_author
         WHERE s.fk_id_user = $1 ORDER BY s.id_statement DESC LIMIT 50`, [userId]),
      pool.query(
        `SELECT d.id_delivery::float8 AS id, d.fk_id_card AS "cardId", c.name AS "cardName", d.amount, d.note, d.created_at AS "createdAt", author.name AS author
         FROM gamification.tb_fortcards_delivery d JOIN gamification.tb_fortcards_card k ON k.id_card = d.fk_id_card JOIN cosmetics.tb_cosmetic c ON c.id_cosmetic = k.fk_id_cosmetic
         LEFT JOIN iam.vw_user_profile author ON author.id_user = d.fk_id_author WHERE d.fk_id_user = $1 ORDER BY d.id_delivery DESC LIMIT 50`, [userId]),
    ]);
    if (!player.rows[0]) throw new HttpError(404, 'Esta pessoa ainda não joga o FortCards.');
    return { ...player.rows[0], album: album.rows, statement: statement.rows, deliveries: deliveries.rows };
  }

  /** Quantidade negativa retira do saldo, que nunca fica abaixo de zero. */
  async bonus(userId: string, { coin, amount, note }: { coin: Coin; amount: number; note?: string | null }, authorId: string | null) {
    if (!amount) throw new HttpError(400, 'Informe uma quantidade diferente de zero.');
    await transaction(async (client) => {
      const player = await lockPlayer(client, userId).catch((error) => {
        throw error instanceof Notice ? new HttpError(404, 'Esta pessoa ainda não joga o FortCards.') : error;
      });
      const { column } = COINS[coin];
      const label = coinName(coin, amount);
      if (player[column] + amount < 0) throw new HttpError(409, `O saldo de ${label} é ${player[column]}: não dá para retirar ${-amount}.`);
      await credit(client, userId, coin, amount, 'bonus', { note: note?.trim() || null, authorId });
      // Uma retirada é correção da equipe, não bônus.
      if (amount > 0) {
        await notify(client, 'bonus', {
          title: 'Você recebeu um bônus!', body: `${COINS[coin].icon} +${amount.toLocaleString('pt-BR')} ${label}${note?.trim() ? `\n${note.trim()}` : ''}`, link: coin === 'vbuck' ? '/loja' : '/conta/pacotinhos',
        }, { userId });
      }
    });
    return this.player(userId);
  }

  /**
   * Entrega um card a qualquer pessoa cadastrada, mesmo que ela ainda não jogue: a conta e o álbum nascem aqui. É uma decisão da equipe,
   * por isso não depende da situação do card nem de quem pode recebê-lo.
   */
  async deliver({ userId, cardId, amount = 1, note, notify: notifyPerson = true }: DeliveryInput, authorId: string | null) {
    const person = (await pool.query(`SELECT telegram_id::float8 AS "telegramId", name FROM iam.vw_user_profile WHERE id_user = $1 AND status = 'active'`, [userId])).rows[0];
    if (!person) throw new HttpError(404, 'Pessoa não encontrada ou com a conta inativa.');
    const card = (await findCards([cardId])).get(cardId);
    if (!card) throw new HttpError(404, 'Card não encontrado.');
    const reason = note?.trim() || null;
    await visit(userId);
    const total = await transaction(async (client) => {
      await lockPlayer(client, userId);
      await client.query('UPDATE gamification.tb_fortcards_player SET album_at = COALESCE(album_at, NOW()) WHERE fk_id_user = $1', [userId]);
      await client.query('INSERT INTO gamification.tb_fortcards_delivery (fk_id_user, fk_id_card, amount, note, fk_id_author) VALUES ($1, $2, $3, $4, $5)', [userId, cardId, amount, reason, authorId]);
      const owned = await addCard(client, userId, cardId, amount);
      await completeAndNotify(client, userId);
      // O aviso do bot sai abaixo, na hora, para o painel saber se chegou.
      if (notifyPerson) {
        await notify(client, 'bonus', { title: 'Você recebeu um card!', body: `#${card.id} ${card.name}${amount > 1 ? ` (x${amount})` : ''}${reason ? `\n${reason}` : ''}`, link: `/cards/${card.id}` }, { userId, skipBot: true });
      }
      return owned;
    });
    const text = `🎁 <b>Você recebeu um card!</b>\n\n${cardLine(card)}${amount > 1 ? ` (x${amount})` : ''}${reason ? `\n\n💬 ${html(reason)}` : ''}\n\nVeja no seu /album.`;
    // O aviso é um extra: quem nunca abriu o bot não recebe mensagem, mas o card já está no álbum.
    const notified = Boolean(notifyPerson && person.telegramId)
      && await messagePlayer(person.telegramId, text).then(({ sent }) => sent, () => false);
    return { total, notified };
  }

  // Trocas ------------------------------------------------------------------------------------------------------
  trades({ status, ...page }: { status?: string } & Page) {
    const items = (side: string) => `(SELECT COALESCE(json_agg(json_build_object('id', i.fk_id_card, 'name', c.name) ORDER BY i.fk_id_card), '[]'::json)
      FROM gamification.tb_fortcards_trade_item i JOIN gamification.tb_fortcards_card k ON k.id_card = i.fk_id_card
      JOIN cosmetics.tb_cosmetic c ON c.id_cosmetic = k.fk_id_cosmetic WHERE i.fk_id_trade = t.id_trade AND i.side = '${side}')`;
    const current = `CASE WHEN t.status IN ('open', 'draft') AND t.expires_at < NOW() THEN 'expired' ELSE t.status END`;
    return new Filter().add(status, (value) => `${current} = ${value}`).page(
      `t.id_trade AS id, t.kind, ${current} AS status, t.created_at AS "createdAt", t.expires_at AS "expiresAt", t.finished_at AS "finishedAt",
       ${personJson('o')} AS owner, CASE WHEN p.id_user IS NULL THEN NULL ELSE ${personJson('p')} END AS partner, g.name AS "groupName", ${items('give')} AS give, ${items('take')} AS take,
       CASE WHEN t.status = 'done' THEN ARRAY${REPEATED_CARDS} ELSE '{}' END AS "repeatedCardIds"`,
      `FROM gamification.tb_fortcards_trade t JOIN iam.vw_user_profile o ON o.id_user = t.fk_id_user LEFT JOIN iam.vw_user_profile p ON p.id_user = t.fk_id_partner
       LEFT JOIN community.tb_comunidade g ON g.id_comunidade = t.fk_id_comunidade`, 't.created_at DESC', page);
  }

  async cancelTrade(tradeId: string): Promise<void> {
    await cancelTrade(tradeId, null).catch((error) => {
      throw error instanceof Notice ? new HttpError(409, error.message) : error;
    });
  }
}

export const fortcardsPanel = new FortcardsPanel();
