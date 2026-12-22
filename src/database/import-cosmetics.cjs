'use strict';

// Carrega o catálogo exportado da Fortnite-API em `cosmetics`. Guarda só metadados e endereços: nenhuma imagem é baixada.
//   npm run db:import-cosmetics                         simula e mostra o relatório
//   npm run db:import-cosmetics -- --confirm=<DB_NAME>  grava em lotes; se parar no meio, execute de novo
// Pode ser repetido: a mesma carga não duplica nem altera nada. Um arquivo em outro idioma (o atual é pt-BR) troca nomes e
// descrições, inclusive de tipos, raridades, séries e conjuntos; os códigos continuam os mesmos, então nada muda de lugar. Nada é apagado e o sorteio diário não é tocado.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');

const BATCH = 1000;
const FAMILIES = { br: 'br', tracks: 'track', instruments: 'instrument', cars: 'car', lego: 'lego', legoKits: 'lego_kit', beans: 'bean' };
/** O que já tem coluna própria. O resto vai inteiro para `attributes`. */
const MAPPED = new Set(['id', 'name', 'title', 'description', 'type', 'rarity', 'series', 'set', 'introduction', 'images', 'albumArt', 'added', 'cosmeticId']);

const isUrl = (value) => typeof value === 'string' && /^https:\/\/\S+$/.test(value);
const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);

function readCatalog(data) {
  const names = new Map();
  for (const items of Object.values(data)) if (Array.isArray(items)) for (const item of items) if (text(item.name) && !names.has(item.id)) names.set(item.id, text(item.name));
  const rows = []; const rejected = []; const report = {}; const seen = new Set();
  for (const [list, items] of Object.entries(data)) {
    const family = FAMILIES[list];
    if (!family) { rejected.push({ id: list, reason: 'família desconhecida' }); continue; }
    const count = { itens: 0, urls: 0, semImagem: 0, semPai: 0 };
    for (const item of items) {
      const id = text(item?.id);
      // A versão LEGO não tem nome próprio: usa o da skin original.
      const name = text(item?.name) ?? text(item?.title) ?? names.get(item?.cosmeticId) ?? null;
      const reason = !id || id.length > 100 ? 'id inválido' : seen.has(id) ? 'id repetido' : !name ? 'sem nome' : name.length > 150 ? 'nome longo demais' : null;
      if (reason) { rejected.push({ id: String(id), reason }); continue; }
      seen.add(id);
      const images = Object.entries({ ...item.images, ...(item.albumArt ? { albumArt: item.albumArt } : {}) }).filter(([, url]) => isUrl(url)).map(([role, url]) => ({ role, url }));
      const url = (...roles) => images.find((image) => roles.includes(image.role))?.url ?? null;
      count.itens++; count.urls += images.length;
      if (!images.length) count.semImagem++;
      if (item.cosmeticId && !names.has(item.cosmeticId)) count.semPai++;
      const { introduction: intro, type, rarity, series, set } = item;
      rows.push({
        game_id: id, name, family, description: text(item.description), added_at: item.added ?? null, parent: text(item.cosmeticId),
        type: type?.value ?? null, type_backend: type?.backendValue ?? null, type_name: type?.displayValue ?? null,
        rarity: rarity?.value ?? null, rarity_backend: rarity?.backendValue ?? null, rarity_name: rarity?.displayValue ?? null,
        series: series ? series.backendValue ?? series.value : null, series_name: series?.value ?? null, series_colors: series?.colors ?? null,
        set: set ? set.backendValue ?? set.value : null, set_name: set?.value ?? null,
        chapter: Number(intro?.chapter) || null, season: text(intro?.season), intro_order: Number(intro?.backendValue) || null,
        icon_url: url('icon', 'large', 'albumArt'), small_icon_url: url('smallIcon', 'small'), featured_url: url('featured', 'wide'), images,
        attributes: Object.fromEntries(Object.entries(item).filter(([key, value]) => !MAPPED.has(key) && value !== null && value !== undefined)),
      });
    }
    report[list] = count;
  }
  return { rows, rejected, report };
}

