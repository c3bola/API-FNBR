// Requer o banco local descartável dos outros testes: CORE_TEST_DATABASE=<nome igual a DB_NAME>.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { readChannels, readExtras, run, toHtml } = require('../database/import-guardaoi.cjs');

const enabled = Boolean(process.env.CORE_TEST_DATABASE) && process.env.CORE_TEST_DATABASE === process.env.DB_NAME
  && ['127.0.0.1', 'localhost'].includes(process.env.DB_HOST);
const options = { skip: !enabled && 'CORE_TEST_DATABASE não configurado' };

const FILE = {
  extras: {
    '#Regras': { keyword: 'Regras', text: '😀 Leia <aqui>', entities: [{ type: 'text_link', offset: 3, length: 4, url: 'https://t.me/x' }], adminId: 1 },
    arte: { keyword: 'arte', photo: 'foto-1', caption: 'Oi {{user}}', captionEntities: [{ type: 'bold', offset: 0, length: 2 }] },
    voz: { keyword: 'voz', voice: 'voz-1' },
    'duas palavras': { keyword: 'duas palavras', text: 'x' },
    vazio: { keyword: 'vazio' },
  },
};

test('legacy extras keep formatting, media and variables, and report what cannot be imported', () => {
  const { extras, skipped } = readExtras(FILE);
  assert.deepEqual(extras.map(({ keyword, text, mediaType, fileId }) => [keyword, text, mediaType, fileId]), [
    ['regras', '😀 <a href="https://t.me/x">Leia</a> &lt;aqui&gt;', null, null], ['arte', '<b>Oi</b> {{user}}', 'photo', 'foto-1'], ['voz', null, 'voice', 'voz-1']]);
  assert.deepEqual(skipped.map((item) => item.keyword), ['duas palavras', 'vazio']);
  assert.equal(toHtml('a & b'), 'a &amp; b');
});

