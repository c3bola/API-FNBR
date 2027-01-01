import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { elementarioMembers, MemberUpdate } from '../elementario/elementario.members';
import { loginSettings } from '../elementario/member-identity';
import { Notice } from '../fortme/fortme.session';
import { clubPlansService } from '../vips/club-plans.service';
import { twitchUrl } from '../twitch/twitch.profile';
import { clubRightsService, planBadge } from '../vips/club-rights.service';
import { Card, CARD_COLUMNS, CARD_FROM, cardFilter, CardFilter, cardOrder, cardRarity, cardSeal } from './fortcards.cards';
import { Coin, COINS, CREW, FORTCARDS_BOT, readSettings, SOURCES } from './fortcards.config';
import { albumLevel, readLevels, seasonLevels } from './fortcards.album-level';
import { receiverOf } from './fortcards.audiences';
import { originsOf, readCardOrigins } from './fortcards.card-origins';
import { proposeTrade, requestableCards } from './fortcards.counter';
import { evolveMoments, fortcardsEffects, receiveMoments } from './fortcards.effects';
import { fortcardsCoins } from './fortcards.coins';
import { fortcardsPacks } from './fortcards.packs';
import { fortcardsSiteOptions } from './fortcards.site-options';
import { cardStyles, evolutionOf, evolutions, evolutionView, evolve, Stage, STAGES } from './fortcards.evolution';
import { Filter, Page } from './fortcards.filter';
import { LOCKED_COPIES } from './fortcards.ledger';
import { likesOf, likeState, setLike } from './fortcards.likes';
import { cardGuide } from './fortcards.site-guide';
import { firstReward } from './fortcards.quest-rewards';
import { lockedCards, reviewQuests, upcomingQuests } from './fortcards.membership';
import { fortcardsShop } from './fortcards.shop';
import { acceptTrade, cancelTrade, openTrade, publishOffer } from './fortcards.trades';
import { readTradeOptions } from './fortcards.trade-options';
import { missingCards, OPEN_OFFER, tradeFit, tradeGives } from './fortcards.trade-fit';
import { FOR_TRADE, LAST_COPY, markFavorite, markForTrade, TradeCardQuery, tradeChoices, withMissing } from './fortcards.wanted';
import { isWished, MAX_WISHES, setWishes, wishes } from './fortcards.wishes';
import { chooseCover, claimCrewCard, credit, crewClaims, findPlayer, lockPlayer, notifyQuests, openPack, PackCard, Quest, todayOf, visit } from './fortcards.wallet';

export interface CardQuery extends Page, CardFilter { order?: string; repeated?: boolean; favorite?: boolean; forTrade?: boolean; missing?: boolean }
export interface CollectorQuery extends Page { search?: string; order?: string; notLiked?: boolean }

/** Empates seguem quem joga há mais tempo, para as páginas não repetirem nem pularem ninguém. */
const COLLECTOR_ORDERS: Record<string, string> = {
  likes: 'likes.total DESC, album.cards DESC, p.created_at, p.fk_id_user', cards: 'album.cards DESC, p.created_at, p.fk_id_user', newest: 'p.created_at DESC, p.fk_id_user', name: 'LOWER(COALESCE(config.display_name, u.name)), p.fk_id_user' };

/** Nome e endereço do perfil, que é o mesmo do Elementário. O endereço só aparece para quem deixou o perfil público. */
const person = (user: string, config: string) => `json_build_object('name', COALESCE(${config}.display_name, ${user}.name),
  'avatarUrl', COALESCE(${config}.avatar_url, ${user}.avatar_url), 'handle', CASE WHEN ${config}.is_public THEN ${config}.handle END)`;
const CONFIG = 'gamification.tb_elemental_user_config';

/** O card como o site desenha: a mesma raridade, selo e origem da imagem do bot. */
export const siteCard = <T extends Card>({ id, name, description, chapter, season, price, imageUrl, templateCode, siteImageUrl, exclusiveTo, ...card }: T) => ({
  id, name, description, rarity: cardRarity(card), seal: cardSeal(card), source: card.source, sourceLabel: SOURCES[card.source], isCrew: card.source === CREW, isSpecial: Boolean(templateCode),
  chapter, season, price: card.source === 'itemshop' ? price : null, imageUrl, modelImageUrl: siteImageUrl, exclusiveTo,
});

/** Recados do domínio foram escritos para o Telegram, mas servem ao site; aqui viram a resposta de erro. */
async function told<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof Notice) throw new HttpError(409, error.message);
    throw error;
  }
}

