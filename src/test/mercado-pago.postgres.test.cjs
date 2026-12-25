// Webhook do Mercado Pago contra uma API e um gateway de mentira. Requer um banco local descartável criado por `npm run db:reset`:
// CORE_TEST_DATABASE=<nome igual a DB_NAME> node --test test/mercado-pago.postgres.test.cjs
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const { once } = require('node:events');
const { after, before, test } = require('node:test');

const enabled = Boolean(process.env.CORE_TEST_DATABASE)
  && process.env.CORE_TEST_DATABASE === process.env.DB_NAME
  && ['127.0.0.1', 'localhost'].includes(process.env.DB_HOST);
const options = { skip: !enabled && 'CORE_TEST_DATABASE não configurado' };

const SECRET = 'segredo-do-webhook';
const unique = () => 400000000 + crypto.randomInt(90_000_000);
const payments = new Map();
const sent = [];
let gatewayUp = true; let api; let gateway; let server; let base; let pool; let service; let admin;

const listen = async (handler) => {
  const instance = http.createServer((request, response) => {
    let text = '';
    request.on('data', (chunk) => { text += chunk; }).on('end', () => handler(request, text, (status, body) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))));
  }).listen(0, '127.0.0.1');
  await once(instance, 'listening');
  return instance;
};
const address = (instance) => `http://127.0.0.1:${instance.address().port}`;