const RECORD = `jsonb_to_recordset($1::jsonb) AS x(game_id text, name text, family text, description text, added_at timestamptz, parent text,
  type text, type_backend text, type_name text, rarity text, rarity_backend text, rarity_name text, series text, series_name text, series_colors text[],
  "set" text, set_name text, chapter smallint, season text, intro_order smallint, icon_url text, small_icon_url text, featured_url text, images jsonb, attributes jsonb)`;

async function writeBatch(client, rows) {
  const batch = [JSON.stringify(rows)];
  await client.query(`INSERT INTO cosmetics.tb_cosmetic_type (fk_id_family, code, backend_value, display_name)
    SELECT DISTINCT ON (f.id_family, x.type) f.id_family, x.type, x.type_backend, x.type_name FROM ${RECORD} JOIN cosmetics.tb_cosmetic_family f ON f.code = x.family
    WHERE x.type IS NOT NULL
    ON CONFLICT (fk_id_family, code) DO UPDATE SET display_name = EXCLUDED.display_name WHERE tb_cosmetic_type.display_name IS DISTINCT FROM EXCLUDED.display_name`, batch);
  await client.query(`INSERT INTO cosmetics.tb_cosmetic_rarity (code, backend_value, display_name)
    SELECT DISTINCT ON (x.rarity, x.rarity_backend) x.rarity, x.rarity_backend, x.rarity_name FROM ${RECORD} WHERE x.rarity IS NOT NULL
    ON CONFLICT (code, backend_value) DO UPDATE SET display_name = EXCLUDED.display_name WHERE tb_cosmetic_rarity.display_name IS DISTINCT FROM EXCLUDED.display_name`, batch);
  await client.query(`INSERT INTO cosmetics.tb_cosmetic_series (code, name, colors)
    SELECT DISTINCT ON (x.series) x.series, x.series_name, x.series_colors FROM ${RECORD} WHERE x.series IS NOT NULL
    ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, colors = EXCLUDED.colors
    WHERE (tb_cosmetic_series.name, tb_cosmetic_series.colors) IS DISTINCT FROM (EXCLUDED.name, EXCLUDED.colors)`, batch);
  await client.query(`INSERT INTO cosmetics.tb_cosmetic_set (code, name)
    SELECT DISTINCT ON (x."set") x."set", x.set_name FROM ${RECORD} WHERE x."set" IS NOT NULL
    ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name WHERE tb_cosmetic_set.name IS DISTINCT FROM EXCLUDED.name`, batch);
  const columns = ['name', 'description', 'added_at', 'fk_id_family', 'fk_id_type', 'fk_id_rarity', 'fk_id_series', 'fk_id_set', 'intro_chapter', 'intro_season', 'intro_order',
    'icon_url', 'small_icon_url', 'featured_url', 'attributes'];
  const written = await client.query(
    `INSERT INTO cosmetics.tb_cosmetic AS c (game_id, ${columns.join(', ')})
     SELECT x.game_id, x.name, x.description, x.added_at, f.id_family, t.id_type, r.id_rarity, s.id_series, e.id_set, x.chapter, x.season, x.intro_order,
            x.icon_url, x.small_icon_url, x.featured_url, x.attributes
     FROM ${RECORD} JOIN cosmetics.tb_cosmetic_family f ON f.code = x.family
     LEFT JOIN cosmetics.tb_cosmetic_type t ON t.fk_id_family = f.id_family AND t.code = x.type
     LEFT JOIN cosmetics.tb_cosmetic_rarity r ON r.code = x.rarity AND r.backend_value = x.rarity_backend
     LEFT JOIN cosmetics.tb_cosmetic_series s ON s.code = x.series
     LEFT JOIN cosmetics.tb_cosmetic_set e ON e.code = x."set"
     ON CONFLICT (game_id) DO UPDATE SET ${columns.map((name) => `${name} = EXCLUDED.${name}`).join(', ')}, updated_at = NOW()
     WHERE (${columns.map((name) => `c.${name}`).join(', ')}) IS DISTINCT FROM (${columns.map((name) => `EXCLUDED.${name}`).join(', ')})
     RETURNING (xmax = 0) AS inserted`, batch);
  await client.query(
    `INSERT INTO cosmetics.tb_cosmetic_image AS i (fk_id_cosmetic, role, url)
     SELECT c.id_cosmetic, image.role, image.url FROM ${RECORD} JOIN cosmetics.tb_cosmetic c ON c.game_id = x.game_id
     CROSS JOIN LATERAL jsonb_to_recordset(x.images) AS image(role text, url text)
     ON CONFLICT (fk_id_cosmetic, role) DO UPDATE SET url = EXCLUDED.url WHERE i.url <> EXCLUDED.url`, batch);
  const inserted = written.rows.filter((row) => row.inserted).length;
  return { inserted, updated: written.rowCount - inserted };
}