/** O site fortcards.me: os mesmos cards, saldos e trocas do bot, com a conta usada também no Elementário. */
class FortcardsSite {
  // Leitura pública ---------------------------------------------------------------------------------------------
  async settings() {
    const bot = await pool.query('SELECT LTRIM(username, \'@\') AS username FROM bot_engine.tb_bot WHERE id_bot = $1', [FORTCARDS_BOT]);
    const crewPerMonth = Math.max(0, ...(await clubPlansService.list(true)).filter((plan) => plan.benefits.receberCards).map((plan) => plan.cardQuota));
    const { freeCouponTimes, couponLimit, couponsPerStar, tradeCards, offerDays, evolutionEnabled, evolutionCopies, homeStatsEnabled } = await readSettings();
    const [tradeOptions, levels, cardOrigins] = await Promise.all([readTradeOptions(), readLevels(), readCardOrigins()]);
    return { ...loginSettings(), botUsername: bot.rows[0]?.username ?? null, freeCouponTimes, couponLimit, couponsPerStar, tradeCards, offerDays, crewPerMonth, evolutionEnabled, evolutionCopies, homeStatsEnabled,
      tradeOptions, cardOrigins, albumLevels: { isEnabled: levels.isEnabled, showCollection: levels.showCollection, seasonsEnabled: levels.seasons.isEnabled }, coins: fortcardsCoins.list(), menu: await fortcardsSiteOptions.menu() };
  }

  async homeCards() { return (await fortcardsSiteOptions.homeCards()).map(siteCard); }

  async overview() {
    const totals = await pool.query(
      `SELECT (SELECT COUNT(*)::int FROM gamification.tb_fortcards_card WHERE status = 'available') AS cards,
              (SELECT COUNT(*)::int FROM gamification.tb_fortcards_card WHERE status = 'available' AND source = '${CREW}') AS "crewCards",
              (SELECT COUNT(*)::int FROM gamification.tb_fortcards_player WHERE album_at IS NOT NULL) AS collectors,
              (SELECT COUNT(*)::int FROM gamification.tb_fortcards_trade WHERE status = 'done') AS trades`);
    return totals.rows[0];
  }

  async cards(filter: CardQuery) {
    const { items, total } = await cardFilter(filter).add('available', (value) => `k.status = ${value}`).page(CARD_COLUMNS, CARD_FROM, cardOrder(filter.order), filter);
    return { items: (items as Card[]).map(siteCard), total };
  }

  /** Os mesmos cards para quem monta uma troca, que pode ver só os que ainda não tem. */
  async pickCards(userId: string, filter: CardQuery) {
    const { items, total } = await withMissing(cardFilter(filter), filter, userId).add('available', (value) => `k.status = ${value}`).page(CARD_COLUMNS, CARD_FROM, cardOrder(filter.order), filter);
    return { items: (items as Card[]).map(siteCard), total };
  }

  seasonLevels(userId: string) { return seasonLevels(userId); }

  /** O que a página dos cards explica, sempre com o desenho que está no ar. */
  async guide() {
    const { sample, parts, rarities, evolution } = await cardGuide();
    return { sample: sample && siteCard(sample), parts, rarities: rarities.map((item) => ({ ...item, card: siteCard(item.card) })), evolution: evolution && { ...evolution, card: siteCard(evolution.card) } };
  }

  /** Um card que saiu dos pacotinhos continua com página enquanto estiver no álbum de alguém. */
  async card(cardId: number) {
    const card = (await pool.query<Card & { owners: number; copies: number }>(
      `SELECT ${CARD_COLUMNS}, (SELECT COUNT(*)::int FROM gamification.tb_fortcards_album a WHERE a.fk_id_card = k.id_card) AS owners,
              (SELECT COALESCE(SUM(a.amount), 0)::int FROM gamification.tb_fortcards_album a WHERE a.fk_id_card = k.id_card) AS copies
       ${CARD_FROM} WHERE k.id_card = $1 AND (k.status = 'available' OR EXISTS (SELECT 1 FROM gamification.tb_fortcards_album a WHERE a.fk_id_card = k.id_card))`, [cardId])).rows[0];
    if (!card) throw new HttpError(404, 'Card não encontrado.');
    return { ...siteCard(card), owners: card.owners, copies: card.copies, styles: await cardStyles(cardId) };
  }

  /** O que a pessoa tem de um card: as cópias e o caminho da evolução. */
  async myCard(userId: string, cardId: number) {
    const [album, wished, evolution, origins] = await Promise.all([
      pool.query(`SELECT a.amount, a.is_for_trade, a.is_favorite, ${FOR_TRADE} AS for_trade FROM gamification.tb_fortcards_album a WHERE a.fk_id_user = $1 AND a.fk_id_card = $2`, [userId, cardId]), isWished(userId, cardId), evolutionOf(userId, cardId), this.origins(userId, [cardId])]);
    const own = album.rows[0];
    return { amount: (own?.amount ?? null) as number | null, isForTrade: Boolean(own?.is_for_trade), forTradeAmount: (own?.for_trade ?? 0) as number, isFavorite: Boolean(own?.is_favorite), isWished: wished, evolution, origins: origins.get(cardId) ?? [] };
  }

