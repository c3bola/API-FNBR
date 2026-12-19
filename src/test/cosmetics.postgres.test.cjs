// Requer o banco local descartável dos outros testes: CORE_TEST_DATABASE=<nome igual a DB_NAME>.
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { test } = require('node:test');
const { readCatalog, run } = require('../database/import-cosmetics.cjs');

const enabled = Boolean(process.env.CORE_TEST_DATABASE) && process.env.CORE_TEST_DATABASE === process.env.DB_NAME
  && ['127.0.0.1', 'localhost'].includes(process.env.DB_HOST);
const options = { skip: !enabled && 'CORE_TEST_DATABASE não configurado' };

const image = (name) => `https://example.com/${name}.png`;
const catalog = (skinName = 'Ana Teste') => JSON.stringify({ data: {
  lego: [{ id: 'Test_Lego', cosmeticId: 'Test_Skin', images: { small: image('ls'), large: image('ll') } }],
  br: [
    { id: 'Test_Skin', name: skinName, type: { value: 'outfit', displayValue: 'Outfit', backendValue: 'AthenaCharacter' }, rarity: { value: 'epic', displayValue: 'Epic', backendValue: 'EFortRarity::Epic' },
      images: { smallIcon: image('s'), icon: image('i'), featured: null, other: { a: image('x') } }, introduction: { chapter: '5', season: 'OG', backendValue: 28 }, searchTags: ['x'] },
    { id: 'Test_NoImage', name: 'Sem arte', images: {} },
    { id: 'Test_Skin', name: 'Repetida' },
  ],
  tracks: [{ id: 'Test_Track', title: 'Música', artist: 'Autor', albumArt: image('capa') }],
  beans: [{ id: 'Test_Bean', images: {} }],
} });

test('catalog rows keep the source metadata and report what cannot be imported', () => {
  const { rows, rejected, report } = readCatalog(JSON.parse(catalog()).data);
  assert.deepEqual(rejected, [{ id: 'Test_Skin', reason: 'id repetido' }, { id: 'Test_Bean', reason: 'sem nome' }]);
  const of = (id) => rows.find((row) => row.game_id === id);
  assert.deepEqual([of('Test_Lego').name, of('Test_Lego').parent, of('Test_Track').icon_url, of('Test_Track').attributes.artist], ['Ana Teste', 'Test_Skin', image('capa'), 'Autor']);
  assert.deepEqual(of('Test_Skin').images.map((item) => item.role), ['smallIcon', 'icon']);
  assert.deepEqual(report.br, { itens: 2, urls: 2, semImagem: 1, semPai: 0 });
});

test('the import resumes after a failure, never duplicates and is searchable in the panel', options, async () => {
  Object.assign(process.env, { NODE_ENV: 'development', JWT_SECRET: 'cosmetics-test', OPENAPI_VALIDATE_RESPONSES: '1' });
  const { pool } = require('../dist/infra/database/postgres.config.js');
  const client = await pool.connect();
  const server = require('../dist/apifnbr.js').default.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/v1`;
    await client.query(`DELETE FROM cosmetics.tb_cosmetic WHERE game_id LIKE 'Test_%'`);
    await client.query('DELETE FROM cosmetics.tb_cosmetic_import');
    await assert.rejects(run(client, catalog(), { batch: 1, failAt: 2 }), /Interrompido/);
    const resumed = await run(client, catalog(), { batch: 1 });
    assert.deepEqual([resumed.resumedFrom, resumed.inserted, resumed.linked], [2, 2, 1]);

    await client.query('DELETE FROM cosmetics.tb_cosmetic_import');
    const again = await run(client, catalog());
    assert.deepEqual([again.inserted, again.updated, again.linked], [0, 0, 0]);
    const renamed = await run(client, catalog('Bia Teste'));
    assert.deepEqual([renamed.inserted, renamed.updated], [0, 2]);

    const { token } = await (await fetch(`${base}/auth/mock`, { method: 'POST' })).json();
    const get = async (url) => (await fetch(base + url, { headers: { authorization: `Bearer ${token}` } })).json();
    const found = await get('/cosmetics?search=bia%20teste&family=lego');
    assert.deepEqual([found.pagination.total, found.data[0].gameId], [1, 'Test_Lego']);
    const detail = await get(`/cosmetics/${found.data[0].id}`);
    assert.deepEqual([detail.parent.name, detail.images.length], ['Bia Teste', 2]);
    assert.equal((await get('/cosmetics?search=sem%20arte&image=without')).pagination.total, 1);
    assert.equal((await get('/cosmetics?search=sem%20arte&image=with')).pagination.total, 0);
    assert.ok((await get('/cosmetics/filters')).importedAt);
    assert.equal((await fetch(`${base}/cosmetics`)).status, 401);
  } finally {
    await client.query(`DELETE FROM cosmetics.tb_cosmetic WHERE game_id LIKE 'Test_%'`);
    client.release();
    server.close();
    await pool.end();
  }
});
