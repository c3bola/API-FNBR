'use strict';

// Migra os dados dos bots antigos (dois dumps do MySQL) para a estrutura atual.
// Recria todos os schemas, MENOS fortnite_replay, que não é tocado, e mantém os tokens dos bots já cadastrados.
// Tudo acontece em uma transação: se algo falhar, o banco fica como estava. Pode ser executado de novo.
//
//   npm run db:import-legacy -- --dry-run            mostra o resultado e desfaz
//   npm run db:import-legacy -- --confirm=<banco>    grava
//
//   --community=<arquivo>     dump do fnbr_community (padrão: o mais recente em legacy/)
//   --giveaways=<arquivo>     dump do fnbr_sorteios (padrão: o mais recente em legacy/)
//   --images=<pasta>          pasta com as artes dos elementais (padrão: legacy/sprite_original, se existir; exige npm run build)
//   --pix-key=<chave>         chave PIX do Clubinho (padrão: c3bolete@gmail.com)
//   --pix-holder=<titular>    titular da chave PIX (opcional)
//   --accept-lost-emojis      aceita dumps exportados sem utf8mb4
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');
const { readMysqlDump, lostEmojis } = require('./mysql-dump.cjs');
const { SCHEMAS, connection, recreateSchemas } = require('./schema.cjs');

const LEGACY_FOLDER = path.join(__dirname, '..', '..', '..', 'legacy');
const DEFAULT_IMAGES_FOLDER = path.join(LEGACY_FOLDER, 'sprite_original');
const DEFAULT_PIX_KEY = 'c3bolete@gmail.com';
const DAY = 24 * 60 * 60 * 1000;
const REAL_TOKEN = String.raw`^\d+:`; // Os da instalação limpa são só marcadores
const RARITIES = { 1: 'comum', 2: 'incomum', 3: 'raro', 4: 'epico', 5: 'lendario', 6: 'mitico' }; // 7, "Special", não é raridade
const MODES = [[/^logs\b/i, 'Logs'], [/salve o mundo/i, 'Salve o mundo'], [/\blego\b/i, 'Lego'], [/^fortnite brasil/i, 'Principal']];
const FORTME_ROLES = { 4: 'admin', 5: 'admin' };
const GIVEAWAY_ROLES = { 1: 'owner', 2: 'admin', 3: 'moderator' };

const MIGRATED = new Set([
  'tb_user', 'tb_data_user', 'tb_profile', 'tb_community', 'tb_bot_groups', 'tb_elemental_category', 'tb_elemental_rarity', 'tb_elemental_season',
  'tb_elemental_sprite', 'tb_elemental_variant', 'tb_elemental_season_variant', 'tb_elemental_collection', 'tb_elemental_cover',
  'tb_elemental_user_config', 'tb_elemental_help_log', 'tb_fortme_features', 'tb_fortme_contents', 'tb_fortme_daily_usage', 'tb_fortme_votes',
  'tb_fortme_duels', 'tb_duel_moves', 'tbUser', 'tbPerfilUser', 'tbMetadataUser', 'tbGroup', 'tbSubscription', 'tbRafflesDetails', 'tbRaffles',
  'tbMetadataRaffle', 'tbConfig',
]);
// Listas fixas do modelo antigo, que o modelo novo já traz pronto.
const FIXED_LISTS = new Set(['tb_bucket_type', 'tb_config_type', 'tb_type_ticket', 'tb_metadata', 'tb_type_metadata', 'tbMetadata']);

const utc = (value) => (value ? `${value}+00` : null); // O mysqldump grava TIMESTAMP em UTC
const isOn = (value) => value === '1';
const earliest = (...values) => values.filter(Boolean).sort()[0] ?? null;
const latest = (...values) => values.filter(Boolean).sort().at(-1) ?? null;

function groupBy(rows, key) {
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row[key])) groups.set(row[key], []);
    groups.get(row[key]).push(row);
  }
  return groups;
}

/**
 * Importa os dois dumps já lidos (`{ tabela: linhas }`) usando a transação aberta em `client`.
 * Os schemas devem estar recém-criados. Devolve as contagens e os avisos.
 */