  async markWish(userId: string, cardId: number, isWished: boolean) {
    await visit(userId);
    await told(() => setWishes(userId, [cardId], isWished));
    return this.myCard(userId, cardId);
  }

  async wishes(userId: string, page: Page) {
    const { items, total } = await wishes(userId, page);
    return { items: items.map((card) => ({ ...siteCard(card), offers: card.offers })), total, limit: MAX_WISHES };
  }

  async markForTrade(userId: string, cardId: number, isForTrade: boolean, amount?: number) {
    await told(() => markForTrade(userId, [cardId], isForTrade, amount));
    return this.myCard(userId, cardId);
  }

  async markFavorite(userId: string, cardId: number, isFavorite: boolean) {
    await told(() => markFavorite(userId, cardId, isFavorite));
    return this.myCard(userId, cardId);
  }

  async covers() {
    return (await pool.query(`SELECT id_cover AS id, name, image_url AS "imageUrl" FROM gamification.tb_fortcards_cover WHERE is_active ORDER BY display_order, id_cover`)).rows;
  }

  /** A loja do jogo, na ordem das seções dela. Os textos de preço e de prazo ficam com o site. */
  async shop() {
    const { items, last } = await fortcardsShop.list();
    return {
      date: last?.shopDate ?? null, updatedAt: last?.syncedAt ?? null,
      items: items.map(({ shopPrice, bundleName, section, outAt, isNew, ...card }) => ({ card: siteCard(card), price: shopPrice, bundleName, section, leavesAt: outAt, isNew })),
    };
  }

  async ranking(limit = 50) {
    const result = await pool.query(
      `SELECT (ROW_NUMBER() OVER (ORDER BY album.cards DESC, album.total DESC, p.created_at))::int AS position, ${person('u', 'config')} AS person, album.cards, album.total AS "totalCards"
       FROM gamification.tb_fortcards_player p JOIN iam.vw_user_profile u ON u.id_user = p.fk_id_user AND u.status = 'active'
       JOIN (SELECT fk_id_user, COUNT(*)::int AS cards, SUM(amount)::int AS total FROM gamification.tb_fortcards_album GROUP BY fk_id_user) album ON album.fk_id_user = p.fk_id_user
       LEFT JOIN ${CONFIG} config ON config.fk_id_user = p.fk_id_user WHERE COALESCE(config.ranking_enabled, TRUE) ORDER BY position LIMIT $1`, [limit]);
    return result.rows;
  }

  /**
   * Os álbuns que qualquer pessoa pode visitar. Quem saiu do ranking não entra na lista, mesmo com o perfil público: o link continua valendo.
   * Com `viewerId`, diz o que a pessoa já curtiu.
   */
  collectors({ search, order, notLiked, ...page }: CollectorQuery, viewerId?: string) {
    const filter = new Filter();
    let mine = '';
    if (viewerId) {
      filter.add(viewerId, (value) => {
        const liked = `EXISTS (SELECT 1 FROM gamification.tb_fortcards_album_like l WHERE l.fk_id_user = ${value}::uuid AND l.fk_id_owner = p.fk_id_user AND l.removed_at IS NULL)`;
        mine = `, p.fk_id_user = ${value}::uuid AS "isMine", ${liked} AS "isLiked"`;
        return notLiked ? `p.fk_id_user <> ${value}::uuid AND NOT ${liked}` : `${value}::uuid IS NOT NULL`;
      });
    }
    return filter
      .add(search?.trim().replace(/^@/, ''), (value) => `(POSITION(LOWER(${value}) IN LOWER(COALESCE(config.display_name, u.name))) > 0 OR POSITION(LOWER(${value}) IN config.handle) > 0)`)
      .page(`${person('u', 'config')} AS person, cover.image_url AS "coverUrl", album.cards, likes.total AS likes${mine}`,
        `FROM gamification.tb_fortcards_player p JOIN iam.vw_user_profile u ON u.id_user = p.fk_id_user AND u.status = 'active'
         JOIN ${CONFIG} config ON config.fk_id_user = p.fk_id_user AND config.is_public AND config.ranking_enabled AND config.handle IS NOT NULL
         JOIN (SELECT fk_id_user, COUNT(*)::int AS cards FROM gamification.tb_fortcards_album GROUP BY fk_id_user) album ON album.fk_id_user = p.fk_id_user
         LEFT JOIN gamification.tb_fortcards_cover cover ON cover.id_cover = p.fk_id_cover
         CROSS JOIN LATERAL (SELECT COUNT(*)::int AS total FROM gamification.tb_fortcards_album_like l JOIN iam.vw_user_profile fan ON fan.id_user = l.fk_id_user AND fan.status = 'active'
           WHERE l.fk_id_owner = p.fk_id_user AND l.removed_at IS NULL) likes`, COLLECTOR_ORDERS[order ?? ''] ?? COLLECTOR_ORDERS.newest, page);
  }

