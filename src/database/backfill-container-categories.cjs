// Classifica os baús dos replays processados antes de container_category existir. Pode ser repetido.
// Uso, depois de npm run build: node database/backfill-container-categories.cjs [--apply]
const { classifyContainerLabel } = require('../dist/modules/replays/container-classifier.js');
const { pool } = require('../dist/infra/database/postgres.config.js');

const APPLY = process.argv.includes('--apply');
const batchArgument = process.argv.find((argument) => argument.startsWith('--batch-size='));
const batchSize = batchArgument ? Number(batchArgument.slice('--batch-size='.length)) : 1000;

if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 10000) {
  throw new Error('--batch-size must be an integer from 1 to 10000.');
}

async function backfill() {
  let processed = 0;
  let updated = 0;
  let lastId = '0';
  const unclassified = new Map();
  const sampleIds = [];

  try {
    while (true) {
      const result = await pool.query(
        `SELECT id::text AS id, container_label
         FROM fortnite_replay.container_interaction
         WHERE container_category IS NULL
           AND id > $2::bigint
         ORDER BY container_interaction.id
         LIMIT $1`,
        [batchSize, lastId],
      );
      if (result.rows.length === 0) break;
      lastId = result.rows[result.rows.length - 1].id;

      const ids = [];
      const kinds = [];
      const categories = [];
      for (const row of result.rows) {
        const classification = classifyContainerLabel(row.container_label);
        ids.push(row.id);
        kinds.push(classification.interactionKind);
        categories.push(classification.category);
        if (classification.category === 'unclassified') {
          const label = row.container_label ?? '(null)';
          unclassified.set(label, (unclassified.get(label) ?? 0) + 1);
          if (sampleIds.length < 100) sampleIds.push(row.id);
        }
      }

      if (APPLY) {
        await pool.query(
          `UPDATE fortnite_replay.container_interaction AS interaction
           SET container_category = classified.category,
               interaction_kind = COALESCE(interaction.interaction_kind, classified.interaction_kind)
           FROM unnest($1::bigint[], $2::text[], $3::text[])
             AS classified(id, interaction_kind, category)
           WHERE interaction.id = classified.id
             AND interaction.container_category IS NULL`,
          [ids, kinds, categories],
        );
        updated += result.rowCount ?? 0;
      }
      processed += result.rows.length;
      console.log(`${APPLY ? 'Updated' : 'Would update'} ${processed} unclassified rows.`);
    }

    console.log(JSON.stringify({
      mode: APPLY ? 'apply' : 'dry-run',
      processed,
      updated,
      unclassified_labels: Object.fromEntries(unclassified),
      unclassified_sample_ids: sampleIds,
    }, null, 2));
  } finally {
    await pool.end();
  }
}

backfill().catch((error) => {
  console.error('Container category backfill failed.', error);
  process.exitCode = 1;
});
