import { pool } from '../../infra/database/postgres.config';
import { packRange, readPackCards } from '../fortcards/fortcards.pack-cards';
import { limitFor, readRules } from '../fortcards/fortcards.quota';
import { STORY_READY } from '../fortcards/fortcards.site-story';
import { BenefitText, benefitTexts, DEFAULT_TEXTS, PerkContext, perksOf, textChanges } from './club-benefit-texts';
import { ClubPlan, clubPlansService } from './club-plans.service';
import { ClubRights } from './club-rights.service';

const formatDate = (date: string): string => date.split('-').reverse().join('/');

/** Os nomes dos benefícios, escritos no painel, e as listas montadas com eles. */
class ClubBenefitsService {
  private async texts() {
    return benefitTexts((await pool.query('SELECT benefit_texts AS texts FROM economy.tb_cash_config')).rows[0]?.texts);
  }

  async list() {
    const [context, plans] = await Promise.all([this.context(), clubPlansService.list()]);
    const shown = plans.map((plan) => ({ id: plan.id, lines: new Set(perksOf({ ...plan, planIds: [plan.id] }, '', context).map(({ id }) => id)) }));
    return DEFAULT_TEXTS.map((item) => ({ ...context.texts.get(item.id)!, shownIn: shown.filter(({ lines }) => lines.has(item.id)).map(({ id }) => id), original: { name: item.name, singular: item.singular, icon: item.icon } }));
  }

  async save(items: { id: string; name?: string | null; singular?: string | null; icon?: string | null }[]) {
    await pool.query('UPDATE economy.tb_cash_config SET benefit_texts = $1::jsonb, updated_at = NOW()', [JSON.stringify(textChanges(items))]);
    return this.list();
  }

  /** Leia uma vez e use para todos os planos. */
  async context(): Promise<PerkContext> {
    const [texts, packs, trades, plans, pages] = await Promise.all([this.texts(), readPackCards(), readRules(), clubPlansService.list(),
      pool.query(`SELECT EXISTS (SELECT 1 FROM gamification.tb_fortcards_story s WHERE s.club_access <> 'none' AND ${STORY_READY}) AS has`)]);
    const size = (ids: number[], coin: 'coupon' | 'star') => { const { min, max } = packRange(packs, ids, coin); return min + max; };
    const isMore = (limit: number | null, usual: number | null) => usual !== null && (limit === null || limit > usual);
    const idsOf = (test: (id: number) => boolean) => new Set(plans.map(({ id }) => id).filter(test));
    return {
      texts, hasClubPages: pages.rows[0].has,
      moreCards: idsOf((id) => (['coupon', 'star'] as const).some((coin) => size([id], coin) > size([], coin))),
      moreTrades: idsOf((id) => (['exact', 'wanted'] as const).some((mode) => isMore(limitFor(trades, [id])[mode], trades.members[mode]))),
    };
  }

  /** O que a pessoa tem agora, para o bot. */
  async perksFor(rights: ClubRights): Promise<Pick<BenefitText, 'icon' | 'name'>[]> {
    const [context, plans] = await Promise.all([this.context(), clubPlansService.list()]);
    const days = Math.round((Date.parse(rights.renewsAt) - Date.parse(rights.cycleStart)) / 86_400_000);
    // As cotas de um Super Admin sem assinatura são do mês; no último ciclo de uma assinatura não há o que renovar.
    const cycle = `${rights.subscriptionId ? `a cada ${days} dias` : 'por mês'}${rights.expiresAt && rights.renewsAt > rights.expiresAt ? '' : ` (renovam em ${formatDate(rights.renewsAt)})`}`;
    const plan = plans.find(({ id }) => id === rights.planId);
    return perksOf({
      planIds: rights.isOwner ? plans.map(({ id }) => id) : [rights.planId], benefits: rights.benefits, groupQuota: rights.group.limit, channelQuota: rights.channel.limit, cardQuota: rights.cardQuota,
      streamCouponQuota: rights.streamCouponQuota, streamStarQuota: rights.streamStarQuota,
      // O selo vem da assinatura: o Super Admin sem uma não o mostra.
      ...(rights.subscriptionId ? { badgeImageUrl: plan?.badgeImageUrl, badgeIcon: plan?.badgeIcon } : {}),
    }, cycle, context).map(({ icon, name }) => ({ icon, name }));
  }

  /** Só as quantidades de cada plano, para a lista curta do /pix. */
  async quotas(plans: ClubPlan[]) {
    const context = await this.context();
    return plans.map((plan) => ({
      ...plan, quotas: perksOf({ ...plan, planIds: [plan.id] }, `a cada ${plan.cycleDays} dias`, context).filter(({ singular }) => singular).map(({ name }) => name) }));
  }
}

export const clubBenefitsService = new ClubBenefitsService();