  /** Um perfil privado responde o mesmo que um inexistente. */
  async publicPlayer(handle: string) {
    const found = (await pool.query(
      `SELECT u.id_user AS "userId", ${person('u', 'config')} AS person, p.created_at AS since, cover.image_url AS "coverUrl", ${planBadge('u.id_user')} AS "clubBadge", ${twitchUrl('u.id_user')} AS "twitchUrl"
       FROM ${CONFIG} config JOIN iam.vw_user_profile u ON u.id_user = config.fk_id_user AND u.status = 'active'
       JOIN gamification.tb_fortcards_player p ON p.fk_id_user = u.id_user LEFT JOIN gamification.tb_fortcards_cover cover ON cover.id_cover = p.fk_id_cover
       WHERE config.handle = LOWER($1) AND config.is_public`, [handle])).rows[0];
    if (!found) throw new HttpError(404, 'Este colecionador não existe ou tem o perfil privado.');
    return found;
  }

  async collector(handle: string, filter: CardQuery) {
    const { userId, ...profile } = await this.publicPlayer(handle);
    const [totals, likes, album, elementals] = await Promise.all([
      this.totals(userId), likesOf(userId), this.album(userId, { ...filter, favorite: false, forTrade: false }),
      pool.query('SELECT COUNT(*)::int AS total FROM gamification.tb_elemental_collection WHERE fk_id_user = $1', [userId])]);
    // O que falta para evoluir e as marcas são assunto de quem tem o álbum.
    const items = album.items.map(({ canEvolve: _canEvolve, isForTrade: _isForTrade, forTradeAmount: _forTrade, isFavorite: _isFavorite, isLastCopy: _isLastCopy, ...card }) => card);
    return { ...profile, ...totals, likes, elementals: elementals.rows[0].total as number, album: { ...album, items } };
  }

  /** A curtida de quem entrou no site no álbum de um perfil público. */
  async like(userId: string, handle: string, isLiked?: boolean) {
    const { userId: ownerId } = await this.publicPlayer(handle);
    if (isLiked !== undefined) await setLike(userId, ownerId, isLiked);
    return likeState(userId, ownerId);
  }

  /** Ofertas abertas, feitas no bot ou no site; com `id`, só a do link compartilhado. Com `viewerId`, as que a pessoa pode aceitar vêm antes, e `possible` deixa só elas. */
  async offers(filter: { id?: string; search?: string; gives?: number; possible?: boolean } & Page, viewerId?: string) {
    const fit = viewerId ? await this.fitOf(viewerId) : null;
    // O primeiro parâmetro é sempre quem olha.
    return this.trades(new Filter()
      .add(viewerId, (value) => `${value}::uuid IS NOT NULL`).add(true, (value) => `${value}::boolean AND ${OPEN_OFFER}`)
      .add(filter.id, (value) => `t.id_trade = ${value}::uuid`)
      .add(filter.gives, (value) => `${tradeGives(`${value}::int`)}${viewerId ? ' AND t.fk_id_user <> $1::uuid' : ''}`)
      .add((filter.possible && fit) || null, (value) => `${value}::text IS NOT NULL AND ${fit} = 'ready'`)
      .add(filter.search?.trim(), (value) => `EXISTS (SELECT 1 FROM gamification.tb_fortcards_trade_item i JOIN gamification.tb_fortcards_card k ON k.id_card = i.fk_id_card
        JOIN cosmetics.tb_cosmetic c ON c.id_cosmetic = k.fk_id_cosmetic WHERE i.fk_id_trade = t.id_trade
          AND (POSITION(LOWER(${value}) IN LOWER(c.name)) > 0 OR k.id_card::text = LTRIM(${value}, '#')))`), filter, viewerId ?? null, fit);
  }

  // Quem entrou no site -----------------------------------------------------------------------------------------
  /** A primeira visita abre a conta, com os mesmos cupons de boas-vindas do bot. */
  async me(userId: string) {
    const { unreadNotifications: _unread, canPublishCombos: _combos, defaultSeasonId: _season, helpEnabled: _help, ...profile } =
      await elementarioMembers.profile(userId);
    const player = await visit(userId);
    const [totals, today, likes, claimed, rights, cover, config, collection, { levels }] = await Promise.all([
      this.totals(userId), todayOf(userId), likesOf(userId), crewClaims(userId), clubRightsService.of(userId),
      pool.query('SELECT image_url AS url FROM gamification.tb_fortcards_cover WHERE id_cover = $1', [player.coverId]),
      pool.query('SELECT bot_notices FROM gamification.tb_fortcards_player WHERE fk_id_user = $1', [userId]), this.collected(userId), readLevels()]);
    const isClubMember = Boolean(rights && !rights.isSuspended);
    const crewQuota = isClubMember ? rights!.cardQuota : 0;
    return {
      ...profile, ...totals, ...today, likes, isClubMember, wallet: { coupons: player.coupons, stars: player.stars, vbucks: player.vbucks }, coverId: player.coverId,
      albumLevel: { ...albumLevel(totals.cards, levels), ...collection },
      coverUrl: cover.rows[0]?.url ?? null, hasAlbum: player.hasAlbum, crewQuota, crewAvailable: Math.max(0, crewQuota - claimed),
      botNotices: config.rows[0].bot_notices as boolean,
    };
  }

