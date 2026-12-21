// O teste de banco requer um banco local descartável criado por `npm run db:reset`, e desfaz tudo no fim:
// CORE_TEST_DATABASE=<nome igual a DB_NAME> node --test test/import-legacy.test.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { Client } = require('pg');
const { readMysqlDump, lostEmojis } = require('../database/mysql-dump.cjs');
const { importLegacy, subscriptionPeriods, drawDate } = require('../database/import-legacy.cjs');
const { SCHEMAS, connection, recreateSchemas } = require('../database/schema.cjs');

const enabled = Boolean(process.env.CORE_TEST_DATABASE)
  && process.env.CORE_TEST_DATABASE === process.env.DB_NAME
  && ['127.0.0.1', 'localhost'].includes(process.env.DB_HOST);

function dump(t, sql) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'dump-'));
  t.after(() => fs.rmSync(folder, { recursive: true }));
  const file = path.join(folder, 'dump.sql');
  fs.writeFileSync(file, sql);
  return file;
}

test('reads mysqldump rows, escapes and large ids', (t) => {
  const file = dump(t, `/*!50503 SET NAMES utf8mb4 */;
CREATE TABLE \`tb_chat\` (
  \`id\` bigint NOT NULL,
  \`name\` text,
  PRIMARY KEY (\`id\`)
) ENGINE=InnoDB;
INSERT INTO \`tb_chat\` VALUES (-1001234567890123456,'It\\'s (a), \\"test\\"; 🎮\\nok'),(2,NULL);
CREATE TABLE \`tb_empty\` (
  \`id\` int
) ENGINE=InnoDB;
-- Dump completed on 2026-12-17
`);
  assert.deepEqual(readMysqlDump(file), { tb_chat: [{ id: '-1001234567890123456', name: 'It\'s (a), "test"; 🎮\nok' }, { id: '2', name: null }], tb_empty: [] });
  assert.equal(lostEmojis(file), false);
});

test('rejects truncated dumps and detects the export that loses emojis', (t) => {
  const file = dump(t, '/*!50503 SET NAMES utf8 */;\nCREATE TABLE `a` (\n  `id` int\n) ENGINE=InnoDB;\nINSERT INTO `a` VALUES (1),(');
  assert.throws(() => readMysqlDump(file), /não chegou ao fim/);
  assert.equal(lostEmojis(file), true);
});

const payment = (id, startDate, endDate, statusSubscription) => ({ idSubscription: String(id), startDate, endDate, statusSubscription, updatedAt: `${startDate} 10:00:00` });

test('joins continuous renewals and keeps gaps and cancellations apart', () => {
  const periods = subscriptionPeriods([
    payment(3, '2026-03-02', '2026-04-01', 'cancelled'), payment(1, '2026-01-01', '2026-01-31', 'expired'), payment(2, '2026-01-31', '2026-03-02', 'expired'),
    payment(4, '2026-04-01', '2026-05-01', 'expired'), payment(5, '2026-08-01', '2026-09-01', 'active'), payment(6, '2026-10-01', '2026-11-01', 'active'),
  ]);
  assert.deepEqual(periods.map((period) => [period.start, period.end, period.status, period.payments.length]), [
    ['2026-01-01', '2026-04-01', 'cancelled', 3], ['2026-04-01', '2026-05-01', 'expired', 1], ['2026-08-01', '2026-11-01', 'active', 2],
  ]);
});

test('ignores draw dates typed before the giveaway existed', () => {
  const raffle = { createdAt: '2025-12-31 10:00:00', performedAt: '2026-01-06 11:00:00' };
  assert.equal(drawDate('05/01/2026', raffle), '2026-01-05T00:00:00-03:00');
  assert.equal(drawDate('05/01/2025', raffle), '2026-01-06 11:00:00+00');
  assert.equal(drawDate(undefined, raffle), '2026-01-06 11:00:00+00');
});

