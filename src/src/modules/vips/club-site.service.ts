import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../../shared/http';
import { TODAY } from '../bots/bots.service';
import { mercadoPagoService, PayerProfileInput } from '../mercado-pago/mercado-pago.service';
import { planPerks } from '../mercado-pago/mercado-pago.utils';
import { pixCode } from '../mercado-pago/pix-code';
import { clubBenefitsService } from './club-benefits.service';
import { clubPlansService } from './club-plans.service';
import { clubRightsService } from './club-rights.service';
import { clubUpgradeOrders } from './club-upgrade-orders';
import { vipsService } from './vips.service';

export type ClubSite = 'elementario' | 'fortcards';
export interface SitePage { elementario: boolean; fortcards: boolean; intro: string | null }

const PERIODS = [1, 3, 6, 12];
/** Cadastros de pagador por pessoa: o bastante para corrigir um erro, pouco para tentar adivinhar o CPF de alguém. */
const MAX_PAYER_SAVES = 5;
const PAYER_WINDOW_MS = 3_600_000;

/** A página do Clubinho dos sites. O conteúdo é um só; cada site desenha com o seu estilo. */
class ClubSiteService {
  private readonly payerSaves = new Map<string, number[]>();

  async settings(): Promise<SitePage> {
    const saved = (await pool.query('SELECT site_page AS page FROM economy.tb_cash_config')).rows[0]?.page as Partial<SitePage> | undefined;
    return { elementario: saved?.elementario === true, fortcards: saved?.fortcards === true, intro: saved?.intro || null };
  }

  async saveSettings({ elementario, fortcards, intro }: SitePage): Promise<SitePage> {
    await pool.query('UPDATE economy.tb_cash_config SET site_page = $1::jsonb, updated_at = NOW()', [JSON.stringify({ elementario, fortcards, intro: intro?.trim() || null })]);
    return this.settings();
  }

  async page(site: ClubSite) {
    const settings = await this.settings();
    if (!settings[site]) return { isEnabled: false, intro: null, plans: [], botUrl: null };
    const [plans, bot, context] = await Promise.all([clubPlansService.list(true), this.botUrl(), clubBenefitsService.context()]);
    return {
      isEnabled: true, intro: settings.intro, botUrl: bot,
      plans: plans.filter((plan) => plan.monthlyPrice !== null).map((plan) => ({
        id: plan.id, name: plan.name, monthlyPrice: plan.monthlyPrice!, isDefault: plan.isDefault, badgeImageUrl: plan.badgeImageUrl, badgeIcon: plan.badgeIcon, benefits: planPerks(plan, context),
        periods: this.periods(plan.monthlyPrice!),
      })),
    };
  }

  async account(userId: string) {
    await this.requireEnabled();
    const [person, paid, upgrades, payer, cash, payments, isActive, order, plans, linkedAccounts] = await Promise.all([
      pool.query('SELECT telegram_id IS NOT NULL AS "hasTelegram", is_owner AS "isOwner" FROM iam.vw_user_profile WHERE id_user = $1', [userId]),
      clubRightsService.paid(userId), vipsService.upgrades(userId), mercadoPagoService.getProfile(userId), vipsService.cashConfig(),
      mercadoPagoService.openPayments(userId), clubRightsService.isActive(userId), clubUpgradeOrders.open(userId),
      clubPlansService.list(true), mercadoPagoService.linkedAccounts(userId)]);
    const { hasTelegram, isOwner } = person.rows[0];
    const contract = paid && (await pool.query(
      `SELECT monthly_price::float8 AS price, ($2::date - ${TODAY})::int AS days FROM economy.tb_club_plan_version WHERE id_plan_version = $1`, [paid.planVersionId, paid.expiresAt])).rows[0];
    return {
      hasTelegram, isOwner: isOwner && isActive, upgrades, order,
      subscription: paid && { planId: paid.planId, planName: paid.planName, monthlyPrice: contract.price, expiresAt: paid.expiresAt, daysLeft: contract.days, isSuspended: paid.isSuspended, schedule: paid.schedule },
      linkedAccounts,
      payer: payer && { fullName: payer.fullName, cpfMasked: payer.cpfMasked, email: payer.email },
      // A chave só aparece para quem já pode assinar: sem Telegram, o pagamento não teria para quem ir.
      pix: hasTelegram && cash.pixKey ? {
        key: cash.pixKey, holder: cash.pixHolder, orderCode: order && pixCode(cash.pixKey, order.price, cash.pixHolder),
        codes: plans.filter((plan) => plan.monthlyPrice !== null).flatMap((plan) => this.periods(plan.monthlyPrice!).flatMap((period) => {
          const code = pixCode(cash.pixKey!, period.price, cash.pixHolder);
          return code ? [{ planId: plan.id, ...period, code }] : [];
        })),
      } : null,
      payments,
    };
  }

