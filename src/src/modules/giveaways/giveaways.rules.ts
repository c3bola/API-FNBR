import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../../shared/http';
import { blockingIssues, extractButtons, fill, InlineButton, unknownVariables, Values } from '../resources/command-response';
import { clubPlansService } from '../vips/club-plans.service';
import { vipsService } from '../vips/vips.service';

const escape = (value: string): string => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const money = (value: number): string => `R$ ${value.toFixed(2).replace('.', ',')}`;

/** O que o texto não precisa repetir: muda sozinho quando o plano, a chave ou a divisão mudam. */
const VARIABLES: Record<string, string> = {
  plans: 'Planos à venda e o preço por mês', base_value: 'Valor mínimo', pix_key: 'Chave Pix', holder: 'Titular da chave Pix',
  raffle_percent: 'Parte que vai para os benefícios (%)', community_percent: 'Parte que vai para a comunidade (%)',
};

/** O regulamento enviado pelo /regulamento. Cada publicação é uma versão nova, e nenhuma é apagada. */
class GiveawayRulesService {
  private async values(): Promise<Values> {
    const [cash, plans] = await Promise.all([vipsService.cashConfig(), clubPlansService.list(true)]);
    return {
      plans: plans.filter((plan) => plan.monthlyPrice !== null).map((plan) => `• <b>${escape(plan.name)}</b>: ${money(plan.monthlyPrice!)} por mês`).join('\n'),
      base_value: money(cash.baseValue), pix_key: escape(cash.pixKey ?? ''), holder: escape(cash.pixHolder ?? ''),
      raffle_percent: cash.rafflePercent, community_percent: cash.communityPercent,
    };
  }

  async list() {
    const [versions, values] = await Promise.all([
      pool.query(`SELECT r.id_version AS version, r.text, r.note, p.name AS author, r.created_at AS "createdAt"
                  FROM economy.tb_giveaway_rules r LEFT JOIN iam.vw_user_profile p ON p.id_user = r.fk_id_created_by ORDER BY r.id_version DESC`), this.values()]);
    return { versions: versions.rows, variables: Object.entries(VARIABLES).map(([name, description]) => ({ name, description, example: String(values[name]) })) };
  }

  async publish({ text, note }: { text: string; note?: string | null }, userId: string) {
    const clean = text.replace(/\r\n/g, '\n').trim();
    if (!clean) throw new HttpError(400, 'Escreva o regulamento.');
    const { text: body, buttons } = extractButtons(clean);
    const unknown = unknownVariables(body, Object.keys(VARIABLES));
    const issues = [...(unknown.length ? [`A variável {{${unknown[0]}}} não existe.`] : []), ...blockingIssues(fill(body, await this.values()), false),
      ...(buttons.flat().some((button) => !/^https?:\/\/\S+$/i.test(button.url ?? '')) ? ['Um botão está com o endereço incompleto. Comece com https://'] : [])];
    if (issues.length) throw new HttpError(400, issues[0]);
    const created = await pool.query(
      `INSERT INTO economy.tb_giveaway_rules (text, note, fk_id_created_by) SELECT $1, $2, $3
       WHERE $1 IS DISTINCT FROM (SELECT text FROM economy.tb_giveaway_rules ORDER BY id_version DESC LIMIT 1)`, [clean, note?.trim() || null, userId]);
    if (!created.rowCount) throw new HttpError(409, 'Este já é o texto publicado.');
    return this.list();
  }

  /** O texto em vigor, pronto para o Telegram. */
  async current(): Promise<{ text: string; buttons: InlineButton[][] }> {
    const saved = (await pool.query('SELECT text FROM economy.tb_giveaway_rules ORDER BY id_version DESC LIMIT 1')).rows[0]?.text as string | undefined;
    if (!saved) throw new HttpError(404, 'O regulamento ainda não foi publicado.');
    const { text, buttons } = extractButtons(saved);
    return { text: fill(text, await this.values()), buttons };
  }
}

export const giveawayRulesService = new GiveawayRulesService();
