'use strict';

// Traz os cards do FortCards antigo: o número, a origem e o preço de cada skin. Nenhum dado de pessoa é lido.
//   npm run db:import-fortcards                         simula e mostra o relatório
//   npm run db:import-fortcards -- --confirm=<DB_NAME>  grava
// Antes, aplique as migrações e carregue o catálogo (db:import-cosmetics): nome, raridade, temporada e arte vêm dele. Pode ser repetido:
// um card que já existe não muda, então o que foi conferido no painel é preservado. --pasta=<caminho> lê outra cópia do bot antigo.
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');

const SOURCES = new Set(['itemshop', 'battlepass', 'smallpass', 'crew', 'startpack', 'cash', 'savetheworld', 'playstation', 'xbox', 'switch', 'mobile', 'twitch', 'nvidia', 'intel']);

/** O preço só existe no arquivo de cada skin, e alguns deles estão vazios. */
function readPrice(folder, gameId) {
  try {
    const { item } = JSON.parse(fs.readFileSync(path.join(folder, 'database', 'iditens', `${gameId}.json`), 'utf8'));
    return Number.isInteger(item?.price) && item.price > 0 ? item.price : null;
  } catch {
    return null;
  }
}

function readCards(book, priceOf = () => null) {
  const cards = []; const rejected = []; const seen = new Set();
  for (const [gameId, item] of Object.entries(book.itens ?? {})) {
    const id = Number(item?.idCard);
    const reason = !Number.isInteger(id) || id < 1 ? 'número inválido' : seen.has(id) ? 'número repetido' : !SOURCES.has(item.type) ? `origem desconhecida (${item.type})` : null;
    if (reason) { rejected.push({ gameId, reason }); continue; }
    seen.add(id);
    cards.push({ id, game_id: gameId, source: item.type, price: priceOf(gameId) });
  }
  return { cards, rejected };
}

const RECORD = 'jsonb_to_recordset($1::jsonb) AS x(id int, game_id text, source text, price int)';

/** Skins com arte já saem liberadas; as sem arte ficam pendentes para conferência no painel. */
async function run(client, cards) {
  const values = [JSON.stringify(cards)];
  const missing = await client.query(
    `SELECT x.game_id AS "gameId" FROM ${RECORD} WHERE NOT EXISTS (SELECT 1 FROM cosmetics.tb_cosmetic c WHERE LOWER(c.game_id) = LOWER(x.game_id)) ORDER BY x.id`, values);
  const written = await client.query(
    `INSERT INTO gamification.tb_fortcards_card (id_card, fk_id_cosmetic, source, status, price)
     SELECT DISTINCT ON (c.id_cosmetic) x.id, c.id_cosmetic, x.source, CASE WHEN COALESCE(c.featured_url, c.icon_url) IS NULL THEN 'pending' ELSE 'available' END, x.price
     FROM ${RECORD} JOIN cosmetics.tb_cosmetic c ON LOWER(c.game_id) = LOWER(x.game_id) ORDER BY c.id_cosmetic, x.id
     ON CONFLICT DO NOTHING RETURNING status`, values);
  const conflicts = await client.query(
    `SELECT x.id, x.game_id AS "gameId" FROM ${RECORD} JOIN cosmetics.tb_cosmetic c ON LOWER(c.game_id) = LOWER(x.game_id)
     WHERE NOT EXISTS (SELECT 1 FROM gamification.tb_fortcards_card k WHERE k.id_card = x.id AND k.fk_id_cosmetic = c.id_cosmetic) ORDER BY x.id`, values);
  const pending = written.rows.filter((row) => row.status === 'pending').length;
  return { inserted: written.rowCount, pending, missing: missing.rows.map((row) => row.gameId), conflicts: conflicts.rows };
}

async function main() {
  const { connection } = require('./schema.cjs');
  const option = (name) => process.argv.find((item) => item.startsWith(`--${name}=`))?.slice(name.length + 3);
  const folder = option('pasta') ?? path.resolve(__dirname, '../../../legacy/fortCards');
  const confirm = option('confirm');
  if (confirm && confirm !== connection.database) throw new Error(`--confirm=${confirm} não corresponde ao banco configurado.`);
  const { cards, rejected } = readCards(JSON.parse(fs.readFileSync(path.join(folder, 'database', 'cardsBook.json'), 'utf8')), (gameId) => readPrice(folder, gameId));
  const client = new Client(connection);
  await client.connect();
  try {
    await client.query('BEGIN');
    const { missing, conflicts, ...summary } = await run(client, cards);
    await client.query(confirm ? 'COMMIT' : 'ROLLBACK');
    console.log({ cards: cards.length, ...summary, foraDoCatalogo: missing.length, comOutroNumero: conflicts.length, recusados: rejected.length });
    if (missing.length) console.log('Fora do catálogo de cosméticos (sem card):', missing.join(', '));
    if (conflicts.length) console.log('Já tinham card com outro número:', conflicts.map((row) => `${row.id} ${row.gameId}`).join(', '));
    if (rejected.length) console.log('Recusados:', rejected);
    if (!confirm) console.log(`Simulação: nada foi gravado. Para gravar em "${connection.database}" (${connection.host}): --confirm=${connection.database}`);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}

module.exports = { readCards, run };

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
