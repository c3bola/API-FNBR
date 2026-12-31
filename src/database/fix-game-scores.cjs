'use strict';

// Corrige o placar das corridas feitas na revisão 4 do motor, em que o voo, a fúria e os multiplicadores davam placar demais.
// Cada corrida é refeita com os mesmos toques e a mesma pista: só a conta muda. Metros, moedas, elementais e prêmios continuam iguais.
// Uso, depois de `npm run build` e `npm run db:migrate`:
//   npm run db:fix-game-scores                          só mostra o que faria e grava a lista em CSV
//   npm run db:fix-game-scores -- --confirm=<banco>     grava, numa transação
// Repetir não corrige de novo: o placar de antes fica em `original_score`. O que espera a equipe continua esperando, com o placar certo.
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');
const { connection } = require('./schema.cjs');
const { simulate } = require('./game-scores-r4/engine.cjs');

const REVISION = 4;
const NOTE = 'Placar corrigido: o voo e os multiplicadores davam pontos demais.';
const REWARDS = { scorePerPoint: 50, maxPointsPerRun: 150, maxPointsPerDay: 300 };
const day = (date) => new Date(date.getTime() - 3 * 3_600_000).toISOString().slice(0, 10);

/** O que muda: as corridas, com os limites do dia refeitos na ordem em que aconteceram, e o saldo de cada pessoa. */
async function plan(client, isMigrated) {
  const { rows: runs } = await client.query(
    `SELECT r.id_run AS id, r.fk_id_user AS "userId", COALESCE(p.name, '?') AS name, r.fk_game AS game, r.engine_revision AS revision, r.status, r.seed::float8 AS seed, r.inputs, r.ticks, r.rivals, r.score, r.points,
            r.finished_at AS "finishedAt", k.rules, g.config->'rewards' AS rewards, ${isMigrated ? 'r.original_score IS NOT NULL' : 'FALSE'} AS "isFixed", r.fk_launch IS NOT NULL AS "hasChat"
     FROM gamification.tb_game_run r JOIN gamification.tb_game_rules k ON k.hash = r.fk_rules JOIN gamification.tb_game g ON g.code = r.fk_game LEFT JOIN iam.vw_user_profile p ON p.id_user = r.fk_id_user
     WHERE r.status IN ('approved', 'review', 'erased') AND r.finished_at >= (SELECT MIN(finished_at) - INTERVAL '1 day' FROM gamification.tb_game_run WHERE engine_revision = $1) ORDER BY r.finished_at, r.id_run`, [REVISION]);
  const { rows: ghosts } = await client.query('SELECT id_run AS id, seed::float8 AS seed, path FROM gamification.tb_game_ghost WHERE id_run = ANY($1::uuid[])', [[...new Set(runs.flatMap(({ rivals }) => rivals))]]);
  const byId = new Map(ghosts.map((ghost) => [ghost.id, ghost]));
  const [changes, skipped, days, balances] = [[], [], new Map(), new Map()];
  for (const run of runs) {
    const key = `${run.userId}:${day(run.finishedAt)}`;
    const earned = days.get(key) ?? 0;
    let points = run.points;
    if (run.revision === REVISION && !run.isFixed && run.status !== 'erased') {
      const rivals = run.rivals.map((id) => byId.get(id));
      if (!run.inputs || rivals.some((rival) => !rival)) skipped.push(run); else {
        const result = simulate(run.rules, run.seed, run.inputs, run.ticks, rivals).result();
        const rewards = { ...REWARDS, ...run.rewards };
        points = Math.max(0, Math.min(Math.floor(result.score / rewards.scorePerPoint), rewards.maxPointsPerRun, rewards.maxPointsPerDay - earned));
        if (result.score !== run.score || points !== run.points) {
          changes.push({ ...run, after: result, newPoints: points });
          if (run.status === 'approved') balances.set(run.userId, (balances.get(run.userId) ?? 0) + points - run.points);
        }
      }
    }
    days.set(key, earned + points);
  }
  const { rows: people } = await client.query('SELECT p.fk_id_user AS "userId", p.points, COALESCE(v.name, \'?\') AS name FROM gamification.tb_game_player p LEFT JOIN iam.vw_user_profile v ON v.id_user = p.fk_id_user WHERE p.fk_id_user = ANY($1::uuid[])',
    [[...balances.keys()]]);
  return { changes, skipped, people: people.map((person) => ({ ...person, change: balances.get(person.userId) })) };
}

