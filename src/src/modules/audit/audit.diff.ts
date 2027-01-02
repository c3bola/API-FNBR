export interface AuditChange { field: string; before: string | null; after: string | null }

const MAX_TEXT = 400;
const MAX_FIELDS = 60;
const SECRET = /token|secret|password|senha|credential|cpf|document|e_?mail|pix_?key|account_?key/i;
/** Colunas que mudam sozinhas ou que só o código entende. */
const NOISE = /^(updated_at|created_at|live|live_key|fabric_version|fabricVersion|site_image_\w+|needs_redraw|overlay_seen_at|checked_at|policy_revision|revision|fk_id_updated_by|fk_id_created_by|mpPaymentRecordId)$/;
const BOT_TOKEN = /\b\d{6,12}:[\w-]{30,}\b/g;

const LABELS: Record<string, string> = {
  name: 'nome', title: 'título', description: 'descrição', status: 'estado', is_active: 'ativo', isActive: 'ativo', is_ephemeral: 'resposta efêmera', isEphemeral: 'resposta efêmera',
  is_private_only: 'só no privado', isPrivateOnly: 'só no privado', access_level: 'nível de acesso', aliases: 'atalhos', response_config: 'resposta', custom_config: 'configuração do comando',
  config_data: 'configuração', config: 'configuração', is_enabled: 'ligado', isEnabled: 'ligado', price: 'preço', source: 'origem', rarity_key: 'raridade', image_url: 'imagem', template_code: 'modelo',
  fk_id_published_version: 'versão publicada', published_version: 'versão publicada', version: 'versão', is_published: 'publicado', reason: 'motivo', reward_amount: 'recompensa', reward_coin: 'moeda',
  target: 'meta', starts_at: 'início', ends_at: 'fim', display_order: 'ordem', chat_id: 'chat', chatId: 'chat', thread_id: 'tópico', threadId: 'tópico', text: 'texto', type: 'tipo', actionType: 'tipo',
  durationHours: 'duração em horas', cardIds: 'cards', cards: 'cards', amount: 'quantidade', coin: 'moeda', updated: 'itens alterados', filter: 'filtro',
  narration_url: 'narração', music_url: 'trilha sonora', site_page: 'página nos sites', is_upgrade: 'upgrade', badge_url: 'imagem do plano', badgeImageUrl: 'imagem do plano', badge_icon: 'emoji do plano', badgeIcon: 'emoji do plano', plan_schedule: 'planos dos meses pagos', months: 'meses', elementario: 'Elementário', fortcards: 'FortCards', intro: 'texto de abertura',
  twitch: 'Twitch', minCost: 'custo mínimo em pontos', maxPerViewer: 'resgates por pessoa em cada live', is_blocked: 'bloqueado', is_reduced: 'pontos reduzidos', reducedRate: 'valor dos pontos reduzidos', reducedPrizes: 'chance de prêmios com pontos reduzidos', reducedQuests: 'missões com pontos reduzidos', easy: 'modo fácil', people: 'pessoas', hasRewards: 'recompensas', inRanking: 'nos rankings', stream_coupon_quota: 'pacotinhos de cupom na live', stream_star_quota: 'pacotinhos de estrela na live',
  packAnimation: 'abertura do pacotinho', tiers: 'pacotinho por quantidade', packSize: 'tamanho do pacotinho', leaveMs: 'hora de sair da tela',
  rules: 'regras', rewards: 'recompensas', shop: 'loja', assets: 'imagens e sons', sizes: 'tamanhos e volumes', offsets: 'posição dos efeitos', characters: 'personagens', score: 'placar', points: 'pontos', note: 'observação', release: 'atualização forçada', released_at: 'atualização forçada em', season_at: 'nova temporada em', season_restored_at: 'temporada desfeita em', season_points: 'pontos tirados pela temporada', ranking: 'quem entra nos rankings', reset_at: 'placar zerado em', restored_at: 'placar restaurado em', reset_frequency: 'reinício automático', reset_hour: 'hora do reinício', reset_day: 'dia do reinício',
  chances: 'chances', giveaway_chances: 'chances dos sorteios', mode: 'modo', growthPercent: 'aumento por participação (%)', maxWeight: 'chance máxima', newcomerWeight: 'bônus de estreia', newcomerDraws: 'participações com bônus', restDraws: 'apurações de descanso', restPercent: 'chance no descanso (%)', rotationMonths: 'meses do rodízio', counts_in_history: 'conta para as próximas chances', num_winners: 'ganhadores', draw_date: 'data', prize_value: 'valor', cost: 'custo',
  emoji: 'emoji', setName: 'pacote', setTitle: 'nome do pacote', items: 'itens',
  summary: 'resumo', content: 'conteúdo', edited_at: 'corrigido em', user: 'pessoa', userId: 'id da pessoa', firstName: 'nome', lastName: 'sobrenome', username: 'usuário', moderatorId: 'id do moderador',
};
const label = (key: string): string => LABELS[key] ?? key;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function text(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const plain = (typeof value === 'boolean' ? value ? 'sim' : 'não' : typeof value === 'string' ? value : JSON.stringify(withoutSecrets(value))).replace(BOT_TOKEN, '[token]');
  return plain.length > MAX_TEXT ? `${plain.slice(0, MAX_TEXT)}… (${plain.length} caracteres)` : plain;
}

function withoutSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutSecrets);
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, SECRET.test(key) ? '[oculto]' : withoutSecrets(item)]));
}

/** Compara objetos por dentro: `configuração > saudação` em vez do JSON inteiro. */
function walk(before: unknown, after: unknown, path: string[], found: AuditChange[]): void {
  if (JSON.stringify(before ?? null) === JSON.stringify(after ?? null) || found.length >= MAX_FIELDS) return;
  const key = path.at(-1) ?? '';
  if (NOISE.test(key)) return;
  const field = path.map(label).join(' > ').slice(0, 200) || 'valor';
  if (SECRET.test(key)) { found.push({ field, before: before ? '[oculto]' : null, after: after ? '[oculto]' : null }); return; }
  if (key === 'canvas') { found.push({ field: 'desenho', before: null, after: 'novo desenho' }); return; }
  if ((isObject(before) || isObject(after)) && (isObject(before) || before == null) && (isObject(after) || after == null)) {
    const [old, now] = [before ?? {}, after ?? {}] as Record<string, unknown>[];
    for (const name of new Set([...Object.keys(old), ...Object.keys(now)])) walk(old[name], now[name], [...path, name], found);
    return;
  }
  found.push({ field, before: text(before), after: text(after) });
}

/** Campos que mudaram, sem segredos nem documentos pessoais. Um lado vazio mostra o que foi criado ou apagado. */
export function differences(before: unknown, after: unknown): AuditChange[] {
  const found: AuditChange[] = [];
  walk(before, after, [], found);
  return found;
}