  async update(userId: string, { botNotices, ...input }: MemberUpdate & { botNotices?: boolean }) {
    await elementarioMembers.update(userId, input);
    if (botNotices !== undefined) {
      await visit(userId);
      await pool.query('UPDATE gamification.tb_fortcards_player SET bot_notices = $2 WHERE fk_id_user = $1', [userId, botNotices]);
    }
    return this.me(userId);
  }

  /**
   * Recomeça do zero: álbum, capa e saldo saem, e as trocas abertas são canceladas. As missões pagas e os cupons de boas-vindas continuam
   * contados, para ninguém apagar a coleção só para ganhá-los de novo. A conta e o perfil, que também são do Elementário, ficam.
   */
  async reset(userId: string): Promise<void> {
    if (!await findPlayer(userId)) return;
    await transaction(async (client) => {
      const player = await lockPlayer(client, userId);
      await client.query(
        `UPDATE gamification.tb_fortcards_trade SET status = 'cancelled', finished_at = NOW() WHERE status IN ('draft', 'open') AND (fk_id_user = $1 OR fk_id_partner = $1)`, [userId]);
      await client.query(
        `INSERT INTO gamification.tb_fortcards_removal (fk_id_user, fk_id_card, amount, reason)
         SELECT $1, id, SUM(amount), 'reset' FROM (SELECT fk_id_card AS id, amount FROM gamification.tb_fortcards_album WHERE fk_id_user = $1 UNION ALL ${LOCKED_COPIES}) copies
         WHERE amount > 0 GROUP BY id`, [userId]);
      await client.query('DELETE FROM gamification.tb_fortcards_evolved WHERE fk_id_user = $1', [userId]);
      await client.query('DELETE FROM gamification.tb_fortcards_album WHERE fk_id_user = $1', [userId]);
      await client.query('DELETE FROM gamification.tb_fortcards_wish WHERE fk_id_user = $1', [userId]);
      // O que estava retirado some junto com o resto: voltar ao canal não traz de volta uma coleção apagada. O que a pessoa ainda deve continua.
      await client.query('DELETE FROM gamification.tb_fortcards_locked_card WHERE fk_id_user = $1', [userId]);
      await client.query('UPDATE gamification.tb_fortcards_quest_done SET taken = 0 WHERE fk_id_user = $1 AND left_at IS NOT NULL', [userId]);
      // As recompensas vão embora com a coleção, com ou sem saldo: sair de um canal depois disto não cobra o que a pessoa já não tem.
      await client.query('UPDATE gamification.tb_fortcards_quest_done SET discarded_at = NOW() WHERE fk_id_user = $1 AND discarded_at IS NULL', [userId]);
      for (const [coin, { column }] of Object.entries(COINS) as [Coin, typeof COINS[Coin]][]) if (player[column]) await credit(client, userId, coin, -player[column], 'reset');
      await client.query('UPDATE gamification.tb_fortcards_player SET album_at = NULL, fk_id_cover = NULL, free_until = NOW() WHERE fk_id_user = $1', [userId]);
    });
  }

  /** O álbum de quem está vendo, que também diz de onde veio cada card. O de um perfil público não diz. */
  async myAlbum(userId: string, filter: CardQuery) {
    const { items, total } = await this.album(userId, filter);
    const origins = await this.origins(userId, items.map(({ id }) => id));
    return { items: items.map((card) => ({ ...card, origins: origins.get(card.id) ?? [] })), total };
  }

  private async origins(userId: string, cardIds: number[]) { return (await readCardOrigins()).isEnabled ? originsOf(userId, cardIds) : new Map<number, never[]>(); }

