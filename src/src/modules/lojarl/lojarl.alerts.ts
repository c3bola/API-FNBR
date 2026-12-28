import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../../shared/http';
import { formatItemPrice, ItemShopData, ItemShopItem, normalizeSearchTerm } from './itemshop.client';
import { paintLabel, searchText, sectionLabel } from './lojarl.texts';

const MAX_ALERTS_PER_USER = 15;
const MAX_ITEMS_PER_MESSAGE = 20;

export interface UserAlert {
  id: number;
  term: string;
  createdAt: string;
}

/** Aviso para uma pessoa. `matches` volta na confirmação, para saber o que já foi avisado. */
export interface AlertNotification {
  telegramUserId: number;
  matches: AlertMatch[];
  items: { name: string; paint: string | null; price: string; section: string }[];
}
/** Itens da loja que combinam com um alerta. */
export interface AlertMatch { alertId: number; itemKeys: string[] }

export async function listUserAlerts(botId: string, userId: string): Promise<UserAlert[]> {
  const { rows } = await pool.query<{ id_alert: number; term: string; created_at: Date }>(
    `SELECT id_alert, term, created_at
       FROM bot_engine.tb_lojarl_alert
      WHERE fk_id_bot = $1 AND fk_id_user = $2
      ORDER BY created_at ASC`,
    [botId, userId],
  );
  return rows.map((row) => ({ id: row.id_alert, term: row.term, createdAt: row.created_at.toISOString() }));
}

export async function addUserAlert(botId: string, userId: string, communityId: string | null, rawTerm: string): Promise<UserAlert> {
  const term = rawTerm.trim().slice(0, 80);
  const normalized = normalizeSearchTerm(term);
  if (normalized.length < 2) {
    throw new HttpError(400, 'Informe pelo menos 2 caracteres para cadastrar um alerta (ex.: /alertas add Fennec).');
  }
  const { rows: countRows } = await pool.query<{ total: number }>(
    `SELECT COUNT(*)::int AS total FROM bot_engine.tb_lojarl_alert WHERE fk_id_bot = $1 AND fk_id_user = $2`,
    [botId, userId],
  );
  if ((countRows[0]?.total ?? 0) >= MAX_ALERTS_PER_USER) {
    throw new HttpError(409, `Você já atingiu o limite de ${MAX_ALERTS_PER_USER} alertas ativos.`);
  }
  const { rows: [inserted] } = await pool.query<{ id_alert: number; term: string; created_at: Date }>(
    `INSERT INTO bot_engine.tb_lojarl_alert (fk_id_bot, fk_id_user, term, term_normalized, fk_id_comunidade)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (fk_id_bot, fk_id_user, term_normalized)
     DO UPDATE SET term = EXCLUDED.term
     RETURNING id_alert, term, created_at`,
    [botId, userId, term, normalized, communityId],
  );
  return { id: inserted.id_alert, term: inserted.term, createdAt: inserted.created_at.toISOString() };
}

export async function removeUserAlert(botId: string, userId: string, alertId: number): Promise<boolean> {
  const result = await pool.query(
    `DELETE FROM bot_engine.tb_lojarl_alert WHERE fk_id_bot = $1 AND fk_id_user = $2 AND id_alert = $3`,
    [botId, userId, alertId],
  );
  return (result.rowCount ?? 0) > 0;
}

export async function removeUserAlertByTerm(botId: string, userId: string, rawTerm: string): Promise<boolean> {
  const normalized = normalizeSearchTerm(rawTerm);
  if (!normalized) return false;
  const result = await pool.query(
    `DELETE FROM bot_engine.tb_lojarl_alert WHERE fk_id_bot = $1 AND fk_id_user = $2 AND term_normalized = $3`,
    [botId, userId, normalized],
  );
  return (result.rowCount ?? 0) > 0;
}

function itemMatches(item: ItemShopItem, normalizedTerm: string): boolean {
  return normalizeSearchTerm(searchText(item)).includes(normalizedTerm);
}

/**
 * Alertas com itens que acabaram de entrar na loja. O que já estava nela na conferência anterior não é avisado de novo: a loja troca todo dia,
 * mas muitos itens ficam semanas. Quem não tem novidade é marcado aqui; os demais, só depois da entrega (`markAlerts`).
 */
export async function newAlerts(botId: string, fingerprint: string, shop: ItemShopData): Promise<AlertNotification[]> {
  const entries = shop.sections.filter((section) => !section.upcoming).flatMap((section) => section.items.map((item) => ({ item, section: section.title })));
  const { rows } = await pool.query<{ id: number; term: string; known: string[]; telegramId: string | null }>(
    `SELECT a.id_alert AS id, a.term_normalized AS term, a.known_item_keys AS known, CASE WHEN p.status = 'active' THEN p.telegram_id::text END AS "telegramId"
       FROM bot_engine.tb_lojarl_alert a JOIN iam.vw_user_profile p ON p.id_user = a.fk_id_user
      WHERE a.fk_id_bot = $1 AND a.checked_fingerprint IS DISTINCT FROM $2 ORDER BY a.id_alert`, [botId, fingerprint]);

  const people = new Map<string, AlertNotification>();
  const quiet: AlertMatch[] = [];
  for (const { id, term, known, telegramId } of rows) {
    const found = entries.filter(({ item }) => itemMatches(item, term));
    const match = { alertId: id, itemKeys: [...new Set(found.map(({ item }) => item.itemKey))] };
    const fresh = found.filter(({ item }) => !known.includes(item.itemKey));
    if (!fresh.length || !telegramId) {
      quiet.push(match);
      continue;
    }
    const person = people.get(telegramId) ?? { telegramUserId: Number(telegramId), matches: [], items: [] };
    person.matches.push(match);
    for (const { item, section } of fresh) {
      const paint = item.paint ? paintLabel(item.paint.name) : null;
      if (person.items.length < MAX_ITEMS_PER_MESSAGE && !person.items.some((other) => other.name === item.name && other.paint === paint)) {
        person.items.push({ name: item.name, paint, price: formatItemPrice(item.price), section: sectionLabel(section) });
      }
    }
    people.set(telegramId, person);
  }
  await markAlerts(botId, fingerprint, quiet);
  return [...people.values()];
}

export async function markAlerts(botId: string, fingerprint: string, matches: AlertMatch[]): Promise<void> {
  if (!matches.length) return;
  await pool.query(
    `UPDATE bot_engine.tb_lojarl_alert a SET checked_fingerprint = $2, known_item_keys = ARRAY(SELECT jsonb_array_elements_text(m.value->'itemKeys'))
     FROM jsonb_array_elements($3::jsonb) m WHERE a.id_alert = (m.value->>'alertId')::int AND a.fk_id_bot = $1`, [botId, fingerprint, JSON.stringify(matches)]);
}