async function importLegacy(client, community, giveaways, { images = null, withoutEmojis = false, saveFiles = false, pixKey = null, pixHolder = null } = {}) {
  const now = new Date().toISOString();
  const imported = [];
  const notes = [];
  const skipped = new Map();
  /** Conta o motivo e devolve false, para uso em filter(). */
  const skip = (reason) => { skipped.set(reason, (skipped.get(reason) ?? 0) + 1); return false; };
  const old = (table) => community[table] ?? giveaways[table] ?? [];
  const lookup = async (sql) => new Map((await client.query(sql)).rows.map((row) => [row.key, row.value]));
  /** Sem os emojis, sobram "?" nas pontas dos nomes. */
  const label = (value) => (withoutEmojis ? (value ?? '').replace(/^[?\s]+|[?\s]+$/g, '') : (value ?? '').trim()) || null;

  async function insert(table, rows, source) {
    const columns = Object.keys(rows[0] ?? {}).join(', ');
    let total = 0;
    for (let at = 0; at < rows.length; at += 2000) {
      const result = await client.query(
        `INSERT INTO ${table} (${columns}) SELECT ${columns} FROM jsonb_populate_recordset(NULL::${table}, $1::jsonb)`,
        [JSON.stringify(rows.slice(at, at + 2000))]);
      total += result.rowCount;
    }
    if (total !== rows.length) throw new Error(`${table}: ${rows.length} linhas preparadas e ${total} gravadas.`);
    imported.push({ destino: table, origem: source, linhas: total });
  }
  /** Depois de gravar ids prontos, a sequência precisa continuar do maior. */
  const restartSequence = (table, column) => client.query(
    `SELECT setval(pg_get_serial_sequence('${table}', '${column}'), COALESCE(MAX(${column}), 1), MAX(${column}) IS NOT NULL) FROM ${table}`);

  // Usuários ---------------------------------------------------------------------------------------------------
  const people = new Map();
  for (const row of old('tb_user')) people.set(row.id_user, { data: {}, createdAt: null });
  for (const row of old('tbUser')) people.set(row.idUser, { data: {}, createdAt: row.createdAt });
  const fullNames = new Map(); // O bot de sorteios guardava o nome completo: só vale para quem o FortMe não conhece
  for (const row of old('tbMetadataUser')) {
    const owner = people.get(row.fkIdUser);
    if (!owner) { skip('metadado de usuário inexistente'); continue; }
    if (row.fkIdMetadata === '1') fullNames.set(row.fkIdUser, label(row.valueMetadata));
    if (row.fkIdMetadata === '2') owner.data.username = row.valueMetadata;
  }
  const FIELDS = { 1: 'first_name', 2: 'last_name', 3: 'username' };
  for (const row of old('tb_data_user')) {
    const owner = people.get(row.fk_id_user);
    const field = FIELDS[row.fk_id_metadata];
    if (!owner || !field) { skip('metadado de usuário sem correspondência'); continue; }
    owner.data[field] = (field === 'username' ? row.value : label(row.value)) || owner.data[field];
    owner.createdAt = earliest(owner.createdAt, row.created_at);
  }

  const userIds = await lookup(`SELECT provider_user_id AS key, fk_id_user AS value FROM iam.tb_user_identity WHERE provider = 'telegram'`);
  const defaultRole = (await client.query('SELECT id_role FROM iam.tb_role WHERE is_default')).rows[0].id_role;
  const users = [];
  const identities = [];
  for (const [id, { data, createdAt }] of people) {
    const profile = Object.fromEntries(Object.entries({
      id: Number(id), first_name: data.first_name ?? fullNames.get(id), last_name: data.last_name, username: data.username?.replace(/^@/, '').trim(),
    }).filter(([, value]) => value));
    if (userIds.has(id)) { // O dono já vem na instalação limpa
      await client.query(
        `UPDATE iam.tb_user_identity SET provider_data = provider_data || $2::jsonb WHERE provider = 'telegram' AND provider_user_id = $1`,
        [id, JSON.stringify(profile)]);
      continue;
    }
    const created = utc(createdAt) ?? now;
    userIds.set(id, crypto.randomUUID());
    users.push({
      id_user: userIds.get(id), fk_id_role: defaultRole, status: 'active', metadata: { real_name: profile.first_name ?? profile.username ?? 'Usuário' },
      created_at: created, updated_at: created,
    });
    identities.push({ fk_id_user: userIds.get(id), provider: 'telegram', provider_user_id: id, provider_data: profile, created_at: created, updated_at: created });
  }
  const user = (id) => userIds.get(id) ?? null;
  await insert('iam.tb_user', users, 'tb_user + tbUser, sem repetir');
  const { rows: identityIds } = await client.query(
    `SELECT nextval(pg_get_serial_sequence('iam.tb_user_identity', 'id_identity'))::int AS id FROM generate_series(1, $1::int)`, [identities.length]);
  await insert('iam.tb_user_identity', identities.map((row, index) => ({ id_identity: identityIds[index].id, ...row })), 'tb_data_user + tbMetadataUser');

  // Grupos -----------------------------------------------------------------------------------------------------
  const groups = new Map();
  const addGroup = (id, name, { createdAt = null, isActive = true, isVip = false, bot }) => {
    const found = groups.get(id) ?? { id: crypto.randomUUID(), name: null, createdAt: null, isActive: false, isVip: false, bots: new Set() };
    groups.set(id, {
      ...found, name: label(name) ?? found.name, createdAt: earliest(found.createdAt, createdAt),
      isActive: found.isActive || isActive, isVip: found.isVip || isVip, bots: found.bots.add(bot),
    });
  };
  for (const row of old('tbGroup')) {
    addGroup(row.idGroup, row.nameGroup, { createdAt: row.createdAt, isActive: isOn(row.statusGroup), isVip: isOn(row.requiresSubscription), bot: 'sorteio' });
  }
  for (const row of old('tb_community')) {
    addGroup(row.group_id_community, row.group_name, { createdAt: row.created_at, isActive: isOn(row.status), isVip: isOn(row.requires_subscription), bot: 'fortme' });
  }
  let privateChats = 0;
  for (const row of old('tb_bot_groups')) {
    if (!row.group_id.startsWith('-')) { privateChats += 1; continue; }
    addGroup(row.group_id, row.group_name, { createdAt: row.created_at, isActive: isOn(row.status), bot: 'fortme' });
  }
  if (privateChats) notes.push(`${privateChats} conversas privadas estavam registradas como grupo e ficaram de fora.`);
  for (const table of ['tb_fortme_daily_usage', 'tb_fortme_duels', 'tb_elemental_help_log']) {
    for (const { fk_group_id: id } of old(table)) if (id?.startsWith('-') && !groups.has(id)) addGroup(id, null, { bot: 'fortme' });
  }
  const group = (id) => groups.get(id)?.id ?? null;

  const modes = await lookup('SELECT name AS key, id_mode AS value FROM community.tb_mode');
  await insert('community.tb_comunidade', [...groups].map(([chatId, row]) => ({
    id_comunidade: row.id, name: row.name ?? `Grupo ${chatId}`, platform: 'telegram', platform_id: chatId,
    type: chatId.startsWith('-100') ? 'supergroup' : 'group', visibility: 'private', is_forum: false, // O bot acerta no primeiro contato
    fk_id_mode: modes.get(MODES.find(([pattern]) => pattern.test(row.name ?? ''))?.[1] ?? 'Geral'),
    icon_name: 'Users', theme_color: '#9333ea', is_vip: row.isVip, is_official: false, language: 'pt-BR',
    status: row.isActive ? 'active' : 'inactive', created_at: utc(row.createdAt) ?? now, updated_at: now,
  })), 'tb_community + tb_bot_groups + tbGroup');
  await insert('bot_engine.tb_comunidade_bot_setting', [...groups.values()].flatMap((row) => [...row.bots].map((bot) => ({
    fk_id_comunidade: row.id, fk_id_bot: bot, is_enabled: row.isActive, config_data: {}, state_data: {}, updated_at: now,
  }))), 'grupos de cada bot');

  // Administradores dos bots. Não dá acesso ao painel: lá vale o papel da conta.
  const admins = [
    ...old('tb_user').map((row) => ({ fk_id_bot: 'fortme', fk_id_user: user(row.id_user), role: FORTME_ROLES[row.fk_id_profile] })),
    ...old('tbUser').map((row) => ({ fk_id_bot: 'sorteio', fk_id_user: user(row.idUser), role: GIVEAWAY_ROLES[row.fkIdPerfilUser] })),
  ].filter((row) => row.role);
  await insert('bot_engine.tb_bot_admin', admins.map((row, index) => ({ id_bot_admin: index + 1, ...row, created_at: now })), 'perfis de administrador');
  await restartSequence('bot_engine.tb_bot_admin', 'id_bot_admin');

  // Catálogo de elementais -------------------------------------------------------------------------------------
  const categories = new Map();
  for (const row of old('tb_elemental_category')) {
    const saved = await client.query( // As da instalação limpa mantêm as cores
      `INSERT INTO gamification.tb_elemental_category (code, name, display_order) VALUES ($1, $2, $3)
       ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, display_order = EXCLUDED.display_order RETURNING id_elemental_category`,
      [row.code, row.name, row.display_order]);
    categories.set(row.id_elemental_category, { ...row, id: saved.rows[0].id_elemental_category });
  }
  imported.push({ destino: 'gamification.tb_elemental_category', origem: 'tb_elemental_category', linhas: categories.size });

  const seasons = new Map(old('tb_elemental_season').map((row) => [row.id_season, row]));
  const currentSeason = [...seasons.values()].find((row) => isOn(row.is_current))?.id_season;
  await insert('gamification.tb_elemental_season', [...seasons.values()].map((row) => ({
    id_season: row.id_season, code: row.code, name: row.name, chapter: row.chapter, season_number: row.season_number,
    is_active: row.id_season === currentSeason, created_at: utc(row.created_at),
  })), 'tb_elemental_season');

  const variants = new Map(old('tb_elemental_variant').map((row) => [row.id_elemental_variant, { ...row, category: categories.get(row.fk_id_category) }]));
  const variantsOf = groupBy(variants.values(), 'fk_id_sprite');
  // A raridade era da variação e passou a ser do elemental: vale a do Básico ou, sem ela, a menor.
  const rarityOf = (spriteId) => {
    const rated = (variantsOf.get(spriteId) ?? []).filter((row) => RARITIES[row.fk_id_rarity]);
    rated.sort((a, b) => (b.category.code === 'basico') - (a.category.code === 'basico') || a.fk_id_rarity - b.fk_id_rarity);
    return rated[0] ? RARITIES[rated[0].fk_id_rarity] : null;
  };
  const sprites = new Map(old('tb_elemental_sprite').map((row) => [row.id_elemental_sprite, { ...row, rarity: rarityOf(row.id_elemental_sprite) }]));
  await insert('gamification.tb_elemental_sprite', [...sprites.values()].map((row) => ({
    id_elemental_sprite: row.id_elemental_sprite, slug: row.slug, name: row.name, description: row.description || null, rarity: row.rarity,
    display_order: row.display_order, is_active: isOn(row.is_active), updated_at: utc(row.updated_at),
  })), 'tb_elemental_sprite');
  const unrated = [...sprites.values()].filter((row) => !row.rarity).length;
  if (unrated) notes.push(`${unrated} elementais não tinham raridade no bot antigo. Complete no painel.`);

  // `image` guardava o caminho de um arquivo ou, sem ponto, o file_id de uma foto do Telegram.
  // Mesmo quando só há file_id no banco, o arquivo pode existir em sprite_original como <slug>_<categoria>.png.
  const photoOf = (row) => row.telegram_file_id || (row.image?.includes('.') ? null : row.image) || null;
  const variantArtCandidates = [...variants.values()].map((row) => {
    const sprite = sprites.get(row.fk_id_sprite);
    const candidates = [];
    if (row.image?.includes('.')) candidates.push(row.image, path.basename(row.image));
    candidates.push(`${sprite.slug}_${row.category.code}.png`);
    return { id: row.id_elemental_variant, candidates };
  });
  const art = images ? await importImages(client, images, variantArtCandidates, saveFiles) : new Map();
  await insert('gamification.tb_elemental_variant', [...variants.values()].map((row) => ({
    id_elemental_variant: row.id_elemental_variant, fk_id_sprite: row.fk_id_sprite, fk_id_category: row.category.id,
    name: `${sprites.get(row.fk_id_sprite).name} ${row.category.name}`.slice(0, 100), location: row.location || null,
    summon_cost: row.summon_cost, drop_chance: row.drop_chance, image_url: art.get(row.id_elemental_variant) ?? null, telegram_file_id: photoOf(row),
    display_order: row.category.display_order, is_active: isOn(row.is_active), updated_at: utc(row.updated_at),
  })), 'tb_elemental_variant');
  const missingArt = variantArtCandidates.filter((item) => !art.has(item.id)).length;
  if (missingArt) {
    notes.push(`${missingArt} de ${variantArtCandidates.length} artes de elementais não foram importadas: ${images
      ? 'arquivo ausente ou inválido.' : 'use --images com a pasta das artes originais.'}`);
  }

  // No bot antigo is_active era o menu do momento: ao trocar de temporada, a anterior inteira era desligada, e cada
  // categoria tinha a própria chave. Aqui is_available vale por temporada, então as encerradas continuam visíveis e a
  // atual libera as categorias ativas e também "dourado" (ativado na virada).
  const releases = old('tb_elemental_season_variant');
  const isShown = (row) => {
    if (row.fk_id_season !== currentSeason) return true;
    const category = variants.get(row.fk_id_variant).category;
    return isOn(row.is_active) && (isOn(category.is_active) || category.code === 'dourado');
  };
  await insert('gamification.tb_elemental_season_variant', releases.map((row) => ({
    fk_id_season: row.fk_id_season, fk_id_variant: row.fk_id_variant, is_available: isShown(row), updated_at: utc(row.activated_at) ?? now,
  })), 'tb_elemental_season_variant');
  const hidden = releases.filter((row) => !isShown(row)).length;
  if (hidden) notes.push(`${hidden} elementais da temporada atual seguem ocultos, como no bot antigo. Libere no painel, se for o caso.`);
  await restartSequence('gamification.tb_elemental_season', 'id_season');
  await restartSequence('gamification.tb_elemental_sprite', 'id_elemental_sprite');
  await restartSequence('gamification.tb_elemental_variant', 'id_elemental_variant');

  // Coleções ---------------------------------------------------------------------------------------------------
  // Marcações com fk_id_season = 0 são anteriores ao campo de temporada e pertencem à primeira temporada (C7T3):
  // ficam vinculadas apenas a ela, sem repetir nas temporadas seguintes.
  const firstSeason = [...seasons.values()].sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? '') || Number(a.id_season) - Number(b.id_season))[0]?.id_season ?? null;
  const firstSeasonVariants = new Set(releases.filter((release) => release.fk_id_season === firstSeason).map((release) => release.fk_id_variant));
  const collection = new Map();
  for (const row of old('tb_elemental_collection')) {
    const owner = user(row.fk_id_user);
    if (!owner || !variants.has(row.fk_id_variant)) { skip('marcação de usuário ou elemental inexistente'); continue; }
    let season = row.fk_id_season;
    if (season === '0') {
      if (!firstSeason || !firstSeasonVariants.has(row.fk_id_variant)) {
        skip('marcação sem temporada de elemental ausente na primeira temporada');
        continue;
      }
      season = firstSeason;
    } else if (!seasons.has(season)) {
      skip('marcação de temporada inexistente');
      continue;
    }
    const key = `${owner} ${season} ${row.fk_id_variant}`;
    const previous = collection.get(key);
    if (previous) skip('marcação repetida, unida à existente');
    collection.set(key, {
      fk_id_user: owner, fk_id_variant: row.fk_id_variant, fk_id_season: season, is_dominated: isOn(row.is_dominated) || Boolean(previous?.is_dominated),
      origin: 'telegram', marked_at: earliest(previous?.marked_at, utc(row.marked_at)),
    });
  }
  await insert('gamification.tb_elemental_collection', [...collection.values()], 'tb_elemental_collection');

  const preferences = old('tb_elemental_user_config').filter((row) => user(row.fk_id_user) || skip('preferência de usuário inexistente'));
  const ownCovers = new Map(preferences.filter((row) => row.custom_cover_file_id).map((row) => [row.fk_id_user, {
    id_cover: crypto.randomUUID(), fk_id_user: user(row.fk_id_user), name: null, telegram_file_id: row.custom_cover_file_id,
    is_default: false, is_active: true, display_order: 0, created_at: utc(row.updated_at),
  }]));
  await insert('gamification.tb_elemental_cover', [...old('tb_elemental_cover').map((row, index) => ({
    id_cover: crypto.randomUUID(), fk_id_user: null, name: label(row.name), telegram_file_id: row.file_id,
    is_default: isOn(row.is_default), is_active: true, display_order: index, created_at: utc(row.created_at),
  })), ...ownCovers.values()], 'tb_elemental_cover + capas pessoais');
  await insert('gamification.tb_elemental_user_config', preferences.map((row) => ({
    fk_id_user: user(row.fk_id_user), help_enabled: isOn(row.accept_help_requests), dm_enabled: isOn(row.allow_private_messages),
    mentions_enabled: isOn(row.allow_group_mention), fk_id_cover: ownCovers.get(row.fk_id_user)?.id_cover ?? null,
    is_public: false, ranking_enabled: true, updated_at: utc(row.updated_at),
  })), 'tb_elemental_user_config');

  await insert('gamification.tb_elemental_help_log', old('tb_elemental_help_log')
    .filter((row) => (user(row.fk_helper_id) && user(row.fk_helped_id)) || skip('ajuda de usuário inexistente'))
    .map((row) => ({
      id_help: crypto.randomUUID(), fk_id_sender: user(row.fk_helper_id), fk_id_receiver: user(row.fk_helped_id), fk_id_comunidade: group(row.fk_group_id),
      fk_id_variant: variants.has(row.fk_id_variant) ? row.fk_id_variant : null, fk_id_season: seasons.has(row.fk_id_season) ? row.fk_id_season : null,
      action: 'thank', origin: 'telegram', created_at: utc(row.created_at),
    })), 'tb_elemental_help_log');

  // Skins do dia -----------------------------------------------------------------------------------------------
  const featureCodes = new Map(old('tb_fortme_features').map((row) => [row.id_fortme_features, row.code]));
  const features = await lookup('SELECT code AS key, id_feature AS value FROM gamification.tb_fortme_feature');
  const feature = (id) => features.get(featureCodes.get(id)) ?? null;
  const contents = new Map();
  await insert('gamification.tb_fortme_content', old('tb_fortme_contents')
    .filter((row) => feature(row.fk_id_features) || skip('conteúdo de recurso desconhecido'))
    .map((row) => {
      contents.set(row.id_fortme_contents, crypto.randomUUID());
      return {
        id_content: contents.get(row.id_fortme_contents), fk_id_feature: feature(row.fk_id_features), fk_created_by: user(row.created_by),
        name: row.name || row.text || 'Sem nome', text: row.text ?? '', media_type: 'photo', telegram_file_id: row.image_id,
        status: isOn(row.status) ? 'active' : 'inactive', created_at: utc(row.created_at), updated_at: utc(row.created_at),
      };
    }), 'tb_fortme_contents');

  const usages = new Map();
  await insert('gamification.tb_fortme_daily_usage', old('tb_fortme_daily_usage')
    .filter((row) => (feature(row.fk_id_features) && user(row.fk_id_user)) || skip('uso diário de usuário ou recurso inexistente'))
    .map((row) => {
      usages.set(row.id_fortme_daily_usage, { id: crypto.randomUUID(), groupId: row.fk_group_id });
      const isTryhard = featureCodes.get(row.fk_id_features) === 'tryhardme';
      return {
        id_usage: usages.get(row.id_fortme_daily_usage).id, fk_id_feature: feature(row.fk_id_features), fk_id_content: contents.get(row.fk_id_contents) ?? null,
        fk_id_user: user(row.fk_id_user), fk_id_comunidade: group(row.fk_group_id), bot_id: 'fortme', telegram_chat_id: row.fk_group_id,
        telegram_message_id: row.message_id, tryhard_percentage: isTryhard && row.percentage_value ? Math.round(Number(row.percentage_value)) : null,
        usage_date: row.used_date, created_at: utc(row.created_at),
      };
    }), 'tb_fortme_daily_usage');
  await insert('gamification.tb_fortme_vote', old('tb_fortme_votes')
    .filter((row) => (usages.has(row.fk_daily_usage_id) && user(row.voter_id)) || skip('voto sem uso diário ou usuário'))
    .map((row) => ({
      fk_daily_usage: usages.get(row.fk_daily_usage_id).id, fk_voter: user(row.voter_id), vote: row.vote, updated_at: utc(row.created_at),
    })), 'tb_fortme_votes');

  // Duelos -----------------------------------------------------------------------------------------------------
  const movesOf = groupBy(old('tb_duel_moves'), 'fk_id_duel');
  const duels = new Map();
  await insert('gamification.tb_duel', old('tb_fortme_duels')
    .filter((row) => (user(row.challenger_id) && user(row.opponent_id) && group(row.fk_group_id)) || skip('duelo de usuário ou grupo inexistente'))
    .map((row) => {
      duels.set(row.id_fortme_duels, crypto.randomUUID());
      const isFinished = row.status === 'completed';
      const endedAt = utc(latest(row.created_at, ...(movesOf.get(row.id_fortme_duels) ?? []).map((move) => move.created_at)));
      return {
        id_duel: duels.get(row.id_fortme_duels), fk_id_comunidade: group(row.fk_group_id), challenger_id: user(row.challenger_id),
        challenged_id: user(row.opponent_id), status: isFinished ? 'finished' : 'cancelled', winner_id: user(row.winner_id),
        rejection_reason: isFinished ? null : 'expired', // Os que ficaram em aberto não continuam no bot novo
        finished_at: isFinished ? endedAt : null, cancelled_at: isFinished ? null : endedAt, created_at: utc(row.created_at), updated_at: endedAt,
      };
    }), 'tb_fortme_duels');
  const rounds = new Map(); // Não havia número de rodada: em alguns duelos a mesma pessoa jogou mais de uma vez
  const nextRound = (key) => rounds.set(key, (rounds.get(key) ?? 0) + 1).get(key);
  await insert('gamification.tb_duel_moves', old('tb_duel_moves')
    .filter((row) => (duels.has(row.fk_id_duel) && user(row.fk_id_user)) || skip('jogada sem duelo ou usuário'))
    .map((row) => ({
      id_duel_move: row.id_duel_move, fk_id_duel: duels.get(row.fk_id_duel), fk_id_user: user(row.fk_id_user), move: row.move,
      move_order: row.move_order, round_number: nextRound(`${row.fk_id_duel} ${row.fk_id_user}`), created_at: utc(row.created_at),
    })), 'tb_duel_moves');
  await restartSequence('gamification.tb_duel_moves', 'id_duel_move');

  // Clubinho ---------------------------------------------------------------------------------------------------
  const config = Object.fromEntries(old('tbConfig').map((row) => [row.nameConfig, row.valueConfig]));
  await client.query(
    `UPDATE economy.tb_cash_config SET base_value = COALESCE($1, base_value), raffle_percent = COALESCE($2, raffle_percent),
            community_percent = COALESCE($3, community_percent), pix_key = COALESCE($4, pix_key), pix_holder = COALESCE($5, pix_holder)`,
    [config.baseValue, config.rafflePercent, config.communityPercent, pixKey || null, pixHolder || null]);
  if (!pixKey) notes.push('A chave PIX e o titular não estão nos dumps: cadastre no painel ou use --pix-key.');
  else if (!pixHolder) notes.push(`Chave PIX configurada (${pixKey}). O titular é opcional e pode ser preenchido no painel.`);

  await insert('economy.tb_vip_profile', old('tbMetadataUser')
    .filter((row) => row.fkIdMetadata === '33' && row.valueMetadata && user(row.fkIdUser))
    .map((row) => ({
      fk_id_user: user(row.fkIdUser), custom_tag: [...row.valueMetadata].slice(0, 16).join(''), benefits: {}, updated_at: utc(row.updatedAt),
    })), 'tbMetadataUser (custom_tag)');

  const payments = old('tbSubscription').filter((row) => user(row.fkIdUser) || skip('assinatura de usuário inexistente'));
  const periods = [...groupBy(payments, 'fkIdUser').values()].flatMap(subscriptionPeriods).map((period, index) => ({ ...period, id: index + 1 }));
  await insert('economy.tb_subscription', periods.map((period) => ({
    id_subscription: period.id, fk_id_user: user(period.payments[0].fkIdUser), start_date: period.start, end_date: period.end, status: period.status,
    access_revoked_at: period.status === 'active' ? null : utc(period.updatedAt), // Sem isto, a rotina diária avisaria de novo quem já saiu
    created_at: utc(period.payments[0].createdAt), updated_at: utc(period.updatedAt),
  })), 'tbSubscription, com as renovações unidas');
  await insert('economy.tb_subscription_transaction', periods.flatMap((period) => period.payments.map((row) => ({
    id_transaction: row.idSubscription, fk_id_subscription: period.id, amount_paid: row.amountPaid, months_added: row.monthsPaid, start_date: row.startDate,
    end_date: row.endDate, payment_method: (row.paymentMethod || 'pix').toLowerCase(), receipt_file_id: row.fileIdSubscription, payment_date: utc(row.createdAt),
  }))), 'tbSubscription, um pagamento por linha');
  await restartSequence('economy.tb_subscription', 'id_subscription');
  await restartSequence('economy.tb_subscription_transaction', 'id_transaction');

  // Sorteios ---------------------------------------------------------------------------------------------------
  const detailsOf = groupBy(old('tbMetadataRaffle'), 'fkIdRafflesDetails');
  const entriesOf = groupBy(old('tbRaffles'), 'fkIdRafflesDetails');
  const raffles = old('tbRafflesDetails').filter((row) => group(row.fkIdGroup) || skip('sorteio de grupo inexistente'))
    .map((row) => ({ ...row, startedAt: earliest(row.createdAt, row.performedAt) })) // Os registrados por comando foram criados depois
    .sort((a, b) => (a.startedAt < b.startedAt ? -1 : 1));
  const participants = [];
  let incomplete = 0;
  await insert('economy.tb_giveaway', raffles.map((row, index) => {
    const id = crypto.randomUUID();
    const details = Object.fromEntries((detailsOf.get(row.idRafflesDetails) ?? []).map((item) => [item.fkIdMetadata, item.valueMetadata]));
    const entries = (entriesOf.get(row.idRafflesDetails) ?? []).filter((entry) => user(entry.fkIdUser) || skip('participante inexistente'));
    // Alguns sorteios antigos têm vários vencedores na posição 1.
    const winners = entries.filter((entry) => isOn(entry.isWinner)).sort((a, b) => (a.winPosition ?? 99) - (b.winPosition ?? 99) || a.idRaffles - b.idRaffles);
    participants.push(...entries.map((entry) => ({
      fk_id_giveaway: id, fk_id_user: user(entry.fkIdUser), win_position: winners.indexOf(entry) + 1 || null, created_at: utc(entry.createdAt),
    })));
    const isPartial = Number(row.participantCount) > entries.length;
    if (isPartial) incomplete += 1;
    return {
      id_giveaway: id, number: index + 1, fk_id_comunidade: group(row.fkIdGroup),
      title: (label(details[16]) ?? label(row.prizeDescription) ?? 'Sorteio').slice(0, 255),
      description: [
        details[19], isPartial && `Importado do bot antigo: teve ${row.participantCount} participantes, mas só ${entries.length} ficaram registrados.`,
      ].filter(Boolean).join('\n\n') || null,
      type: giveawayType(details[18]), cost: row.prizeCost, draw_date: drawDate(details[17], row), num_winners: Math.max(row.numWinners, winners.length, 1),
      requires_subscription: groups.get(row.fkIdGroup).isVip, telegram_file_id: row.fileIdRaffles || null,
      telegram_message_id: /^raffle_(\d{1,9})$/.exec(row.idRafflesDetails)?.[1] ?? null, // Os ids longos são horários, não mensagens
      status: { drawn: 'drawn', cancelled: 'cancelled' }[row.statusRaffles] ?? 'open', drawn_at: row.statusRaffles === 'drawn' ? utc(row.performedAt) : null,
      created_at: utc(row.startedAt),
    };
  }), 'tbRafflesDetails + tbMetadataRaffle');
  await insert('economy.tb_giveaway_participant', participants, 'tbRaffles');
  await restartSequence('economy.tb_giveaway', 'number');
  if (incomplete) notes.push(`${incomplete} sorteios já tinham menos participantes gravados do que o total informado. O total foi para a descrição.`);

  // Membros: não havia uma lista, então entra quem deixou algum registro no grupo -------------------------------------
  const members = new Map();
  const seen = (groupId, userId, at, bot) => {
    if (!group(groupId) || !user(userId)) return;
    const key = `${groupId} ${userId}`;
    const member = members.get(key) ?? { groupId, userId, bot, first: at, last: at };
    members.set(key, { ...member, first: earliest(member.first, at), last: latest(member.last, at) });
  };
  const raffleGroups = new Map(raffles.map((row) => [row.idRafflesDetails, row.fkIdGroup]));
  const today = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString().slice(0, 10); // Horário de Brasília
  for (const row of old('tb_fortme_daily_usage')) seen(row.fk_group_id, row.fk_id_user, row.created_at, 'fortme');
  for (const row of old('tb_fortme_votes')) seen(usages.get(row.fk_daily_usage_id)?.groupId, row.voter_id, row.created_at, 'fortme');
  for (const row of old('tb_fortme_duels')) for (const id of [row.challenger_id, row.opponent_id]) seen(row.fk_group_id, id, row.created_at, 'fortme');
  for (const row of old('tb_elemental_help_log')) for (const id of [row.fk_helper_id, row.fk_helped_id]) seen(row.fk_group_id, id, row.created_at, 'fortme');
  for (const row of old('tbRaffles')) seen(raffleGroups.get(row.fkIdRafflesDetails), row.fkIdUser, row.createdAt, 'sorteio');
  for (const row of payments) if (row.statusSubscription === 'active' && row.endDate >= today) seen(row.fkIdGroup, row.fkIdUser, row.createdAt, 'sorteio');
  await insert('community.tb_comunidade_member', [...members.values()].map((row) => ({
    fk_id_user: user(row.userId), fk_id_comunidade: group(row.groupId), registered_by_bot: row.bot, registration_action: 'import', status: 'active',
    last_interaction_at: utc(row.last), created_at: utc(row.first),
  })), 'pessoas com registro no grupo');

  // O que ficou de fora ------------------------------------------------------------------------------------------
  const commands = old('tb_bot_groups').reduce((total, row) => total + Number(row.total_commands_used), 0);
  if (commands) notes.push(`O total de comandos por grupo (${commands}) não tem destino: o painel conta o uso por comando e por dia.`);
  const stats = old('tb_fortme_user_stats').length;
  if (stats) notes.push(`Os totais de duelo acumulados (tb_fortme_user_stats, ${stats}) não têm destino: o bot novo conta os duelos registrados.`);
  const mosaics = preferences.filter((row) => row.collection_image_id).length;
  if (mosaics) notes.push(`${mosaics} imagens de coleção em cache ficaram de fora: são refeitas no próximo /colecao.`);
  for (const [table, rows] of Object.entries({ ...community, ...giveaways })) {
    if (!rows.length || MIGRATED.has(table) || FIXED_LISTS.has(table) || table === 'tb_fortme_user_stats') continue;
    notes.push(`ATENÇÃO: ${table} tem ${rows.length} linhas e este script não sabe importá-la.`);
  }
  for (const [reason, total] of skipped) notes.push(`${total}x ${reason}.`);
  return { imported, notes };
}