/** Cada lote é uma transação. `failAt` existe para os testes simularem uma queda no meio. */
async function run(client, content, { log = () => undefined, batch = BATCH, failAt } = {}) {
  const { rows, rejected, report } = readCatalog(JSON.parse(content).data);
  const hash = crypto.createHash('sha256').update(content).digest('hex');
  const started = await client.query(
    `INSERT INTO cosmetics.tb_cosmetic_import (source, file_hash, total) VALUES ('fortnite-api', $1, $2)
     ON CONFLICT (source, file_hash) DO UPDATE SET total = EXCLUDED.total RETURNING *`, [hash, rows.length]);
  const { id_import: id, processed } = started.rows[0];
  const summary = { inserted: 0, updated: 0, resumedFrom: processed };
  for (let index = processed; index < rows.length; index += batch) {
    if (failAt !== undefined && index >= failAt) throw new Error('Interrompido.');
    const part = rows.slice(index, index + batch);
    await client.query('BEGIN');
    try {
      const { inserted, updated } = await writeBatch(client, part);
      await client.query(
        'UPDATE cosmetics.tb_cosmetic_import SET processed = $2, inserted = inserted + $3, updated = updated + $4 WHERE id_import = $1', [id, index + part.length, inserted, updated]);
      await client.query('COMMIT');
      summary.inserted += inserted; summary.updated += updated;
      log(`${index + part.length}/${rows.length}`);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  }
  // Só agora todos os itens originais existem.
  const children = rows.filter((row) => row.parent).map(({ game_id, parent }) => ({ game_id, parent }));
  const linked = await client.query(
    `UPDATE cosmetics.tb_cosmetic c SET fk_id_parent = p.id_cosmetic FROM jsonb_to_recordset($1::jsonb) AS x(game_id text, parent text)
     JOIN cosmetics.tb_cosmetic p ON p.game_id = x.parent WHERE c.game_id = x.game_id AND c.fk_id_parent IS DISTINCT FROM p.id_cosmetic`, [JSON.stringify(children)]);
  await client.query('UPDATE cosmetics.tb_cosmetic_import SET finished_at = COALESCE(finished_at, NOW()) WHERE id_import = $1', [id]);
  return { ...summary, linked: linked.rowCount, rejected, report };
}

async function main() {
  const { connection } = require('./schema.cjs');
  const option = (name) => process.argv.find((item) => item.startsWith(`--${name}=`))?.slice(name.length + 3);
  const file = option('file') ?? path.resolve(__dirname, '../../../legacy/all-cosmetics.json');
  const content = fs.readFileSync(file, 'utf8');
  const confirm = option('confirm');
  if (!confirm) {
    const { rows, rejected, report } = readCatalog(JSON.parse(content).data);
    console.table(report);
    console.log(`${rows.length} cosméticos prontos, ${rejected.length} recusados.`, rejected.slice(0, 20));
    return console.log(`Nada foi gravado. Para gravar em "${connection.database}" (${connection.host}): --confirm=${connection.database}`);
  }
  if (confirm !== connection.database) throw new Error(`--confirm=${confirm} não corresponde ao banco configurado.`);
  const client = new Client(connection);
  await client.connect();
  try {
    const { report, rejected, ...summary } = await run(client, content, { log: console.log });
    console.table(report);
    console.log(summary, `${rejected.length} recusados`, rejected.slice(0, 20));
  } finally {
    await client.end();
  }
}

module.exports = { readCatalog, run };

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
