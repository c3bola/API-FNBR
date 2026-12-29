'use strict';

// Devolve a origem dos cards do FortCards marcados por engano com outra (por padrão, Intel). Número, id, situação e álbuns não mudam.
// Uso, depois de `npm run build` e `npm run db:migrate`:
//   npm run db:recover-origins                          só mostra o que faria e grava o relatório em CSV
//   npm run db:recover-origins -- --confirm=<banco>     grava
//   --origem=<origem>    a origem errada (intel)
//   --backup=<banco>     um backup de antes do engano, restaurado em OUTRO banco do mesmo servidor: vale mais que as outras fontes
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');
const { connection } = require('./schema.cjs');
const { pool } = require('../dist/infra/database/postgres.config.js');
const { planRecovery, recoverSources } = require('../dist/modules/fortcards/fortcards.recover.js');
const { SOURCES } = require('../dist/modules/fortcards/fortcards.config.js');

const option = (name) => process.argv.find((item) => item.startsWith(`--${name}=`))?.slice(name.length + 3);
const EVIDENCE = { backup: 'backup', drawing: 'última imagem do card', catalog: 'catálogo ou loja', unproven: 'presumida, fica para conferir' };
const count = (items, key) => Object.entries(Object.groupBy(items, key)).map(([name, list]) => ({ name, cards: list.length })).sort((a, b) => b.cards - a.cards);
const print = (title, rows) => console.log(`\n${title}\n${rows.map(({ name, cards }) => `  ${String(cards).padStart(5)}  ${name}`).join('\n')}`);

/** Pelo cosmético, e não pelo número: a numeração mudou uma vez. */
async function readBackup(database) {
  if (database === connection.database) throw new Error('Restaure o backup em outro banco, nunca por cima do atual.');
  const client = new Client({ ...connection, database });
  await client.connect();
  try {
    const { rows } = await client.query(
      'SELECT fk_id_cosmetic AS id, source, is_auto AS "isAuto", needs_review AS "needsReview" FROM gamification.tb_fortcards_card');
    return new Map(rows.map(({ id, ...card }) => [id, card]));
  } finally {
    await client.end();
  }
}

async function main() {
  const wrong = option('origem') ?? 'intel';
  if (!SOURCES[wrong]) throw new Error(`Origem desconhecida: ${wrong}. Use uma destas: ${Object.keys(SOURCES).join(', ')}.`);
  const confirm = option('confirm');
  if (confirm !== undefined && confirm !== connection.database) throw new Error(`O banco configurado é "${connection.database}": use --confirm=${connection.database}.`);
  const backup = option('backup');
  const cards = await planRecovery(wrong, backup ? await readBackup(backup) : undefined);
  console.log(`${cards.length} card(s) com a origem "${SOURCES[wrong]}" a recuperar em "${connection.database}" (${connection.host}).`);
  if (!cards.length) return;
  print('Quando foram mudados:', count(cards, (card) => card.changedAt.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })));
  print('Origem que voltam a ter:', count(cards, (card) => SOURCES[card.source]));
  print('De onde veio a resposta:', count(cards, (card) => EVIDENCE[card.evidence]));
  console.log(`\n${cards.filter((card) => card.needsReview).length} ficam em "Conferir origem" no painel.`);
  const file = path.resolve(`origens-${connection.database}-${Date.now()}.csv`);
  const cell = (value) => `"${String(value).replaceAll('"', '""')}"`;
  fs.writeFileSync(file, `\uFEFF${[['card', 'nome', 'origem', 'conferir', 'fonte'], ...cards.map((card) => [card.id, card.name, SOURCES[card.source], card.needsReview ? 'sim' : 'não', EVIDENCE[card.evidence]])]
    .map((row) => row.map(cell).join(';')).join('\r\n')}`);
  console.log(`Relatório: ${file}`);
  if (confirm === undefined) return console.log(`\nNada foi gravado. Para gravar: npm run db:recover-origins -- --confirm=${connection.database}`);
  console.log(`\n${await recoverSources(wrong, cards)} card(s) recuperado(s). A mudança está no histórico do painel e pode ser desfeita lá.`);
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; }).finally(() => pool.end());
