'use strict';

// Traz do GuardaOi antigo o que não estava nos dumps SQL: os extras (#palavra) e os nomes das pessoas.
// Uso: npm run db:import-guardaoi                               mostra o que faria, sem gravar
//      npm run db:import-guardaoi -- --confirm=<banco>          grava
//      npm run db:import-guardaoi -- --only=extras,canais ...   escolhe as partes: extras, nomes, canais
// Só acrescenta: um extra que já existe no banco é mantido (use --overwrite para trocar pelo antigo) e um nome só é
// preenchido quando falta. "canais" fica fora do padrão porque, com destino configurado, o bot passa a publicar os logs.
// O relatório mostra apenas contagens e palavras-chave; textos e dados pessoais não são impressos.
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');

const BOT = 'guardaoi';
const DEFAULT_PARTS = ['extras', 'nomes'];
const PARTS = [...DEFAULT_PARTS, 'canais'];
/** Ordem em que o bot antigo escolhia a mídia. */
const MEDIA = ['photo', 'video', 'animation', 'document', 'audio', 'voice', 'sticker'];
const KEYWORD = /^[\p{L}\p{N}_-]{1,50}$/u;
/** Tópicos do grupo de logs antigo, pela posição fixa que cada um tinha na configuração. */
const LOG_TOPICS = {
  2: 'log:boas-vindas', 3: 'log:ban', 4: 'log:liberacao', 5: 'log:warn', 6: 'log:mute', 7: 'log:deteccao',
  8: 'log:erro', 9: 'log:configuracao', 10: 'log:rotinas', 11: 'log:divulgacao',
};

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
  const { logs, rules } = config.community ?? {};
  const channels = [];
  if (rules?.id) channels.push({ purpose: 'rules', chatId: rules.id, threadId: null });
  if (logs?.id) {
    for (const [position, purpose] of Object.entries(LOG_TOPICS)) {
      const topic = logs.topic?.[position];
      if (topic?.id) channels.push({ purpose, chatId: logs.id, threadId: topic.id });
    }
  }
  return channels;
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
  await client.query('BEGIN');
  try {
    if (parts.includes('extras')) report.extras = await importExtras(client, readExtras(read('extra.json')), overwrite, log);
    if (parts.includes('nomes')) {
      const names = new Map();
      for (const file of fs.readdirSync(folder).filter((name) => name.endsWith('.json') && name !== 'config.json')) collectNames(read(file), names);
      report.nomes = await importNames(client, names);
    }
    if (parts.includes('canais')) report.canais = await importChannels(client, readChannels(read('config.json')));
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
    if (confirm && parts.some((part) => part !== 'nomes')) console.log('O gateway guarda extras e canais em cache: a mudança aparece em até 5 minutos.');
  } finally {
    await client.end();
  }
}

module.exports = { collectNames, readChannels, readExtras, run, toHtml };

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
