import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { resolveImageField } from '../../shared/storage/image-store';
import type { BotSupport } from '../fortme/fortme.session';
import { commandCapabilities } from '../resources/command-capabilities';
import { fill, htmlIssues, unknownVariables, visibleLength } from '../resources/command-response';
import { subscribesNow } from '../vips/club-rights.service';

export interface SupporterCodeInput {
  code: string; ownerName: string; description?: string; imageUrl?: string | null; linkUrl?: string | null; sortOrder?: number; isActive?: boolean;
  /** Antiga marcação por código, lida só pela versão anterior da API. Onde o código aparece agora vem de `tb_supporter_placement`. */
  placements?: string[];
  /** Grupos em que o código aparece nas imagens dos bots. Vazio: em todos. */
  communityIds?: string[];
}

/** Lugares onde os códigos aparecem: três no site, as imagens dos bots (camada do código no Fabric) e os jogos. */
export const PLACEMENTS = ['supporters', 'footer', 'combos', 'card', 'games'] as const;
export type Placement = typeof PLACEMENTS[number];
/** Regra de um lugar: todos os ativos, um fixo, um sorteado (do grupo escolhido ou de todos) ou o grupo escolhido. */
export const PLACEMENT_MODES = ['all', 'fixed', 'random', 'group'] as const;
export type PlacementMode = typeof PLACEMENT_MODES[number];
export interface PlacementRule { placement: Placement; mode: PlacementMode; codeIds: number[] }

/**
 * Como a camada do código no Fabric escolhe o que escrever. `first` (ou nada) segue a regra de "Imagens dos bots";
 * os demais valem só para aquele modelo.
 */
export const SUPPORT_MODES = ['first', 'fixed', 'random', 'all'] as const;
export type SupportMode = typeof SUPPORT_MODES[number];
export interface SupportChoice { mode?: string | null; code?: string | null }
/** Mensagem que o bot escreve quando não há uma própria. */
const DEFAULT_BOT_MESSAGE = '💜 Use o código de apoiador {{code}} na loja e ajude a comunidade!';
const MAX_BOT_MESSAGE = 300;
export interface BotSupportInput { isActive: boolean; mode: string; codeIds?: number[]; message?: string | null; commands?: string[] }
type CodeRow = { id: number; code: string; ownerName: string } & Record<string, unknown>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PUBLIC = `
  id_supporter_code AS id, code, owner_name AS "ownerName", description, image_url AS "imageUrl", link_url AS "linkUrl", placements`;
const COLUMNS = `${PUBLIC}, sort_order AS "sortOrder", is_active AS "isActive", community_ids AS "communityIds"`;
const ORDER = 'ORDER BY sort_order, id_supporter_code';

/** Membros do Clubinho no site e códigos de apoiador da comunidade. */
class SupportersService {
  /**
   * Quem desligou a participação no ranking não quer aparecer no site: entra só na contagem.
   * A lista é organizada por valor total pago (maior primeiro) e tempo assinando (mais meses/dias e início mais antigo).
   */
  async members() {
    const result = await pool.query(
      `SELECT COALESCE(config.display_name, person.name) AS name, COALESCE(config.avatar_url, person.avatar_url) AS "avatarUrl",
              CASE WHEN config.is_public THEN config.handle END AS handle, COALESCE(config.ranking_enabled, TRUE) AS visible
       FROM iam.vw_user_profile person
       LEFT JOIN gamification.tb_elemental_user_config config ON config.fk_id_user = person.id_user
       LEFT JOIN LATERAL (
         SELECT COALESCE(SUM(t.amount_paid), 0) AS total_paid,
                COALESCE(SUM(t.months_added), 0) AS total_months,
                COALESCE(SUM(GREATEST(t.end_date - t.start_date, 0)), 0) AS total_days,
                MIN(COALESCE(t.start_date, s.start_date)) AS first_start
         FROM economy.tb_subscription s
         LEFT JOIN economy.tb_subscription_transaction t ON t.fk_id_subscription = s.id_subscription
         WHERE s.fk_id_user = person.id_user
       ) history ON TRUE
       WHERE person.status = 'active' AND ${subscribesNow('person.id_user')}
       ORDER BY history.total_paid DESC, history.total_months DESC, history.total_days DESC, history.first_start ASC NULLS LAST,
                LOWER(COALESCE(config.display_name, person.name)), person.id_user`);
    const members = result.rows.filter((row) => row.visible).map(({ visible: _visible, ...member }) => member);
    return { total: result.rows.length, members };
  }

