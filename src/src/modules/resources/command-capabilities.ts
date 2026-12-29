import { DEFAULT_MODERATION_CONFIG } from '../moderation/moderation-config';
import { FORTCARDS_RESPONSES } from '../fortcards/fortcards.responses';
import { FORTME_RESPONSES } from '../fortme/fortme.responses';
import { LOJAFORTNITE_RESPONSES } from '../lojafortnite/lojafortnite.responses';
import { LOJARL_RESPONSES } from '../lojarl/lojarl.responses';
import { ResponseVariant } from './command-response';
import { GUARDAOI_RESPONSES, SORTEIO_RESPONSES } from './gateway.responses';

export interface Capabilities { text: boolean; image: boolean; fabric: boolean; buttons: boolean; rows: boolean; defaultTemplate: string | null; needsGroup: boolean; variants: ResponseVariant[] }

const WARN: ResponseVariant = {
  code: 'main', name: 'Resposta', defaultText: DEFAULT_MODERATION_CONFIG.messages.warn,
  variables: [
    { tag: 'username', name: 'Pessoa advertida, com link', example: 'Ana' },
    { tag: 'warns', name: 'Advertências que a pessoa tem', example: '2' },
    { tag: 'limit', name: 'Limite do grupo', example: '3' },
    { tag: 'reason', name: 'Motivo', example: 'Spam' },
  ],
  scenarios: [
    { code: 'first', name: 'Primeira advertência', values: { username: 'Ana', warns: 1, limit: 3, reason: 'Violação das regras do grupo' } },
    { code: 'last', name: 'Última antes do banimento', values: { username: 'Ana', warns: 2, limit: 3, reason: 'Spam' } },
  ],
};

const RAFFLE = '🎲 <b>Caixa de Ações Promocionais</b>\n📥 Entrada: {{raffle_income}}\n📤 Ações: {{raffle_costs}}\n💵 Saldo: {{raffle_balance}}\n📊 {{subscribers}} assinatura(s) ativa(s)';
const PERIOD = '📅 <b>Período:</b> {{month}}\n⚙️ <b>Valor base:</b> {{base_value}}/mês';
const CASH_VARIABLES = [
  { tag: 'month', name: 'Mês mostrado', example: 'Março/2026' },
  { tag: 'base_value', name: 'Valor base da assinatura', example: 'R$ 5,00' },
  { tag: 'raffle_income', name: 'Entrada do caixa de sorteios', example: 'R$ 120,00' },
  { tag: 'raffle_costs', name: 'Gasto com sorteios', example: 'R$ 80,00' },
  { tag: 'raffle_balance', name: 'Saldo do caixa de sorteios', example: 'R$ 40,00' },
  { tag: 'subscribers', name: 'Assinaturas ativas', example: '34' },
];
const CASH_SAMPLE = { month: 'Março/2026', base_value: 'R$ 5,00', raffle_income: 'R$ 120,00', raffle_costs: 'R$ 80,00', raffle_balance: 'R$ 40,00', subscribers: 34 };
const CASH_EMPTY = { ...CASH_SAMPLE, raffle_income: 'R$ 0,00', raffle_costs: 'R$ 0,00', raffle_balance: 'R$ 0,00', subscribers: 0 };
const CASH: ResponseVariant[] = [
  {
    code: 'main', name: 'Equipe',
    defaultText: `💰 <b>Caixa do Mês</b>\n${PERIOD}\n\n${RAFFLE}\n\n🏘️ <b>Caixa da Comunidade ({{community_percent}}%)</b>\n💵 {{community_income}}\n\n💰 <b>Total arrecadado:</b> {{total_income}}`,
    variables: [...CASH_VARIABLES,
      { tag: 'community_percent', name: 'Parte da comunidade, em %', example: '40' },
      { tag: 'community_income', name: 'Caixa da comunidade', example: 'R$ 80,00' },
      { tag: 'total_income', name: 'Total arrecadado', example: 'R$ 200,00' }],
    scenarios: [
      { code: 'month', name: 'Mês com movimento', values: { ...CASH_SAMPLE, community_percent: 40, community_income: 'R$ 80,00', total_income: 'R$ 200,00' } },
      { code: 'empty', name: 'Mês sem movimento', values: { ...CASH_EMPTY, community_percent: 40, community_income: 'R$ 0,00', total_income: 'R$ 0,00' } },
    ],
  },
  {
    // Os valores da comunidade não existem aqui: quem não é da equipe não pode recebê-los nem por um texto personalizado.
    code: 'member', name: 'Demais membros', defaultText: `💰 <b>Caixa de Ações Promocionais</b>\n${PERIOD}\n\n${RAFFLE}`, variables: CASH_VARIABLES,
    scenarios: [{ code: 'month', name: 'Mês com movimento', values: CASH_SAMPLE }, { code: 'empty', name: 'Mês sem movimento', values: CASH_EMPTY }],
  },
];

