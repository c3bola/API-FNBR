const assert = require('node:assert/strict');
const { test } = require('node:test');
const { classifyContainerLabel } = require('../dist/modules/replays/container-classifier.js');

test('classifies known exact classes and generated actor suffixes', () => {
  assert.deepEqual(classifyContainerLabel('Tiered_Chest_Athena_C'), {
    category: 'standard_chest',
    interactionKind: 'container',
  });
  assert.deepEqual(classifyContainerLabel('Tiered_Chest_Athena_C_f16cc50f5c3b5be8_11'), {
    category: 'standard_chest',
    interactionKind: 'container',
  });
  assert.deepEqual(classifyContainerLabel('BGA_LootCannon_StandardChest_Pirate_C'), {
    category: 'loot_cannon',
    interactionKind: 'loot_cannon',
  });
  assert.equal(classifyContainerLabel('B_Athena_BuriedChest_Chest_C').category, 'buried_chest');
  assert.equal(classifyContainerLabel('AlwaysSpawn_RareChest_C').category, 'rare_chest');
  assert.equal(classifyContainerLabel('B_TieredChest_Relics_C').category, 'relic_chest');
  assert.equal(classifyContainerLabel('B_SpritePosters_Booty_Chest_C').category, 'spirit_chest');
  assert.equal(classifyContainerLabel('Tiered_Ammo_Athena_C').category, 'ammo_box');
  assert.equal(classifyContainerLabel('FoodBox_Produce_Athena_C').category, 'food_box');
});

test('preserves unsupported class labels as unclassified without guessing', () => {
  assert.deepEqual(classifyContainerLabel('Tiered_Chest_5_Child_C'), {
    category: 'unclassified',
    interactionKind: 'container',
  });
  assert.deepEqual(classifyContainerLabel('Unknown_Container_C'), {
    category: 'unclassified',
    interactionKind: null,
  });
  assert.deepEqual(classifyContainerLabel('Tiered_Chest_Athena_C_extra'), {
    category: 'unclassified',
    interactionKind: null,
  });
  assert.deepEqual(classifyContainerLabel('Barrel_FishingRod_Container_Athena_C'), {
    category: 'unclassified',
    interactionKind: 'container',
  });
  assert.deepEqual(classifyContainerLabel(null), {
    category: 'unclassified',
    interactionKind: null,
  });
});