  /**
   * Códigos do site. Com um lugar, só os que a regra dele mostra agora (o sorteio é refeito a cada pedido);
   * sem lugar, todos os ativos, cada um com os lugares onde pode aparecer. Os dos jogos chegam com cada jogo.
   */
  async activeCodes(placement?: string) {
    if (placement !== undefined) {
      if (!isPlacement(placement)) throw new HttpError(400, 'Lugar inválido.');
      return (await this.resolve(placement)).map((row) => ({ ...row, placements: [placement] }));
    }
    const [rules, rows] = await Promise.all([this.rules(), pool.query<CodeRow>(`SELECT ${PUBLIC} FROM economy.tb_supporter_code WHERE is_active ${ORDER}`)]);
    return rows.rows.map((row) => ({ ...row, placements: rules.filter((rule) => rule.placement !== 'games' && mayShow(rule, row.id)).map((rule) => rule.placement) }))
      .filter((row) => row.placements.length);
  }

  /**
   * Códigos escritos numa imagem de bot, entre os liberados para o grupo (sem grupo, no privado ou no site,
   * só os liberados para todos). Sem modo próprio na camada do Fabric, vale a regra de "Imagens dos bots";
   * com modo, a camada escolhe entre todos os ativos: um fixo, um sorteado a cada imagem ou todos.
   */
  async cardCodes(communityId: string | null, choice: SupportChoice = {}): Promise<string[]> {
    const mode: SupportMode = SUPPORT_MODES.includes(choice.mode as SupportMode) ? choice.mode as SupportMode : 'first';
    if (mode === 'first') return (await this.resolve('card', communityId)).map((row) => row.code);
    if (mode === 'fixed' && choice.code) {
      const fixed = await pool.query('SELECT code FROM economy.tb_supporter_code WHERE is_active AND LOWER(code) = LOWER($1)', [choice.code]);
      if (fixed.rows[0]) return [fixed.rows[0].code];
    }
    const eligible = (await this.eligible('card', communityId)).map((row) => row.code);
    if (mode === 'all') return eligible;
    if (mode === 'random' && eligible.length) return [pick(eligible)];
    return eligible.slice(0, 1);
  }

  /** Os liberados para os jogos. Personagem, fala, ordem e troca de cada um ficam nos ajustes do jogo. */
  async forGames() {
    return await this.resolve('games') as { id: number; code: string; ownerName: string; imageUrl: string | null; linkUrl: string | null }[];
  }

  // Regras dos lugares ------------------------------------------------------------------------------------------
  /** Todos os lugares, sempre. Um lugar sem linha (banco anterior à migração 012) mostra todos. */
  async rules(): Promise<PlacementRule[]> {
    const rows = (await pool.query<PlacementRule>('SELECT placement, mode, code_ids AS "codeIds" FROM economy.tb_supporter_placement')).rows;
    return PLACEMENTS.map((placement) => rows.find((row) => row.placement === placement) ?? { placement, mode: 'all', codeIds: [] });
  }

  async saveRule(placement: string, input: { mode: string; codeIds?: number[] }, userId: string): Promise<PlacementRule> {
    if (!isPlacement(placement)) throw new HttpError(404, 'Lugar não encontrado.');
    if (placement === 'games' && !['all', 'group'].includes(input.mode)) throw new HttpError(400, 'Nos jogos, escolha todos ou um grupo. O código fixo é escolhido em cada jogo.');
    const { mode, codeIds } = await this.checkRule(input);
    await pool.query(
      `INSERT INTO economy.tb_supporter_placement (placement, mode, code_ids, fk_id_updated_by) VALUES ($1, $2, $3, $4)
       ON CONFLICT (placement) DO UPDATE SET mode = EXCLUDED.mode, code_ids = EXCLUDED.code_ids, fk_id_updated_by = EXCLUDED.fk_id_updated_by, updated_at = NOW()`,
      [placement, mode, codeIds, userId]);
    return { placement, mode, codeIds };
  }

