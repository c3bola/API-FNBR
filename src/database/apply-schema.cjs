'use strict';

// Recria TODOS os schemas a partir do zero. Apaga os dados existentes.
// Uso: npm run db:reset -- --confirm=<nome do banco>
const { Client } = require('pg');
const { SCHEMAS, connection, recreateSchemas } = require('./schema.cjs');

async function main() {
  const { database, host } = connection;
  if (!process.argv.includes(`--confirm=${database}`)) {
    throw new Error(`Isto apaga todos os dados de "${database}" em ${host}. Para continuar: npm run db:reset -- --confirm=${database}`);
  }
  const client = new Client(connection);
  await client.connect();
  try {
    await client.query('BEGIN');
    // Criados pelas migrações, fora de SCHEMAS para que db:import-legacy os preserve.
    await client.query('DROP SCHEMA IF EXISTS audit, metrics CASCADE');
    await recreateSchemas(client, SCHEMAS);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