function cpf() {
  const digits = Array.from({ length: 9 }, () => crypto.randomInt(10));
  for (const size of [9, 10]) {
    const rest = (digits.slice(0, size).reduce((sum, digit, index) => sum + digit * (size + 1 - index), 0) * 10) % 11;
    digits.push(rest === 10 ? 0 : rest);
  }
  return digits.join('');
}
async function call(status, method, url, body, token) {
  const response = await fetch(base + url, {
    method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
  const text = await response.text();
  assert.equal(response.status, status, `${method} ${url}: ${text}`);
  return text ? JSON.parse(text) : undefined;
}
async function hook(id, { secret = SECRET, type = 'payment' } = {}) {
  const [requestId, ts] = [crypto.randomUUID(), String(Date.now())];
  const v1 = crypto.createHmac('sha256', secret).update(`id:${id};request-id:${requestId};ts:${ts};`).digest('hex');
  const response = await fetch(`${base}/webhooks/mercado-pago?data.id=${id}&type=${type}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-request-id': requestId, 'x-signature': `ts=${ts},v1=${v1}` }, body: JSON.stringify({ type, data: { id } }) });
  return { status: response.status, body: await response.json() };
}
const pay = (owner, extra = {}) => {
  const id = String(9_000_000_000 + unique());
  payments.set(id, {
    id, status: 'approved', transaction_amount: 3, currency_id: 'BRL', payment_method_id: 'pix', payment_type_id: 'bank_transfer', operation_type: 'regular_payment', collector_id: 987654,
    payer: { first_name: owner.fullName, identification: { type: 'CPF', number: owner.cpf } }, ...extra });
  return id;
};
async function newUser() {
  const telegramId = unique();
  const { rows: [{ id }] } = await pool.query(
    `WITH u AS (INSERT INTO iam.tb_user (fk_id_role) SELECT id_role FROM iam.tb_role WHERE NOT is_admin ORDER BY id_role LIMIT 1 RETURNING id_user)
     INSERT INTO iam.tb_user_identity (fk_id_user, provider, provider_user_id, provider_data) SELECT id_user, 'telegram', $1, $2 FROM u RETURNING fk_id_user AS id`,
    [String(telegramId), JSON.stringify({ first_name: 'Pagante' })]);
  return { id, telegramId, fullName: `Pagante Teste ${telegramId}`.replace(/\d/g, (digit) => 'abcdefghij'[digit]), cpf: cpf() };
}
const register = async (person) => { await service.upsertProfile(person.id, { fullName: person.fullName, cpf: person.cpf }); return person; };
const row = async (id) => (await pool.query('SELECT * FROM economy.tb_mp_pix_payment WHERE mp_payment_id = $1', [id])).rows[0];
const about = (id) => sent.filter((item) => item.body.mpPaymentId === id);

before(async () => {
  if (!enabled) return;
  api = await listen((request, _text, reply) => {
    const url = new URL(request.url, 'http://mp');
    if (url.pathname === '/v1/payments/search') {
      const [offset, limit] = ['offset', 'limit'].map((key) => Number(url.searchParams.get(key)));
      return reply(200, { results: [...payments.values()].slice(offset, offset + limit) });
    }
    const found = payments.get(decodeURIComponent(request.url.split('/').pop())); return reply(found ? 200 : 404, found ?? {});
  });
  gateway = await listen((request, text, reply) => {
    if (!gatewayUp) return reply(503, {});
    sent.push({ url: request.url, body: JSON.parse(text || '{}') });
    return reply(200, { supportAlerted: true, delivered: true });
  });
  Object.assign(process.env, {
    NODE_ENV: 'development', JWT_SECRET: 'mp-test', FNBR_API_TOKEN: 'service-test', OPENAPI_VALIDATE_RESPONSES: '1', GATEWAY_URL: address(gateway), GATEWAY_SECRET: 'x',
    MERCADO_PAGO_API_BASE_URL: address(api), MERCADO_PAGO_ACCESS_TOKEN: 'APP_USR-1-1-abc-987654', MERCADO_PAGO_WEBHOOK_SECRET: SECRET, MERCADO_PAGO_CPF_HASH_SALT: 'sal',
  });
  // Vazio, e não apagado: o dotenv preencheria de novo com o valor do `.env` local.
  process.env.MERCADO_PAGO_COLLECTOR_ID = '';
  ({ pool } = require('../dist/infra/database/postgres.config.js'));
  ({ mercadoPagoService: service } = require('../dist/modules/mercado-pago/mercado-pago.service.js'));
  server = require('../dist/apifnbr.js').default.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `${address(server)}/api/v1`;
  admin = (await call(200, 'POST', '/auth/mock')).token;
});
after(async () => {
  if (!enabled) return;
  for (const instance of [server, gateway, api]) await new Promise((resolve) => { instance.close(resolve); instance.closeAllConnections(); });
  await pool.end();
});

test('só aceita chamadas assinadas e pagamentos que entraram na conta certa', options, async () => {
  const person = await newUser();
  const id = pay(person);
  assert.equal((await hook(id, { secret: 'errado' })).status, 401);
  assert.equal(await row(id), undefined);
  delete process.env.MERCADO_PAGO_WEBHOOK_SECRET;
  assert.equal((await hook(id)).status, 503);
  process.env.MERCADO_PAGO_WEBHOOK_SECRET = SECRET;
  for (const extra of [{ collector_id: 111 }, { status: 'pending' }, { payment_method_id: 'visa' }]) assert.equal((await hook(pay(person, extra))).body.status, 'ignored');
});

test('identifica quem pagou, avisa uma vez e registra o plano escolhido', options, async () => {
  const person = await register(await newUser());
  const id = pay(person);
  const results = await Promise.all([hook(id), hook(id), hook(id)]);
  assert.ok(results.every((item) => item.status === 200));
  assert.equal(about(id).length, 1);
  const saved = await row(id);
  assert.deepEqual([saved.status, saved.fk_id_user], ['awaiting_choice', person.id]);
  assert.ok(!JSON.stringify(saved).includes(person.cpf), 'o CPF completo não pode ficar gravado');

  const [option] = about(id)[0].body.options;
  const { months } = option.monthOptions[0];
  await assert.rejects(service.choosePlan(saved.id_mp_payment, (await newUser()).id, option.planId, months), { statusCode: 403 });
  await service.choosePlan(saved.id_mp_payment, person.id, option.planId, months);
  await assert.rejects(service.choosePlan(saved.id_mp_payment, person.id, option.planId, months), { statusCode: 409 });
  const active = await pool.query(`SELECT COUNT(*)::int AS n FROM economy.tb_subscription WHERE fk_id_user = $1 AND status = 'active'`, [person.id]);
  assert.equal(active.rows[0].n, 1);

  // A devolução chega como nova notificação do mesmo pagamento.
  payments.get(id).status = 'refunded';
  await hook(id); await hook(id);
  assert.equal((await row(id)).status, 'refunded');
  assert.deepEqual(about(id).map((item) => item.url), ['/internal/mercado-pago/notify', '/internal/mercado-pago/unmatched']);
});

test('sem webhook, a conferência da conta registra o Pix, avisa uma vez e percebe a devolução', options, async () => {
  const known = pay(await register(await newUser()));
  const anonymous = pay(await newUser(), {
    payer: { email: 'XXXXXXXXXXX', identification: { type: 'CNPJ', number: '12345678000199' } },
    point_of_interaction: { type: 'PSP_TRANSFER', transaction_data: { e2e_id: 'E-teste', bank_info: { payer: { long_name: 'Banco Exemplo S.A.' } } } } });
  const sentOut = pay(await newUser(), { collector_id: 111, operation_type: 'money_transfer' });
  // Mais de uma página de resultados.
  for (let index = 0; index < 55; index += 1) pay(await newUser(), { status: 'pending' });
  const last = pay(await newUser());
  await Promise.all([service.syncRecentPayments(), hook(known)]);
  await service.syncRecentPayments();
  assert.equal((await row(known)).status, 'awaiting_choice');
  assert.equal((await row(anonymous)).status, 'unmatched');
  assert.equal((await row(last)).status, 'unmatched');
  assert.equal(await row(sentOut), undefined);
  assert.deepEqual([known, anonymous].map((id) => about(id).length), [1, 1]);
  assert.deepEqual([about(anonymous)[0].body.payerName, about(anonymous)[0].body.payerBank, about(anonymous)[0].body.endToEndId], [null, 'Banco Exemplo S.A.', 'E-teste']);
  const listed = (await call(200, 'GET', '/vips/mp-payments?status=unmatched', undefined, admin)).find((item) => item.mpPaymentId === anonymous);
  assert.deepEqual([listed.payerName, listed.payerBank, listed.endToEndId], [null, 'Banco Exemplo S.A.', 'E-teste']);
  payments.get(known).status = 'refunded';
  await service.syncRecentPayments(); await service.syncRecentPayments();
  assert.equal((await row(known)).status, 'refunded');
  assert.equal(about(known).length, 2);
});

test('uma pessoa pode pagar de várias contas, e uma conta atribuída errado muda de dono', options, async () => {
  const [ana, bia] = [await newUser(), await newUser()];
  const from = (account_id, extra) => pay(ana, {
    payer: { id: 1, email: 'XXXXXXXXXXX' },
    point_of_interaction: { sub_type: 'INTER_PSP', transaction_data: { bank_info: { payer: { long_name: 'Banco Exemplo S.A.', branch: '1', account_id } } } }, ...extra });
  const accounts = () => call(200, 'GET', '/vips/mp-accounts', undefined, admin);
  const settle = async (id, person, linkAccount) => call(201, 'POST', '/vips/payments', { telegramId: person.telegramId, months: 1, amount: 3, mpPaymentRecordId: (await row(id)).id_mp_payment, linkAccount }, admin);
  const [a, b] = [String(unique()), String(unique())];

  // Sem pedir, a conta não é lembrada.
  const first = from(a); await hook(first); await settle(first, ana, false);
  const second = from(a); await hook(second);
  assert.equal((await row(second)).status, 'unmatched');
  // Vinculada, o recebimento em aberto da mesma conta já vai para a pessoa, e os próximos também.
  const third = from(a); await hook(third); await settle(third, ana, true);
  assert.deepEqual([(await row(second)).status, (await row(second)).fk_id_user], ['awaiting_choice', ana.id]);
  const other = from(b); await hook(other); await settle(other, ana, true);
  for (const account of [a, b]) {
    const id = from(account); await hook(id);
    assert.deepEqual([(await row(id)).fk_id_user, (await row(id)).match_method], [ana.id, 'account']);
    assert.equal(about(id)[0].url, '/internal/mercado-pago/notify');
  }
  const mine = (await accounts()).filter((item) => item.user.id === ana.id);
  assert.equal(mine.length, 2);
  assert.ok(!JSON.stringify(mine).includes(a) && !JSON.stringify(await row(first)).includes(a), 'o número da conta não pode ficar gravado nem aparecer');

  // Transferir leva os recebimentos em aberto; o que já virou assinatura fica como está.
  const target = mine.find((item) => item.label.endsWith(a.slice(-4)) && item.paymentCount === 4);
  assert.equal((await call(200, 'PUT', `/vips/mp-accounts/${target.id}`, { telegramId: bia.telegramId }, admin)).user.id, bia.id);
  assert.deepEqual([(await row(second)).fk_id_user, (await row(second)).status], [bia.id, 'awaiting_choice']);
  assert.deepEqual([(await row(first)).fk_id_user, (await row(first)).status], [ana.id, 'confirmed']);
  const [option] = (await row(second)).calculated_options;
  await assert.rejects(service.choosePlan((await row(second)).id_mp_payment, ana.id, option.planId, 1), { statusCode: 403 });

  // Pagamento de uma conta que já tem dono: sem pedir a troca, o dono continua.
  const paidByBia = from(a); await hook(paidByBia); await settle(paidByBia, ana, false);
  assert.equal((await accounts()).find((item) => item.id === target.id).user.id, bia.id);
  await call(200, 'DELETE', `/vips/mp-accounts/${target.id}`, undefined, admin);
  await call(404, 'DELETE', `/vips/mp-accounts/${target.id}`, undefined, admin);
  const last = from(a); await hook(last);
  assert.equal((await row(last)).status, 'unmatched');
});

test('quem confirma um pagamento reconhecido pelo cadastro tem a conta lembrada, e os antigos ganham a conta depois', options, async () => {
  const person = await register(await newUser());
  const account_id = String(unique());
  const point_of_interaction = { sub_type: 'INTER_PSP', transaction_data: { bank_info: { payer: { long_name: 'Banco Exemplo S.A.', branch: '1', account_id } } } };
  const id = pay(person, { point_of_interaction });
  await hook(id);
  await pool.query('UPDATE economy.tb_mp_pix_payment SET payer_account_key = NULL, payer_account_label = NULL WHERE mp_payment_id = $1', [id]);
  await service.syncRecentPayments();
  const saved = await row(id);
  assert.ok(saved.payer_account_key);
  await service.choosePlan(saved.id_mp_payment, person.id, saved.calculated_options[0].planId, 1);
  const next = pay(person, { payer: { email: 'XXXXXXXXXXX' }, point_of_interaction });
  await hook(next);
  assert.deepEqual([(await row(next)).fk_id_user, (await row(next)).match_method], [person.id, 'account']);
});

test('um aviso que falhou é entregue depois', options, async () => {
  const id = pay(await register(await newUser()));
  gatewayUp = false;
  assert.equal((await hook(id)).status, 200);
  assert.equal((await row(id)).notified_at, null);
  gatewayUp = true;
  await service.retryNotifications();
  assert.equal(about(id).length, 0, 'espera antes de repetir');
  await pool.query(`UPDATE economy.tb_mp_pix_payment SET last_notify_at = NOW() - INTERVAL '5 minutes' WHERE mp_payment_id = $1`, [id]);
  await service.retryNotifications();
  await service.retryNotifications();
  assert.equal(about(id).length, 1);
});

test('quem se cadastra depois de pagar recebe o pagamento, e a equipe resolve o resto no painel', options, async () => {
  const late = await newUser();
  const id = pay(late);
  await hook(id);
  assert.equal((await row(id)).status, 'unmatched');
  await register(late);
  assert.deepEqual([(await row(id)).status, (await row(id)).fk_id_user], ['awaiting_choice', late.id]);

  const stranger = await newUser();
  const [settled, dismissed] = [pay(stranger), pay(stranger, { transaction_amount: 57 })];
  await hook(settled); await hook(dismissed);
  const mpPaymentRecordId = (await row(settled)).id_mp_payment;
  await call(201, 'POST', '/vips/payments', { telegramId: stranger.telegramId, months: 1, amount: 500, mpPaymentRecordId }, admin);
  const transaction = await pool.query('SELECT amount_paid::float8 AS amount FROM economy.tb_subscription_transaction WHERE id_transaction = $1', [(await row(settled)).fk_id_transaction]);
  assert.equal(transaction.rows[0].amount, 3, 'vale o valor recebido, não o digitado');
  await call(409, 'POST', '/vips/payments', { telegramId: stranger.telegramId, months: 1, amount: 3, mpPaymentRecordId }, admin);
  const other = (await row(dismissed)).id_mp_payment;
  await call(200, 'POST', `/vips/mp-payments/${other}/dismiss`, undefined, admin);
  await call(409, 'POST', `/vips/mp-payments/${other}/dismiss`, undefined, admin);
  assert.ok((await call(200, 'GET', '/vips/mp-payments', undefined, admin)).some((item) => item.id === other && item.status === 'ignored'));
});