/** Uma assinatura por período contínuo: a renovação que emenda no vencimento anterior é só mais um pagamento. */
function subscriptionPeriods(payments) {
  const sorted = [...payments].sort((a, b) => a.startDate.localeCompare(b.startDate) || a.idSubscription - b.idSubscription);
  const periods = [];
  for (const payment of sorted) {
    const last = periods.at(-1);
    const { startDate, endDate, statusSubscription: status, updatedAt } = payment;
    const isContinuous = last && last.status !== 'cancelled' && Date.parse(startDate) - Date.parse(last.end) <= DAY;
    const isAlsoActive = last?.status === 'active' && status === 'active'; // Só pode haver uma ativa por pessoa
    if (!isContinuous && !isAlsoActive) {
      periods.push({ start: startDate, end: endDate, status, updatedAt, payments: [payment] });
      continue;
    }
    last.payments.push(payment);
    last.end = latest(last.end, endDate);
    last.status = last.status === 'active' ? 'active' : status;
    last.updatedAt = latest(last.updatedAt, updatedAt);
  }
  return periods;
}

/** "Sorteio mensal" e "Mensal" eram usados para a mesma coisa. */
function giveawayType(value) {
  const type = (value ?? '').replace(/^sorteio\s+/i, '').trim().slice(0, 50);
  return type ? type[0].toUpperCase() + type.slice(1) : 'Mensal';
}

