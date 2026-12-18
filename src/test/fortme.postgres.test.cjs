// Requer um banco local descartável criado por `npm run db:reset`:
// CORE_TEST_DATABASE=<nome igual a DB_NAME> node --test test/fortme.postgres.test.cjs
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { once } = require('node:events');
const { after, before, test } = require('node:test');

const enabled = Boolean(process.env.CORE_TEST_DATABASE)
  && process.env.CORE_TEST_DATABASE === process.env.DB_NAME
  && ['127.0.0.1', 'localhost'].includes(process.env.DB_HOST);
const options = { skip: !enabled && 'CORE_TEST_DATABASE não configurado' };

const OWNER = 121823278;
const unique = () => 700000000 + crypto.randomInt(90_000_000);
let pool; let server; let base; let service; let contents; let season; let categories;
let messageId = 1000;

async function post(path, body) {
  const response = await fetch(`${base}${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer service-test' }, body: JSON.stringify(body) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined };
}

const person = (displayName, id = unique()) => ({ telegramUserId: id, displayName, username: `u${id}` });
const group = () => ({ telegramChatId: -1000000000000 - unique(), chatType: 'supergroup', chatTitle: 'Grupo de teste' });
const replyTo = (target) => ({ repliedMessageId: 5, repliedUserId: target.telegramUserId, repliedUserIsBot: false, repliedDisplayName: target.displayName, repliedUsername: target.username });

/** Toda resposta passa por aqui: nenhum botão pode sair sem uma rota que o atenda. */
function check(result) {
  assert.equal(result.status, 200, JSON.stringify(result.body));
  const { response } = result.body;
  for (const { callback_data: data } of (response?.replyMarkup?.inline_keyboard ?? []).flat()) {
    assert.ok(Buffer.byteLength(data) <= 64, data);
    assert.ok(service.callbacks.some(({ pattern }) => pattern.test(data)), `botão sem rota: ${data}`);
  }
  return { ...result.body, ...response, status: result.body.status };
}
const command = async (name, user, chat, extra = {}) => check(await post(`/commands/${name}`, {
  botId: 'fortme', correlationId: crypto.randomUUID(), telegramMessageId: ++messageId, ...(chat ?? { telegramChatId: user.telegramUserId, chatType: 'private' }), ...user, ...extra }));
const press = async (callbackData, user, chat, extra = {}) => check(await post('/callbacks', {
  botId: 'fortme', correlationId: crypto.randomUUID(), telegramMessageId: ++messageId, ...(chat ?? { telegramChatId: user.telegramUserId, chatType: 'private' }), ...user, callbackData, ...extra }));
const buttons = (reply) => reply.replyMarkup.inline_keyboard.flat().map((item) => item.callback_data);
const find = (reply, pattern) => {
  const data = buttons(reply).find((value) => pattern.test(value));
  assert.ok(data, `${pattern} não está em ${buttons(reply)}`);
  return data;
};

before(async () => {
  if (!enabled) return;
  Object.assign(process.env, { NODE_ENV: 'development', JWT_SECRET: 'fortme-test', FNBR_API_TOKEN: 'service-test' });
  ({ pool } = require('../dist/infra/database/postgres.config.js'));
  const { FortmeService } = require('../dist/modules/fortme/fortme.service.js');
  service = new FortmeService();
  ({ contentsService: contents } = require('../dist/modules/contents/contents.service.js'));
  const app = require('../dist/apifnbr.js').default;
  await require('../dist/modules/replays/replays.bootstrap.js').registerReplayIngestion(app);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}/api/v1/fortme`;

  season = await contents.createSeason({ code: `T${unique()}`, name: 'Temporada de teste', chapter: 7, seasonNumber: 4 });
  categories = await contents.categories();
  const variant = (categoryId, name) => ({ categoryId, name, location: 'No chão', summonCost: 10, dropChance: 5, imageUrl: '/uploads/assets/arte', isActive: true, isAvailable: true });
  for (const name of ['Pato', 'Pato Real', 'Moita']) {
    await contents.saveElemental(null, {
      name: `${name} ${season.code}`, slug: `${name}-${season.code}`.toLowerCase().replace(/ /g, '-'), description: 'Uma dica', imageUrl: null, isActive: true,
      variants: categories.slice(0, 2).map((category) => variant(category.id, `${name} ${category.name}`)) }, null);
  }
});

