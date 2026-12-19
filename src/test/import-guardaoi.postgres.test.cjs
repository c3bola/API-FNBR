// Requer o banco local descartável dos outros testes: CORE_TEST_DATABASE=<nome igual a DB_NAME>.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { readExtras, run, toHtml } = require('../database/import-guardaoi.cjs');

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