/** A data era digitada à mão. Anterior à criação do sorteio, está errada: vale o dia da apuração. */
function drawDate(value, raffle) {
  const [, day, month, year] = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value ?? '') ?? [];
  const date = `${year}-${month}-${day}`;
  return year && !Number.isNaN(Date.parse(date)) && date >= raffle.createdAt.slice(0, 10) ? `${date}T00:00:00-03:00` : utc(raffle.performedAt);
}

/** Mesmo resultado de um upload pelo painel: arquivo com o hash no nome e registro em tb_render_asset. */
async function importImages(client, folder, items, saveFiles) {
  let store;
  try {
    store = require('../dist/shared/storage/image-store.js');
  } catch {
    throw new Error('--images usa o código da API: execute npm run build antes.');
  }
  const urls = new Map();
  const bySource = new Map();
  for (const { id, candidates } of items) {
    const source = candidates.map((candidate) => path.join(folder, candidate)).find((candidate) => fs.existsSync(candidate));
    if (!source) continue;
    if (bySource.has(source)) {
      urls.set(id, bySource.get(source));
      continue;
    }
    const data = fs.readFileSync(source);
    const image = data.length <= store.MAX_IMAGE_BYTES ? store.inspectImage(data) : null;
    if (!image) continue;
    const sha256 = crypto.createHash('sha256').update(data).digest('hex');
    const storagePath = `assets/${sha256}.${store.IMAGE_EXTENSIONS[image.mimeType]}`;
    if (saveFiles) {
      const target = path.join(store.uploadsDirectory(), storagePath);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, data);
    }
    const saved = await client.query(
      `INSERT INTO bot_engine.tb_render_asset (sha256, mime_type, file_name, size_bytes, width, height, storage_path) VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (sha256) DO UPDATE SET sha256 = EXCLUDED.sha256 RETURNING id_asset`,
      [sha256, image.mimeType, path.basename(source).slice(0, 255), data.length, image.width, image.height, storagePath]);
    const url = `/uploads/assets/${saved.rows[0].id_asset}`;
    bySource.set(source, url);
    urls.set(id, url);
  }
  return urls;
}