  async album(userId: string, filter: CardQuery) {
    const owned = `${CARD_FROM} JOIN gamification.tb_fortcards_album a ON a.fk_id_card = k.id_card`;
    const { items, total } = await cardFilter(filter).add(userId, (value) => `a.fk_id_user = ${value}`).add(filter.repeated ? 1 : null, (value) => `a.amount > ${value}`)
      .add(filter.favorite || null, (value) => `a.is_favorite = ${value}`).add(filter.forTrade ? 0 : null, (value) => `${FOR_TRADE} > ${value}`)
      .page(`${CARD_COLUMNS}, a.amount, a.is_for_trade AS "isForTrade", ${FOR_TRADE} AS "forTradeAmount", a.is_favorite AS "isFavorite", ${STAGES('a.fk_id_user')} AS stages, ${LAST_COPY} AS "isLastCopy"`, owned, cardOrder(filter.order), filter);
    const { evolutionEnabled, evolutionCopies } = await readSettings();
    return {
      items: (items as (Card & { amount: number; isForTrade: boolean; forTradeAmount: number; isFavorite: boolean; isLastCopy: boolean; stages: Stage[] | null })[]).map(({ stages: all, ...card }) => {
        const unlocked = (all ?? []).filter((item) => item.isUnlocked).map(({ stage, name, imageUrl }) => ({ stage, name, imageUrl }));
        // O estilo mais avançado representa o card; o primeiro estágio é ele mesmo.
        const evolved = unlocked.length > 1 ? { style: unlocked.at(-1), stages: unlocked } : {};
        return { ...siteCard(card), amount: card.amount, isForTrade: card.isForTrade, forTradeAmount: card.forTradeAmount, isFavorite: card.isFavorite, isLastCopy: card.isLastCopy, ...evolved, canEvolve: Boolean(all && evolutionEnabled && evolutionView(all, evolutionCopies).nextStage) };
      }),
      total,
    };
  }

  async evolutions(userId: string, filter: CardQuery & { ready?: boolean }) {
    const { items, total } = await evolutions(userId, filter);
    return { items: items.map(({ card, evolution }) => ({ card: siteCard(card), evolution })), total };
  }

  async evolve(userId: string, cardId: number, stage?: number) {
    const { card, stage: gained, evolution, quests } = await told(() => evolve(userId, cardId, stage));
    const [effect, readyEffect] = await Promise.all([fortcardsEffects.pick(evolveMoments(gained.stage)), evolution.nextStage ? fortcardsEffects.pick(['ready']) : undefined]);
    return { card: siteCard(card), style: { stage: gained.stage, name: gained.name, imageUrl: gained.imageUrl }, evolution, effect, readyEffect, quests: quests.map(questView) };
  }

  async chooseCover(userId: string, coverId: number | null) {
    await this.applyCover(userId, coverId);
    return this.me(userId);
  }

  async openPack(userId: string, coin: 'coupon' | 'star') {
    await this.ensureAlbum(userId);
    const { card, amount, extras, range, gainedStar, quests } = await told(() => openPack(userId, coin));
    const [received, more, opening] = await Promise.all([
      this.received(userId, card, amount, quests, gainedStar), Promise.all(extras.map((extra) => this.arrival(userId, extra))), fortcardsPacks.opening(coin, extras.length + 1, range)]);
    return { ...received, extras: more, ...opening };
  }

  async buy(userId: string, cardId: number) {
    await this.ensureAlbum(userId);
    const { card, amount, quests } = await told(() => fortcardsShop.buy(userId, cardId));
    return this.received(userId, card, amount, quests, false);
  }

  async claimCrew(userId: string) {
    await this.ensureAlbum(userId);
    const { card, amount, quests } = await told(() => claimCrewCard(userId));
    return this.received(userId, card, amount, quests, false);
  }

  /** As missões de canal só são conferidas para quem ligou o Telegram. */
  async quests(userId: string) {
    const telegramId = await this.telegramId(userId);
    const { completed, quests } = await reviewQuests(FORTCARDS_BOT, telegramId, userId);
    const upcoming = (await upcomingQuests()).map((quest) => ({ ...questView(quest), startsAt: quest.startsAt }));
    return { completed: completed.map((quest) => quest.id), upcoming, quests: quests.map((quest) => ({ ...questView(quest), isDone: quest.isDone, hasLeft: quest.hasLeft, owed: quest.owed, progress: quest.progress, renewsAt: quest.renewsAt, channels: quest.channels })) };
  }

  /** Cards que saíram do álbum porque a pessoa deixou o canal ou grupo de uma missão. */
  async lockedCards(userId: string) {
    return (await lockedCards(userId)).map(({ amount, chats, ...card }) => ({ card: siteCard(card), amount, chats }));
  }

  /** Com `open`, só as que ainda esperam uma resposta. */
  async myTrades(userId: string, { open, ...page }: { open?: boolean } & Page) {
    return this.trades(new Filter().add(userId, (value) => `(t.fk_id_user = ${value} OR t.fk_id_partner = ${value})`)
      .add(open || null, (value) => `${value}::boolean AND t.status = 'open' AND t.expires_at > NOW()`), page, userId, await this.fitOf(userId), false);
  }