test('the import previews, adds once and never replaces what was edited in the panel', options, async () => {
  const { Client } = require('pg');
  const { connection } = require('../database/schema.cjs');
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'guardaoi-'));
  fs.writeFileSync(path.join(folder, 'extra.json'), JSON.stringify(FILE));
  const telegramId = String(Date.now());
  fs.writeFileSync(path.join(folder, 'welcome.json'), JSON.stringify({ users: { a: { userId: Number(telegramId), firstName: 'Nome Antigo' } } }));
  const client = new Client(connection);
  await client.connect();
  try {
    await client.query(`DELETE FROM community.tb_message_extra WHERE keyword IN ('regras', 'arte', 'voz')`);
    await client.query(
      `WITH u AS (INSERT INTO iam.tb_user (fk_id_role, metadata) SELECT id_role, '{}'::jsonb FROM iam.tb_role WHERE is_default RETURNING id_user)
       INSERT INTO iam.tb_user_identity (fk_id_user, provider, provider_user_id, provider_data) SELECT id_user, 'telegram', $1, '{}'::jsonb FROM u`, [telegramId]);
    const count = async () => (await client.query(`SELECT COUNT(*)::int AS n FROM community.tb_message_extra WHERE keyword IN ('regras', 'arte', 'voz')`)).rows[0].n;
    assert.equal((await run(client, folder)).extras.novos, 3);
    assert.equal(await count(), 0, 'a simulação não grava');
    const first = await run(client, folder, { apply: true });
    assert.deepEqual([first.extras.novos, first.nomes.preenchidos], [3, 1]);
    assert.equal((await client.query('SELECT name FROM iam.vw_user_profile WHERE telegram_id = $1', [telegramId])).rows[0].name, 'Nome Antigo');
    await client.query(`UPDATE community.tb_message_extra SET text = 'Editado' WHERE keyword = 'regras'`);
    assert.deepEqual((await run(client, folder, { apply: true })).extras, { novos: 0, atualizados: 0, mantidos: 3, ignorados: 2 });
    assert.equal((await client.query(`SELECT text FROM community.tb_message_extra WHERE keyword = 'regras'`)).rows[0].text, 'Editado');
  } finally {
    await client.query(`DELETE FROM community.tb_message_extra WHERE keyword IN ('regras', 'arte', 'voz')`);
    await client.end();
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test('the support group topics become ticket destinations', () => {
  const channels = readChannels({ community: { atendimento_fnbr: { id: -100, topic: { 1: { id: 3 }, 5: { id: 15 }, status: false } } } });
  assert.deepEqual(channels, [
    { purpose: 'ticket:adms', chatId: -100, threadId: null }, { purpose: 'ticket:denuncia', chatId: -100, threadId: 3 }, { purpose: 'ticket:divulgacao', chatId: -100, threadId: 15 }]);
});

test('the old history is kept as history, once, without touching what the platform already knows', options, async () => {
  const { Client } = require('pg');
  const { connection } = require('../database/schema.cjs');
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'guardaoi-'));
  const write = (name, value) => fs.writeFileSync(path.join(folder, name), JSON.stringify(value));
  const base = Date.now() * 10;
  const [known, banned, helped, group] = [base + 1, base + 2, base + 3, -(base + 4)];
  const at = Date.parse('2026-03-01T12:00:00Z');
  write('ban.json', { users: { [banned]: { userId: banned, firstName: 'Banido', bans: [
    { groupId: group, groupName: 'G', timestamp: at, reason: 'golpe', messageText: 'ganhe\u0000 já', type: 'manual', adminId: known },
    { groupId: -1, groupName: 'Fora do cadastro', timestamp: at + 1, reason: 'x', type: 'auto-detect-message' }] } } });
  write('mute.json', { users: { [banned]: { userId: banned, mutes: [{ type: 'system', groupId: group, timestamp: at, reason: 'Regras', messageText: 'oi' }] } } });
  write('warn.json', { users: { [known]: { userId: known, warns: { [group]: { groupId: group, groupName: 'G', history: [{ timestamp: at, reason: 'spam' }] } } } } });
  write('welcome.json', { users: { [known]: { userId: known, firstName: 'Conhecido', groups: { [group]: { groupId: group, history: [{ timestamp: at }] } } } } });
  write('livre.json', { users: { [known]: { userId: known, groups: { [group]: { groupId: group, permissionsGranted: true, grantedAt: '2026-03-02T12:00:00Z' } } } } });
  write('atendimento.json', { tickets: [
    { ticketId: 'ABCDEF01', userId: helped, firstName: 'Ajudado', type: 'duvida', status: 'open', createdAt: '2026-03-01T12:00:00Z', conversation: [{ from: 'user', userId: helped, message: 'socorro', timestamp: '2026-03-01T12:01:00Z' }] },
    { ticketId: 'ABCDEF02', userId: helped, type: 'elogio', status: 'open', createdAt: '2026-02-01T12:00:00Z', conversation: [] },
    { ticketId: 'ABCDEF03', userId: helped, status: 'resolved', createdAt: '2026-01-01T12:00:00Z', resolvedAt: '2026-01-02T12:00:00Z' }] });
  write('blackList.json', { blacklist: [{ url: 'HTTPS://Golpe.teste/', timestamp: at }, { url: 'https://golpe.teste/', timestamp: at }] });
  const client = new Client(connection);
  await client.connect();
  const parts = ['historico', 'atendimento', 'bloqueios'];
  try {
    const { rows: [person] } = await client.query(
      `WITH u AS (INSERT INTO iam.tb_user (fk_id_role, metadata) SELECT id_role, '{}'::jsonb FROM iam.tb_role WHERE is_default RETURNING id_user)
       INSERT INTO iam.tb_user_identity (fk_id_user, provider, provider_user_id, provider_data) SELECT id_user, 'telegram', $1, '{"first_name": "Nome Novo"}'::jsonb FROM u RETURNING fk_id_user AS id`, [String(known)]);
    const { rows: [community] } = await client.query(
      `INSERT INTO community.tb_comunidade (name, platform, platform_id, type, fk_id_mode) SELECT 'G', 'telegram', $1, 'supergroup', id_mode FROM community.tb_mode LIMIT 1 RETURNING id_comunidade AS id`, [String(group)]);
    await client.query(`INSERT INTO community.tb_comunidade_member (fk_id_user, fk_id_comunidade, status) VALUES ($1, $2, 'left')`, [person.id, community.id]);

    const preview = await run(client, folder, { parts });
    const first = await run(client, folder, { parts, apply: true });
    assert.deepEqual(first, preview, 'a simulação antecipa o resultado');
    assert.deepEqual(first, {
      historico: { pessoasCadastradas: 1, banimentos: 2, silenciamentos: 1, advertencias: 1, punicoesJaImportadas: 0, vinculosNovos: 0, vinculosCompletados: 1, vinculosSemGrupoCadastrado: 0 },
      atendimento: { pessoasCadastradas: 1, novos: 3, abertos: 1, mensagens: 1, jaImportados: 0 }, bloqueios: { novos: 1, mantidos: 0 },
    });
    const again = await run(client, folder, { parts, apply: true });
    assert.deepEqual([again.historico.punicoesJaImportadas, again.historico.vinculosCompletados, again.atendimento.jaImportados, again.atendimento.mensagens, again.bloqueios.novos], [4, 0, 3, 0, 0]);

    const { rows: actions } = await client.query(
      `SELECT a.type, a.source, a.reason, a.status, a.is_legacy, a.fk_id_moderator = $2 AS by_known FROM community.tb_moderation_action a JOIN iam.vw_user_profile p ON p.id_user = a.fk_id_user
       WHERE p.telegram_id = $1 ORDER BY a.type, a.created_at`, [banned, person.id]);
    assert.deepEqual(actions, [
      { type: 'ban', source: 'manual', reason: 'golpe\nMensagem: ganhe já', status: 'expired', is_legacy: true, by_known: true },
      { type: 'ban', source: 'auto-detection', reason: 'x\nGrupo: Fora do cadastro', status: 'expired', is_legacy: true, by_known: null },
      { type: 'mute', source: 'rules', reason: 'Regras', status: 'expired', is_legacy: true, by_known: null }]);
    const { rows: [link] } = await client.query('SELECT status, rules_accepted_at, created_at FROM community.tb_comunidade_member WHERE fk_id_user = $1', [person.id]);
    assert.deepEqual([link.status, link.rules_accepted_at.toISOString(), link.created_at.getTime()], ['left', '2026-03-02T12:00:00.000Z', at]);
    assert.equal((await client.query('SELECT name FROM iam.vw_user_profile WHERE id_user = $1', [person.id])).rows[0].name, 'Nome Novo');
    const { rows: tickets } = await client.query(`SELECT id_ticket AS id, fk_type AS type, status FROM community.tb_ticket WHERE id_ticket LIKE 'abcdef0%' ORDER BY 1`);
    assert.deepEqual(tickets, [
      { id: 'abcdef01', type: 'duvida', status: 'open' }, { id: 'abcdef02', type: 'elogio', status: 'closed' }, { id: 'abcdef03', type: 'adms', status: 'closed' }]);

    // O registro antigo pode ser usado para liberar a pessoa, desde que não haja punição mais nova.
    const { moderationService } = require('../dist/modules/moderation/moderation.service');
    const { rows: [old] } = await client.query(
      `SELECT a.id_action AS id, a.fk_id_user AS "userId" FROM community.tb_moderation_action a JOIN iam.vw_user_profile p ON p.id_user = a.fk_id_user WHERE p.telegram_id = $1 AND a.type = 'ban' AND a.fk_id_comunidade IS NOT NULL`, [banned]);
    await client.query(`INSERT INTO community.tb_moderation_action (fk_id_user, fk_id_comunidade, type) VALUES ($1, $2, 'ban')`, [old.userId, community.id]);
    await assert.rejects(moderationService.revokeFromPanel(old.userId, old.id, person.id), /mais recente/);
  } finally {
    await client.query('DELETE FROM iam.tb_user u USING iam.tb_user_identity i WHERE i.fk_id_user = u.id_user AND i.provider_user_id = ANY($1)', [[known, banned, helped].map(String)]);
    await client.query('DELETE FROM community.tb_comunidade WHERE platform_id = $1', [String(group)]);
    await client.query(`DELETE FROM community.tb_blacklist_item WHERE pattern = 'https://golpe.teste/'`);
    await require('../dist/infra/database/postgres.config').pool.end();
    await client.end();
    fs.rmSync(folder, { recursive: true, force: true });
  }
});
