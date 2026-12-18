'use strict';

const fs = require('node:fs');

const ESCAPES = { 0: '\0', b: '\b', n: '\n', r: '\r', t: '\t', Z: '\x1a' };

/** Lê os valores de um INSERT a partir da posição logo depois de VALUES. */
function* readTuples(sql, position) {
  let at = position;
  for (;;) {
    while (sql[at] !== '(') {
      if (at >= sql.length || sql[at] === ';') return;
      at += 1;
    }
    const row = [];
    do {
      at += 1;
      if (sql[at] === "'") {
        let text = '';
        for (at += 1; ; at += 1) {
          const char = sql[at];
          if (char === undefined) throw new Error('Texto sem fim: o dump está truncado.');
          if (char === '\\') {
            at += 1;
            text += ESCAPES[sql[at]] ?? sql[at];
          } else if (char === "'") {
            if (sql[at + 1] !== "'") break;
            at += 1;
            text += "'";
          } else text += char;
        }
        row.push(text);
        at += 1;
      } else {
        const start = at;
        while (sql[at] !== ',' && sql[at] !== ')') {
          if (at >= sql.length) throw new Error('Linha sem fim: o dump está truncado.');
          at += 1;
        }
        const raw = sql.slice(start, at).trim();
        if (raw.startsWith('_binary')) throw new Error('Colunas binárias não são suportadas.');
        row.push(raw === 'NULL' ? null : raw); // Números ficam como texto: ids do Telegram não perdem precisão.
      }
    } while (sql[at] === ',');
    yield row;
  }
}

/** Devolve { tabela: [linhas] } de um arquivo do mysqldump, com as colunas do CREATE TABLE. */
function readMysqlDump(file) {
  const sql = fs.readFileSync(file, 'utf8');
  if (!/^-- Dump completed/m.test(sql.slice(-500))) throw new Error(`${file}: o dump não chegou ao fim. Exporte de novo.`);
  const tables = {};
  for (const [, name, body] of sql.matchAll(/^CREATE TABLE `(\w+)` \(\r?\n([\s\S]*?)^\) /gm)) {
    tables[name] = { columns: [...body.matchAll(/^\s+`(\w+)`/gm)].map((match) => match[1]), rows: [] };
  }
  for (const match of sql.matchAll(/^INSERT INTO `(\w+)`(?: \(([^)]*)\))? VALUES\s*/gm)) {
    const table = tables[match[1]];
    const columns = match[2] ? match[2].split(',').map((column) => column.replace(/[`\s]/g, '')) : table.columns;
    for (const values of readTuples(sql, match.index + match[0].length)) {
      if (values.length !== columns.length) throw new Error(`${match[1]}: linha com ${values.length} valores para ${columns.length} colunas.`);
      table.rows.push(Object.fromEntries(columns.map((column, index) => [column, values[index]])));
    }
  }
  return Object.fromEntries(Object.entries(tables).map(([name, table]) => [name, table.rows]));
}

/** SET NAMES utf8 é o utf8mb3 do MySQL: emojis de 4 bytes foram trocados por "?" na exportação. */
function lostEmojis(file) {
  return /SET NAMES utf8(mb3)?\W/.test(fs.readFileSync(file, 'utf8').slice(0, 5000));
}

module.exports = { readMysqlDump, lostEmojis };
