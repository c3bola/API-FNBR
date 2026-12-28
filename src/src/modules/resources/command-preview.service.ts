import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../../shared/http';
import { gardenScenario } from '../fortme/elementals/garden.response';
import { applyCommandResponseConfig, BotSupport, compileResponse, Reply, Session } from '../fortme/fortme.session';
import { DEFAULT_MODERATION_CONFIG, moderationConfig } from '../moderation/moderation-config';
import { supportersService } from '../supporters/supporters.service';
import { Capabilities, commandCapabilities, isApiBot } from './command-capabilities';
import {
  blockingIssues, compose, ComposedResponse, extractButtons, InlineButton, MAX_CAPTION, MAX_TEXT, ResponseConfig, ResponseVariant, unknownVariables, Values, visibleLength, withSupport,
} from './command-response';

/** `family` é o bot original quando este é uma cópia: os dois usam o mesmo código. */
interface CommandRow { botId: string; family: string; commandTrigger: string; isCustom: boolean; responseConfig: ResponseConfig }
interface PreviewInput { responseConfig: ResponseConfig; variant?: string; scenario?: string; groupId?: string }
interface PreviewImage { kind: 'fixed' | 'template'; url: string | null; templateCode: string | null }

/** Textos por grupo que já existiam antes do editor de comandos e continuam valendo primeiro. */
const GROUP_TEXTS: Record<string, 'warn'> = { 'guardaoi/warn': 'warn' };
const ORIGINS = { group: 'Texto do grupo', command: 'Resposta do comando', default: 'Texto padrão do bot' };

/** Compõe a resposta dos comandos: na execução, com dados reais; na prévia, com amostras anônimas e sem nenhum efeito. */
class CommandPreviewService {
  async capabilities(commandId: number): Promise<Capabilities> {
    const command = await this.find('c.id_command = $1', [commandId]);
    const capabilities = commandCapabilities(command);
    if (!capabilities.variants.length) return capabilities;
    const common = await this.commonVariables(command);
    // `hasImage` e `imageUrl` são internos: não fazem parte do contrato.
    return { ...capabilities, variants: capabilities.variants.map(({ hasImage, imageUrl, ...variant }) => ({ ...variant, variables: [...variant.variables, ...common] })) };
  }

  /** Chamado pelo gateway, com os valores já escapados. */
  async compose(
    botId: string, trigger: string, communityId: string | null, input: { variant?: string; values: Values; suffix?: string },
  ): Promise<ComposedResponse> {
    const command = await this.find('m.fk_id_bot = $1 AND c.command_trigger = $2', [botId, `/${trigger}`]);
    const variant = this.variant(commandCapabilities(command), input.variant);
    const support = await supportersService.botSupport(botId, communityId);
    const values = { support: support?.text ?? '', ...input.values };
    const request = {
      config: command.responseConfig, variant: variant.code === 'main' ? null : variant.code, defaultText: variant.defaultText,
      groupText: communityId ? await this.groupText(command, communityId) : null, values, suffix: input.suffix,
    };
    const supported = (composed: ComposedResponse): ComposedResponse => variant.code === 'main' && support?.commands.includes(command.commandTrigger)
      ? { ...composed, text: withSupport(composed.text, support.text, Boolean(composed.mediaUrl) || Boolean(variant.hasImage)) } : composed;
    const response = supported(compose(request));
    // Um texto do painel que o Telegram recusaria não pode deixar o comando sem resposta.
    if (!response.issues.length || response.origin === 'default' || !variant.defaultText) return response;
    return { ...supported(compose({ ...request, groupText: null, config: { ...request.config, text: null, variants: {} } })), issues: response.issues };
  }

  async preview(commandId: number, { responseConfig, variant: variantCode, scenario: scenarioCode, groupId }: PreviewInput) {
    const command = await this.find('c.id_command = $1', [commandId]);
    const capabilities = commandCapabilities(command);
    const variant = this.variant(capabilities, variantCode);
    const scenario = variant.scenarios.find((item) => item.code === scenarioCode) ?? variant.scenarios[0];
    const groupName = groupId ? await this.groupName(groupId) : 'Fortnite Brasil';
    const isGarden = command.family === 'fortme' && command.commandTrigger === '/jardim';
    const values: Values = isGarden ? gardenScenario(scenario.code, responseConfig.rowText) : scenario.values;
    const groupText = groupId ? await this.groupText(command, groupId) : null;
    const support = await supportersService.botSupport(command.botId, groupId ?? null);
    const isAutomatic = Boolean(support?.commands.includes(command.commandTrigger));
    const result = isApiBot(command.family) && !command.isCustom
      ? this.fortmePreview(responseConfig, capabilities, variant, values, groupName, support && { text: support.text, commands: [] })
      : this.composedPreview(responseConfig, variant, { support: support?.text ?? '', ...values }, groupText, groupName);
    if (support && isAutomatic && variant.code === 'main') result.text = withSupport(result.text, support.text, Boolean(result.image));

    const template = result.origin === 'group' ? groupText! : variant.code === 'main' ? responseConfig.text : responseConfig.variants?.[variant.code];
    const known = [...variant.variables, ...await this.commonVariables(command)].map((item) => item.tag);
    const unknown = result.origin === 'default' ? [] : unknownVariables(extractButtons(template ?? '').text, [...known, ...Object.keys(values), 'texto', 'name']);
    const limit = result.image ? MAX_CAPTION : MAX_TEXT;
    return {
      text: result.text, image: result.image, buttons: result.buttons, origin: result.origin, originLabel: ORIGINS[result.origin],
      scenario: scenario.code, variant: variant.code, length: visibleLength(result.text), limit,
      errors: [...blockingIssues(result.text, Boolean(result.image)), ...unknown.map((name) => `A variável {{${name}}} não existe neste comando.`)],
    };
  }

