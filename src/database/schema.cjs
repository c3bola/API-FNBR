'use strict';

const fs = require('node:fs');
const path = require('node:path');
const dotenv = require('dotenv');

dotenv.config({ path: path.join(__dirname, '..', '.env') });

// A ordem segue as chaves estrangeiras entre schemas.
const SCHEMAS = ['iam', 'community', 'bot_engine', 'economy', 'gamification', 'cosmetics', 'fnbrawards', 'fortnite_replay'];

const connection = {
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number.parseInt(process.env.DB_PORT || '5432', 10),
  user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD || 'postgres',
  database: process.env.DB_NAME || 'fnbr_community',
};

/** Apaga e recria cada schema. Chame dentro de uma transação: se um arquivo falhar, o banco fica como estava. */
async function recreateSchemas(client, schemas) {
  for (const schema of schemas) {
    try {
      await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await client.query(fs.readFileSync(path.join(__dirname, `${schema}.sql`), 'utf8'));
    } catch (error) {
      throw new Error(`${schema}.sql: ${error.message}`, { cause: error });
    }
    console.log(`Schema ${schema} recriado`);
  }
  for (const name of migrationFiles()) await client.query(readMigration(name));
}

/** Alterações posteriores aos arquivos base, em ordem. São repetíveis e valem para bancos novos e existentes. */
const MIGRATIONS = path.join(__dirname, 'migrations');
const migrationFiles = () => fs.readdirSync(MIGRATIONS).filter((name) => name.endsWith('.sql')).sort();
const readMigration = (name) => fs.readFileSync(path.join(MIGRATIONS, name), 'utf8');

module.exports = { SCHEMAS, connection, migrationFiles, readMigration, recreateSchemas };