function option(name) {
  const prefix = `--${name}=`;
  return process.argv.find((argument) => argument.startsWith(prefix))?.slice(prefix.length);
}

function dumpFile(name, suffix) {
  const given = option(name);
  if (given) return path.resolve(given);
  const files = fs.existsSync(LEGACY_FOLDER) ? fs.readdirSync(LEGACY_FOLDER) : [];
  const found = files.filter((file) => /^Dump\d{8}/.test(file) && file.endsWith(suffix)).sort().at(-1);
  if (!found) throw new Error(`Informe o dump com --${name}=<arquivo>.`);
  return path.join(LEGACY_FOLDER, found);
}

async function main() {
  const { database, host } = connection;
  const isDryRun = process.argv.includes('--dry-run');
  const images = option('images') ?? (fs.existsSync(DEFAULT_IMAGES_FOLDER) ? DEFAULT_IMAGES_FOLDER : null);
  if (images && !fs.existsSync(images)) throw new Error(`A pasta ${images} não existe.`);
  const pixKey = option('pix-key') ?? DEFAULT_PIX_KEY;
  const pixHolder = option('pix-holder') ?? null;

  // Os dumps são conferidos antes de tocar no banco.
  const files = [dumpFile('community', 'fnbrcommunity.sql'), dumpFile('giveaways', 'sorteios.sql')];
  const withoutEmojis = files.some(lostEmojis);
  if (withoutEmojis && !process.argv.includes('--accept-lost-emojis')) {
    throw new Error('Os dumps foram exportados com "SET NAMES utf8" e perderam os emojis, que viraram "?".\n'
      + 'Exporte de novo: mysqldump --default-character-set=utf8mb4 --single-transaction <banco> --result-file=<arquivo>.sql\n'
      + 'Para importar assim mesmo, use --accept-lost-emojis.');
  }
  const [community, giveaways] = files.map(readMysqlDump);
  if (!community.tb_user || !giveaways.tbUser) throw new Error('Os arquivos não são, nesta ordem, do fnbr_community e do fnbr_sorteios.');
  if (!isDryRun && !process.argv.includes(`--confirm=${database}`)) {
    throw new Error(`Isto apaga todos os dados de "${database}" em ${host}, menos o schema fortnite_replay, e importa:\n  ${files.join('\n  ')}\n`
      + `Para simular, use --dry-run. Para gravar, use --confirm=${database}`);
  }

  const client = new Client(connection);
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL lock_timeout = '10s'`);
    const { rows: [found] } = await client.query(`SELECT to_regclass('bot_engine.tb_bot') IS NOT NULL AS bots, to_regnamespace('fortnite_replay') IS NOT NULL AS replay`);
    const tokens = found.bots ? (await client.query('SELECT id_bot, bot_token FROM bot_engine.tb_bot WHERE bot_token ~ $1', [REAL_TOKEN])).rows : [];

    await client.query('DROP SCHEMA IF EXISTS fnbr_community2 CASCADE'); // Cópia antiga, só com dados de exemplo
    await recreateSchemas(client, SCHEMAS.filter((schema) => schema !== 'fortnite_replay' || !found.replay));
    if (found.replay) console.log('Schema fortnite_replay mantido');
    for (const row of tokens) await client.query('UPDATE bot_engine.tb_bot SET bot_token = $2 WHERE id_bot = $1', [row.id_bot, row.bot_token]);

    const { imported, notes } = await importLegacy(client, community, giveaways, { images, withoutEmojis, saveFiles: !isDryRun, pixKey, pixHolder });
    if (tokens.length) notes.push(`Token mantido: ${tokens.map((row) => row.id_bot).join(', ')}.`);
    const { rows: withoutToken } = await client.query('SELECT id_bot FROM bot_engine.tb_bot WHERE is_active AND bot_token !~ $1 ORDER BY sort_order', [REAL_TOKEN]);
    if (withoutToken.length) notes.push(`Sem token real: ${withoutToken.map((row) => row.id_bot).join(', ')}. Cadastre antes de ligar o gateway.`);
    if (withoutEmojis) notes.push('Os dumps não têm emojis: textos de skins, nomes e sorteios podem ter "?" no lugar deles.');

    await client.query(isDryRun ? 'ROLLBACK' : 'COMMIT');
    console.table(imported);
    console.log(`Avisos:\n${notes.map((note) => `- ${note}`).join('\n')}`);
    console.log(isDryRun ? '\nSimulação: nada foi gravado.' : `\nImportação concluída em "${database}" (${host}).`);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    if (/lock timeout|tempo limite de bloqueio/i.test(error.message) || (error.cause ?? error).code === '55P03') {
      throw new Error('Há programas usando o banco. Pare a API, o gateway e o image-worker e tente de novo.');
    }
    throw error;
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { importLegacy, subscriptionPeriods, drawDate };
