// Conversa do atendimento no grupo da equipe e escolha dos códigos de apoiador nas imagens.
// Requer um banco local descartável: CORE_TEST_DATABASE=<nome igual a DB_NAME> node --test test/support-codes.postgres.test.cjs
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { once } = require('node:events');
const { after, before, test } = require('node:test');

const enabled = Boolean(process.env.CORE_TEST_DATABASE)
  && process.env.CORE_TEST_DATABASE === process.env.DB_NAME
  && ['127.0.0.1', 'localhost'].includes(process.env.DB_HOST);
const options = { skip: !enabled && 'CORE_TEST_DATABASE não configurado' };

const unique = () => 600000000 + crypto.randomInt(90_000_000);
const tag = `Sc${unique()}`;
let pool; let server; let base; let admin; let supporters;

async function call(status, method, url, body, token) {
  const response = await fetch(base + url, {
    method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
  const text = await response.text();
  assert.equal(response.status, status, `${method} ${url}: ${text}`);
  return text ? JSON.parse(text) : undefined;
}
const runtime = (status, method, path, body) => call(status, method, `/bot-runtime/guardaoi${path}`, body, 'service-test');
const person = (firstName) => ({ id: unique(), firstName, username: null });

before(async () => {
  if (!enabled) return;
  Object.assign(process.env, {
    NODE_ENV: 'development', JWT_SECRET: 'support-test', FNBR_API_TOKEN: 'service-test', OPENAPI_VALIDATE_RESPONSES: '1', GATEWAY_URL: 'http://127.0.0.1:9', GATEWAY_SECRET: 'x' });
  ({ pool } = require('../dist/infra/database/postgres.config.js'));
  ({ supportersService: supporters } = require('../dist/modules/supporters/supporters.service.js'));
  const app = require('../dist/apifnbr.js').default;
  await require('../dist/modules/replays/replays.bootstrap.js').registerReplayIngestion(app);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  admin = (await call(200, 'POST', '/auth/mock')).token;
});

after(async () => {
  if (!enabled) return;
  await new Promise((resolve) => server.close(resolve));
  await pool.query('DELETE FROM economy.tb_supporter_code WHERE code LIKE $1', [`${tag}%`]);
  await pool.query('DELETE FROM community.tb_comunidade WHERE name LIKE $1', [`${tag}%`]);
  await pool.end();
});

test('o ticket mostra o que foi dito no grupo da equipe entre a entrada e a saída da pessoa', options, async () => {
  const [ana, staff] = [person('Ana'), person('Equipe')];
  const chatId = -1000000000000 - unique();
  const say = (from, messageId, text, date = Math.floor(Date.now() / 1000)) => runtime(200, 'POST', '/support-chat/messages', { chatId, messageId, author: from, text, date });

  const { ticket } = await runtime(200, 'POST', '/tickets', { user: ana, type: 'duvida' });
  await runtime(200, 'PATCH', `/tickets/${ticket.id}`, { status: 'in_progress', serviceChatId: chatId });
  await runtime(204, 'POST', `/tickets/${ticket.id}/messages`, { authorId: ana.id, fromStaff: false, text: 'oi pelo privado' });
  // Antes de alguém com ticket entrar, o grupo é só da equipe: nada é gravado.
  assert.deepEqual(await say(staff, 90, 'conversa da equipe'), { recorded: false });

  await runtime(204, 'POST', `/tickets/${ticket.id}/joined`, { chatId, messageId: 100 });
  assert.deepEqual(await say(ana, 101, 'cheguei no grupo'), { recorded: true });
  assert.deepEqual(await say(staff, 102, 'em que posso ajudar?'), { recorded: true });
  await call(200, 'POST', `/bot-runtime/guardaoi/support-chat/messages`, { chatId, messageId: 103, author: staff, mediaType: 'photo', date: Math.floor(Date.now() / 1000) }, 'service-test');
  // Mensagem anterior ao marco não entra, mesmo chegando depois.
  assert.deepEqual(await say(staff, 99, 'atrasada'), { recorded: false });

  await runtime(204, 'POST', '/support-chat/left', { chatId, userId: ana.id });
  assert.deepEqual(await say(staff, 104, 'depois da saída'), { recorded: false });

  const { messages } = await call(200, 'GET', `/tickets/${ticket.id}`, undefined, admin);
  assert.deepEqual(messages.map((item) => [item.place, item.fromStaff, item.text]), [
    ['private', false, 'oi pelo privado'],
    ['group', false, 'cheguei no grupo'],
    ['group', true, 'em que posso ajudar?'],
    ['group', true, '[photo]'],
  ]);

  // Voltar ao grupo no mesmo ticket reabre a conversa sem perder o início.
  await runtime(204, 'POST', `/tickets/${ticket.id}/joined`, { chatId, messageId: 200 });
  assert.deepEqual(await say(ana, 201, 'voltei'), { recorded: true });
  await call(200, 'POST', `/tickets/${ticket.id}/close`, undefined, admin);
  assert.deepEqual(await say(staff, 202, 'já encerrado'), { recorded: false });
  const closed = await call(200, 'GET', `/tickets/${ticket.id}`, undefined, admin);
  assert.equal(closed.messages.at(-1).text, 'voltei');
  await runtime(409, 'POST', `/tickets/${ticket.id}/joined`, { chatId, messageId: 300 });
});

test('cada imagem escreve os códigos liberados para o grupo, no modo escolhido na camada do Fabric', options, async (t) => {
  const { rows: [{ id: groupId }] } = await pool.query(
    `INSERT INTO community.tb_comunidade (name, platform, platform_id, type, fk_id_mode)
     SELECT $1, 'telegram', $2, 'supergroup', id_mode FROM community.tb_mode ORDER BY id_mode LIMIT 1 RETURNING id_comunidade AS id`, [`${tag} grupo`, String(-unique())]);
  // Só os códigos deste teste: os outros saem das imagens enquanto ele roda.
  await pool.query(`UPDATE economy.tb_supporter_code SET is_active = FALSE WHERE code NOT LIKE $1 AND is_active RETURNING id_supporter_code`, [`${tag}%`])
    .then(({ rows }) => t.after(() => pool.query('UPDATE economy.tb_supporter_code SET is_active = TRUE WHERE id_supporter_code = ANY($1)', [rows.map((row) => row.id_supporter_code)])));
  const save = (code, extra) => call(201, 'POST', '/contents/supporter-codes', { code, ownerName: 'X', placements: ['card'], ...extra }, admin);
  const everywhere = await save(`${tag}A`, { sortOrder: 1 });
  const grouped = await save(`${tag}B`, { sortOrder: 2, communityIds: [groupId] });
  assert.deepEqual([everywhere.communityIds, grouped.communityIds], [[], [groupId]]);
  await call(400, 'POST', '/contents/supporter-codes', { code: `${tag}C`, ownerName: 'X', placements: ['card'], communityIds: [crypto.randomUUID()] }, admin);

  // Sem modo na camada, vale a regra de "Imagens dos bots" da página Códigos de apoiador. Ela volta ao fim.
  const { rows: [rule] } = await pool.query(`SELECT mode, code_ids FROM economy.tb_supporter_placement WHERE placement = 'card'`);
  t.after(() => rule && pool.query(`UPDATE economy.tb_supporter_placement SET mode = $1, code_ids = $2 WHERE placement = 'card'`, [rule.mode, rule.code_ids]));
  await call(200, 'PUT', '/contents/supporter-placements/card', { mode: 'group', codeIds: [grouped.id, everywhere.id] }, admin);
  assert.deepEqual(await supporters.cardCodes(null), [`${tag}A`]);
  assert.deepEqual(await supporters.cardCodes(groupId), [`${tag}A`, `${tag}B`], 'na ordem dos códigos');
  await call(200, 'PUT', '/contents/supporter-placements/card', { mode: 'fixed', codeIds: [grouped.id, everywhere.id] }, admin);
  assert.deepEqual(await supporters.cardCodes(groupId), [`${tag}B`]);
  assert.deepEqual(await supporters.cardCodes(null), [], 'o fixo restrito a um grupo não aparece fora dele');
  await call(400, 'PUT', '/contents/supporter-placements/card', { mode: 'group', codeIds: [] }, admin);

  assert.deepEqual(await supporters.cardCodes(groupId, { mode: 'all' }), [`${tag}A`, `${tag}B`]);
  assert.deepEqual(await supporters.cardCodes(null, { mode: 'all' }), [`${tag}A`], 'restrito a grupo não aparece no privado nem no site');
  assert.deepEqual(await supporters.cardCodes(null, { mode: 'fixed', code: `${tag}B` }), [`${tag}B`]);
  assert.deepEqual(await supporters.cardCodes(groupId, { mode: 'fixed', code: 'NAOEXISTE' }), [`${tag}A`]);
  const drawn = new Set();
  for (let index = 0; index < 30; index += 1) for (const code of await supporters.cardCodes(groupId, { mode: 'random' })) drawn.add(code);
  assert.deepEqual([...drawn].sort(), [`${tag}A`, `${tag}B`]);
});

test('/comprovante é um atalho do /paguei no bot de sorteio e a página dos códigos tem permissão própria', options, async () => {
  const { rows } = await pool.query(
    `SELECT c.command_trigger FROM bot_engine.tb_command c JOIN bot_engine.tb_module m ON m.id_module = c.fk_id_module WHERE m.fk_id_bot = 'sorteio' AND c.command_trigger = '/paguei' AND '/comprovante' = ANY(c.aliases)`);
  assert.equal(rows.length, 1);
  const { rows: [permission] } = await pool.query(`SELECT route FROM iam.tb_permission WHERE code = 'supporters.manage'`);
  assert.equal(permission.route, '/apoiadores');
});

test('each bot has its own supporter message, and it reaches the answers by itself', options, async () => {
  const code = await call(201, 'POST', '/contents/supporter-codes', { code: `${tag}<B`, ownerName: 'Ana' }, admin);
  const save = (status, botId, input) => call(status, 'PUT', `/contents/supporter-bots/${botId}`, input, admin);
  const answer = async (body = {}) => (await runtime(200, 'POST', '/commands/regras/response', { values: { user: 'Ana' }, ...body })).text;
  const { rows: [custom] } = await pool.query(
    `INSERT INTO bot_engine.tb_command (fk_id_module, command_trigger, description, is_custom, response_config)
     SELECT MIN(id_module), '/regras', 'Regras', TRUE, '{"text": "Oi {{user}}"}' FROM bot_engine.tb_module WHERE fk_id_bot = 'guardaoi' ON CONFLICT DO NOTHING RETURNING id_command AS id`);

  // Todo bot ativo aparece, mesmo sem nunca ter sido configurado.
  const bots = await call(200, 'GET', '/contents/supporter-bots', undefined, admin);
  const { rows: active } = await pool.query('SELECT id_bot AS id FROM bot_engine.tb_bot WHERE is_active');
  assert.deepEqual(bots.map(({ botId }) => botId).sort(), active.map(({ id }) => id).sort());
  const guarda = bots.find(({ botId }) => botId === 'guardaoi');
  assert.deepEqual([guarda.isActive, guarda.message, guarda.availableCommands.some(({ trigger }) => trigger === '/regras')], [false, null, true]);
  assert.equal(await answer(), 'Oi Ana');

  const rule = { isActive: true, mode: 'fixed', codeIds: [code.id] };
  await save(200, 'guardaoi', { ...rule, message: 'Código {{code}}, de {{owner}}', commands: ['/regras', '/naoexiste'] });
  const message = `Código <code>${tag}&lt;B</code>, de Ana`;
  assert.equal(await answer(), `Oi Ana\n\n${message}`);
  // Onde o texto já tem a variável, ela não se repete.
  await pool.query(`UPDATE bot_engine.tb_command SET response_config = '{"text": "{{support}}\\nOi"}' WHERE id_command = $1`, [custom.id]);
  assert.equal(await answer(), `${message}\nOi`);
  const preview = await call(200, 'POST', `/commands/${custom.id}/preview`, { responseConfig: { text: '{{support}}' } }, admin);
  assert.deepEqual([preview.text, preview.errors], [message, []]);

  // Só o bot ligado muda.
  assert.equal(await supporters.botSupport('sorteio', null), null);
  for (const text of ['sem o código', '{{code}} {{nada}}', '<b>{{code}}', `{{code}}${'x'.repeat(400)}`]) await save(400, 'guardaoi', { ...rule, message: text });
  await save(400, 'guardaoi', { isActive: true, mode: 'fixed', codeIds: [] });
  await save(404, 'naoexiste', rule);
  // A mensagem padrão não é guardada como própria.
  assert.equal((await save(200, 'guardaoi', { ...rule, message: guarda.defaultMessage })).message, null);

  await call(204, 'DELETE', `/contents/supporter-codes/${code.id}`, undefined, admin);
  assert.equal(await supporters.botSupport('guardaoi', null), null);
  await pool.query('DELETE FROM bot_engine.tb_command WHERE id_command = $1', [custom.id]);
  await save(200, 'guardaoi', { isActive: false, mode: 'all', commands: [] });
});
