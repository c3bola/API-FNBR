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

test('o upgrade cobra só a diferença dos meses escolhidos e não muda a validade', options, async () => {
  const service_ = (status, method, path, body) => call(status, method, `/bot-runtime/sorteio${path}`, body, 'service-test');
  const plans = await call(200, 'GET', '/club-plans', undefined, admin);
  const { id: _id, versionId: _v, version: _n, code: _c, isDefault: _d, subscribers: _s, isActive: _a, ...base } = plans.find((plan) => plan.isDefault);
  const name = `Maior ${unique()}`;
  const bigger = await call(201, 'POST', '/club-plans', { ...base, name, monthlyPrice: base.monthlyPrice + 6 }, admin);
  try {
    const person = await register(await newUser());
    assert.deepEqual((await service_(200, 'GET', `/club/upgrades/${person.telegramId}`)).upgrades, [], 'sem assinatura não há upgrade');
    const first = pay(person, { transaction_amount: base.monthlyPrice * 2 });
    await hook(first);
    const saved = await row(first);
    await service.choosePlan(saved.id_mp_payment, person.id, saved.calculated_options[0].planId, 2);
    const option = (await service_(200, 'GET', `/club/upgrades/${person.telegramId}`)).upgrades.find((item) => item.planId === bigger.id);
    assert.deepEqual([option.days, option.price, option.periods.map(({ months, days, price }) => [months, days, price])], [60, 12, [[1, 30, 6], [2, 60, 12]]]);

    // O valor recebido só oferece os meses que ele paga; menos que um mês não oferece nada.
    const short = pay(person, { transaction_amount: 5.99 }); await hook(short);
    assert.ok(!about(short)[0].body.upgrades.some((item) => item.planId === bigger.id));
    const partial = pay(person, { transaction_amount: 11.99 }); await hook(partial);
    assert.deepEqual(about(partial)[0].body.upgrades.find((item) => item.planId === bigger.id).periods.map((period) => period.months), [1]);
    await service_(409, 'POST', `/mercado-pago/payments/${(await row(short)).id_mp_payment}/upgrade`, { telegramUserId: person.telegramId, planId: bigger.id });
    const paid = pay(person, { transaction_amount: 12 }); await hook(paid);
    assert.ok(about(paid)[0].body.upgrades.some((item) => item.planId === bigger.id));
    const url = `/mercado-pago/payments/${(await row(paid)).id_mp_payment}/upgrade`;
    const stranger = await newUser();
    await service_(403, 'POST', url, { telegramUserId: stranger.telegramId, planId: bigger.id });
    const done = await service_(200, 'POST', url, { telegramUserId: person.telegramId, planId: bigger.id });
    assert.deepEqual([done.isUpgrade, done.subscriber.plan.id, done.subscriber.expiresAt], [true, bigger.id, option.endDate]);
    assert.equal(done.subscriber.monthlyAmount, base.monthlyPrice, 'a mensalidade continua a da assinatura');
    await service_(409, 'POST', url, { telegramUserId: person.telegramId, planId: bigger.id });
    const [last] = await call(200, 'GET', `/vips/${person.id}/payments`, undefined, admin);
    assert.deepEqual([last.isUpgrade, last.amount, last.months], [true, 12, 2]);
    assert.ok(!(await service_(200, 'GET', `/club/upgrades/${person.telegramId}`)).upgrades.some((item) => item.planId === bigger.id));
  } finally {
    await call(200, 'PUT', `/club-plans/${bigger.id}`, { ...base, name, monthlyPrice: base.monthlyPrice + 6, isActive: false, applyToCurrent: false }, admin);
  }
});

