// Requer um banco local descartável criado por `npm run db:reset`:
// CORE_TEST_DATABASE=<nome igual a DB_NAME> node --test test/panel.postgres.test.cjs
// As respostas também são conferidas com o OpenAPI (OPENAPI_VALIDATE_RESPONSES).
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { after, before, test } = require('node:test');

const enabled = Boolean(process.env.CORE_TEST_DATABASE)
  && process.env.CORE_TEST_DATABASE === process.env.DB_NAME
  && ['127.0.0.1', 'localhost'].includes(process.env.DB_HOST);
const options = { skip: !enabled && 'CORE_TEST_DATABASE não configurado' };

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const OWNER = 121823278;
const unique = () => 700000000 + crypto.randomInt(90_000_000);

let server; let gateway; let base; let pool; let adminToken; let uploads;
const gatewayCalls = [];
let gatewayReply = () => ({ status: 200, body: {} });

async function call(method, url, body, token) {
  const isForm = body instanceof FormData;
  const response = await fetch(base + url, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body && !isForm ? { 'content-type': 'application/json' } : {}) },
    body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined };
}
async function expect(status, promise) {
  const result = await promise;
  assert.equal(result.status, status, JSON.stringify(result.body));
  return result.body;
}
const panel = (status, method, url, body) => expect(status, call(method, url, body, adminToken));
const bot = (status, method, url, body) => expect(status, call(method, url, body, process.env.FNBR_API_TOKEN));
const group = async (extra = {}) => panel(201, 'POST', '/groups', { name: 'Grupo', platformId: `-100${unique()}`, type: 'supergroup', ...extra });

before(async () => {
  if (!enabled) return;
  uploads = fs.mkdtempSync(path.join(os.tmpdir(), 'fnbr-uploads-'));
  gateway = http.createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk)).on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
      gatewayCalls.push({ url: request.url, body, authorization: request.headers.authorization });
      const reply = gatewayReply(request.url, body);
      response.writeHead(reply.status, { 'content-type': 'application/json' }).end(JSON.stringify(reply.body));
    });
  }).listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  Object.assign(process.env, {
    NODE_ENV: 'development', JWT_SECRET: 'panel-test', FNBR_API_TOKEN: 'service-test', OPENAPI_VALIDATE_RESPONSES: '1',
    TELEGRAM_API_ROOT: `http://127.0.0.1:${gateway.address().port}`,
    GATEWAY_URL: `http://127.0.0.1:${gateway.address().port}`, GATEWAY_SECRET: 'gateway-test', UPLOADS_DIR: uploads,
  });
  ({ pool } = require('../dist/infra/database/postgres.config.js'));
  server = require('../dist/apifnbr.js').default.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  adminToken = (await call('POST', '/auth/mock')).body.token;
});

after(async () => {
  if (!enabled) return;
  await new Promise((resolve) => server.close(resolve));
  await new Promise((resolve) => gateway.close(resolve));
  await pool.end();
  fs.rmSync(uploads, { recursive: true, force: true });
});

test('every read endpoint of the panel answers with the documented format', options, async () => {
  for (const url of ['/dashboard', '/bots', '/bots/moderation', '/bots/fortme', '/bots/fortme/dashboard', '/bots/fortme/admins', '/modules',
    '/modules?botId=sorteio', '/dynamic-variables', '/groups', '/groups/modes', '/groups/channels/available', '/groups/available-groups',
    '/members', '/members?role=Admin&status=Ativo&search=c3bola&page=1&pageSize=5', '/members/roles', '/vips', '/vips/cash', '/vips/cash?month=2026-01',
    '/vips/cash/config', '/announcements', '/giveaways', '/contents', '/contents?type=skin', '/elemental-categories', '/elemental-seasons',
    '/render-templates', '/tickets', '/tickets?status=open', '/extras', '/club-plans', '/vips/promotions']) {
    await panel(200, 'GET', url);
  }
  await panel(400, 'GET', '/members?pageSize=5000');
  await panel(404, 'GET', '/bots/nao-existe');
});

test('modules, commands and permissions are managed and enforced by the bot', options, async () => {
  const code = `m${unique()}`;
  const trigger = `c${unique()}`;
  const { moduleId, commandId } = await panel(201, 'POST', '/modules', { botId: 'fortme', module: { code, name: 'Teste' }, command: { commandTrigger: trigger } });
  await panel(409, 'POST', `/modules/${moduleId}/commands`, { commandTrigger: `/${trigger}` });
  await panel(400, 'PUT', `/commands/${commandId}`, { invented: true });
  const saved = await panel(200, 'PUT', `/commands/${commandId}`, { aliases: ['Outro'], responseConfig: { text: 'Olá' }, categoryName: null });
  assert.deepEqual([saved.aliases, saved.responseConfig], [['/outro'], { text: 'Olá' }]);
  // Um comando do painel nasce público; editar outra coisa não a muda.
  assert.equal((await panel(200, 'GET', `/commands/${commandId}`)).isEphemeral, false);
  assert.equal((await panel(200, 'PUT', `/commands/${commandId}`, { isEphemeral: true })).isEphemeral, true);
  assert.equal((await panel(200, 'PUT', `/commands/${commandId}`, { description: 'Outra' })).isEphemeral, true);

  const allowed = await group();
  const user = { id: unique(), firstName: 'Ana' };
  const context = (chat, command = trigger) => bot(200, 'POST', '/bot-runtime/fortme/context', { user, chat, command });
  const here = { id: Number(allowed.platformId), type: 'supergroup', title: 'Grupo' };
  const elsewhere = { id: -Number(`100${unique()}`), type: 'supergroup', title: 'Outro' };
  assert.equal((await context(here)).command.responseText, 'Olá');
  assert.equal((await context(here)).command.isEphemeral, true);
  await panel(200, 'PUT', `/commands/${commandId}/permissions`, { accessLevel: 'community', authorizedGroupIds: [allowed.id] });
  assert.equal((await context(elsewhere)).command.reason, 'group_not_authorized');
  assert.equal((await context(here, 'outro')).command.allowed, true);
  await panel(200, 'PUT', `/commands/${commandId}/permissions`, { accessLevel: 'admin', authorizedGroupIds: [] });
  assert.equal((await context(here)).command.reason, 'admin_only');
  await panel(204, 'PATCH', `/modules/${moduleId}/status`, { status: 'inactive' });
  assert.equal((await context(here)).command.reason, 'disabled');
  assert.equal((await panel(200, 'GET', `/commands/${commandId}`)).metricExecutions, 3);
  await panel(204, 'DELETE', `/modules/${moduleId}`);

  // O código do bot depende do nome dos comandos originais: eles podem ser desligados, não renomeados ou apagados.
  const [original] = await panel(200, 'GET', '/modules?botId=fortme');
  const [builtin] = await panel(200, 'GET', `/modules/${original.id}/commands`);
  assert.equal(builtin.isCustom, false);
  await panel(409, 'PUT', `/commands/${builtin.id}`, { commandTrigger: '/outro' });
  await panel(409, 'DELETE', `/commands/${builtin.id}`);
  await panel(409, 'DELETE', `/modules/${original.id}`);
  await panel(409, 'POST', `/modules/${original.id}/commands`, { commandTrigger: '/x1' });
  assert.equal((await context(here)).command.reason, 'unknown');
});