  async createOffer(userId: string, { give, take, giveLimit = 1 }: { give: number[]; take: number[]; giveLimit?: number }): Promise<{ id: string }> {
    await this.requireTelegram(userId);
    await this.ensureAlbum(userId);
    const { tradeCards } = await readSettings();
    if (Math.max(give.length, take.length, give.length ? 0 : giveLimit) > tradeCards) throw new HttpError(400, `Cada lado da troca pode ter até ${tradeCards} cards.`);
    if (!give.length && take.length > 1) throw new HttpError(400, 'Para deixar em aberto o que você entrega, peça um card só.');
    if (new Set([...give, ...take]).size !== give.length + take.length) throw new HttpError(400, 'O mesmo card não pode aparecer duas vezes na troca.');
    return told(async () => {
      const { id } = await openTrade({ userId, partner: null, communityId: null, give, take, giveLimit });
      try {
        await publishOffer(id, userId);
      } catch (error) {
        // Recusada na publicação (limite de ofertas): o rascunho não fica para trás.
        await cancelTrade(id, userId);
        throw error;
      }
      return { id };
    });
  }

  async requestable(userId: string, tradeId: string, query: TradeCardQuery) {
    const { items, total } = await told(() => requestableCards(tradeId, userId, query));
    return { items: items.map((card) => ({ ...siteCard(card), available: card.available })), total };
  }

  /** Quem viu uma oferta pede outros cards a quem publicou. */
  async propose(userId: string, tradeId: string, { give, take }: { give: number[]; take: number[] }): Promise<{ id: string }> {
    await this.requireTelegram(userId);
    await this.ensureAlbum(userId);
    const { tradeCards } = await readSettings();
    if (Math.max(give.length, take.length) > tradeCards) throw new HttpError(400, `Cada lado da troca pode ter até ${tradeCards} cards.`);
    if (new Set([...give, ...take]).size !== give.length + take.length) throw new HttpError(400, 'O mesmo card não pode aparecer duas vezes na troca.');
    return told(async () => ({ id: (await proposeTrade(tradeId, userId, { give, take })).id }));
  }

  /** O que a pessoa pode escolher ao atender um pedido em aberto. */
  async choices(userId: string, tradeId: string, query: TradeCardQuery) {
    const { items, total } = await told(() => tradeChoices(tradeId, userId, query));
    return { items: items.map((card) => ({ ...siteCard(card), available: card.available })), total };
  }

  async accept(userId: string, tradeId: string, cardIds?: number[]): Promise<void> {
    await this.requireTelegram(userId);
    await this.ensureAlbum(userId);
    await told(() => acceptTrade(tradeId, userId, cardIds));
  }

  async cancel(userId: string, tradeId: string): Promise<void> {
    await told(() => cancelTrade(tradeId, userId));
  }

  // -------------------------------------------------------------------------------------------------------------
  /** SQL de `fit` para quem olha a lista, que precisa ser o primeiro parâmetro da consulta. */
  private async fitOf(userId: string): Promise<string> {
    const [receiver, telegramId] = await Promise.all([receiverOf(userId), this.telegramId(userId)]);
    return tradeFit({ ...receiver, viewer: '$1::uuid', hasTelegram: telegramId !== null });
  }

  private async trades(filter: Filter, page: Page, viewerId: string | null, fit: string | null, readyFirst = true) {
    const status = `CASE WHEN t.status IN ('open', 'draft') AND t.expires_at < NOW() THEN 'expired' ELSE t.status END`;
    const viewer = viewerId ? 't.fk_id_user = $1' : 'FALSE';
    const personal = fit ? `, ${fit} AS fit, ${missingCards('$1::uuid')} AS missing,
       t.fk_id_user <> $1::uuid AND t.status = 'open' AND EXISTS (SELECT 1 FROM gamification.tb_fortcards_wish w WHERE w.fk_id_user = $1::uuid AND ${tradeGives('w.fk_id_card')}) AS "isWished",
       COALESCE((SELECT JSON_AGG(JSON_BUILD_OBJECT('cardId', a.fk_id_card, 'amount', a.amount, 'isLastCopy', ${LAST_COPY}) ORDER BY a.fk_id_card)
         FROM gamification.tb_fortcards_trade_item i JOIN gamification.tb_fortcards_album a ON a.fk_id_card = i.fk_id_card AND a.fk_id_user = $1::uuid
         WHERE i.fk_id_trade = t.id_trade AND i.side = CASE WHEN t.fk_id_user = $1::uuid THEN 'give' ELSE 'take' END), '[]') AS "myCopies"` : '';
    const { items, total } = await filter.page(
      `t.id_trade AS id, t.kind, t.is_wanted AS "isWanted", t.give_limit AS "giveLimit", t.fk_id_counter_of IS NOT NULL AS "isCounter", ${status} AS status, t.created_at AS "createdAt", t.expires_at AS "expiresAt", t.finished_at AS "finishedAt", ${viewer} AS "isMine",
       ${person('o', 'oc')} AS owner, CASE WHEN p.id_user IS NULL THEN NULL ELSE ${person('p', 'pc')} END AS partner,
       ARRAY(SELECT fk_id_card FROM gamification.tb_fortcards_trade_item WHERE fk_id_trade = t.id_trade AND side = 'give' ORDER BY fk_id_card) AS give,
       ARRAY(SELECT fk_id_card FROM gamification.tb_fortcards_trade_item WHERE fk_id_trade = t.id_trade AND side = 'take' ORDER BY fk_id_card) AS take${personal}`,
      `FROM gamification.tb_fortcards_trade t JOIN iam.vw_user_profile o ON o.id_user = t.fk_id_user LEFT JOIN ${CONFIG} oc ON oc.fk_id_user = o.id_user
       LEFT JOIN iam.vw_user_profile p ON p.id_user = t.fk_id_partner LEFT JOIN ${CONFIG} pc ON pc.fk_id_user = p.id_user`, `${fit && readyFirst ? `(${fit} = 'ready') DESC, ` : ''}t.created_at DESC, t.id_trade`, page);
    const ids = [...new Set(items.flatMap((trade) => [...trade.give, ...trade.take] as number[]))];
    const cards = new Map((await pool.query<Card>(`SELECT ${CARD_COLUMNS} ${CARD_FROM} WHERE k.id_card = ANY($1::int[])`, [ids])).rows.map((card) => [card.id, siteCard(card)]));
    const pick = (list: number[]) => list.map((id) => cards.get(id)!);
    return { items: items.map((trade) => ({ ...trade, give: pick(trade.give), take: pick(trade.take) })), total };
  }

