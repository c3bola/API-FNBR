import { NextFunction, Request, Response } from 'express';
import { pool } from '../../infra/database/postgres.config';
import { AuditChange, differences } from './audit.diff';
import { AuditRule, auditRule, AuditTarget } from './audit.rules';
import { auditService } from './audit.service';

interface Snapshot { name: string | null; state: unknown }
type Json = Record<string, unknown>;

const WRITES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const asObject = (value: unknown): Json => typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Json : {};

/** Gravações em andamento, para o desligamento e os testes esperarem. */
const pending = new Set<Promise<void>>();
export const auditSettled = async (): Promise<void> => { await Promise.all(pending); };

async function snapshot(target: AuditTarget, params: Record<string, string>, request: { query: Json; body: Json }): Promise<Snapshot | null> {
  const values = target.params.map((name) => name.startsWith('=') ? name.slice(1)
    : name.startsWith('?') ? String(request.query[name.slice(1)] ?? request.body[name.slice(1)] ?? '') : params[name]);
  return (await pool.query(target.sql, values)).rows[0] ?? null;
}

/** Quem agiu. `null` quando foi rotina do bot: aí não há o que auditar. */
function actorOf(rule: AuditRule, request: Request, body: Json): { actorId?: string; actorTelegramId?: number } | null {
  if (!rule.path.startsWith('/bot-runtime/')) return { actorId: Reflect.get(request, 'user')?.sub };
  if (rule.onlyWith && !rule.onlyWith.some((field) => body[field] !== undefined)) return null;
  const telegramId = Number(rule.actor ? body[rule.actor] : request.query.requestedBy ?? request.get('x-telegram-actor'));
  return Number.isSafeInteger(telegramId) && telegramId > 0 ? { actorTelegramId: telegramId } : null;
}

const NAMES = ['name', 'title', 'label', 'code', 'trigger', 'keyword', 'pattern', 'setTitle'];
/** Nome do que acabou de ser criado ou da pessoa que recebeu a ação, como veio na resposta ou no pedido. */
function nameOf(...sources: Json[]): string | null {
  for (const source of sources) {
    const person = asObject(source.user ?? source.member ?? source.player);
    for (const value of [...NAMES.map((name) => source[name]), person.name, person.firstName]) if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

/**
 * Registra o que o painel e os comandos da equipe mudam: guarda como o item estava, deixa a rota trabalhar e compara depois da resposta.
 * Uma falha aqui aparece no console e nunca impede a operação.
 */
export async function auditTrail(request: Request, response: Response, next: NextFunction): Promise<void> {
  if (!WRITES.has(request.method)) return next();
  const found = auditRule(request.method, request.path.replace(/^\/api\/v1/i, '').replace(/(.)\/+$/, '$1'));
  const body = asObject(request.body);
  const actor = found && actorOf(found.rule, request, body);
  if (!found || !actor) return next();
  const { rule, params } = found;
  // A rota pode mexer no corpo enquanto trabalha.
  const sent = structuredClone(body);
  const source = { query: asObject(request.query), body: sent };
  const warn = (error: unknown) => console.error(`[Auditoria] ${rule.method} ${rule.path} não foi registrado:`, error instanceof Error ? error.message : error);
  const before = rule.target ? await snapshot(rule.target, params, source).catch((error) => { warn(error); return null; }) : null;

  let answer: Json = {};
  const json = response.json.bind(response);
  response.json = (payload: unknown) => { answer = asObject(payload); return json(payload); };
  response.once('finish', () => {
    if (response.statusCode >= 400) return;
    const work = (async () => {
      const after = rule.target ? await snapshot(rule.target, params, source) : null;
      const removed = rule.method === 'DELETE' && before !== null && after === null;
      const changes: AuditChange[] = rule.target && (after || removed) ? differences(before?.state, after?.state) : [];
      const count = typeof answer.updated === 'number' ? { updated: answer.updated } : {};
      await auditService.record({
        ...actor, origin: rule.path.startsWith('/bot-runtime/') ? 'bot' : 'panel', area: rule.area, action: `${rule.method} ${rule.path}`, summary: rule.summary,
        targetId: Object.values(params).at(-1) ?? (typeof answer.id === 'string' || typeof answer.id === 'number' ? String(answer.id) : null),
        targetName: after?.name ?? before?.name ?? nameOf(answer, sent), botId: params.botId ?? null,
        // Uma ação (punir, dar bônus) se explica pelo que foi pedido, mesmo quando também muda o item.
        changes, details: changes.length && rule.method !== 'POST' ? [] : differences(null, { ...sent, ...count }),
      });
    })().catch(warn).finally(() => pending.delete(work));
    pending.add(work);
  });
  next();
}