  private async checkRule(input: { mode: string; codeIds?: number[] }): Promise<{ mode: PlacementMode; codeIds: number[] }> {
    if (!PLACEMENT_MODES.includes(input.mode as PlacementMode)) throw new HttpError(400, 'Regra inválida.');
    const mode = input.mode as PlacementMode;
    let codeIds = mode === 'all' ? [] : [...new Set((input.codeIds ?? []).map(Number))];
    if (codeIds.some((id) => !Number.isInteger(id))) throw new HttpError(400, 'Código inválido.');
    if (mode === 'fixed') codeIds = codeIds.slice(0, 1);
    if ((mode === 'fixed' || mode === 'group') && !codeIds.length) throw new HttpError(400, mode === 'fixed' ? 'Escolha o código fixo.' : 'Escolha os códigos do grupo.');
    const found = codeIds.length ? (await pool.query('SELECT 1 FROM economy.tb_supporter_code WHERE id_supporter_code = ANY($1::int[])', [codeIds])).rowCount : 0;
    if (found !== codeIds.length) throw new HttpError(400, 'Algum dos códigos escolhidos não existe mais.');
    return { mode, codeIds };
  }

  /** O que a regra do lugar mostra agora, na ordem dos códigos. Nas imagens dos bots, só os liberados para o grupo. */
  private async resolve(placement: Placement, communityId: string | null = null): Promise<CodeRow[]> {
    return choose((await this.rules()).find((item) => item.placement === placement)!, await this.eligible(placement, communityId));
  }

  // Mensagem de cada bot ----------------------------------------------------------------------------------------
  /**
   * Mensagem do código para as respostas de um bot, já em HTML, ou nulo quando o bot a deixou desligada ou não há código para o grupo.
   * É o valor da variável `{{support}}`: um bot novo a ganha sem escrever nada, porque todos montam os textos pela API.
   */
  async botSupport(botId: string, communityId: string | null): Promise<BotSupport | null> {
    const { rows: [bot] } = await pool.query<BotRule>(
      'SELECT mode, code_ids AS "codeIds", message, commands FROM economy.tb_supporter_bot WHERE fk_id_bot = $1 AND is_active', [botId]);
    if (!bot) return null;
    const codes = choose(bot, await this.eligible('card', communityId));
    return codes.length ? { text: botMessage(bot.message, codes), commands: bot.commands } : null;
  }

  /** Todos os bots ativos. O que ainda não foi configurado aparece desligado. */
  async bots(botId?: string) {
    const [{ rows: bots }, { rows: commands }] = await Promise.all([
      pool.query<{ botId: string; botName: string; isActive: boolean } & BotRule>(
        `SELECT b.id_bot AS "botId", b.name AS "botName", COALESCE(s.is_active, FALSE) AS "isActive", COALESCE(s.mode, 'all') AS mode, COALESCE(s.code_ids, '{}') AS "codeIds",
                s.message, COALESCE(s.commands, '{}') AS commands
         FROM bot_engine.tb_bot b LEFT JOIN economy.tb_supporter_bot s ON s.fk_id_bot = b.id_bot
         WHERE b.is_active AND ($1::text IS NULL OR b.id_bot = $1) ORDER BY b.sort_order, b.name`, [botId ?? null]),
      pool.query<{ botId: string; family: string; trigger: string; description: string; isCustom: boolean }>(
        `SELECT b.id_bot AS "botId", COALESCE(b.fk_id_source_bot, b.id_bot) AS family, c.command_trigger AS trigger, COALESCE(c.description, '') AS description, c.is_custom AS "isCustom"
         FROM bot_engine.tb_command c JOIN bot_engine.tb_module m ON m.id_module = c.fk_id_module JOIN bot_engine.tb_bot b ON b.id_bot = m.fk_id_bot
         WHERE b.is_active AND c.is_active AND ($1::text IS NULL OR b.id_bot = $1) ORDER BY c.command_trigger`, [botId ?? null]),
    ]);
    return bots.map((bot) => ({
      ...bot, defaultMessage: DEFAULT_BOT_MESSAGE,
      // Só os comandos cujo texto passa pela API podem levar a mensagem.
      availableCommands: commands.filter((command) => command.botId === bot.botId && commandCapabilities({ ...command, commandTrigger: command.trigger }).text)
        .map(({ trigger, description }) => ({ trigger, description })),
    }));
  }