  private async totals(userId: string): Promise<{ cards: number; totalCards: number }> {
    return (await pool.query(
      `SELECT COUNT(*)::int AS cards, COALESCE(SUM(amount), 0)::int AS "totalCards" FROM gamification.tb_fortcards_album WHERE fk_id_user = $1`, [userId])).rows[0];
  }

  /** Quantos dos cards disponíveis hoje a pessoa tem. Os que saíram dos pacotinhos ficam no álbum, mas não contam para completar a coleção. */
  private async collected(userId: string): Promise<{ owned: number; available: number }> {
    return (await pool.query(
      `SELECT COUNT(a.fk_id_card)::int AS owned, COUNT(*)::int AS available FROM gamification.tb_fortcards_card k
       LEFT JOIN gamification.tb_fortcards_album a ON a.fk_id_card = k.id_card AND a.fk_id_user = $1 WHERE k.status = 'available'`, [userId])).rows[0];
  }

  private async received(userId: string, card: Card, amount: number, quests: Quest[], gainedStar: boolean) {
    return { ...await this.arrival(userId, { card, amount }), gainedStar, quests: quests.map(questView) };
  }

  /** Um card que chegou, com o efeito dele e o que falta para evoluir. */
  private async arrival(userId: string, { card, amount }: PackCard) {
    const evolution = await evolutionOf(userId, card.id);
    const isReady = evolution !== undefined && amount >= evolution.copies;
    const [effect, readyEffect] = await Promise.all([fortcardsEffects.pick(receiveMoments(card, amount)), isReady ? fortcardsEffects.pick(['ready']) : undefined]);
    return { card: siteCard(card), amount, evolution, effect, readyEffect };
  }

  /** No site ninguém precisa enviar /capa antes: o álbum nasce na primeira ação. */
  private async ensureAlbum(userId: string): Promise<void> {
    if (!(await findPlayer(userId))?.hasAlbum) await this.applyCover(userId, null);
  }

  /** A resposta do site não lista as missões que isto conclui: quem avisa é a central de notificações. */
  private async applyCover(userId: string, coverId: number | null): Promise<void> {
    const { quests } = await told(() => chooseCover(userId, coverId));
    if (quests.length) await transaction((client) => notifyQuests(client, userId, quests));
  }

  private async telegramId(userId: string): Promise<number | null> {
    const result = await pool.query('SELECT telegram_id::float8 AS id FROM iam.vw_user_profile WHERE id_user = $1', [userId]);
    return result.rows[0]?.id ?? null;
  }

  /** Contas do Google são grátis e ilimitadas: sem isto, os cupons de boas-vindas de várias iriam parar num álbum só. */
  private async requireTelegram(userId: string): Promise<void> {
    if (!await this.telegramId(userId)) throw new HttpError(403, 'Para trocar cards, ligue a sua conta do Telegram no seu perfil.');
  }
}

const questView = (quest: Quest) => {
  const { id, kind, title, description, target, chat, chatName, chatUrl, rewardCoin, rewardAmount, repeatUnit, repeatEvery, endsAt, isFirst } = quest;
  return { id, kind, title, description, target, chat, chatName, chatUrl, rewardCoin, rewardAmount, firstReward: firstReward(quest), isFirst: Boolean(isFirst), repeatUnit, repeatEvery, endsAt };
};

export const fortcardsSite = new FortcardsSite();