  private composedPreview(config: ResponseConfig, variant: ResponseVariant, values: Values, groupText: string | null, groupName: string) {
    const composed = compose({
      config, variant: variant.code === 'main' ? null : variant.code, defaultText: variant.defaultText, groupText,
      values: { user: 'Ana', username: '@ana', userid: 123456789, group: escapeText(groupName), ...values },
    });
    const image: PreviewImage | null = composed.mediaUrl ? { kind: 'fixed', url: composed.mediaUrl, templateCode: null } : null;
    return { text: composed.text, buttons: composed.buttons, origin: composed.origin, image };
  }

  /** Passa pela mesma função que o FortMe e o FortCards usam para responder, com uma sessão de amostra. */
  private fortmePreview(config: ResponseConfig, capabilities: Capabilities, variant: ResponseVariant, values: Values, groupName: string, support: BotSupport | null) {
    const session: Session = {
      context: {
        botId: 'fortme', telegramUserId: 123456789, telegramChatId: -1, chatType: 'supergroup', correlationId: '00000000-0000-4000-8000-000000000000',
        displayName: 'Ana', username: 'ana', chatTitle: groupName,
      } as Session['context'],
      userId: '', communityId: null, isAdmin: false, isVip: false, name: 'Ana', argument: '', responseConfig: config, texts: { preview: config }, support, isPreview: true,
    };
    const { text: content, buttons, isCustom } = compileResponse(session, 'preview', variant, values);
    session.said = { buttons };
    const hasImage = (variant.hasImage ?? capabilities.defaultTemplate !== null) || (config.imageEnabled === true && config.imageMode === 'fabric');
    const native: Reply = { status: 'ok', response: hasImage ? { type: 'photo', ...(variant.imageUrl ? { fileUrl: variant.imageUrl } : { fileId: SAMPLE_IMAGE }), caption: content } : { type: 'text', text: content } };
    const response = applyCommandResponseConfig(native, session).response!;
    const image: PreviewImage | null = response.type !== 'photo' ? null
      : response.fileUrl ? { kind: 'fixed', url: response.fileUrl, templateCode: null }
        : { kind: 'template', url: null, templateCode: (config.imageMode === 'fabric' && config.fabricTemplateCode) || capabilities.defaultTemplate };
    return {
      text: (response.caption ?? response.text ?? '').trim(), image, buttons: (response.replyMarkup?.inline_keyboard ?? []) as InlineButton[][],
      origin: config.textEnabled !== false && isCustom ? 'command' as const : 'default' as const,
    };
  }

  private variant(capabilities: Capabilities, code = 'main'): ResponseVariant {
    const variant = capabilities.variants.find((item) => item.code === code);
    if (!variant) throw new HttpError(409, 'A resposta deste comando ainda não pode ser personalizada.');
    return variant;
  }

  /** Só conta como texto do grupo o que foi mudado nele: o padrão cede lugar à resposta do comando. */
  private async groupText({ botId, family, commandTrigger }: CommandRow, groupId: string): Promise<string | null> {
    const key = GROUP_TEXTS[`${family}${commandTrigger}`];
    if (!key) return null;
    const result = await pool.query(
      'SELECT config_data AS config FROM bot_engine.tb_comunidade_bot_setting WHERE fk_id_comunidade = $1 AND fk_id_bot = $2', [groupId, botId]);
    const text = moderationConfig(result.rows[0]?.config).messages[key];
    return text.trim() && text !== DEFAULT_MODERATION_CONFIG.messages[key] ? text : null;
  }

  private async groupName(groupId: string): Promise<string> {
    const result = await pool.query('SELECT name FROM community.tb_comunidade WHERE id_comunidade = $1', [groupId]);
    if (!result.rows[0]) throw new HttpError(404, 'Grupo não encontrado.');
    return result.rows[0].name;
  }

  private async commonVariables({ isCustom }: Pick<CommandRow, 'isCustom'>) {
    const result = await pool.query(
      `SELECT tag, name, COALESCE(example_preview, '') AS example FROM bot_engine.tb_dynamic_variable WHERE is_active AND scope IN ('global', 'command') ORDER BY id_variable`);
    return [...(isCustom ? [] : [{ tag: 'default', name: 'Texto padrão do bot', example: 'Texto padrão' }]), ...result.rows] as ResponseVariant['variables'];
  }

  private async find(where: string, values: unknown[]): Promise<CommandRow> {
    const result = await pool.query(
      `SELECT m.fk_id_bot AS "botId", COALESCE(b.fk_id_source_bot, b.id_bot) AS family, c.command_trigger AS "commandTrigger", c.is_custom AS "isCustom", COALESCE(c.response_config, '{}'::jsonb) AS "responseConfig"
       FROM bot_engine.tb_command c JOIN bot_engine.tb_module m ON m.id_module = c.fk_id_module
       JOIN bot_engine.tb_bot b ON b.id_bot = m.fk_id_bot WHERE ${where}`, values);
    if (!result.rows[0]) throw new HttpError(404, 'Comando não encontrado.');
    return result.rows[0];
  }
}

const SAMPLE_IMAGE = 'preview';
const escapeText = (value: string): string => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export const commandPreviewService = new CommandPreviewService();