  async saveBot(botId: string, input: BotSupportInput, userId: string) {
    const [bot] = await this.bots(botId);
    if (!bot) throw new HttpError(404, 'Bot não encontrado.');
    const { mode, codeIds } = await this.checkRule(input);
    const written = input.message?.trim();
    const message = written && written !== DEFAULT_BOT_MESSAGE ? written : null;
    if (message) checkBotMessage(message);
    const commands = [...new Set(input.commands ?? bot.commands)].filter((trigger) => bot.availableCommands.some((command) => command.trigger === trigger));
    await pool.query(
      `INSERT INTO economy.tb_supporter_bot (fk_id_bot, is_active, mode, code_ids, message, commands, fk_id_updated_by) VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (fk_id_bot) DO UPDATE SET is_active = EXCLUDED.is_active, mode = EXCLUDED.mode, code_ids = EXCLUDED.code_ids, message = EXCLUDED.message,
         commands = EXCLUDED.commands, fk_id_updated_by = EXCLUDED.fk_id_updated_by, updated_at = NOW()`,
      [botId, input.isActive, mode, codeIds, message, commands, userId]);
    return (await this.bots(botId))[0];
  }

  private async eligible(placement: Placement, communityId: string | null): Promise<CodeRow[]> {
    // A restrição por grupo do Telegram vale só nas imagens dos bots.
    if (placement !== 'card') return (await pool.query<CodeRow>(`SELECT ${PUBLIC} FROM economy.tb_supporter_code WHERE is_active ${ORDER}`)).rows;
    return (await pool.query<CodeRow>(
      `SELECT ${PUBLIC} FROM economy.tb_supporter_code WHERE is_active AND (community_ids = '{}' OR $1::uuid = ANY(community_ids)) ${ORDER}`, [communityId])).rows;
  }

  async codes() {
    return (await pool.query(`SELECT ${COLUMNS} FROM economy.tb_supporter_code ${ORDER}`)).rows;
  }

  async saveCode(id: number | null, input: SupporterCodeInput, userId: string) {
    const values = [input.code.trim(), input.ownerName.trim(), input.description?.trim() ?? '', await resolveImageField(input.imageUrl, userId) ?? null,
      input.linkUrl?.trim() || null, input.placements ? [...new Set(input.placements)] : null, input.sortOrder ?? 0, input.isActive ?? true, await this.groups(input.communityIds)];
    if (!values[0] || !values[1]) throw new HttpError(400, 'Informe o código e de quem ele é.');
    const taken = await pool.query('SELECT 1 FROM economy.tb_supporter_code WHERE LOWER(code) = LOWER($1) AND id_supporter_code IS DISTINCT FROM $2', [values[0], id]);
    if (taken.rowCount) throw new HttpError(409, 'Este código já está cadastrado.');
    const result = id === null
      ? await pool.query(
        `INSERT INTO economy.tb_supporter_code (code, owner_name, description, image_url, link_url, placements, sort_order, is_active, community_ids)
         VALUES ($1, $2, $3, $4, $5, COALESCE($6, ARRAY['supporters', 'footer', 'combos', 'card']), $7, $8, $9) RETURNING ${COLUMNS}`, values)
      : await pool.query(
        `UPDATE economy.tb_supporter_code SET code = $1, owner_name = $2, description = $3, image_url = $4, link_url = $5, placements = COALESCE($6, placements), sort_order = $7,
                is_active = $8, community_ids = $9, updated_at = NOW() WHERE id_supporter_code = $10 RETURNING ${COLUMNS}`, [...values, id]);
    if (!result.rows[0]) throw new HttpError(404, 'Código não encontrado.');
    return result.rows[0];
  }

