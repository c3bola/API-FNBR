'use strict';

// Aplica as migrações aditivas de database/migrations num banco que já tem dados.
// Uso: npm run db:migrate                         lista o que falta
//      npm run db:migrate -- --confirm=<banco>    aplica
// Cada arquivo roda numa transação e é registrado em public.tb_schema_migration. Em instalações novas, schema.cjs já
// aplica todas depois dos arquivos base; como são repetíveis, rodar de novo não muda nada.
const { Client } = require('pg');
const { connection, migrationFiles, readMigration } = require('./schema.cjs');

async function main() {
  const { database, host } = connection;
  const apply = process.argv.includes(`--confirm=${database}`);
  const client = new Client(connection);
  await client.connect();
  try {
    const exists = (await client.query(`SELECT TO_REGCLASS('public.tb_schema_migration') IS NOT NULL AS ok`)).rows[0].ok;
    const done = new Set(exists ? (await client.query('SELECT name FROM public.tb_schema_migration')).rows.map((row) => row.name) : []);
    const pending = migrationFiles().filter((name) => !done.has(name));
    if (!pending.length) return console.log(`Nenhuma migração pendente em "${database}" (${host}).`);
    if (!apply) {
      console.log(`Pendentes em "${database}" (${host}):\n${pending.map((name) => `  ${name}`).join('\n')}\nPara aplicar: npm run db:migrate -- --confirm=${database}`);
      return;
    }
    for (const name of pending) {
      await client.query('BEGIN');
      try {
        await client.query(`SELECT pg_advisory_xact_lock(hashtext('fnbr_schema_migration'))`);
        await client.query(`CREATE TABLE IF NOT EXISTS public.tb_schema_migration (name VARCHAR(150) PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
        await client.query(`SET LOCAL lock_timeout = '10s'`);
        await client.query(readMigration(name));
        await client.query('INSERT INTO public.tb_schema_migration (name) VALUES ($1)', [name]);
        await client.query('COMMIT');
        console.log(`Aplicada: ${name}`);
      } catch (error) {
        await client.query('ROLLBACK');
        throw new Error(`${name}: ${error.message}`, { cause: error });
      }
    }
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