test('a pessoa pede o upgrade por alguns meses, o Pix do valor confirma sozinho e depois ela volta ao plano pago', options, async () => {
  const bot = (status, method, path, body) => call(status, method, `/bot-runtime/sorteio${path}`, body, 'service-test');
  const { vipsService } = require('../dist/modules/vips/vips.service.js');
  const plans = await call(200, 'GET', '/club-plans', undefined, admin);
  const { id: baseId, versionId: _v, version: _n, code: _c, isDefault: _d, subscribers: _s, isActive: _a, ...base } = plans.find((plan) => plan.isDefault);
  const name = `Por meses ${unique()}`;
  const bigger = await call(201, 'POST', '/club-plans', { ...base, name, monthlyPrice: base.monthlyPrice + 10 }, admin);
  try {
    const person = await register(await newUser());
    const url = `/club/upgrades/${person.telegramId}`;
    await bot(409, 'POST', url, { planId: bigger.id, months: 1 });
    await vipsService.registerPayment({ userId: person.id, planId: baseId, months: 3, paymentMethod: 'pix', amount: 9, registeredBy: null });
    const { expiresAt } = await vipsService.get(person.id);
    await bot(409, 'POST', url, { planId: bigger.id, months: 4 });
    await bot(200, 'POST', url, { planId: bigger.id, months: 2 });
    const order = await bot(200, 'POST', url, { planId: bigger.id, months: 1 });
    assert.deepEqual([order.planName, order.months, order.price], [name, 1, 10]);
    assert.equal((await bot(200, 'GET', url)).order.id, order.id, 'um pedido por pessoa: o novo substitui o anterior');

    // Outro valor segue para a escolha; o valor do pedido aplica sem perguntar.
    const other = pay(person, { transaction_amount: 10.5 }); await hook(other);
    assert.equal((await row(other)).status, 'awaiting_choice');
    const exact = pay(person, { transaction_amount: 10 }); await hook(exact);
    const saved = await row(exact);
    assert.notEqual(saved.status, 'awaiting_choice');
    const { rows: [now] } = await pool.query(
      `SELECT s.end_date::text AS ends, s.plan_schedule AS schedule, v.fk_id_plan AS plan FROM economy.tb_subscription s JOIN economy.tb_club_plan_version v ON v.id_plan_version = s.fk_id_plan_version WHERE s.fk_id_user = $1`, [person.id]);
    assert.deepEqual([now.plan, now.ends, now.schedule.length], [bigger.id, String(expiresAt).slice(0, 10), 2]);
    assert.equal((await bot(200, 'GET', url)).order, null);

    // Terminado o mês, ela volta ao plano que já tinha pago, com a mesma validade.
    await pool.query(`UPDATE economy.tb_subscription SET plan_schedule = JSONB_SET(plan_schedule, '{0,until}', TO_JSONB((CURRENT_DATE - 2)::text)) WHERE fk_id_user = $1`, [person.id]);
    assert.ok(await vipsService.advancePlans() >= 1);
    const after = await vipsService.get(person.id);
    assert.deepEqual([after.plan.id, after.expiresAt], [baseId, expiresAt]);

    await bot(200, 'POST', url, { planId: bigger.id, months: 1 });
    assert.deepEqual(await bot(200, 'DELETE', url), { cancelled: true });
    assert.equal((await bot(200, 'GET', url)).order, null);
  } finally {
    await call(200, 'PUT', `/club-plans/${bigger.id}`, { ...base, name, monthlyPrice: base.monthlyPrice + 10, isActive: false, applyToCurrent: false }, admin);
  }
});

test('a página do Clubinho só abre nos sites ligados no painel, e a pessoa assina por ela', options, async () => {
  const jwt = require('jsonwebtoken');
  const person = await newUser();
  const token = jwt.sign({ sub: person.id, role: 'Membro' }, 'mp-test');
  const me = (status, method, path = '', body) => call(status, method, `/clubinho/me${path}`, body, token);
  await call(200, 'PUT', '/vips/site-page', { elementario: false, fortcards: false, intro: null }, admin);
  assert.deepEqual(await call(200, 'GET', '/clubinho?site=fortcards'), { isEnabled: false, intro: null, plans: [], botUrl: null });
  await me(404, 'GET');
  await call(400, 'GET', '/clubinho?site=outro');
  await call(200, 'PUT', '/vips/site-page', { elementario: false, fortcards: true, intro: ' Venha! ' }, admin);
  assert.equal((await call(200, 'GET', '/clubinho?site=elementario')).isEnabled, false);
  const page = await call(200, 'GET', '/clubinho?site=fortcards');
  assert.equal(page.intro, 'Venha!');
  assert.deepEqual(page.plans[0].periods.map((period) => period.months), [1, 3, 6, 12]);
  await call(401, 'GET', '/clubinho/me');

  const empty = await me(200, 'GET');
  assert.deepEqual([empty.hasTelegram, empty.subscription, empty.payer, empty.payments], [true, null, null, []]);
  await me(400, 'PUT', '/payer', { fullName: person.fullName, cpf: '11111111111' });
  const account = await me(200, 'PUT', '/payer', { fullName: person.fullName, cpf: person.cpf });
  assert.ok(!JSON.stringify(account).includes(person.cpf), 'o CPF completo não volta');
  const id = pay(person, { transaction_amount: page.plans[0].monthlyPrice });
  await hook(id);
  const [open] = (await me(200, 'GET')).payments;
  assert.equal(open.amount, page.plans[0].monthlyPrice);
  const other = await newUser();
  await call(403, 'POST', `/clubinho/me/payments/${open.id}/choose`, { planId: page.plans[0].id, months: 1 }, jwt.sign({ sub: other.id, role: 'Membro' }, 'mp-test'));
  await me(409, 'POST', `/payments/${open.id}/choose`, { planId: page.plans[0].id });
  const paid = await me(200, 'POST', `/payments/${open.id}/choose`, { planId: page.plans[0].id, months: 1 });
  assert.deepEqual([paid.subscription.planId, paid.subscription.daysLeft, paid.payments], [page.plans[0].id, 30, []]);
  assert.equal((await me(200, 'DELETE', '/payer')).payer, null);
  // Os erros também contam: quem insiste para adivinhar o CPF de alguém precisa esperar.
  for (let attempt = 0; attempt < 3; attempt += 1) await me(400, 'PUT', '/payer', { fullName: person.fullName, cpf: '11111111111' });
  await me(429, 'PUT', '/payer', { fullName: person.fullName, cpf: person.cpf });
});