after(async () => {
  if (!enabled) return;
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

test('the collection is marked through every menu and reflected in the queries', options, async () => {
  const ana = person('Ana <b>');
  const menu = await command('sprites', ana);
  assert.ok(menu.ephemeral && menu.text.includes('Ana &lt;b&gt;'));
  const categoriesMenu = await press(find(menu, /mode_list/), ana);
  const list = await press(find(categoriesMenu, /^el_cat_/), ana);
  const toggle = find(list, /^el_chk_/);

  const denied = await press(find(list, /^el_dom_/), ana);
  assert.deepEqual([denied.type, denied.callbackAnswer.showAlert], ['none', true]);
  assert.match((await press(toggle, ana)).callbackAnswer.text, /Adicionado/);
  assert.match((await press(find(list, /^el_dom_/), ana)).callbackAnswer.text, /dominado/);

  const sprites = await press(find(menu, /mode_spr/), ana);
  const cards = await press(find(sprites, /^el_sp_/), ana);
  assert.match((await press(find(cards, /^el_stog_/), ana)).callbackAnswer.text, /Adicionado|Removido/);
  assert.equal((await press('el_ignoraremosaic', ana)).action, 'delete');
  // As duas telas podem ter mexido na mesma carta: garante que sobra uma marcada.
  if (!/Adicionado/.test((await press(toggle, ana)).callbackAnswer.text)) await press(toggle, ana);

  assert.match((await command('estatisticas', ana)).text, /de 6 elemental/);
  const profile = await command('perfil', ana);
  const settings = await press(find(profile, /el_config/), ana);
  assert.match((await press(find(settings, /cfg_help/), ana)).text, /Pedidos de ajuda: <b>Desativado/);
  const garden = await command('jardim', ana);
  assert.match(garden.text ?? garden.caption, new RegExp(season.code));

  const bia = person('Bia');
  const chat = group();
  const stranger = await press(toggle, bia, chat, { repliedUserId: ana.telegramUserId });
  assert.match(stranger.callbackAnswer.text, /outra pessoa/);
  const comparison = await command('comparar', bia, chat, replyTo(ana));
  assert.match(comparison.text, /Ana &lt;b&gt;/);
  assert.equal(comparison.replyToMessageId, messageId);
  assert.match((await command('ranking', bia, null, { arguments: 'elementais' })).text, /Ana/);
});

test('cards and mosaics are queued once, cached by content and delivered once', options, async () => {
  const { rows: [template] } = await pool.query(`SELECT id_template, fk_id_published_version FROM bot_engine.tb_render_template WHERE fk_id_bot = 'fortme' AND code = 'elemental_card'`);
  const { rows: [version] } = await pool.query(
    `INSERT INTO bot_engine.tb_render_template_version (fk_id_template, version, canvas_json, width, height, fabric_version)
     SELECT $1, COALESCE(MAX(version), 0) + 1, '{"objects":[]}', 600, 900, '7.4.0' FROM bot_engine.tb_render_template_version WHERE fk_id_template = $1 RETURNING id_version`, [template.id_template]);
  await pool.query('UPDATE bot_engine.tb_render_template SET fk_id_published_version = $2 WHERE id_template = $1', [template.id_template, version.id_version]);

  const ana = person('Ana');
  const chat = group();
  const queued = await command('sprite', ana, chat, { arguments: `Moita ${season.code}` });
  assert.deepEqual([queued.status, queued.type], ['processing', 'temporary_message']);
  const { rows: [job] } = await pool.query('SELECT * FROM gamification.tb_fortme_async_job WHERE id_job = $1', [queued.jobId]);
  assert.equal(job.payload.images['elemental.sprite'], '/uploads/assets/arte');
  assert.ok(!JSON.stringify(job.payload).includes('Ana'));
  assert.ok(job.buttons.length);

  const identity = { jobId: queued.jobId, botId: 'fortme' };
  const path = `/internal/jobs/${queued.jobId}`;
  const temporary = { ...identity, chatId: chat.telegramChatId, userId: ana.telegramUserId, commandMessageId: messageId, temporaryMessageId: 77 };
  assert.equal((await post(`${path}/temporary-message`, { ...temporary, userId: 1 })).status, 400);
  assert.deepEqual((await post(`${path}/temporary-message`, temporary)).body, { discard: false });
  assert.equal((await post(`${path}/temporary-message`, { ...temporary, temporaryMessageId: 78 })).status, 409);
  const delivered = { ...identity, status: 'delivered', telegramFileId: `file-${queued.jobId}`, telegramMessageId: 9 };
  assert.equal((await post(`${path}/delivery-result`, delivered)).status, 409);
  await pool.query(`UPDATE gamification.tb_fortme_async_job SET status = 'ready' WHERE id_job = $1`, [queued.jobId]);
  assert.equal((await post(`${path}/delivery-result`, delivered)).status, 204);
  assert.equal((await post(`${path}/delivery-result`, delivered)).status, 204);
  assert.equal((await post(`${path}/delivery-result`, { ...identity, status: 'failed' })).status, 409);
  assert.deepEqual((await post(`${path}/temporary-message`, temporary)).body, { discard: true });

  const other = await command('sprite', person('Caio'), null, { arguments: `Moita ${season.code}` });
  assert.deepEqual([other.status, other.type, other.fileId], ['ok', 'photo', delivered.telegramFileId]);

  const gallery = await press(`el_gal_${categories[0].id}_0`, ana);
  const { rows: [fromButton] } = await pool.query('SELECT telegram_command_message_id, is_ephemeral FROM gamification.tb_fortme_async_job WHERE id_job = $1', [gallery.jobId]);
  if (fromButton) assert.deepEqual([fromButton.telegram_command_message_id, fromButton.is_ephemeral], [null, true]);

  const missing = await command('faltam', ana, chat, { arguments: `pato inventado` });
  assert.equal(missing.status, 'processing');
  const { rows: [mosaic] } = await pool.query('SELECT kind, caption, payload FROM gamification.tb_fortme_async_job WHERE id_job = $1', [missing.jobId]);
  assert.equal(mosaic.kind, 'mosaic');
  assert.match(mosaic.caption, /Ignorados: inventado/);
  assert.equal(mosaic.payload.bands.length, 2);
  assert.match((await command('faltam', ana, chat, { arguments: 'inexistente' })).text, /Nenhum filtro válido/);

  const build = await command('buildcards', person('Dono', OWNER), null);
  assert.match(build.text, /Já prontas: 1/);
  const { rows: [bulk] } = await pool.query(`SELECT BOOL_AND(discard_message) AS discard, MAX(priority) AS priority FROM gamification.tb_fortme_async_job WHERE command = 'buildcards'`);
  assert.deepEqual(bulk, { discard: true, priority: -1 });
});

test('help requests and thanks connect two collectors', options, async () => {
  const [ana, bia] = [person('Ana'), person('Bia')];
  const chat = group();
  const name = `Moita ${season.code}`;
  assert.match((await command('ajuda', ana, null, { arguments: name })).text, /exclusivo para grupos/);
  const options = await command('ajuda', ana, chat, { arguments: 'pato' });
  assert.ok(buttons(options).length >= 2);
  await press(`el_mode_list`, bia, chat);
  const { rows: [variant] } = await pool.query(
    `SELECT v.id_elemental_variant AS id FROM gamification.tb_elemental_variant v JOIN gamification.tb_elemental_sprite s ON s.id_elemental_sprite = v.fk_id_sprite
     WHERE s.name = $1 ORDER BY id LIMIT 1`, [name]);
  await press(`el_chk_${variant.id}_${categories[0].id}`, bia, chat);
  assert.match((await press(`el_hlp_yes_${variant.id}_${ana.telegramUserId}`, bia, chat)).callbackAnswer.text, /outra pessoa/);
  const helpers = await press(`el_hlp_yes_${variant.id}_${ana.telegramUserId}`, ana, chat);
  assert.deepEqual([helpers.action, helpers.text.includes(`@${bia.username}`)], ['replace', true]);

  assert.match((await command('agradecer', ana, chat)).text, /responder/);
  assert.match((await command('agradecer', ana, chat, replyTo(ana))).text, /si mesmo/);
  const thanks = await command('agradecer', ana, chat, replyTo(bia));
  assert.match((await press(find(thanks, /agr_end/), ana, chat)).callbackAnswer.text, /Selecione/);
  const choices = await press(find(thanks, /agr_cat/), ana, chat);
  const selected = await press(find(choices, /agr_tog/), ana, chat);
  const finished = await press(find(selected, /agr_end/), ana, chat);
  assert.match(finished.text, /1 novo\(s\) elemental/);
  assert.match((await press(find(selected, /agr_end/), ana, chat)).callbackAnswer.text, /expirou/);
  assert.match((await command('guardioes', ana, chat)).text, /Bia/);
  assert.match((await command('diario', ana, chat)).text, /Ana.*obteve/);
});

test('daily skins are limited, voted and ranked per group', options, async () => {
  const skin = await contents.saveSkin(null, { feature: 'fortgirl', name: 'Luna', text: 'A girl de {user}', imageUrl: 'https://example.com/a.png', isActive: true }, null);
  const [ana, bia] = [person('Ana_*'), person('Bia')];
  const chat = group();
  assert.equal((await command('fortgirl', ana)).replyMarkup, undefined);
  const photo = await command('fortgirl', ana, chat);
  assert.equal(photo.type, 'photo');
  const vote = find(photo, /heart/);
  const voted = await press(vote, bia, chat, { telegramMessageId: 4242 });
  assert.deepEqual([voted.type, voted.replyMarkup.inline_keyboard[0][0].text], ['none', '❤️ 1']);
  assert.match((await press(vote, bia, chat)).callbackAnswer.text, /já curtiu/);
  assert.equal((await press(find(photo, /hat/), bia, chat, { telegramMessageId: 4242 })).replyMarkup.inline_keyboard[0][1].text, '😡 1');
  assert.match((await press(vote, bia, group())).callbackAnswer.text, /não encontrado/);
  const repeated = await command('fortgirl', ana, chat);
  assert.deepEqual([repeated.replyToMessageId, /😡 1/.test(repeated.text)], [4242, true]);
  assert.match((await command('ranking', bia, chat, { arguments: 'fortgirl' })).text, /MAIS ODIADA.*Ana_\*/);
  await command('tryhardme', ana, chat);
  assert.match((await command('tryhardme', ana, chat)).text, /já usou o comando hoje/);
  assert.match((await command('ranking', bia, chat, { arguments: 'tryhard' })).text, /MAIS TRYHARD/);

  const owner = person('Dono', OWNER);
  assert.match((await command('registertryhardimage', owner, null, { arguments: 'banana!!normaly', telegramPhotoFileId: 'gif-1', telegramMediaType: 'animation' })).text, /registrada/);
  const sent = await command('sendrank', owner, null, { arguments: 'tryhard' });
  const messages = sent.directMessages.filter((message) => message.chatId === chat.telegramChatId);
  assert.equal(messages.length, 2);
  assert.ok((await command('sendrank', owner, null, { arguments: 'fortgirl' })).directMessages.some((message) => message.fileUrl === 'https://example.com/a.png'));
  assert.match((await command('sendrank', ana, null, { arguments: 'x1' })).text, /apenas para administradores/);
  await contents.deleteSkin(skin.id);
});

test('duels are played, expire by walkover and feed the statistics', options, async () => {
  const [ana, bia, caio] = [person('Ana'), person('Bia'), person('Caio')];
  const chat = group();
  assert.match((await command('x1', ana)).text, /grupos/);
  assert.match((await command('x1', ana, chat, { arguments: '@bia' })).text, /responder à mensagem/);
  assert.match((await command('x1', ana, chat)).text, /Ana/);
  const duel = await command('x1', ana, chat, replyTo(bia));
  assert.match((await command('x1', bia, chat, replyTo(ana))).text, /Já existe/);
  assert.match((await press(find(duel, /attack/), caio, chat)).callbackAnswer.text, /não é seu/);
  const first = await press(find(duel, /attack/), ana, chat);
  assert.deepEqual([first.type, first.callbackAnswer.showAlert], ['none', true]);
  assert.match((await press(find(duel, /flee/), ana, chat)).callbackAnswer.text, /já escolheu/);
  const result = await press(find(duel, /flee/), bia, chat);
  assert.deepEqual([result.action, /RESULTADO/.test(result.text), /\{\w+\}/.test(result.text)], ['replace', true, false]);
  assert.match((await press(find(duel, /flee/), bia, chat)).callbackAnswer.text, /terminou/);

  const abandoned = await command('x1', caio, chat, replyTo(ana));
  await press(find(abandoned, /defend/), caio, chat, { telegramMessageId: 5150 });
  await pool.query(`UPDATE gamification.tb_duel SET expires_at = NOW() - INTERVAL '1 minute' WHERE id_duel = $1`, [find(abandoned, /defend/).slice('x1_defend_'.length)]);
  const expired = await post('/internal/duels/expired', { botId: 'fortme' });
  const notice = expired.body.duels.find((item) => item.chatId === chat.telegramChatId);
  assert.deepEqual([notice.messageId, /Caio/.test(notice.text)], [5150, true]);
  assert.ok(!(await post('/internal/duels/expired', { botId: 'fortme' })).body.duels.some((item) => item.chatId === chat.telegramChatId));
  assert.match((await command('x1stats', ana, chat)).text, /Duelos iniciados: <b>2<\/b>[\s\S]*Rei da fuga/);
  assert.match((await command('ranking', ana, chat)).text, /Caio.* 1 vitória/);
});

test('administration is global, logged and protected', options, async () => {
  const owner = person('Dono', OWNER);
  const [ana, bia] = [person('Ana'), person('Bia')];
  const chat = group();
  for (const name of ['config', 'addtemporada', 'configelemental', 'broadcast', 'addadmin', 'configmosaico']) {
    assert.match((await command(name, ana, chat)).text, /apenas para administradores/, name);
  }
  await command('help', ana, chat);
  const { rows: [scoped] } = await pool.query(
    `INSERT INTO bot_engine.tb_bot_admin (fk_id_bot, fk_id_user, fk_id_comunidade, role)
     SELECT 'fortme', i.fk_id_user, c.id_comunidade, 'admin' FROM iam.tb_user_identity i, community.tb_comunidade c
     WHERE i.provider_user_id = $1 AND c.platform_id = $2 RETURNING id_bot_admin`, [String(ana.telegramUserId), String(chat.telegramChatId)]);
  assert.ok(scoped);
  assert.match((await command('broadcast', ana, chat, { arguments: 'oi' })).text, /apenas para administradores/);

  await pool.query(`INSERT INTO bot_engine.tb_bot_channel (fk_id_bot, purpose, chat_id, thread_id) VALUES ('fortme', 'log', -100999, 3)
    ON CONFLICT (fk_id_bot, purpose) DO UPDATE SET chat_id = EXCLUDED.chat_id, thread_id = EXCLUDED.thread_id`);
  const added = await command('addadmin', owner, null, { arguments: `${bia.telegramUserId}!!Bia` });
  assert.deepEqual([added.directMessages[0].chatId, added.directMessages[0].threadId], [-100999, 3]);
  assert.match((await command('addadmin', owner, null, { arguments: `${bia.telegramUserId}!!Bia` })).text, /já faz parte/);
  assert.match((await command('help', bia)).text, /\/broadcast/);
  assert.doesNotMatch((await command('help', ana)).text, /\/broadcast/);

  const config = await command('config', bia);
  const { rows: [x1stats] } = await pool.query(`SELECT c.id_command AS id FROM bot_engine.tb_command c WHERE c.command_trigger = '/x1stats'`);
  assert.match((await press(`cmd_info_${x1stats.id}`, bia)).callbackAnswer.text, /x1stats/);
  assert.match((await press(`cmdt_${x1stats.id}`, ana)).callbackAnswer.text, /Apenas administradores/);
  assert.ok(buttons(config).includes(`cmdt_${x1stats.id}`));
  assert.match((await press(`cmdt_${x1stats.id}`, bia)).callbackAnswer.text, /desativado/);
  assert.doesNotMatch((await command('x1stats', ana, chat)).text, /Estatísticas/);
  assert.match((await press(`cmdt_${x1stats.id}`, bia)).callbackAnswer.text, /ativado/);

  assert.match((await command('broadcast', bia, null, { arguments: 'olá' })).text, /a caminho de <b>\d+/);
  assert.match((await command('rmadmin', owner, null, { arguments: String(bia.telegramUserId) })).text, /removido/);
  assert.match((await command('broadcast', bia, null, { arguments: 'olá' })).text, /apenas para administradores/);
  assert.equal((await post('/commands/naoexiste', { botId: 'fortme', correlationId: crypto.randomUUID(), telegramChatId: 1, telegramUserId: 1, chatType: 'private' })).status, 404);
  assert.equal((await post('/commands/help', { botId: 'naoexiste', correlationId: crypto.randomUUID(), telegramChatId: 1, telegramUserId: 1, chatType: 'private' })).status, 404);
});

test('seasons, elementals, covers and mosaic colours are managed from the chat', options, async () => {
  const owner = person('Dono', OWNER);
  const ana = person('Ana');
  assert.match((await command('addelemental', owner)).text, /Como registrar/);
  const code = `N${unique()}`;
  const register = (category) => command('setelemental', owner, null, {
    repliedText: `Nome: Novo ${code}\nCategoria: ${category}\nLocal: Praia\nCusto: 5\nChance: 12,5%\nDica: Brilha`, repliedAssetUrl: '/uploads/assets/novo' });
  const created = await register('básico');
  assert.match(created.text, /cadastrado/);
  assert.match((await register('Dourado')).text, /cadastrado/);
  assert.match((await register('Básico')).text, /atualizado/);
  assert.match((await register('Nada')).text, /não existe/);
  const { rows } = await pool.query(
    `SELECT v.drop_chance::float8 AS chance, v.image_url FROM gamification.tb_elemental_variant v JOIN gamification.tb_elemental_sprite s ON s.id_elemental_sprite = v.fk_id_sprite
     WHERE s.name = $1 AND v.is_active`, [`Novo ${code}`]);
  assert.deepEqual(rows, [{ chance: 12.5, image_url: '/uploads/assets/novo' }, { chance: 12.5, image_url: '/uploads/assets/novo' }]);
  const visibility = find(created, /logtog/);
  assert.match((await press(visibility, owner)).callbackAnswer.text, /cofre/);
  assert.match((await command('sprite', ana, null, { arguments: `Novo ${code}` })).type + '', /./);

  const seasons = await command('configelemental', owner);
  const sprites = await press(`cfg_season:${season.id}`, owner);
  assert.ok(buttons(seasons).includes(`cfg_season:${season.id}`));
  const vault = await press(sprites.replyMarkup.inline_keyboard.flat().find((item) => item.text.includes(season.code)).callback_data, owner);
  const before = vault.replyMarkup.inline_keyboard.flat().filter((item) => item.text.startsWith('🟢')).length;
  const changed = await press(find(vault, /^cfg_vault:.*:0$/), owner);
  assert.equal(changed.replyMarkup.inline_keyboard.flat().filter((item) => item.text.startsWith('🟢')).length, before - 1);
  await press(find(changed, /^cfg_vault:.*:1$/), owner);

  assert.match((await command('addtemporada', owner, null, { arguments: 'X' })).text, /Como registrar/);
  assert.match((await command('addtemporada', owner, null, { arguments: `${code} 8 1 Nova fase` })).text, /Nova fase/);
  assert.match((await command('elementais', ana)).text, /explorar/);
  assert.match((await press('el_mode_list', ana)).callbackAnswer.text, /Nenhum elemental/);
  assert.match((await command('settemporada', owner, null, { arguments: season.code })).text, /está ativa/);

  const mosaic = await command('configmosaico', owner);
  const plus = await press(find(mosaic, /ui_inc_/), owner);
  assert.deepEqual([plus.type, Boolean(plus.replyMarkup)], ['none', true]);
  await press(find(mosaic, /ui_dec_/), owner);
  assert.equal((await press(find(mosaic, /ui_info_/), owner)).callbackAnswer.showAlert, true);
  assert.match((await command('setui', owner, null, { arguments: 'cor_borda #112233 hacker' })).text, /#112233/);
  assert.match((await command('setui', owner, null, { arguments: 'cor_borda vermelho' })).text, /#RRGGBB/);

  assert.match((await command('addcapa', ana)).text, /Clubinho/);
  assert.match((await command('addcapaglobal', owner, null, { telegramPhotoFileId: `capa-${code}`, arguments: 'Praia' })).text, /Praia/);
  const gallery = await command('addcapa', owner);
  assert.equal(gallery.type, 'photo');
  assert.match((await press(find(gallery, /cdef/), owner)).callbackAnswer.text, /padrão/);
  assert.match((await press(find(gallery, /cset/), owner)).callbackAnswer.text, /sucesso/);
  assert.equal((await command('garden', ana)).type, 'photo');
  assert.match((await command('addcapa', owner, null, { telegramPhotoFileId: `minha-${code}` })).text, /personalizada/);
  assert.equal((await command('jardim', owner)).fileId, `minha-${code}`);
});