  async savePayer(userId: string, { fullName, cpf, email }: PayerProfileInput) {
    await this.requireTelegram(userId);
    const recent = (this.payerSaves.get(userId) ?? []).filter((time) => time > Date.now() - PAYER_WINDOW_MS);
    if (recent.length >= MAX_PAYER_SAVES) throw new HttpError(429, 'Você já alterou estes dados várias vezes. Tente de novo em uma hora.');
    if (this.payerSaves.size > 5000) this.payerSaves.clear();
    this.payerSaves.set(userId, [...recent, Date.now()]);
    await mercadoPagoService.upsertProfile(userId, { fullName, cpf, email: email ?? null });
    return this.account(userId);
  }

  async deletePayer(userId: string) {
    await this.requireEnabled();
    await mercadoPagoService.deleteProfile(userId);
    return this.account(userId);
  }

  /** O ID do comprovante identifica o primeiro Pix; com um pedido de upgrade no mesmo valor, já confirma o upgrade. */
  async claim(userId: string, pixId: string) {
    await this.requireTelegram(userId);
    await mercadoPagoService.claimByPixId(userId, pixId);
    return this.account(userId);
  }

  /** A pessoa recebe a confirmação e o convite do grupo pelo bot, como em qualquer pagamento. */
  async choose(userId: string, paymentId: string, { planId, months, upgradeMonths }: { planId: number; months?: number; upgradeMonths?: number }) {
    await this.requireTelegram(userId);
    const { subscriber } = await mercadoPagoService.choosePlan(paymentId, userId, planId, months ?? null, upgradeMonths);
    await vipsService.applyOnTelegram(subscriber, true);
    return this.account(userId);
  }

  /** O valor fica travado por alguns dias; o Pix dele confirma sozinho. */
  async orderUpgrade(userId: string, { planId, months }: { planId: number; months: number }) {
    await this.requireTelegram(userId);
    await clubUpgradeOrders.create(userId, planId, months);
    return this.account(userId);
  }

  async cancelUpgrade(userId: string) {
    await this.requireEnabled();
    await clubUpgradeOrders.cancel(userId);
    return this.account(userId);
  }

  private periods(monthlyPrice: number) {
    return PERIODS.map((months) => ({ months, price: Math.round(monthlyPrice * months * 100) / 100 }));
  }

  private async requireEnabled(): Promise<void> {
    const { elementario, fortcards } = await this.settings();
    if (!elementario && !fortcards) throw new HttpError(404, 'A página do Clubinho não está disponível.');
  }

  private async requireTelegram(userId: string): Promise<void> {
    await this.requireEnabled();
    const person = await pool.query('SELECT 1 FROM iam.vw_user_profile WHERE id_user = $1 AND telegram_id IS NOT NULL', [userId]);
    if (!person.rowCount) throw new HttpError(409, 'Vincule o seu Telegram antes de assinar: os títulos, os grupos e os avisos dependem dele.');
  }

  private async botUrl(): Promise<string | null> {
    const bot = (await pool.query(
      `SELECT username FROM bot_engine.tb_bot WHERE category = 'Sorteios' AND is_active AND fk_id_source_bot IS NULL ORDER BY sort_order LIMIT 1`)).rows[0];
    return bot?.username ? `https://t.me/${String(bot.username).replace(/^@/, '')}` : null;
  }
}

export const clubSiteService = new ClubSiteService();