async function main() {
  const confirm = process.argv.find((item) => item.startsWith('--confirm='))?.slice(10);
  if (confirm !== undefined && confirm !== connection.database) throw new Error(`O banco configurado é "${connection.database}": use --confirm=${connection.database}.`);
  const client = new Client(connection);
  await client.connect();
  try {
    await client.query('BEGIN');
    const isMigrated = Boolean((await client.query(`SELECT 1 FROM information_schema.columns WHERE table_schema = 'gamification' AND table_name = 'tb_game_run' AND column_name = 'original_score'`)).rowCount);
    if (confirm && !isMigrated) throw new Error('Rode antes a migração: npm run db:migrate.');
    // Ninguém começa, termina ou compra enquanto a conta é refeita.
    if (confirm) await client.query('LOCK TABLE gamification.tb_game_run, gamification.tb_game_player IN SHARE ROW EXCLUSIVE MODE');
    const { changes, skipped, people } = await plan(client, isMigrated);
    console.log(`${changes.length} corrida(s) a corrigir em "${connection.database}" (${connection.host}).`);
    if (skipped.length) console.log(`${skipped.length} sem os toques ou sem o rival guardado: ficam como estão.`);
    if (!changes.length) return;
    const table = [...changes].sort((a, b) => b.score - a.score).map((run) => ({ pessoa: run.name, situação: run.status === 'review' ? 'esperando a equipe' : 'aprovada', metros: run.after.metres, 'placar antes': run.score, 'placar depois': run.after.score, 'pontos antes': run.points, 'pontos depois': run.newPoints }));
    console.table(table);
    console.table(people.map(({ name, points, change }) => ({ pessoa: name, 'saldo antes': points, 'saldo depois': points + change })));
    const file = path.resolve(`placares-${connection.database}-${Date.now()}.csv`);
    const cell = (value) => `"${String(value).replaceAll('"', '""')}"`;
    fs.writeFileSync(file, `\uFEFF${[['id', ...Object.keys(table[0])], ...[...changes].sort((a, b) => b.score - a.score).map(({ id }, index) => [id, ...Object.values(table[index])])].map((row) => row.map(cell).join(';')).join('\r\n')}`);
    console.log(`Lista: ${file}`);
    // Quem já gastou o que não devia ter ganho precisa de uma decisão da equipe: aqui nada é tirado de ninguém.
    const short = people.filter(({ points, change }) => points + change < 0);
    if (short.length) throw new Error(`Nada foi gravado: ${short.map(({ name, points, change }) => `${name} ficaria com ${points + change}`).join(', ')}. Decida primeiro o que fazer com o que foi comprado.`);
    console.log('Ninguém gastou os pontos que saem: não há nada a retirar de inventário nenhum.');
    if (!confirm) return console.log(`\nNada foi gravado. Para gravar: npm run db:fix-game-scores -- --confirm=${connection.database}`);
    for (const { id, after, newPoints, status, hasChat } of changes) {
      // O placar do Telegram é refeito pela API, que lê `score_next_at`.
      await client.query(
        `UPDATE gamification.tb_game_run SET original_score = score, original_points = points, score = $2, haul = $3, style = $4, points = $5, note = $6, score_next_at = CASE WHEN $7 THEN NOW() ELSE score_next_at END, score_attempts = 0 WHERE id_run = $1`,
        [id, after.score, after.haul, after.style, newPoints, NOTE, hasChat && status === 'approved']);
    }
    for (const { userId, change } of people) await client.query('UPDATE gamification.tb_game_player SET points = points + $2 WHERE fk_id_user = $1', [userId, change]);
    await client.query('COMMIT');
    console.log(`\n${changes.length} corrida(s) corrigida(s). O placar do Telegram é atualizado pela API em até um minuto.`);
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    await client.end();
  }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
