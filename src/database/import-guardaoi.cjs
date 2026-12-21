'use strict';

// Traz do GuardaOi antigo o que não estava nos dumps SQL: extras (#palavra), nomes, punições, entradas, aceites, atendimentos e bloqueios.
// Uso: npm run db:import-guardaoi                               mostra o que faria, sem gravar
//      npm run db:import-guardaoi -- --confirm=<banco>          grava
//      npm run db:import-guardaoi -- --only=extras,canais ...   escolhe as partes: extras, nomes, canais, historico, atendimento, bloqueios
// Só acrescenta: um extra que já existe no banco é mantido (use --overwrite para trocar pelo antigo) e um nome só é
// preenchido quando falta. "canais" fica fora do padrão porque, com destino configurado, o bot passa a publicar os logs.
// As outras partes também são pedidas com --only. "historico" (punições, advertências, entradas e aceites) cadastra quem ainda não existe,
// com a data do primeiro registro antigo. As punições entram encerradas e marcadas como antigas: o registro não prova que ainda valem no
// Telegram. "bloqueios" passa a valer na hora: o bot pune quem publicar esses endereços.
// O relatório mostra apenas contagens e palavras-chave; textos e dados pessoais não são impressos.
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');

const BOT = 'guardaoi';
const DEFAULT_PARTS = ['extras', 'nomes'];
const PARTS = [...DEFAULT_PARTS, 'canais', 'historico', 'atendimento', 'bloqueios'];
/** Ordem em que o bot antigo escolhia a mídia. */
const MEDIA = ['photo', 'video', 'animation', 'document', 'audio', 'voice', 'sticker'];
const KEYWORD = /^[\p{L}\p{N}_-]{1,50}$/u;
/** Tópicos do grupo de logs antigo, pela posição fixa que cada um tinha na configuração. */
const LOG_TOPICS = {
  2: 'log:boas-vindas', 3: 'log:ban', 4: 'log:liberacao', 5: 'log:warn', 6: 'log:mute', 7: 'log:deteccao',
  8: 'log:erro', 9: 'log:configuracao', 10: 'log:rotinas', 11: 'log:divulgacao',
};

/** Tópicos do grupo de atendimento antigo. Parceria virou divulgação; "adms" ia para o tópico geral. */
const TICKET_TOPICS = { 1: 'ticket:denuncia', 2: 'ticket:reclamacao', 3: 'ticket:elogio', 4: 'ticket:sugestao', 5: 'ticket:divulgacao', 6: 'ticket:duvida' };
/** Origem da punição antiga. "system" era a restrição de quem ainda não tinha aceitado as regras. */
const SOURCES = { 'auto-detect-message': 'auto-detection', 'auto-ban-blacklist': 'auto-ban-blacklist', system: 'rules' };

const escapeHtml = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const TAGS = { bold: 'b', italic: 'i', underline: 'u', strikethrough: 's', spoiler: 'tg-spoiler', code: 'code', pre: 'pre', blockquote: 'blockquote' };

/** Mesma conversão do gateway (core/telegram/templates.ts): os deslocamentos do Telegram contam unidades UTF-16. */
function toHtml(text, entities = []) {
  const opens = new Map();
  const closes = new Map();
  for (const entity of entities ?? []) {
    const href = entity.type === 'text_link' ? entity.url : entity.type === 'text_mention' ? `tg://user?id=${entity.user?.id}` : null;
    const tag = TAGS[entity.type];
    if (!tag && !href) continue;
    const end = entity.offset + entity.length;
    opens.set(entity.offset, (opens.get(entity.offset) ?? '') + (href ? `<a href="${escapeHtml(href)}">` : `<${tag}>`));
    closes.set(end, (href ? '</a>' : `</${tag}>`) + (closes.get(end) ?? ''));
  }
  let html = '';
  for (let index = 0; index <= text.length; index++) html += (closes.get(index) ?? '') + (opens.get(index) ?? '') + escapeHtml(text[index] ?? '');
  return html;
}