const family = (code: string, responses: Record<string, ResponseVariant[]>) => Object.fromEntries(Object.entries(responses).map(([command, variants]) => [`${code}/${command}`, variants]));
const NATIVE: Record<string, ResponseVariant[]> = {
  ...family('fortme', FORTME_RESPONSES), ...family('fortcards', FORTCARDS_RESPONSES), ...family('lojarl', LOJARL_RESPONSES), ...family('lojafortnite', LOJAFORTNITE_RESPONSES),
  ...family('sorteio', SORTEIO_RESPONSES), ...family('guardaoi', GUARDAOI_RESPONSES), 'guardaoi/warn': [WARN], 'sorteio/caixa': CASH,
};

/** Modelo do Fabric que desenha a imagem nativa do comando. */
const TEMPLATES: Record<string, string> = {
  '/sprite': 'elemental_card', '/elementais': 'elemental_card', '/ajuda': 'elemental_card', '/colecao': 'elemental_mosaic', '/faltam': 'elemental_mosaic',
  '/jardim': 'garden_cover', '/fortme': 'fortme_skin', '/fortgirl': 'fortme_skin', '/jonesyme': 'fortme_skin', '/tryhardme': 'tryhardme_card', '/combo': 'skin_combo',
};
const FORTCARDS_TEMPLATES: Record<string, string> = {
  '/card': 'fortcards_card', '/estrela': 'fortcards_card', '/clube': 'fortcards_card', '/album': 'fortcards_card', '/trocar': 'fortcards_trade',
};
const LOJARL_TEMPLATES: Record<string, string> = {
  '/loja': 'lojarl_shop', '/buscar': 'lojarl_item',
};
const LOJAFORTNITE_TEMPLATES: Record<string, string> = {
  '/loja': 'lojafn_loja', '/item': 'lojafn_item', '/previsao': 'lojafn_previsao',
};
/** Bots cuja resposta inteira vem da API, com texto, imagem e botões trocáveis pelo painel. */
const API_BOTS: Record<string, Record<string, string>> = { fortme: TEMPLATES, fortcards: FORTCARDS_TEMPLATES, lojarl: LOJARL_TEMPLATES, lojafortnite: LOJAFORTNITE_TEMPLATES };
export const isApiBot = (family: string): boolean => family in API_BOTS;

/** Outra pessoa precisa ver a resposta e agir: votar na skin, aceitar o duelo ou a troca, atender o chamado. */
const NEEDS_GROUP = new Set(['fortme/fortme', 'fortme/fortgirl', 'fortme/jonesyme', 'fortme/x1', 'fortcards/trocar', 'guardaoi/adm']);

const variant = (defaultText: string): ResponseVariant => ({ code: 'main', name: 'Resposta', defaultText, variables: [], scenarios: [{ code: 'sample', name: 'Exemplo', values: {} }] });

/** O que cada comando aceita de fato. O editor só mostra o que o bot vai usar. */
export function commandCapabilities({ family, commandTrigger, isCustom }: { family: string; commandTrigger: string; isCustom: boolean }): Capabilities {
  if (isCustom) return { text: true, image: true, fabric: false, buttons: true, rows: false, defaultTemplate: null, needsGroup: false, variants: [variant('')] };
  const variants = NATIVE[`${family}${commandTrigger}`];
  const needsGroup = NEEDS_GROUP.has(`${family}${commandTrigger}`);
  if (isApiBot(family)) {
    return {
      text: true, image: true, fabric: true, buttons: true, rows: commandTrigger === '/jardim', defaultTemplate: API_BOTS[family][commandTrigger] ?? null, needsGroup,
      variants: variants ?? [variant('<i>Texto automático do bot para este comando.</i>')],
    };
  }
  return { text: Boolean(variants), image: Boolean(variants), fabric: false, buttons: Boolean(variants), rows: false, defaultTemplate: null, needsGroup, variants: variants ?? [] };
}