  private async groups(ids: string[] = []): Promise<string[]> {
    const unique = [...new Set(ids)];
    if (unique.some((id) => !UUID.test(id))) throw new HttpError(400, 'Grupo inválido.');
    if (!unique.length) return [];
    const found = await pool.query('SELECT id_comunidade AS id FROM community.tb_comunidade WHERE id_comunidade = ANY($1::uuid[])', [unique]);
    if (found.rowCount !== unique.length) throw new HttpError(400, 'Algum dos grupos escolhidos não existe mais.');
    return unique;
  }

  async deleteCode(id: number): Promise<void> {
    await transaction(async (client) => {
      const result = await client.query('DELETE FROM economy.tb_supporter_code WHERE id_supporter_code = $1', [id]);
      if (!result.rowCount) throw new HttpError(404, 'Código não encontrado.');
      await client.query('UPDATE economy.tb_supporter_placement SET code_ids = ARRAY_REMOVE(code_ids, $1), updated_at = NOW() WHERE $1 = ANY(code_ids)', [id]);
      await client.query('UPDATE economy.tb_supporter_bot SET code_ids = ARRAY_REMOVE(code_ids, $1), updated_at = NOW() WHERE $1 = ANY(code_ids)', [id]);
    });
  }
}

const isPlacement = (value: string): value is Placement => PLACEMENTS.includes(value as Placement);
/** Se a regra pode mostrar o código (num sorteio, ele é um dos candidatos). */
const mayShow = (rule: CodeRule, id: number) => rule.mode === 'all' || (rule.mode === 'random' && !rule.codeIds.length) || rule.codeIds.includes(id);
type CodeRule = Pick<PlacementRule, 'mode' | 'codeIds'>;
type BotRule = CodeRule & { message: string | null; commands: string[] };
/** O que a regra mostra agora, entre os códigos possíveis. */
function choose(rule: CodeRule, codes: CodeRow[]): CodeRow[] {
  const rows = codes.filter((row) => mayShow(rule, row.id));
  if (rule.mode === 'fixed') return rows.slice(0, 1);
  if (rule.mode === 'random') return rows.length ? [pick(rows)] : [];
  return rows;
}

const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const botMessage = (message: string | null, codes: Pick<CodeRow, 'code' | 'ownerName'>[]) => fill(message ?? DEFAULT_BOT_MESSAGE, {
  code: codes.map(({ code }) => `<code>${escape(code)}</code>`).join(', '), owner: codes.map(({ ownerName }) => escape(ownerName)).join(', '),
});

/** Uma mensagem errada faria o Telegram recusar a resposta inteira do comando. */
function checkBotMessage(message: string): void {
  const unknown = unknownVariables(message, ['code', 'owner']);
  if (!message.includes('{{code}}')) throw new HttpError(400, 'A mensagem precisa mostrar o código: escreva {{code}} onde ele entra.');
  if (message.includes('{{button:')) throw new HttpError(400, 'A mensagem do código não aceita botões.');
  if (unknown.length) throw new HttpError(400, `Variável desconhecida: ${unknown.map((name) => `{{${name}}}`).join(', ')}.`);
  const [issue] = htmlIssues(message);
  if (issue) throw new HttpError(400, issue);
  if (visibleLength(message) > MAX_BOT_MESSAGE) throw new HttpError(400, `A mensagem pode ter até ${MAX_BOT_MESSAGE} caracteres.`);
}

const pick = <T>(list: T[]): T => list[Math.floor(Math.random() * list.length)];

export const supportersService = new SupportersService();