test('groups keep untouched fields, link channels from both sides and complete the moderation config', options, async () => {
  const channel = await group({ type: 'channel', name: 'Canal' });
  const created = await group({ description: 'Original', coverImageUrl: `data:image/png;base64,${PNG.toString('base64')}` });
  assert.match(created.coverImageUrl, /^\/uploads\/assets\//);
  const cover = await fetch(base.replace('/api/v1', '') + created.coverImageUrl);
  assert.equal(cover.headers.get('content-type'), 'image/png');
  await panel(409, 'POST', '/groups', { name: 'Repetido', platformId: created.platformId, type: 'group' });
  await panel(415, 'PUT', `/groups/${created.id}`, { coverImageUrl: 'data:image/svg+xml;base64,PHN2Zz4=' });

  const linked = await panel(200, 'PUT', `/groups/${created.id}`, { isLinkedToChannel: true, linkedChannelId: channel.id });
  assert.equal(linked.description, 'Original');
  assert.equal((await panel(200, 'GET', `/groups/${channel.id}`)).linkedChannelId, created.id);
  await panel(409, 'PUT', `/groups/${created.id}`, { isForum: true });

  const url = `/groups/${created.id}/moderation-bots/guardaoi`;
  const config = await panel(200, 'GET', `${url}/config`);
  assert.equal(config.punishments.warnLimit, 3);
  await panel(400, 'PUT', `${url}/config`, { ...config, punishments: { ...config.punishments, warnLimit: 0 } });
  await panel(200, 'PUT', `${url}/config`, { ...config, punishments: { ...config.punishments, warnLimit: 5 } });
  await panel(204, 'PUT', `${url}/status`, { isEnabled: true });
  assert.equal((await panel(200, 'GET', `${url}/config`)).punishments.warnLimit, 5);
  assert.ok(gatewayCalls.some((item) => item.url === '/api/cache/invalidate' && item.body.chatId === created.platformId && item.authorization === 'Bearer gateway-test'));

  const item = await panel(201, 'POST', `/groups/${created.id}/blacklist`, { kind: 'url', pattern: 'Golpe.com' });
  assert.equal(item.pattern, 'golpe.com');
  await panel(204, 'DELETE', `/groups/${created.id}/blacklist/${item.id}`);
  await panel(204, 'DELETE', `/groups/${created.id}`);
  assert.equal((await panel(200, 'GET', '/groups')).some(({ id }) => id === created.id), false);
});

test('a punishment is stored only when Telegram accepts it, and warnings escalate to a ban', options, async () => {
  const place = await group();
  await panel(204, 'PUT', `/groups/${place.id}/moderation-bots/guardaoi/status`, { isEnabled: true });
  const telegramId = unique();
  const { userId } = await bot(200, 'POST', '/bot-runtime/guardaoi/context', {
    user: { id: telegramId, firstName: 'Bia' }, chat: { id: Number(place.platformId), type: 'supergroup' } });
  const punish = (status, body) => panel(status, 'POST', `/members/${userId}/actions`, { reason: 'Teste', ...body });

  gatewayReply = () => ({ status: 502, body: { message: 'Sem permissão no grupo.' } });
  assert.equal((await punish(502, { actionType: 'mute', groupId: place.id })).message, 'Sem permissão no grupo.');
  assert.deepEqual(await panel(200, 'GET', `/members/${userId}/actions`), []);
  gatewayReply = () => ({ status: 200, body: { failedChatIds: [], log: { chatId: -1, messageId: 55 } } });
  await punish(400, { actionType: 'warn' });

  const mute = await punish(201, { actionType: 'mute', groupId: place.id, durationHours: 2 });
  assert.deepEqual(gatewayCalls.at(-1).body.chatIds, [Number(place.platformId)]);
  assert.equal((await panel(200, 'GET', `/members/${userId}`)).status, 'Suspenso');
  await panel(200, 'DELETE', `/members/${userId}/actions/${mute.action.id}`);
  await panel(404, 'DELETE', `/members/${userId}/actions/${mute.action.id}`);
  assert.equal(gatewayCalls.at(-2).body.operation, 'revoke');
  assert.deepEqual([gatewayCalls.at(-1).url, gatewayCalls.at(-1).body], ['/internal/club/sync-member', { telegramUserId: telegramId }]);

  await punish(201, { actionType: 'warn', groupId: place.id });
  const warn = () => bot(201, 'POST', '/bot-runtime/guardaoi/moderation', {
    type: 'warn', user: { id: telegramId }, chatId: Number(place.platformId), source: 'manual', moderatorId: OWNER, reason: 'Spam' });
  assert.deepEqual([(await warn()).warnCount, (await warn()).escalation?.type], [2, 'ban']);
  const member = await panel(200, 'GET', `/members/${userId}`);
  assert.deepEqual([member.status, member.warns], ['Banido', 0]);
  const status = await bot(200, 'GET', `/bot-runtime/guardaoi/moderation/members/${telegramId}`);
  assert.deepEqual(status.actions.map((action) => action.type), ['ban']);
  assert.deepEqual(await bot(200, 'POST', '/bot-runtime/guardaoi/moderation/revoke', { type: 'ban', userId: telegramId }), { revoked: 0 });
  assert.deepEqual(await bot(200, 'POST', '/bot-runtime/guardaoi/moderation/revoke', { type: 'ban', userId: telegramId, moderatorId: OWNER }), { revoked: 1 });

  const note = await panel(201, 'POST', `/members/${userId}/notes`, { text: 'Conversado.' });
  await panel(204, 'DELETE', `/members/${userId}/notes/${note.id}`);
  assert.ok((await panel(200, 'GET', `/members/${userId}/timeline`)).some((event) => event.type === 'ban'));
  await panel(409, 'PATCH', `/members/${(await call('GET', '/auth/me', undefined, adminToken)).body.user.id}`, { status: 'banned' });
});

test('an expired punishment is returned once so the bot can release the member', options, async () => {
  const place = await group();
  const chatId = Number(place.platformId);
  const telegramId = unique();
  await bot(200, 'PUT', `/bot-runtime/guardaoi/communities/${chatId}`, { id: chatId, type: 'supergroup', title: 'Grupo' });
  const { action } = await bot(201, 'POST', '/bot-runtime/guardaoi/moderation', {
    type: 'mute', user: { id: telegramId }, chatId, source: 'manual', moderatorId: OWNER, durationHours: 1 });
  await bot(200, 'PATCH', `/bot-runtime/guardaoi/moderation/${action.id}`, { logChatId: -5, logMessageId: 901 });
  assert.equal((await bot(200, 'GET', '/bot-runtime/guardaoi/moderation/logs/901')).action.id, action.id);
  await pool.query(`UPDATE community.tb_moderation_action SET expires_at = NOW() - INTERVAL '1 second' WHERE id_action = $1`, [action.id]);
  assert.deepEqual((await bot(200, 'GET', `/bot-runtime/guardaoi/moderation/members/${telegramId}`)).actions, []);
  const expired = await bot(200, 'POST', '/bot-runtime/guardaoi/moderation/expired');
  assert.deepEqual(expired.filter(({ id }) => id === action.id), [{ id: action.id, type: 'mute', telegramUserId: telegramId, chatIds: [chatId] }]);
  assert.deepEqual((await bot(200, 'POST', '/bot-runtime/guardaoi/moderation/expired')).filter(({ id }) => id === action.id), []);
});

test('payments start and extend one subscription, and feed the cash report', options, async () => {
  const telegramId = unique();
  const receipt = { receiptFileId: 'file', receiptUniqueId: `r${telegramId}` };
  const pay = (status, body) => bot(status, 'POST', '/bot-runtime/sorteio/subscriptions/payments', { user: { id: telegramId, firstName: 'Caio' }, requestedBy: OWNER, ...body });
  const first = await pay(201, { startDate: '2031-01-01', amount: 5, ...receipt });
  assert.deepEqual([first.startedAt, first.expiresAt, first.monthlyAmount], ['2031-01-01', '2031-01-31', 5]);
  await pay(409, { amount: 3, ...receipt });
  const extended = await pay(201, { months: 2, amount: 6 });
  assert.deepEqual([extended.subscriptionId, extended.expiresAt], [first.subscriptionId, '2031-04-01']);
  await bot(403, 'POST', '/bot-runtime/sorteio/subscriptions/payments', { user: { id: telegramId }, requestedBy: telegramId });

  // R$ 5 com base de R$ 3: 60% de 3 vai para sorteios e todo o resto para a comunidade.
  const january = (await panel(200, 'GET', '/vips/cash?month=2031-01')).months[0];
  const others = january.subscribers - 1;
  if (!others) assert.deepEqual([january.income, january.raffleIncome, january.communityIncome], [8, 3.6, 4.4]);

  assert.equal((await bot(200, 'POST', '/bot-runtime/sorteio/context', { user: { id: telegramId }, command: 'caixa' })).isSubscriber, true);
  assert.equal((await bot(200, 'PUT', '/bot-runtime/sorteio/subscriptions/tag', { userId: telegramId, tag: 'Lenda' })).customTag, 'Lenda');
  await panel(200, 'PATCH', `/vips/${first.id}/benefits`, { benefitKey: 'tagCustomizada', isActive: false });
  await bot(409, 'PUT', '/bot-runtime/sorteio/subscriptions/tag', { userId: telegramId, tag: 'Outra' });
  assert.equal((await panel(200, 'PUT', `/vips/${first.id}`, { expiresAt: '2031-05-01' })).expiresAt, '2031-05-01');
  assert.equal((await panel(200, 'GET', `/vips/${first.id}/payments`)).length, 2);

  gatewayReply = () => ({ status: 200, body: {} });
  assert.equal((await panel(200, 'POST', `/vips/${first.id}/cancel`, { reason: 'Pedido' })).status, 'Inativo');
  const daily = await bot(200, 'POST', '/bot-runtime/sorteio/subscriptions/daily');
  assert.ok(daily.expired.some((vip) => vip.subscriptionId === first.subscriptionId));
  await bot(204, 'POST', '/bot-runtime/sorteio/subscriptions/ack', { subscriptionId: first.subscriptionId, event: 'access_revoked' });
  assert.ok(!(await bot(200, 'POST', '/bot-runtime/sorteio/subscriptions/daily')).expired.some((vip) => vip.subscriptionId === first.subscriptionId));

  const config = await panel(200, 'GET', '/vips/cash/config');
  assert.equal((await bot(200, 'PATCH', '/bot-runtime/sorteio/cash/config', { field: 'communityPercent', value: 30 })).rafflePercent, 70);
  await panel(400, 'PUT', '/vips/cash/config', { ...config, rafflePercent: 90 });
  await panel(200, 'PUT', '/vips/cash/config', config);
});

test('a giveaway is undone when it cannot be published and is drawn only once', options, async () => {
  const place = await group();
  gatewayReply = () => ({ status: 502, body: { message: 'Bot fora do grupo.' } });
  const title = `Sorteio ${unique()}`;
  await panel(502, 'POST', '/giveaways', { groupId: place.id, title });
  assert.equal((await panel(200, 'GET', '/giveaways')).some((item) => item.title === title), false);

  const messageId = unique();
  gatewayReply = (url) => ({ status: 200, body: url.endsWith('/publish') ? { messageId, fileId: 'foto' } : {} });
  const giveaway = await panel(201, 'POST', '/giveaways', { groupId: place.id, title, winnersCount: 2 });
  assert.equal(giveaway.telegramMessageId, messageId);
  await panel(409, 'POST', `/giveaways/${giveaway.id}/draw`, {});
  const url = `/bot-runtime/sorteio/giveaways/m${messageId}`;
  const people = Array.from({ length: 4 }, () => ({ id: unique(), firstName: 'P' }));
  const joins = await Promise.all(people.map((user) => bot(200, 'POST', `${url}/entries`, { user })));
  assert.ok(joins.every(({ result }) => result === 'joined'));
  assert.deepEqual(await bot(200, 'POST', `${url}/entries`, { user: people[0] }), { result: 'already_joined', total: 4, luck: '🎟️ Você é 1 entre 4 participantes.' });

  const draws = await Promise.all([1, 2].map(() => call('POST', `${url}/draw`, {}, process.env.FNBR_API_TOKEN)));
  assert.deepEqual(draws.map(({ status }) => status).sort(), [200, 409]);
  const drawn = await bot(200, 'GET', `/bot-runtime/sorteio/giveaways/${giveaway.number}`);
  assert.deepEqual(drawn.participants.filter((person) => person.isWinner).map((person) => person.position), [1, 2]);
  assert.equal((await bot(200, 'POST', `${url}/entries`, { user: { id: unique() } })).result, 'closed');
  await panel(409, 'DELETE', `/giveaways/${giveaway.id}`);
  assert.equal((await panel(200, 'PATCH', `/giveaways/${giveaway.id}`, { cost: 12.5 })).cost, 12.5);

  const vip = await group({ isVip: true });
  const closed = await bot(201, 'POST', '/bot-runtime/sorteio/giveaways', { chatId: Number(vip.platformId), requestedBy: OWNER, title: 'Só assinantes' });
  assert.equal((await bot(200, 'POST', `/bot-runtime/sorteio/giveaways/${closed.number}/entries`, { user: people[0] })).result, 'subscription_required');
  await bot(403, 'POST', '/bot-runtime/sorteio/giveaways', { chatId: Number(vip.platformId), requestedBy: people[0].id, title: 'Invasor' });

  await bot(201, 'POST', '/bot-runtime/sorteio/giveaways/import', {
    chatId: Number(place.platformId), requestedBy: OWNER, title: 'Antigo', participants: people, winnerIds: [people[1].id] });
});

test('the chance mode of each giveaway decides who can win, and only open ones are edited', options, async () => {
  let messageId = unique();
  gatewayReply = (url) => ({ status: 200, body: url.endsWith('/publish') ? { messageId: messageId += 1 } : {} });
  const defaults = await panel(200, 'GET', '/giveaways/chances');
  assert.equal(defaults.mode, 'balanced');
  await panel(400, 'PUT', '/giveaways/chances', { ...defaults, mode: 'outro' });
  assert.equal((await panel(200, 'PUT', '/giveaways/chances', { ...defaults, growthPercent: 40 })).growthPercent, 40);
  await panel(200, 'PUT', '/giveaways/chances', defaults);

  const place = await group();
  const create = (fields) => panel(201, 'POST', '/giveaways', { groupId: place.id, title: `Chance ${unique()}`, ...fields });
  const people = [1, 2, 3].map((index) => ({ id: unique(), firstName: `P${index}` }));
  const enter = (giveaway, user) => bot(200, 'POST', `/bot-runtime/sorteio/giveaways/${giveaway.number}/entries`, { user });
  const first = await create({ chances: { ...defaults, mode: 'random' } });
  assert.equal(first.chances.mode, 'random');
  for (const user of people) await enter(first, user);
  const winner = (await panel(200, 'POST', `/giveaways/${first.id}/draw`, {})).participants.find((person) => person.isWinner);

  // Sem chance no descanso, quem acabou de ganhar só entra se faltar gente.
  const second = await create({ winnersCount: 2, chances: { ...defaults, restPercent: 0 } });
  const lucks = [];
  for (const user of people) lucks.push((await enter(second, user)).luck);
  assert.deepEqual(lucks, ['🎟️ Por enquanto só você está participando.', '🎟️ Você é 1 entre 2 participantes.', '🎟️ Você é 1 entre 3 participantes.'], 'os números da regra ficam no painel');
  const preview = await panel(200, 'POST', '/giveaways/chances/preview', { giveawayId: second.id, chances: second.chances });
  assert.equal(preview.source, 'participants');
  assert.deepEqual(preview.people.map(({ id, chance, reason }) => [id === winner.id, chance, reason]).sort(), [[false, 1, 'newcomer'], [false, 1, 'newcomer'], [true, 0, 'resting']]);
  const rotation = await panel(200, 'POST', '/giveaways/chances/preview', { giveawayId: second.id, winnersCount: 1, chances: { ...defaults, mode: 'rotation' } });
  assert.deepEqual(rotation.people.map(({ chance }) => chance), [0.5, 0.5, 0]);
  const drawn = await panel(200, 'POST', `/giveaways/${second.id}/draw`, {});
  assert.equal(drawn.participants.find((person) => person.id === winner.id).isWinner, false);
  assert.equal(drawn.participants.find((person) => person.id === winner.id).weight, 0);
  await panel(409, 'PATCH', `/giveaways/${second.id}`, { title: 'Tarde demais' });

  const third = await create({ countsInHistory: false });
  const edited = await panel(200, 'PATCH', `/giveaways/${third.id}`, { title: 'Novo título', value: null, winnersCount: 3, requiresSubscription: true, chances: { ...defaults, mode: 'rotation' } });
  assert.deepEqual([edited.title, edited.winnersCount, edited.chances.mode, edited.countsInHistory, edited.requiresSubscription], ['Novo título', 3, 'rotation', false, true]);
  assert.equal((await enter(third, people[0])).result, 'subscription_required');
  assert.equal((await panel(200, 'PATCH', `/giveaways/${third.id}`, { requiresSubscription: false })).requiresSubscription, false);
  assert.match(gatewayCalls.at(-1).body.giveaway.chanceText, /menos vezes/);
  const mine = await bot(200, 'GET', `/bot-runtime/sorteio/members/${people[0].id}/giveaways`);
  assert.equal(mine.open.find((item) => item.number === third.number).hasJoined, false);
  assert.ok(mine.wins.length >= 1);
  assert.match(mine.open.find((item) => item.number === third.number).luck, /primeira pessoa/);
  await panel(200, 'DELETE', `/giveaways/${third.id}`);
});

test('the rules are written in the panel, keep every version and are sent with the values of today', options, async () => {
  const before = await panel(200, 'GET', '/giveaways/rules');
  const live = await bot(200, 'GET', '/bot-runtime/sorteio/rules');
  assert.match(live.text, /REGULAMENTO[\s\S]*por mês/);
  assert.doesNotMatch(live.text, /\{\{/);
  for (const text of ['Olá {{nada}}', '<b>aberto', 'x'.repeat(4097), '{{button:Ler|exemplo}}', '   ']) await panel(400, 'POST', '/giveaways/rules', { text });
  const text = 'Regras <b>novas</b>: {{base_value}} {{button:Ler mais|https://exemplo.com}}';
  const saved = await panel(201, 'POST', '/giveaways/rules', { text, note: 'Mais curto' });
  assert.equal(saved.versions.length, before.versions.length + 1);
  assert.deepEqual([saved.versions[0].text, saved.versions[0].note, saved.versions[1].text], [text, 'Mais curto', before.versions[0].text]);
  assert.ok(saved.versions[0].author);
  await panel(409, 'POST', '/giveaways/rules', { text });
  const sent = await bot(200, 'GET', '/bot-runtime/sorteio/rules');
  assert.match(sent.text, /^Regras <b>novas<\/b>: R\$ \d+,\d\d$/);
  assert.deepEqual(sent.buttons, [[{ text: 'Ler mais', url: 'https://exemplo.com' }]]);
  assert.equal((await panel(201, 'POST', '/giveaways/rules', { text: before.versions[0].text })).versions.length, before.versions.length + 2);
});

test('a ban by mistake is undone in every group, with or without a record', options, async () => {
  const [place, vip] = [await group(), await group({ isVip: true })];
  for (const item of [place, vip]) await panel(204, 'PUT', `/groups/${item.id}/moderation-bots/guardaoi/status`, { isEnabled: true });
  const telegramId = unique();
  const { userId } = await bot(200, 'POST', '/bot-runtime/guardaoi/context', { user: { id: telegramId, firstName: 'Engano' }, chat: { id: Number(place.platformId), type: 'supergroup' } });
  gatewayReply = () => ({ status: 200, body: { failedChatIds: [], log: null } });
  await panel(201, 'POST', `/members/${userId}/actions`, { actionType: 'ban', groupId: place.id, reason: 'Engano' });
  await panel(201, 'POST', `/members/${userId}/actions`, { actionType: 'ban', reason: 'Engano' });

  gatewayReply = () => ({ status: 502, body: { message: 'O Telegram recusou a operação.' } });
  await panel(502, 'POST', `/members/${userId}/release-ban`);
  assert.equal((await panel(200, 'GET', `/members/${userId}`)).status, 'Banido', 'recusado, nada muda');

  gatewayReply = (url) => ({ status: 200, body: url.endsWith('/unbanned') ? { isNotified: true } : { failedChatIds: [Number(vip.platformId)], wasBanned: true } });
  assert.deepEqual(await panel(200, 'POST', `/members/${userId}/release-ban`), { revoked: 2, wasBanned: true, failedGroups: [vip.name], isNotified: true });
  const order = gatewayCalls.at(-2).body;
  assert.equal(order.operation, 'revoke');
  for (const item of [place, vip]) assert.ok(order.chatIds.includes(Number(item.platformId)));
  assert.deepEqual(gatewayCalls.at(-1), { ...gatewayCalls.at(-1), url: '/internal/members/unbanned', body: { telegramUserId: telegramId, groupName: null } });
  assert.equal((await panel(200, 'GET', `/members/${userId}`)).status, 'Ativo');

  // Banido à mão no Telegram: não há registro, e mesmo assim dá para desfazer.
  assert.deepEqual(await panel(200, 'POST', `/members/${userId}/release-ban`), { revoked: 0, wasBanned: true, failedGroups: [vip.name], isNotified: true });
  gatewayReply = () => ({ status: 200, body: { failedChatIds: [], wasBanned: false } });
  assert.deepEqual(await panel(200, 'POST', `/members/${userId}/release-ban`), { revoked: 0, wasBanned: false, failedGroups: [], isNotified: false });
  assert.match(gatewayCalls.at(-1).url, /moderate$/, 'quem não estava banido não recebe aviso');
});

test('who stops subscribing stays in the list but cannot win a Clubinho giveaway', options, async () => {
  gatewayReply = (url) => ({ status: 200, body: url.endsWith('/publish') ? { messageId: unique() } : {} });
  const vip = await group({ isVip: true });
  const giveaway = await panel(201, 'POST', '/giveaways', { groupId: vip.id, title: 'Do Clubinho', winnersCount: 2, requiresSubscription: true });
  const people = [1, 2].map((index) => ({ id: unique(), firstName: `Assinante ${index}` }));
  for (const [index, user] of people.entries()) {
    await bot(201, 'POST', '/bot-runtime/sorteio/subscriptions/payments', { user, requestedBy: OWNER, months: 1, amount: 5, receiptFileId: `g${index}${user.id}`, receiptUniqueId: `g${index}${user.id}` });
    assert.equal((await bot(200, 'POST', `/bot-runtime/sorteio/giveaways/${giveaway.number}/entries`, { user })).result, 'joined');
  }
  await bot(200, 'POST', '/bot-runtime/sorteio/subscriptions/cancel', { userId: people[0].id });
  const { people: seen } = await panel(200, 'POST', '/giveaways/chances/preview', { giveawayId: giveaway.id, chances: giveaway.chances });
  assert.deepEqual(seen.map(({ reason }) => reason), ['newcomer', 'not_subscriber']);
  const drawn = await panel(200, 'POST', `/giveaways/${giveaway.id}/draw`, {});
  assert.deepEqual(drawn.participants.map(({ telegramId, isWinner }) => [telegramId, isWinner]), [[people[1].id, true], [people[0].id, false]]);
});

test('announcement deliveries are claimed once, retried and closed', options, async () => {
  const places = [await group(), await group()];
  const content = `Aviso ${unique()}`;
  await panel(400, 'POST', '/announcements', { botId: 'guardaoi', title: 'Aviso', content, targetIds: [] });
  const draft = await panel(201, 'POST', '/announcements', { botId: 'guardaoi', title: 'Rascunho', content, targetIds: [], draft: true });
  assert.equal(draft.status, 'Rascunho');
  await panel(204, 'DELETE', `/announcements/${draft.id}`);
  const future = await panel(201, 'POST', '/announcements', {
    botId: 'guardaoi', title: 'Futuro', content, targetIds: [places[0].id], scheduleDate: new Date(Date.now() + 3600_000).toISOString() });
  assert.equal(future.status, 'Agendado');
  const { id } = await panel(201, 'POST', '/announcements', { botId: 'guardaoi', title: 'Aviso', content, targetIds: places.map((place) => place.id) });

  const claims = await Promise.all([1, 2, 3].map(() => bot(200, 'POST', '/bot-deliveries/claim')));
  const mine = claims.flat().filter((delivery) => delivery.announcementId === id);
  assert.deepEqual(mine.map((delivery) => delivery.communityId).sort(), places.map((place) => place.id).sort());
  assert.ok(!claims.flat().some((delivery) => delivery.announcementId === future.id));
  await panel(409, 'PUT', `/announcements/${id}`, { botId: 'guardaoi', title: 'Tarde', content, targetIds: [places[0].id] });

  const report = (place, body) => bot(204, 'POST', `/bot-deliveries/${id}/${place.id}`, body);
  await report(places[0], { messageId: 10 });
  await report(places[1], { error: 'Too Many Requests' });
  assert.equal((await bot(200, 'POST', '/bot-deliveries/claim')).some((delivery) => delivery.announcementId === id), false);
  await pool.query('UPDATE bot_engine.tb_announcement_target SET lease_expires_at = NOW() WHERE fk_id_announcement = $1 AND status = $2', [id, 'pending']);
  assert.equal((await bot(200, 'POST', '/bot-deliveries/claim')).filter((delivery) => delivery.announcementId === id)[0].attempt, 2);
  await report(places[1], { error: 'bot was kicked', permanent: true });
  const finished = (await panel(200, 'GET', '/announcements')).data.find((item) => item.id === id);
  assert.deepEqual([finished.status, finished.deliveredCount, finished.failedCount], ['Enviado', 1, 1]);
});

test('elementals, skins, categories and seasons are edited without losing collections', options, async () => {
  const season = await panel(201, 'POST', '/elemental-seasons', { code: `T${unique()}`, name: 'Teste' });
  const [first, second] = await panel(200, 'GET', '/elemental-categories');
  const name = `Elemental ${unique()}`;
  const created = await panel(201, 'POST', '/contents/elementals', {
    name, variants: [{ categoryId: first.id, name: 'A', summonCost: 10, dropChance: 1.5, isAvailable: true }, { categoryId: second.id, name: 'B' }] });
  assert.deepEqual(created.variants.map((variant) => variant.isAvailable), [true, true]);
  await panel(400, 'PUT', `/contents/elementals/${created.id}`, { name, variants: [{ categoryId: first.id, name: 'A' }, { categoryId: first.id, name: 'A2' }] });
  const updated = await panel(200, 'PUT', `/contents/elementals/${created.id}`, { name, variants: [{ ...created.variants[0], isAvailable: false }] });
  assert.deepEqual(updated.variants.map((variant) => [variant.id, variant.isActive, variant.isAvailable]),
    [[created.variants[0].id, true, false], [created.variants[1].id, false, true]]);
  await panel(204, 'PUT', `/elemental-seasons/${season.id}/variants/${created.variants[0].id}`, { isAvailable: true });
  // Cada variação tem a própria raridade.
  const rare = await panel(200, 'PUT', `/contents/elementals/${created.id}`, { name, imageUrl: 'https://example.com/a.png', variants: [
    { ...updated.variants[0], rarity: 'mitico', imageUrl: 'https://example.com/v.png' }, { ...updated.variants[1], rarity: 'comum' }] });
  assert.deepEqual(rare.variants.map((variant) => variant.rarity), ['mitico', 'comum']);
  const changed = await panel(200, 'PUT', `/contents/elementals/${created.id}`, { name, imageUrl: rare.imageUrl, variants: [{ ...rare.variants[0], rarity: 'raro' }, rare.variants[1]] });
  assert.deepEqual(changed.variants.map((variant) => variant.rarity), ['raro', 'comum']);
  const without = await panel(200, 'DELETE', `/contents/elementals/${created.id}/image?variantId=${rare.variants[0].id}`);
  assert.deepEqual([without.imageUrl, without.variants[0].imageUrl], ['https://example.com/a.png', null]);
  assert.equal((await panel(200, 'DELETE', `/contents/elementals/${created.id}/image`)).imageUrl, null);

  await panel(204, 'DELETE', `/contents/elementals/${created.id}`);
  const isActive = async () => (await panel(200, 'GET', '/contents?type=elemental')).find((item) => item.id === String(created.id)).isActive;
  assert.equal(await isActive(), false);
  await panel(200, 'POST', `/contents/elementals/${created.id}/activate`);
  assert.equal(await isActive(), true);

  const category = await panel(200, 'PUT', `/elemental-categories/${first.id}`, { ...first, backgroundUrl: 'https://example.com/fundo.png' });
  assert.equal(category.backgroundUrl, 'https://example.com/fundo.png');
  await panel(400, 'PUT', `/elemental-categories/${first.id}`, { ...first, cardColor: 'azul' });
  await panel(200, 'PUT', `/elemental-categories/${first.id}`, first);

  await panel(400, 'POST', '/contents/skins', { feature: 'fortme', name: 'Sem imagem' });
  await panel(400, 'POST', '/contents/skins', { feature: 'tryhardme', name: 'Sem tipo', telegramFileId: 'x' });
  const skin = await panel(201, 'POST', '/contents/skins', { feature: 'fortme', name: 'Skin', text: 'Oi', telegramFileId: 'x' });
  await panel(200, 'PUT', `/contents/skins/${skin.id}`, { ...skin, name: 'Outra' });
  await panel(204, 'DELETE', `/contents/skins/${skin.id}`);
  await panel(404, 'GET', `/contents/skins/${skin.id}`);
});

test('image templates accept only uploaded assets and keep immutable versions', options, async () => {
  const form = new FormData();
  form.set('file', new Blob([PNG, crypto.randomBytes(8)], { type: 'text/plain' }), '../../fuga.png');
  const asset = await panel(201, 'POST', '/render-assets', form);
  assert.deepEqual([asset.mimeType, asset.width, asset.height, asset.fileName], ['image/png', 1, 1, 'fuga.png']);
  const invalid = new FormData();
  invalid.set('file', new Blob(['<svg onload="alert(1)">'], { type: 'image/png' }), 'a.png');
  await panel(415, 'POST', '/render-assets', invalid);
  await panel(400, 'POST', '/render-assets', new FormData());

  const template = await panel(201, 'POST', '/render-templates', { botId: 'fortme', code: `t${unique()}`, name: 'Teste' });
  const save = (status, src) => panel(status, 'POST', `/render-templates/${template.id}/versions`, {
    width: 600, height: 900, fabricVersion: '7.4.0', canvas: { objects: [{ type: 'Group', objects: [{ type: 'Image', src }] }] } });
  for (const src of ['data:image/png;base64,AAAA', 'blob:http://x', 'http://localhost/a.png', 'https://example.com/a.png', `asset://${crypto.randomUUID()}`]) await save(400, src);
  const versions = await Promise.all([save(201, asset.reference), save(201, '')]);
  assert.deepEqual(versions.map(({ version }) => version).sort(), [1, 2]);
  const published = await panel(200, 'POST', `/render-templates/${template.id}/publish`, { version: 1 });
  assert.deepEqual([published.publishedVersion, published.latestVersion], [1, 2]);
  await panel(404, 'POST', `/render-templates/${template.id}/publish`, { version: 9 });
});

test('tickets, keyword replies, cleanup and channels serve the moderation bot', options, async () => {
  const runtime = '/bot-runtime/guardaoi';
  const place = await group();
  const chatId = Number(place.platformId);
  const user = { id: unique(), firstName: 'Duda' };
  await bot(200, 'PUT', `${runtime}/channels/ticket:duvida`, { chatId: -50, threadId: 7 });
  const opened = await bot(200, 'POST', `${runtime}/tickets`, { user, type: 'duvida', message: 'Ajuda' });
  assert.deepEqual([opened.created, opened.channel.threadId], [true, 7]);
  assert.equal((await bot(200, 'POST', `${runtime}/tickets`, { user, type: 'elogio' })).created, false);
  const serviceMessageId = unique();
  await bot(200, 'PATCH', `${runtime}/tickets/${opened.ticket.id}`, { serviceChatId: -50, serviceMessageId, attendantId: OWNER, status: 'in_progress' });
  await bot(204, 'POST', `${runtime}/tickets/${opened.ticket.id}/messages`, { authorId: OWNER, fromStaff: true, text: 'Olá', serviceMessageId: serviceMessageId + 1 });
  assert.equal((await bot(200, 'GET', `${runtime}/tickets/open?serviceMessageId=${serviceMessageId + 1}`)).id, opened.ticket.id);
  assert.equal((await panel(200, 'GET', `/tickets/${opened.ticket.id}`)).messages.length, 2);
  await panel(200, 'POST', `/tickets/${opened.ticket.id}/close`);
  await bot(404, 'GET', `${runtime}/tickets/open?userId=${user.id}`);

  const keyword = `k${unique()}`;
  await bot(200, 'PUT', `${runtime}/extras/${keyword}`, { text: 'Resposta' });
  await bot(400, 'PUT', `${runtime}/extras/${keyword}`, { mediaType: 'photo' });
  assert.ok((await panel(200, 'GET', '/extras')).some((extra) => extra.keyword === keyword));
  await bot(204, 'DELETE', `${runtime}/extras/${keyword}`);

  const gif = (messageId) => bot(200, 'POST', `${runtime}/cleanup`, { chatId, messageId, userId: user.id, kind: 'gif', delaySeconds: 60 });
  await gif(1);
  assert.equal((await gif(2)).recentCount, 2);
  await pool.query('UPDATE community.tb_message_cleanup SET delete_at = NOW() WHERE chat_id = $1 AND message_id = 1', [chatId]);
  assert.deepEqual((await bot(200, 'POST', `${runtime}/cleanup/due`)).filter((item) => item.chatId === chatId), [{ chatId, messageId: 1, kind: 'gif' }]);

  await bot(404, 'PATCH', `${runtime}/communities/${chatId}`, { isEnabled: true });
  await bot(200, 'PUT', `${runtime}/communities/${chatId}`, { id: chatId, type: 'supergroup', title: 'Grupo' });
  await bot(200, 'PATCH', `${runtime}/communities/${chatId}`, { config: { nightMode: { status: true } }, state: { welcomeMessageId: 5, old: 1 } });
  const changed = await bot(200, 'PATCH', `${runtime}/communities/${chatId}`, { config: { nightMode: { start: '01:00' } }, state: { old: null } });
  assert.deepEqual([changed.config.nightMode, changed.state], [{ status: true, start: '01:00', end: '05:30' }, { welcomeMessageId: 5 }]);
  const member = await bot(200, 'PATCH', `${runtime}/members/${user.id}`, { chatId, rulesAccepted: true, customTag: 'Pro' });
  assert.deepEqual([member.rulesAccepted, member.customTag, member.isMutedManually], [true, 'Pro', false]);
});

test('bot administrators are granted by administrators only, and broadcasts reach active groups', options, async () => {
  const runtime = '/bot-runtime/fortme';
  const chatId = -Number(`100${unique()}`);
  const user = { id: unique(), firstName: 'Edu' };
  await bot(200, 'POST', `${runtime}/context`, { user, chat: { id: chatId, type: 'supergroup' } });
  await bot(403, 'POST', `${runtime}/admins`, { user, role: 'admin', requestedBy: user.id });
  await bot(201, 'POST', `${runtime}/admins`, { user, role: 'moderator', chatId, requestedBy: OWNER });
  const role = async (chat) => (await bot(200, 'POST', `${runtime}/context`, { user, chat })).role;
  assert.deepEqual([await role({ id: chatId, type: 'supergroup' }), await role()], ['moderator', null]);
  await bot(403, 'POST', `${runtime}/broadcasts`, { title: 'Aviso', content: 'Oi', requestedBy: user.id });
  const sent = await bot(201, 'POST', `${runtime}/broadcasts`, { title: 'Aviso', sourceChatId: 1, sourceMessageId: 2, requestedBy: OWNER });
  assert.ok(sent.targets >= 1);
  await bot(400, 'POST', `${runtime}/broadcasts`, { title: 'Aviso', requestedBy: OWNER });
  await bot(204, 'DELETE', `${runtime}/admins/${user.id}?requestedBy=${OWNER}`);
  await pool.query('DELETE FROM bot_engine.tb_announcement WHERE id_announcement = $1', [sent.id]);
});

const commandsOf = async (botId) => (await Promise.all((await panel(200, 'GET', `/modules?botId=${botId}`)).map((module) => panel(200, 'GET', `/modules/${module.id}/commands`)))).flat();

test('a bot copy keeps its own identity and data, and only goes online after the gateway confirms', options, async () => {
  const id = `copia${unique()}`; const token = `${unique()}:${'a'.repeat(35)}`;
  const username = `Copia${unique()}Bot`;
  const reply = gatewayReply; gatewayCalls.length = 0;
  const jardim = (await commandsOf('fortme')).find((command) => command.commandTrigger === '/jardim');
  await panel(200, 'PUT', `/commands/${jardim.id}`, { responseConfig: { text: 'Jardim de {{name}}' } });
  await pool.query(`UPDATE bot_engine.tb_bot SET config_data = '{"mosaic":{"columns":5},"logChatId":-100}' WHERE id_bot = 'fortme'`);
  try {
    const input = { sourceBotId: 'fortme', id, name: 'FortMe Girls', token, responses: true, settings: true, templates: true };
    gatewayReply = (url) => url.endsWith('/getMe') ? { status: 401, body: { ok: false } } : { status: 200, body: {} };
    const refused = await panel(400, 'POST', '/bots', input);
    assert.ok(!JSON.stringify(refused).includes(token));
    gatewayReply = (url) => url.endsWith('/getMe')
      ? { status: 200, body: { ok: true, result: { id: Number(token.split(':')[0]), is_bot: true, username, first_name: 'Cópia' } } } : { status: 200, body: {} };

    const preview = await panel(200, 'GET', '/bots/fortme/copy-preview');
    assert.deepEqual(preview.settings, ['mosaic']);
    const created = await panel(201, 'POST', '/bots', input);
    assert.ok(!JSON.stringify(created).includes(token));
    assert.deepEqual([created.status, created.sourceBotId, created.username, created.config], ['offline', 'fortme', `@${username}`, { mosaic: { columns: 5 } }]);
    await panel(409, 'POST', '/bots', { ...input, id: `${id}x` });

    const commands = await commandsOf(id);
    assert.equal(commands.length, preview.commands);
    const copied = commands.find((command) => command.commandTrigger === '/jardim');
    assert.equal(copied.responseConfig.text, 'Jardim de {{name}}');
    assert.equal((await panel(200, 'GET', `/commands/${copied.id}/capabilities`)).defaultTemplate, 'garden_cover');
    await panel(200, 'PUT', `/commands/${copied.id}`, { responseConfig: { text: 'Outro' } });
    const original = (await commandsOf('fortme')).find((command) => command.id === jardim.id);
    assert.equal(original.responseConfig.text, 'Jardim de {{name}}');
    const templates = await panel(200, 'GET', `/render-templates?botId=${id}`);
    assert.deepEqual([templates.length, templates.every((item) => item.publishedVersion === 1)], [preview.templates, true]);
    assert.deepEqual([await panel(200, 'GET', `/bots/${id}/admins`), await panel(200, 'GET', `/bots/${id}/channels`)], [[], []]);

    await panel(409, 'PATCH', `/bots/${id}`, { status: 'online' });
    gatewayReply = () => ({ status: 502, body: { message: 'O Telegram recusou o webhook.' } });
    await panel(502, 'POST', `/bots/${id}/activate`);
    assert.equal((await panel(200, 'GET', `/bots/${id}`)).status, 'offline');
    gatewayReply = () => ({ status: 200, body: {} });
    assert.equal((await panel(200, 'POST', `/bots/${id}/activate`)).status, 'online');
    assert.ok(gatewayCalls.some((call) => call.url === `/internal/bots/${id}/start`));
  } finally {
    gatewayReply = reply;
    await pool.query('DELETE FROM bot_engine.tb_bot WHERE id_bot = $1', [id]);
    await pool.query(`UPDATE bot_engine.tb_bot SET config_data = '{}' WHERE id_bot = 'fortme'`);
    await panel(200, 'PUT', `/commands/${jardim.id}`, { responseConfig: {} });
  }
});

test('a ticket belongs to the bot that opened it', options, async () => {
  const user = { id: unique(), firstName: 'Ana' };
  const { ticket } = await bot(200, 'POST', '/bot-runtime/guardaoi/tickets', { user, type: 'duvida' });
  assert.equal(ticket.botId, 'guardaoi');
  assert.equal((await bot(200, 'GET', `/bot-runtime/guardaoi/tickets/open?userId=${user.id}`)).id, ticket.id);
  await bot(404, 'GET', `/bot-runtime/ioguard/tickets/open?userId=${user.id}`);
  const again = await bot(200, 'POST', '/bot-runtime/ioguard/tickets', { user, type: 'duvida' });
  assert.deepEqual([again.created, again.ticket.botId], [false, 'guardaoi']);
});