/** Lê o `extra.json` antigo. O que não pode ser representado volta em `skipped`, nunca some em silêncio. */
function readExtras(file) {
  const extras = [];
  const skipped = [];
  for (const [key, item] of Object.entries(file.extras ?? {})) {
    const keyword = String(item.keyword ?? key).trim().replace(/^#/, '').toLowerCase();
    const media = MEDIA.find((type) => item[type]);
    const value = media && item[media];
    const fileId = value ? (typeof value === 'string' ? value : value.file_id ?? value.at?.(-1)?.file_id) : null;
    const isCaption = Boolean(media);
    const text = (isCaption ? item.caption ?? item.text : item.text ?? item.caption) ?? '';
    const entities = text === item.caption ? item.captionEntities : item.entities;
    if (!KEYWORD.test(keyword)) skipped.push({ keyword, reason: 'palavra-chave inválida' });
    else if (media && !fileId) skipped.push({ keyword, reason: 'mídia sem file_id' });
    else if (!media && !text.trim()) skipped.push({ keyword, reason: item.video_note ? 'recado em vídeo não é suportado' : 'sem conteúdo' });
    else {
      extras.push({
        keyword, text: text.trim() ? toHtml(text, entities) : null, mediaType: fileId ? media : null, fileId: fileId || null,
        createdBy: item.adminId ? String(item.adminId) : null,
      });
    }
  }
  return { extras, skipped };
}

/** Todo registro antigo que traz `userId` e `firstName`, de qualquer arquivo. O primeiro nome não vazio vale. */
function collectNames(value, names = new Map()) {
  if (!value || typeof value !== 'object') return names;
  if (value.userId && typeof value.firstName === 'string' && value.firstName.trim() && !names.has(String(value.userId))) {
    names.set(String(value.userId), {
      first_name: value.firstName.trim(), ...(value.lastName?.trim?.() ? { last_name: value.lastName.trim() } : {}), ...(value.username ? { username: value.username } : {}),
    });
  }
  for (const item of Object.values(value)) collectNames(item, names);
  return names;
}

function readChannels(config) {
  const { logs, rules, atendimento_fnbr: support } = config.community ?? {};
  const channels = [];
  if (rules?.id) channels.push({ purpose: 'rules', chatId: rules.id, threadId: null });
  if (logs?.id) {
    for (const [position, purpose] of Object.entries(LOG_TOPICS)) {
      const topic = logs.topic?.[position];
      if (topic?.id) channels.push({ purpose, chatId: logs.id, threadId: topic.id });
    }
  }
  if (support?.id) {
    channels.push({ purpose: 'ticket:adms', chatId: support.id, threadId: null });
    for (const [position, purpose] of Object.entries(TICKET_TOPICS)) {
      const topic = support.topic?.[position];
      if (topic?.id) channels.push({ purpose, chatId: support.id, threadId: topic.id });
    }
  }
  return channels;
}

/** O mesmo registro antigo gera sempre o mesmo ID: repetir a importação não duplica nada. */
function stableId(...parts) {
  const hash = createHash('sha256').update(['guardaoi', ...parts].join('|')).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

/** Sem caracteres que o PostgreSQL recusa. */
const clean = (text) => String(text ?? '').replace(/\0/g, '').toWellFormed().trim();
const list = (value) => Object.values(value ?? {});
const instant = (...values) => {
  const found = values.map((value) => (value ? new Date(value) : null)).find((date) => date && !Number.isNaN(date.getTime()));
  return found ? found.toISOString() : null;
};

/** Punições e advertências, uma linha por registro. A mensagem punida fica junto do motivo, porque é o que a equipe consulta. */
function readPunishments({ ban, mute, warn }) {
  const actions = [];
  const add = (type, person, item, index) => {
    const at = instant(item.timestamp, item.date, item.bannedAt);
    if (!person.userId || !at) return;
    const reason = clean(item.reason);
    const message = clean(item.messageText || item.originalMessage);
    actions.push({
      id: stableId(type, person.userId, item.groupId, at, index), type, telegramId: String(person.userId), chatId: String(item.groupId ?? ''), groupName: clean(item.groupName),
      moderatorId: item.adminId || item.bannedById ? String(item.adminId || item.bannedById) : null, source: SOURCES[item.type] ?? 'manual',
      // A restrição de entrada não foi punição pelo que a pessoa escreveu.
      reason: [reason, message && item.type !== 'system' ? `Mensagem: ${message.slice(0, 500)}` : ''].filter(Boolean).join('\n').slice(0, 500).toWellFormed() || null,
      at,
    });
  };
  for (const person of list(ban?.users)) (person.bans ?? []).forEach((item, index) => add('ban', person, item, index));
  for (const person of list(mute?.users)) (person.mutes ?? []).forEach((item, index) => add('mute', person, item, index));
  for (const person of list(warn?.users)) {
    for (const group of list(person.warns)) (group.history ?? []).forEach((item, index) => add('warn', person, { ...item, groupId: group.groupId, groupName: group.groupName }, index));
  }
  return actions;
}

/** Um vínculo por pessoa e grupo: primeira e última entrada e quando as regras foram aceitas. */
function readMemberships({ welcome, livre }) {
  const found = new Map();
  const entry = (person, group) => {
    const key = `${person.userId}|${group.groupId}`;
    if (!found.has(key)) found.set(key, { telegramId: String(person.userId), chatId: String(group.groupId), dates: [], acceptedAt: null });
    return found.get(key);
  };
  for (const person of list(welcome?.users)) {
    for (const group of list(person.groups)) entry(person, group).dates.push(...(group.history ?? []).map((item) => instant(item.timestamp, item.date)));
  }
  for (const person of list(livre?.users)) {
    for (const group of list(person.groups)) {
      if (!group.permissionsGranted) continue;
      const link = entry(person, group);
      link.acceptedAt = instant(group.grantedAt, person.acceptedAt);
      link.dates.push(link.acceptedAt);
    }
  }
  return [...found.values()].map(({ dates, ...link }) => ({ ...link, dates: dates.filter(Boolean).sort() })).filter((link) => link.dates.length)
    .map(({ dates, ...link }) => ({ ...link, firstAt: dates[0], lastAt: dates.at(-1) }));
}

function readTickets(file) {
  return (file.tickets ?? []).filter((ticket) => ticket.ticketId && ticket.userId && instant(ticket.createdAt)).map((ticket) => ({
    id: String(ticket.ticketId).toLowerCase().slice(0, 8), telegramId: String(ticket.userId), type: ticket.type ?? 'adms', open: ticket.status === 'open',
    at: instant(ticket.createdAt), closedAt: ticket.status === 'open' ? null : instant(ticket.closedAt, ticket.resolvedAt, ticket.updatedAt, ticket.createdAt),
    messages: (ticket.conversation ?? []).filter((item) => clean(item?.message)).map((item) => ({
      telegramId: String(item.userId ?? ticket.userId), fromStaff: item.from !== 'user', text: clean(item.message), at: instant(item.timestamp, ticket.createdAt) })),
  }));
}

/** Endereços bloqueados, sem repetição e em minúsculas, como o bot compara. */
function readBlacklist(file) {
  const items = new Map();
  for (const item of file.blacklist ?? []) {
    const pattern = clean(item.url).toLowerCase();
    if (pattern && pattern.length <= 500 && !items.has(pattern)) items.set(pattern, { pattern, reason: clean(item.reason) || null, at: instant(item.timestamp, item.addedAt) ?? new Date().toISOString() });
  }
  return [...items.values()];
}

/** Cadastra quem falta, com a data do primeiro registro antigo, para não contar como gente nova. */
async function ensurePeople(client, people, names) {
  const rows = [...people].map(([id, at]) => ({ id: stableId('user', id), telegram: id, at, data: names.get(id) ?? {} }));
  const created = await client.query(
    `WITH missing AS (
       SELECT x.* FROM jsonb_to_recordset($1::jsonb) AS x(id UUID, telegram TEXT, at TIMESTAMPTZ, data JSONB)
       WHERE NOT EXISTS (SELECT 1 FROM iam.tb_user_identity i WHERE i.provider = 'telegram' AND i.provider_user_id = x.telegram)
     ), users AS (
       INSERT INTO iam.tb_user (id_user, fk_id_role, created_at, metadata)
       SELECT m.id, r.id_role, m.at, '{"imported_from": "guardaoi"}'::jsonb FROM missing m CROSS JOIN (SELECT id_role FROM iam.tb_role WHERE is_default LIMIT 1) r RETURNING id_user
     )
     INSERT INTO iam.tb_user_identity (fk_id_user, provider, provider_user_id, provider_data, created_at)
     SELECT m.id, 'telegram', m.telegram, m.data, m.at FROM missing m JOIN users u ON u.id_user = m.id`, [JSON.stringify(rows)]);
  return created.rowCount;
}

const PERSON = (column) => `(SELECT i.fk_id_user FROM iam.tb_user_identity i WHERE i.provider = 'telegram' AND i.provider_user_id = ${column})`;
const GROUP = `LEFT JOIN community.tb_comunidade c ON c.platform = 'telegram' AND c.platform_id = x."chatId"`;

async function importHistory(client, files, names) {
  const actions = readPunishments(files);
  const links = readMemberships(files);
  const known = new Set((await client.query(`SELECT platform_id FROM community.tb_comunidade WHERE platform = 'telegram'`)).rows.map((row) => row.platform_id));
  const kept = links.filter((link) => known.has(link.chatId));
  const people = new Map();
  for (const { telegramId, at } of [...actions, ...kept.map((link) => ({ telegramId: link.telegramId, at: link.firstAt }))]) {
    if (!people.has(telegramId) || at < people.get(telegramId)) people.set(telegramId, at);
  }
  const created = await ensurePeople(client, people, names);
  // Punição de um grupo que não está no cadastro: sem grupo ela pareceria valer em todos, então o nome vai no motivo.
  const inserted = await client.query(
    `INSERT INTO community.tb_moderation_action (id_action, fk_id_comunidade, fk_id_user, fk_id_moderator, fk_id_bot, type, source, reason, status, is_legacy, created_at)
     SELECT x.id, c.id_comunidade, ${PERSON('x."telegramId"')}, ${PERSON('x."moderatorId"')}, '${BOT}', x.type, x.source,
            CASE WHEN c.id_comunidade IS NULL THEN concat_ws(E'\n', x.reason, 'Grupo: ' || x."groupName") ELSE x.reason END, 'expired', TRUE, x.at
     FROM jsonb_to_recordset($1::jsonb) AS x(id UUID, type TEXT, "telegramId" TEXT, "chatId" TEXT, "groupName" TEXT, "moderatorId" TEXT, source TEXT, reason TEXT, at TIMESTAMPTZ) ${GROUP}
     ON CONFLICT (id_action) DO NOTHING RETURNING type`, [JSON.stringify(actions)]);
  // Quem já tem vínculo mantém a situação atual; só faltando é que a data de aceite antiga entra.
  const memberships = await client.query(
    `INSERT INTO community.tb_comunidade_member AS m (fk_id_user, fk_id_comunidade, registered_by_bot, registration_action, rules_accepted_at, last_interaction_at, created_at)
     SELECT ${PERSON('x."telegramId"')}, c.id_comunidade, '${BOT}', 'join', x."acceptedAt", x."lastAt", x."firstAt"
     FROM jsonb_to_recordset($1::jsonb) AS x("telegramId" TEXT, "chatId" TEXT, "acceptedAt" TIMESTAMPTZ, "firstAt" TIMESTAMPTZ, "lastAt" TIMESTAMPTZ)
     JOIN community.tb_comunidade c ON c.platform = 'telegram' AND c.platform_id = x."chatId"
     ON CONFLICT (fk_id_user, fk_id_comunidade) DO UPDATE
     SET rules_accepted_at = COALESCE(m.rules_accepted_at, EXCLUDED.rules_accepted_at), created_at = LEAST(m.created_at, EXCLUDED.created_at)
     WHERE (m.rules_accepted_at IS NULL AND EXCLUDED.rules_accepted_at IS NOT NULL) OR EXCLUDED.created_at < m.created_at
     RETURNING (xmax = 0) AS created`, [JSON.stringify(kept)]);
  const total = (type) => inserted.rows.filter((row) => row.type === type).length;
  return {
    pessoasCadastradas: created, banimentos: total('ban'), silenciamentos: total('mute'), advertencias: total('warn'), punicoesJaImportadas: actions.length - inserted.rowCount,
    vinculosNovos: memberships.rows.filter((row) => row.created).length, vinculosCompletados: memberships.rows.filter((row) => !row.created).length,
    vinculosSemGrupoCadastrado: links.length - kept.length,
  };
}

async function importTickets(client, file, names) {
  const tickets = readTickets(file);
  const people = new Map();
  for (const { telegramId, at } of tickets) if (!people.has(telegramId) || at < people.get(telegramId)) people.set(telegramId, at);
  const created = await ensurePeople(client, people, names);
  // Só um atendimento aberto por pessoa: fica o mais recente, e nenhum se ela já tem outro aberto na plataforma.
  const inserted = await client.query(
    `INSERT INTO community.tb_ticket (id_ticket, fk_id_user, fk_type, fk_id_bot, status, closed_at, created_at)
     SELECT y.id, y.person, COALESCE((SELECT code FROM community.tb_ticket_type WHERE code = y.type), 'adms'), '${BOT}', CASE WHEN y.keep THEN 'open' ELSE 'closed' END,
            CASE WHEN NOT y.keep THEN COALESCE(y."closedAt", y.at) END, y.at
     FROM (SELECT x.*, ${PERSON('x."telegramId"')} AS person,
                  x.open AND ROW_NUMBER() OVER (PARTITION BY x."telegramId", x.open ORDER BY x.at DESC) = 1
                  AND NOT EXISTS (SELECT 1 FROM community.tb_ticket t WHERE t.status <> 'closed' AND t.fk_id_user = ${PERSON('x."telegramId"')}) AS keep
           FROM jsonb_to_recordset($1::jsonb) AS x(id TEXT, "telegramId" TEXT, type TEXT, open BOOLEAN, at TIMESTAMPTZ, "closedAt" TIMESTAMPTZ)) y
     ON CONFLICT (id_ticket) DO NOTHING RETURNING id_ticket AS id, status`, [JSON.stringify(tickets)]);
  // As conversas só entram junto com o atendimento: quem já foi importado não recebe as mesmas mensagens de novo.
  const fresh = new Set(inserted.rows.map((row) => row.id));
  const messages = tickets.filter((ticket) => fresh.has(ticket.id)).flatMap((ticket) => ticket.messages.map((message) => ({ ...message, ticket: ticket.id })));
  await client.query(
    `INSERT INTO community.tb_ticket_message (fk_id_ticket, fk_id_author, from_staff, text, created_at)
     SELECT x.ticket, ${PERSON('x."telegramId"')}, x."fromStaff", x.text, x.at
     FROM jsonb_to_recordset($1::jsonb) AS x(ticket TEXT, "telegramId" TEXT, "fromStaff" BOOLEAN, text TEXT, at TIMESTAMPTZ) ORDER BY x.at`, [JSON.stringify(messages)]);
  return {
    pessoasCadastradas: created, novos: fresh.size, abertos: inserted.rows.filter((row) => row.status === 'open').length, mensagens: messages.length, jaImportados: tickets.length - fresh.size,
  };
}

async function importBlacklist(client, file) {
  const items = readBlacklist(file);
  const inserted = await client.query(
    `INSERT INTO community.tb_blacklist_item (kind, pattern, reason, created_at)
     SELECT 'url', x.pattern, x.reason, x.at FROM jsonb_to_recordset($1::jsonb) AS x(pattern TEXT, reason TEXT, at TIMESTAMPTZ)
     ON CONFLICT ON CONSTRAINT uk_blacklist_pattern DO NOTHING`, [JSON.stringify(items)]);
  return { novos: inserted.rowCount, mantidos: items.length - inserted.rowCount };
}

async function importExtras(client, { extras, skipped }, overwrite, log) {
  const result = { novos: 0, atualizados: 0, mantidos: 0 };
  for (const { keyword, text, mediaType, fileId, createdBy } of extras) {
    const existing = await client.query(
      'SELECT text IS NOT DISTINCT FROM $2 AND telegram_file_id IS NOT DISTINCT FROM $3 AS same FROM community.tb_message_extra WHERE keyword = $1 AND fk_id_comunidade IS NULL',
      [keyword, text, fileId]);
    if (existing.rows[0] && (existing.rows[0].same || !overwrite)) {
      result.mantidos++;
      if (!existing.rows[0].same) log(`  #${keyword}: já existe com outro conteúdo, mantido`);
      continue;
    }
    result[existing.rows[0] ? 'atualizados' : 'novos']++;
    await client.query(
      `INSERT INTO community.tb_message_extra (keyword, text, media_type, telegram_file_id, fk_id_created_by)
       VALUES ($1, $2, $3, $4, (SELECT fk_id_user FROM iam.tb_user_identity WHERE provider = 'telegram' AND provider_user_id = $5))
       ON CONFLICT (fk_id_comunidade, keyword) DO UPDATE
       SET text = EXCLUDED.text, media_type = EXCLUDED.media_type, telegram_file_id = EXCLUDED.telegram_file_id, updated_at = NOW()`,
      [keyword, text, mediaType, fileId, createdBy]);
  }
  for (const item of skipped) log(`  #${item.keyword}: não importado (${item.reason})`);
  return { ...result, ignorados: skipped.length };
}

async function importNames(client, names) {
  const missing = await client.query(
    `SELECT provider_user_id AS id FROM iam.tb_user_identity WHERE provider = 'telegram' AND NULLIF(BTRIM(provider_data->>'first_name'), '') IS NULL`);
  let filled = 0;
  for (const { id } of missing.rows) {
    const name = names.get(id);
    if (!name) continue;
    // O que já se sabe da pessoa prevalece sobre o registro antigo.
    await client.query(
      `UPDATE iam.tb_user_identity SET provider_data = $2::jsonb || jsonb_strip_nulls(provider_data) || jsonb_build_object('first_name', $2::jsonb->>'first_name'), updated_at = NOW()
       WHERE provider = 'telegram' AND provider_user_id = $1`, [id, JSON.stringify(name)]);
    filled++;
  }
  return { semNome: missing.rows.length, preenchidos: filled };
}

async function importChannels(client, channels) {
  let created = 0;
  for (const { purpose, chatId, threadId } of channels) {
    created += (await client.query(
      `INSERT INTO bot_engine.tb_bot_channel (fk_id_bot, purpose, chat_id, thread_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
      [BOT, purpose, chatId, threadId])).rowCount;
  }
  return { novos: created, mantidos: channels.length - created };
}

/** Executa numa transação só. Sem `apply`, desfaz tudo no fim e devolve o que teria acontecido. */
async function run(client, folder, { parts = DEFAULT_PARTS, apply = false, overwrite = false, log = () => undefined } = {}) {
  const read = (name) => JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8'));
  const report = {};
  const allNames = () => {
    const names = new Map();
    for (const file of fs.readdirSync(folder).filter((name) => name.endsWith('.json') && name !== 'config.json')) collectNames(read(file), names);
    return names;
  };
  await client.query('BEGIN');
  try {
    if (parts.includes('extras')) report.extras = await importExtras(client, readExtras(read('extra.json')), overwrite, log);
    if (parts.includes('nomes')) report.nomes = await importNames(client, allNames());
    if (parts.includes('canais')) report.canais = await importChannels(client, readChannels(read('config.json')));
    if (parts.includes('historico')) {
      report.historico = await importHistory(client, { ban: read('ban.json'), mute: read('mute.json'), warn: read('warn.json'), welcome: read('welcome.json'), livre: read('livre.json') }, allNames());
    }
    if (parts.includes('atendimento')) report.atendimento = await importTickets(client, read('atendimento.json'), allNames());
    if (parts.includes('bloqueios')) report.bloqueios = await importBlacklist(client, read('blackList.json'));
    await client.query(apply ? 'COMMIT' : 'ROLLBACK');
    return report;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

async function main() {
  const { connection } = require('./schema.cjs');
  const option = (name) => process.argv.find((item) => item.startsWith(`--${name}=`))?.slice(name.length + 3);
  const parts = option('only')?.split(',') ?? DEFAULT_PARTS;
  const unknown = parts.filter((part) => !PARTS.includes(part));
  if (unknown.length) throw new Error(`Parte desconhecida: ${unknown.join(', ')}. Use ${PARTS.join(', ')}.`);
  const confirm = option('confirm');
  if (confirm && confirm !== connection.database) throw new Error(`--confirm=${confirm} não corresponde ao banco configurado.`);
  const folder = option('folder') ?? path.resolve(__dirname, '../../../legacy/guardaOiBot/database');

  const client = new Client(connection);
  await client.connect();
  try {
    const report = await run(client, folder, { parts, apply: Boolean(confirm), overwrite: process.argv.includes('--overwrite'), log: console.log });
    console.log(JSON.stringify(report, null, 2));
    console.log(confirm ? `Gravado em "${connection.database}" (${connection.host}).`
      : `Nada foi gravado. Para gravar em "${connection.database}" (${connection.host}): --confirm=${connection.database}`);
    if (confirm && parts.some((part) => ['extras', 'canais', 'bloqueios'].includes(part))) console.log('O gateway guarda extras, canais e bloqueios em cache: a mudança pode levar até 1 hora.');
  } finally {
    await client.end();
  }
}

module.exports = { collectNames, readChannels, readExtras, readMemberships, readPunishments, readTickets, run, toHtml };

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
