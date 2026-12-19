/** Estado de um comando num grupo, lido junto com o comando. Ver `GROUP_RULE_COLUMNS`. */
export interface GroupRule {
  command_trigger: string;
  is_custom: boolean;
  module_allowed: boolean | null;
  module_message: string | null;
  command_allowed: boolean | null;
  command_message: string | null;
  group_scope: 'all' | 'listed';
  is_listed: boolean;
}

export interface GroupDecision {
  allowed: boolean;
  /** Quem decidiu: política do módulo, política do comando ou a lista de grupos do próprio comando. */
  source: 'module' | 'command' | 'list' | 'default';
  message: string | null;
}

/** Diagnóstico: mostra só o ID de quem pergunta, inclusive onde o bot está bloqueado. */
export const isDiagnostic = (rule: Pick<GroupRule, 'command_trigger' | 'is_custom'>): boolean => rule.command_trigger === '/myid' && !rule.is_custom;

/** Colunas da política. A consulta precisa ter `c` (comando), `m` (módulo) e os joins de `groupRuleJoins`. */
export const GROUP_RULE_COLUMNS = `
  c.command_trigger, c.is_custom, c.group_scope,
  mp.is_allowed AS module_allowed, mp.block_message AS module_message, cp.is_allowed AS command_allowed, cp.block_message AS command_message,
  EXISTS (SELECT 1 FROM bot_engine.tb_command_authorized_group g WHERE g.fk_id_command = c.id_command AND g.fk_id_comunidade = mp_group.id) AS is_listed`;

/** `parameter`: posição do UUID do grupo na consulta. Grupo nulo não encontra política nenhuma. */
export const groupRuleJoins = (parameter: string): string => `
  CROSS JOIN (SELECT ${parameter}::uuid AS id) mp_group
  LEFT JOIN bot_engine.tb_group_policy mp ON mp.fk_id_bot = m.fk_id_bot AND mp.fk_id_comunidade = mp_group.id AND mp.fk_id_module = m.id_module
  LEFT JOIN bot_engine.tb_group_policy cp ON cp.fk_id_bot = m.fk_id_bot AND cp.fk_id_comunidade = mp_group.id AND cp.fk_id_command = c.id_command`;

/** O bloqueio do módulo prevalece. Uma liberação do comando só vale contra a lista de grupos do próprio comando. */
export function groupDecision(rule: GroupRule): GroupDecision {
  if (isDiagnostic(rule)) return { allowed: true, source: 'default', message: null };
  if (rule.module_allowed === false) return { allowed: false, source: 'module', message: rule.module_message };
  if (rule.command_allowed !== null) return { allowed: rule.command_allowed, source: 'command', message: rule.command_allowed ? null : rule.command_message };
  if (rule.group_scope === 'listed') return { allowed: rule.is_listed, source: 'list', message: null };
  return { allowed: true, source: 'default', message: null };
}

const LEVELS = ['community', 'club', 'admin'];

/** Nível exigido de fato: o painel pode apertar o acesso, nunca afrouxar o mínimo da operação. */
export const strictest = (...levels: string[]): string => LEVELS[Math.max(...levels.map((level) => LEVELS.indexOf(level)))];
