export type ContainerCategory =
  | 'standard_chest'
  | 'buried_chest'
  | 'rare_chest'
  | 'relic_chest'
  | 'spirit_chest'
  | 'ammo_box'
  | 'food_box'
  | 'loot_cannon'
  | 'other_container'
  | 'unclassified';

export type ContainerInteractionKind = 'container' | 'loot_cannon';

export interface ContainerClassification {
  category: ContainerCategory;
  interactionKind: ContainerInteractionKind | null;
}

const LABEL_CLASSES: Record<string, Exclude<ContainerCategory, 'unclassified'>> = {
  AlwaysSpawn_NormalChest_C: 'standard_chest',
  Tiered_Chest_Athena_C: 'standard_chest',
  B_Athena_BuriedChest_Chest_C: 'buried_chest',
  AlwaysSpawn_RareChest_C: 'rare_chest',
  B_TieredChest_Relics_C: 'relic_chest',
  B_Delilah_TieredChest_Relics_Variant1_C: 'relic_chest',
  B_Delilah_TieredChest_Relics_Variant2_C: 'relic_chest',
  B_SpritePosters_Booty_Chest_C: 'spirit_chest',
  B_SpritePosters_Booty_Chest_Variant1_C: 'spirit_chest',
  Tiered_Ammo_Athena_C: 'ammo_box',
  FoodBox_Produce_Athena_C: 'food_box',
  BGA_LootCannon_StandardChest_Pirate_C: 'loot_cannon',
};

const KNOWN_CONTAINER_CLASSES = new Set([
  ...Object.keys(LABEL_CLASSES),
  'Tiered_Chest_5_Child_C',
  'Barrel_FishingRod_Container_Athena_C',
]);

const GENERATED_ACTOR_SUFFIX = /_[0-9a-f]{16}_\d+$/i;

export function classifyContainerLabel(label: string | null | undefined): ContainerClassification {
  if (!label) return { category: 'unclassified', interactionKind: null };
  const className = label.replace(GENERATED_ACTOR_SUFFIX, '');
  const category = LABEL_CLASSES[className] ?? 'unclassified';
  const interactionKind = category === 'loot_cannon'
    ? 'loot_cannon'
    : KNOWN_CONTAINER_CLASSES.has(className) ? 'container' : null;
  return { category, interactionKind };
}