test('imports both dumps into the current structure', { skip: !enabled && 'CORE_TEST_DATABASE não configurado' }, async (t) => {
  const client = new Client(connection);
  await client.connect();
  t.after(async () => {
    await client.query('ROLLBACK');
    await client.end();
  });
  await client.query('BEGIN');
  await recreateSchemas(client, SCHEMAS.filter((schema) => schema !== 'fortnite_replay'));

  const at = '2026-01-10 12:00:00';
  const variant = { summon_cost: '10', drop_chance: '5.00', location: null, telegram_file_id: null, is_active: '1', updated_at: at };
  const community = {
    tb_user: [{ id_user: '11', fk_id_profile: '4' }, { id_user: '12', fk_id_profile: '1' }],
    tb_data_user: [
      { fk_id_user: '11', fk_id_metadata: '1', value: 'Ana', created_at: at }, { fk_id_user: '12', fk_id_metadata: '3', value: '@bia', created_at: at }],
    tb_bot_groups: [
      { group_id: '-100777', group_name: 'Grupo', status: '1', total_commands_used: '3', created_at: at },
      { group_id: '99', group_name: 'Conversa', status: '1', total_commands_used: '0', created_at: at }],
    tb_elemental_category: [
      { id_elemental_category: '1', code: 'basico', name: 'Básico', display_order: '1', is_active: '1' },
      { id_elemental_category: '2', code: 'dourado', name: 'Dourado', display_order: '2', is_active: '0' },
      { id_elemental_category: '9', code: 'gema', name: 'Gema', display_order: '3', is_active: '0' }],
    tb_elemental_season: [
      { id_season: '1', code: 'C1', name: 'Um', chapter: '1', season_number: '1', is_current: '0', created_at: '2026-01-01 12:00:00' },
      { id_season: '2', code: 'C2', name: 'Dois', chapter: '1', season_number: '2', is_current: '1', created_at: at }],
    tb_elemental_sprite: [{ id_elemental_sprite: '5', slug: 'agua', name: 'Água', description: '', display_order: '1', is_active: '1', updated_at: at }],
    tb_elemental_variant: [
      { ...variant, id_elemental_variant: '50', fk_id_sprite: '5', fk_id_category: '1', fk_id_rarity: '3', image: 'elementais/agua.png' },
      { ...variant, id_elemental_variant: '51', fk_id_sprite: '5', fk_id_category: '9', fk_id_rarity: '1', image: 'FILE_ID' },
      { ...variant, id_elemental_variant: '52', fk_id_sprite: '5', fk_id_category: '2', fk_id_rarity: '3', image: 'elementais/agua_dourado.png' }],
    tb_elemental_season_variant: [
      { fk_id_season: '1', fk_id_variant: '50', is_active: '0', activated_at: at }, { fk_id_season: '2', fk_id_variant: '50', is_active: '1', activated_at: at },
      { fk_id_season: '2', fk_id_variant: '51', is_active: '1', activated_at: at }, { fk_id_season: '2', fk_id_variant: '52', is_active: '1', activated_at: at }],
    tb_elemental_collection: [
      { fk_id_user: '11', fk_id_variant: '50', fk_id_season: '0', is_dominated: '1', marked_at: at },
      { fk_id_user: '12', fk_id_variant: '51', fk_id_season: '2', is_dominated: '0', marked_at: at },
      { fk_id_user: '404', fk_id_variant: '50', fk_id_season: '2', is_dominated: '0', marked_at: at }],
    tb_desconhecida: [{ id: '1' }],
  };
  const giveaways = {
    tbUser: [{ idUser: '12', fkIdPerfilUser: '2', createdAt: at }, { idUser: '13', fkIdPerfilUser: '4', createdAt: at }],
    tbMetadataUser: [{ fkIdUser: '12', fkIdMetadata: '1', valueMetadata: 'Bia Souza' }, { fkIdUser: '13', fkIdMetadata: '1', valueMetadata: 'Caio' }],
    tbGroup: [{ idGroup: '-100888', nameGroup: 'Clubinho', requiresSubscription: '1', statusGroup: '1', createdAt: at }],
    tbSubscription: [{
      ...payment(7, '2026-01-01', '2026-01-31', 'expired'), fkIdUser: '13', fkIdGroup: '-100888', amountPaid: '3.00', monthsPaid: '1', paymentMethod: 'PIX',
      fileIdSubscription: 'R', createdAt: at,
    }],
    tbRafflesDetails: [{
      idRafflesDetails: 'raffle_321', fkIdGroup: '-100888', numWinners: '1', participantCount: '9', statusRaffles: 'drawn', prizeDescription: 'Skin', prizeCost: '8.50',
      fileIdRaffles: null, createdAt: at, performedAt: at,
    }],
    tbRaffles: ['12', '13'].map((id, index) => ({
      idRaffles: String(index + 1), fkIdUser: id, fkIdRafflesDetails: 'raffle_321', isWinner: '1', winPosition: '1', createdAt: at })),
  };
  const { notes } = await importLegacy(client, community, giveaways, { pixKey: 'c3bolete@gmail.com' });
  const all = async (sql) => (await client.query({ text: sql, rowMode: 'array' })).rows;

  assert.deepEqual(
    await all(`SELECT telegram_id::int, name, username, is_admin FROM iam.vw_user_profile WHERE telegram_id IN (11, 12, 13) ORDER BY 1`),
    [[11, 'Ana', null, false], [12, 'Bia Souza', 'bia', false], [13, 'Caio', null, false]]);
  assert.deepEqual(await all('SELECT platform_id, is_vip FROM community.tb_comunidade ORDER BY 1'), [['-100777', false], ['-100888', true]]);
  assert.deepEqual(await all('SELECT fk_id_bot, role FROM bot_engine.tb_bot_admin ORDER BY 1'), [['fortme', 'admin'], ['sorteio', 'admin']]);
  assert.deepEqual(await all('SELECT id_elemental_variant, rarity FROM gamification.tb_elemental_variant ORDER BY 1'), [[50, 'raro'], [51, 'comum'], [52, 'raro']]);
  assert.deepEqual(await all('SELECT id_elemental_variant, telegram_file_id FROM gamification.tb_elemental_variant ORDER BY 1'), [[50, null], [51, 'FILE_ID'], [52, null]]);
  assert.deepEqual( // Encerrada: tudo visível. Atual: Dourado ativado; outra categoria desligada continua oculta.
    await all('SELECT fk_id_season, fk_id_variant, is_available FROM gamification.tb_elemental_season_variant ORDER BY 1, 2'),
    [[1, 50, true], [2, 50, true], [2, 51, false], [2, 52, true]]);
  assert.deepEqual( // Temporada 0 vai apenas para a primeira temporada, sem duplicar na temporada seguinte
    await all('SELECT fk_id_season, fk_id_variant, is_dominated FROM gamification.tb_elemental_collection ORDER BY 1, 2'), [[1, 50, true], [2, 51, false]]);
  assert.deepEqual(await all('SELECT pix_key FROM economy.tb_cash_config'), [['c3bolete@gmail.com']]);
  assert.deepEqual(
    await all(`SELECT s.status, s.access_revoked_at IS NOT NULL, t.amount_paid FROM economy.tb_subscription s
               JOIN economy.tb_subscription_transaction t ON t.fk_id_subscription = s.id_subscription`), [['expired', true, '3.00']]);
  assert.deepEqual(await all('SELECT title, num_winners, telegram_message_id, requires_subscription FROM economy.tb_giveaway'), [['Skin', 2, '321', true]]);
  assert.deepEqual(await all('SELECT win_position FROM economy.tb_giveaway_participant ORDER BY 1'), [[1], [2]]);
  assert.ok(notes.some((note) => note.includes('tb_desconhecida')), 'tabelas sem mapeamento são avisadas');
  assert.ok(notes.some((note) => note.startsWith('1x marcação de usuário')), 'linhas ignoradas são contadas');

  // As sequências continuam dos ids importados.
  await client.query(`INSERT INTO gamification.tb_elemental_sprite (slug, name) VALUES ('novo', 'Novo')`);
  await client.query(`INSERT INTO economy.tb_giveaway (fk_id_comunidade, title) SELECT id_comunidade, 'Novo' FROM community.tb_comunidade LIMIT 1`);
  assert.deepEqual(await all('SELECT MAX(number) FROM economy.tb_giveaway'), [[2]]);
});