test('o ID do comprovante entrega o primeiro Pix, uma vez só, e a conta fica reconhecida', options, async () => {
  const [ana, bia] = [await newUser(), await newUser()];
  const pixId = () => `E31872495202612291942${crypto.randomBytes(6).toString('hex').slice(0, 11)}`;
  const account_id = String(unique());
  // Como chega de outro banco: sem o pagador e com `PIX` na frente do ID.
  const from = (e2e) => pay(ana, { payer: { id: 1, email: 'XXXXXXXXXXX' },
    point_of_interaction: { sub_type: 'INTER_PSP', transaction_data: { transaction_id: `PIX${e2e}`, bank_info: { payer: { long_name: 'Banco Exemplo S.A.', branch: '1', account_id } } } } });
  const claim = (status, person, id) => call(status, 'POST', '/bot-runtime/sorteio/mercado-pago/claim', { user: { id: person.telegramId, firstName: 'Pagante' }, pixId: id }, 'service-test');

  const e2e = pixId();
  await claim(400, ana, 'nao-e-um-id');
  await claim(404, ana, e2e);
  // Ninguém conferiu a conta ainda: o próprio pedido confere.
  const id = from(e2e);
  assert.deepEqual(await claim(200, ana, e2e), { amount: 3, isSettled: false });
  const saved = await row(id);
  assert.deepEqual([saved.status, saved.fk_id_user, saved.match_method], ['awaiting_choice', ana.id, 'receipt']);
  await claim(200, ana, e2e);
  await claim(409, bia, e2e);
  assert.equal(about(id).filter((item) => item.url.endsWith('/notify')).length, 1);

  await service.choosePlan(saved.id_mp_payment, ana.id, saved.calculated_options[0].planId, 1);
  await claim(409, ana, e2e);
  const next = from(pixId()); await hook(next);
  assert.deepEqual([(await row(next)).fk_id_user, (await row(next)).match_method], [ana.id, 'account']);
  const profile = await call(200, 'GET', `/bot-runtime/sorteio/mercado-pago/profile/${ana.telegramId}`, undefined, 'service-test');
  assert.equal(profile.accounts.length, 1);

  // Duas pessoas com o mesmo ID ao mesmo tempo: só uma fica com o Pix.
  const disputed = pixId();
  pay(ana, { payer: { email: 'XXXXXXXXXXX' }, point_of_interaction: { transaction_data: { e2e_id: disputed } } });
  await service.syncRecentPayments();
  const results = await Promise.allSettled([service.claimByPixId(ana.id, disputed), service.claimByPixId(bia.id, disputed)]);
  assert.equal(results.filter((item) => item.status === 'fulfilled').length, 1);

  const guesser = await newUser();
  for (let index = 0; index < 10; index += 1) await assert.rejects(service.claimByPixId(guesser.id, pixId()), { statusCode: 404 });
  await assert.rejects(service.claimByPixId(guesser.id, pixId()), { statusCode: 429 });
});

test('a página do site traz o código Pix de cada período, e o ID confirma o pedido de upgrade', options, async () => {
  const { clubSiteService } = require('../dist/modules/vips/club-site.service.js');
  const { clubUpgradeOrders } = require('../dist/modules/vips/club-upgrade-orders.js');
  await pool.query(`UPDATE economy.tb_cash_config SET pix_key = 'pix@exemplo.com', site_page = '{"fortcards":true,"elementario":true}'::jsonb`);
  const [base] = await call(200, 'GET', '/club-plans', undefined, admin);
  await call(201, 'POST', '/club-plans', { name: `Maior ${unique()}`, monthlyPrice: 50, groupQuota: 2, channelQuota: 0, cycleDays: 30, benefits: base.benefits }, admin);
  const person = await newUser();
  const account = await clubSiteService.account(person.id);
  const plans = (await clubSiteService.page('fortcards')).plans;
  assert.equal(account.pix.codes.length, plans.length * 4);
  for (const { price, code } of account.pix.codes) assert.ok(code.includes(`54${String(price.toFixed(2).length).padStart(2, '0')}${price.toFixed(2)}5802BR`));

  const cheap = [...plans].sort((a, b) => a.monthlyPrice - b.monthlyPrice)[0];
  await call(201, 'POST', '/vips/payments', { telegramId: person.telegramId, months: 2, amount: cheap.monthlyPrice * 2, planId: cheap.id }, admin);
  const [upgrade] = (await clubSiteService.account(person.id)).upgrades;
  const ordered = await clubSiteService.orderUpgrade(person.id, { planId: upgrade.planId, months: 1 });
  assert.ok(ordered.pix.orderCode.includes(ordered.order.price.toFixed(2)));
  const e2e = `E31872495202612291942${crypto.randomBytes(6).toString('hex').slice(0, 11)}`;
  pay(person, { transaction_amount: ordered.order.price, payer: { email: 'XXXXXXXXXXX' }, point_of_interaction: { transaction_data: { e2e_id: e2e } } });
  assert.deepEqual(await service.claimByPixId(person.id, e2e), { amount: ordered.order.price, isSettled: true });
  assert.equal(await clubUpgradeOrders.open(person.id), null);
});
