// Planos, cotas de divulgação e votação de banimento. Requer o mesmo banco local descartável de panel.postgres.test.cjs.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { once } = require('node:events');
const { after, before, test } = require('node:test');

const enabled = Boolean(process.env.CORE_TEST_DATABASE)
  && process.env.CORE_TEST_DATABASE === process.env.DB_NAME
  && ['127.0.0.1', 'localhost'].includes(process.env.DB_HOST);
const options = { skip: !enabled && 'CORE_TEST_DATABASE não configurado' };
const OWNER = 121823278;
const unique = () => 800000000 + crypto.randomInt(90_000_000);
const runtime = '/bot-runtime/guardaoi';

let server; let base; let pool; let adminToken;

async function call(method, url, body, token) {
  const response = await fetch(base + url, {
    method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined };
}
async function expect(status, promise) {
  const result = await promise;
  assert.equal(result.status, status, JSON.stringify(result.body));
  return result.body;
}
const panel = (status, method, url, body) => expect(status, call(method, url, body, adminToken));
const bot = (status, method, url, body) => expect(status, call(method, runtime + url, body, process.env.FNBR_API_TOKEN));

const plans = async () => Object.fromEntries((await panel(200, 'GET', '/club-plans')).map((plan) => [plan.code, plan]));
const editable = ({ name, monthlyPrice, groupQuota, channelQuota, cycleDays, benefits, isActive }) => (
  { name, monthlyPrice, groupQuota, channelQuota, cycleDays, benefits, isActive, applyToCurrent: false });

async function subscriber(code = 'simples') {
  const telegramId = unique();
  const vip = await panel(201, 'POST', '/vips/payments', { telegramId, amount: 10, months: 2, planId: (await plans())[code].id });
  return { ...vip, telegramId };
}
async function place(isOfficial = true, banVote = null) {
  const group = await panel(201, 'POST', '/groups', { name: `Grupo ${unique()}`, platformId: `-100${unique()}`, type: 'supergroup', isOfficial });
  await panel(204, 'PUT', `/groups/${group.id}/moderation-bots/guardaoi/status`, { isEnabled: true });
  const chatId = Number(group.platformId);
  if (banVote) await bot(200, 'PATCH', `/communities/${chatId}`, { config: { banVote } });
  return { ...group, chatId };
}
/** Conta com o cargo de Super Admin e sem assinatura. */
async function ownerAccount(telegramId) {
  const { rows: [{ id }] } = await pool.query(
    `INSERT INTO iam.tb_user (fk_id_role, status) SELECT id_role, 'active' FROM iam.tb_role WHERE is_owner LIMIT 1 RETURNING id_user AS id`);
  await pool.query(`INSERT INTO iam.tb_user_identity (fk_id_user, provider, provider_user_id, provider_data) VALUES ($1, 'telegram', $2, '{"first_name":"Chefe"}')`, [id, String(telegramId)]);
  return id;
}
let lastMessage = 0;
const pin = (person, group, messageId = ++lastMessage) => bot(200, 'POST', '/promotions/group', {
  user: { id: person.telegramId }, chatId: group.chatId, messageId, caption: 'Meu canal #div' });
const ask = (person, messageId = ++lastMessage) => bot(200, 'POST', '/promotions/channel', {
  user: { id: person.telegramId }, chatId: person.telegramId, messageId, caption: 'Meu canal #div', fileId: 'foto', captionEntities: [{ type: 'bold', offset: 0, length: 3 }] });
const finish = (id, result, extra = {}) => bot(200, 'POST', `/promotions/${id}/finish`, { result, ...extra });

before(async () => {
  if (!enabled) return;
  Object.assign(process.env, { NODE_ENV: 'development', JWT_SECRET: 'club-test', FNBR_API_TOKEN: 'service-test', OPENAPI_VALIDATE_RESPONSES: '1' });
  ({ pool } = require('../dist/infra/database/postgres.config.js'));
  server = require('../dist/apifnbr.js').default.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  adminToken = (await call('POST', '/auth/mock')).body.token;
});
after(async () => {
  if (!enabled) return;
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

test('plans are versioned, editable and keep what was already contracted', options, async () => {
  const { simples, elite, lendas, surreal } = await plans();
  assert.deepEqual([simples, elite, lendas, surreal].map((plan) => [plan.groupQuota, plan.channelQuota]), [[0, 0], [3, 0], [6, 0], [12, 1]]);
  assert.ok(simples.isDefault && simples.monthlyPrice > 0);

  const name = `Teste ${unique()}`;
  const plan = await panel(201, 'POST', '/club-plans', { name, monthlyPrice: null, groupQuota: 2, channelQuota: 0, cycleDays: 30, benefits: simples.benefits });
  await panel(409, 'POST', '/club-plans', { name, monthlyPrice: null, groupQuota: 2, channelQuota: 0, cycleDays: 30, benefits: simples.benefits });
  // Sem preço definido, o pagamento precisa trazer o valor.
  const person = await panel(201, 'POST', '/vips/payments', { telegramId: unique(), amount: 8, planId: plan.id });
  assert.equal(person.plan.name, name);

  const later = await panel(200, 'PUT', `/club-plans/${plan.id}`, { ...editable(plan), groupQuota: 5, monthlyPrice: 8 });
  assert.equal(later.version, 2);
  assert.equal((await panel(200, 'GET', `/vips/${person.id}/usage`)).rights.group.limit, 2, 'a assinatura continua na versão contratada');
  assert.equal((await panel(200, 'PUT', `/club-plans/${plan.id}`, { ...editable(later), name: `${name} B` })).version, 2, 'mudar só o nome não cria versão');
  await panel(200, 'PUT', `/club-plans/${plan.id}`, { ...editable(later), applyToCurrent: true });
  assert.equal((await panel(200, 'GET', `/vips/${person.id}/usage`)).rights.group.limit, 5);

  await panel(409, 'PUT', `/club-plans/${simples.id}`, { ...editable(simples), isActive: false });
  await panel(400, 'PUT', `/club-plans/${simples.id}`, { ...editable(simples), monthlyPrice: null });
  // O valor mínimo é o piso dos planos e não acompanha o preço de nenhum deles.
  await panel(200, 'PUT', `/club-plans/${simples.id}`, { ...editable(simples), monthlyPrice: 4 });
  const cash = await panel(200, 'GET', '/vips/cash/config');
  assert.equal(cash.baseValue, 3);
  await panel(409, 'PUT', '/vips/cash/config', { ...cash, baseValue: 4.01 });
  await panel(200, 'PUT', '/vips/cash/config', { ...cash, baseValue: 4 });
  assert.equal((await plans()).simples.monthlyPrice, 4);
  await panel(400, 'PUT', `/club-plans/${simples.id}`, { ...editable(simples), monthlyPrice: 3 });
  await panel(400, 'POST', '/club-plans', { name: `Barato ${unique()}`, monthlyPrice: 3.99, groupQuota: 0, channelQuota: 0, cycleDays: 30, benefits: simples.benefits });
  await panel(200, 'PUT', '/vips/cash/config', { ...cash, baseValue: 3 });
  await panel(200, 'PUT', `/club-plans/${simples.id}`, { ...editable(simples), monthlyPrice: 3 });

  await panel(200, 'PUT', `/club-plans/${plan.id}`, { ...editable(later), isActive: false });
  await panel(409, 'POST', '/vips/payments', { telegramId: unique(), amount: 8, planId: plan.id });
  assert.equal((await panel(201, 'POST', '/vips/payments', { telegramId: person.telegramId, amount: 8 })).plan.id, plan.id, 'quem já tinha o plano pode renovar');
});

test('each plan accepts its limit of group posts and refuses the next one', options, async () => {
  const group = await place();
  const other = await place();
  for (const [code, limit] of [['elite', 3], ['lendas', 6], ['surreal', 12]]) {
    const person = await subscriber(code);
    for (let index = 0; index < limit; index++) {
      const reserved = await pin(person, index % 2 ? other : group);
      assert.equal(reserved.outcome, 'reserved', `${code} ${index}`);
      await finish(reserved.promotionId, 'consumed');
    }
    const refused = await pin(person, group);
    assert.deepEqual([refused.outcome, refused.rights.group.available], ['no_balance', 0], 'o saldo é um só para todos os grupos');
  }
  assert.equal((await pin(await subscriber('simples'), group)).outcome, 'not_in_plan');
});

test('group posts need an official group, a subscription and the benefit, and count once', options, async () => {
  const group = await place();
  const person = await subscriber('elite');
  assert.equal((await pin(person, await place(false))).outcome, 'not_official');
  assert.equal((await pin({ telegramId: unique() }, group)).outcome, 'not_subscriber');

  const first = await pin(person, group, 9001);
  assert.equal((await pin(person, group, 9001)).outcome, 'duplicate');
  assert.equal(first.rights.group.reserved, 1);
  // Fixação recusada devolve a unidade; resultado incerto a mantém presa.
  await finish(first.promotionId, 'failed', { reason: 'sem permissão' });
  await expect(409, call('POST', `${runtime}/promotions/${first.promotionId}/finish`, { result: 'consumed' }, 'service-test'));
  const second = await pin(person, group);
  assert.equal(second.rights.group.available, 2);
  await finish(second.promotionId, 'uncertain');
  assert.equal((await bot(200, 'GET', `/club/rights/${person.telegramId}`)).rights.group.reserved, 1);
  await pool.query(`UPDATE economy.tb_promotion SET updated_at = NOW() - INTERVAL '10 minutes' WHERE id_promotion = $1`, [second.promotionId]);
  assert.ok((await bot(200, 'POST', '/promotions/due')).pins.some((item) => item.id === second.promotionId));
  await finish(second.promotionId, 'consumed');

  await panel(200, 'PATCH', `/vips/${person.id}/benefits`, { benefitKey: 'divulgacao', isActive: false, reason: 'Uso indevido' });
  assert.equal((await pin(person, group)).outcome, 'benefit_off');
  const usage = await panel(200, 'GET', `/vips/${person.id}/usage`);
  assert.deepEqual([usage.changes[0].item, usage.changes[0].isActive, usage.changes[0].reason], ['divulgacao', false, 'Uso indevido']);
  assert.equal(usage.promotions.length, 2);
});

test('two messages dispute the last unit and only one wins', options, async () => {
  const group = await place();
  const person = await subscriber('elite');
  for (let index = 0; index < 2; index++) await finish((await pin(person, group)).promotionId, 'consumed');
  const outcomes = (await Promise.all([pin(person, group), pin(person, group), pin(person, group)])).map((item) => item.outcome).sort();
  assert.deepEqual(outcomes, ['no_balance', 'no_balance', 'reserved']);
});

test('the balance returns in the next cycle and a plan change keeps what was used', options, async () => {
  const group = await place();
  const person = await subscriber('elite');
  await finish((await pin(person, group)).promotionId, 'consumed');
  await panel(200, 'PUT', `/vips/${person.id}`, { planId: (await plans()).lendas.id });
  let { rights } = await panel(200, 'GET', `/vips/${person.id}/usage`);
  assert.deepEqual([rights.group.limit, rights.group.used], [6, 1]);
  // 31 dias depois do início, a divulgação ficou no ciclo anterior.
  await pool.query(`UPDATE economy.tb_subscription SET start_date = start_date - 31 WHERE fk_id_user = $1`, [person.id]);
  await pool.query(`UPDATE economy.tb_promotion SET created_at = created_at - INTERVAL '10 days' WHERE fk_id_user = $1`, [person.id]);
  ({ rights } = await panel(200, 'GET', `/vips/${person.id}/usage`));
  assert.deepEqual([rights.group.used, rights.group.available], [0, 6]);
});

test('channel posts are decided once by an administrator and only then use the quota', options, async () => {
  assert.equal((await ask(await subscriber('lendas'))).outcome, 'not_in_plan');
  const person = await subscriber('surreal');
  const { promotionId } = await ask(person);
  assert.equal((await ask(person)).outcome, 'no_balance', 'a unidade fica reservada durante a análise');
  const review = { chatId: -900, threadId: 4, messageId: unique() };
  assert.equal((await bot(200, 'PUT', `/promotions/${promotionId}/review`, review)).status, 'in_review');

  await bot(403, 'POST', `/promotions/${promotionId}/approve`, { reviewerId: person.telegramId });
  const decisions = await Promise.all([1, 2].map(() => call('POST', `${runtime}/promotions/${promotionId}/approve`, { reviewerId: OWNER }, 'service-test')));
  assert.deepEqual(decisions.map((item) => item.status).sort(), [200, 409]);
  const approved = decisions.find((item) => item.status === 200).body;
  assert.deepEqual([approved.eligible, approved.promotion.caption, approved.promotion.fileId, approved.promotion.captionEntities.length], [true, 'Meu canal #div', 'foto', 1]);

  // O canal recusou: volta para análise, sem gastar. Aprovada de novo, é publicada.
  assert.equal((await finish(promotionId, 'failed', { reason: 'bot sem permissão' })).status, 'in_review');
  await bot(200, 'POST', `/promotions/${promotionId}/approve`, { reviewerId: OWNER });
  // Publicação interrompida não é repetida sozinha: alguém confere antes.
  await pool.query(`UPDATE economy.tb_promotion SET updated_at = NOW() - INTERVAL '10 minutes' WHERE id_promotion = $1`, [promotionId]);
  assert.ok((await bot(200, 'POST', '/promotions/due')).uncertain.some((item) => item.id === promotionId));
  await bot(403, 'POST', `/promotions/${promotionId}/finish`, { result: 'consumed', checkedBy: person.telegramId });
  assert.equal((await finish(promotionId, 'consumed', { checkedBy: OWNER, chatId: -5, messageId: 7 })).status, 'consumed');
  assert.equal((await bot(200, 'GET', `/club/rights/${person.telegramId}`)).rights.channel.used, 1);
});

test('a rejected or forgotten request returns the unit and opens or reuses a ticket', options, async () => {
  const request = async (person) => {
    const { promotionId } = await ask(person);
    const review = { chatId: -900, threadId: 4, messageId: unique() };
    await bot(200, 'PUT', `/promotions/${promotionId}/review`, review);
    return { promotionId, review };
  };
  const person = await subscriber('surreal');
  const first = await request(person);
  const rejected = await bot(200, 'POST', `/promotions/${first.promotionId}/reject`, { reviewerId: OWNER, reason: 'Fora do tema' });
  assert.deepEqual([rejected.ticketCreated, rejected.promotion.status, rejected.promotion.reason], [true, 'rejected', 'Fora do tema']);
  assert.equal((await bot(200, 'GET', `/tickets/open?serviceMessageId=${first.review.messageId}`)).id, rejected.ticketId);
  await bot(409, 'POST', `/promotions/${first.promotionId}/approve`, { reviewerId: OWNER });

  const second = await request(person);
  const again = await bot(200, 'POST', `/promotions/${second.promotionId}/reject`, { reviewerId: OWNER, reason: 'Imagem ruim' });
  assert.deepEqual([again.ticketCreated, again.ticketId], [false, rejected.ticketId]);
  assert.equal((await bot(200, 'GET', `/tickets/open?serviceMessageId=${second.review.messageId}`)).id, rejected.ticketId);

  const third = await request(person);
  await pool.query(`UPDATE economy.tb_promotion SET expires_at = NOW() WHERE id_promotion = $1`, [third.promotionId]);
  assert.ok((await bot(200, 'POST', '/promotions/due')).expired.some((item) => item.id === third.promotionId));
  const fourth = await request(person);
  // Quem perdeu a assinatura durante a análise não publica.
  await panel(200, 'POST', `/vips/${person.id}/cancel`, {});
  const late = await bot(200, 'POST', `/promotions/${fourth.promotionId}/approve`, { reviewerId: OWNER });
  assert.deepEqual([late.eligible, late.promotion.status], [false, 'released']);
  for (const keyword of ['div', 'Divulgacao', 'pub']) await panel(409, 'PUT', `/extras/${keyword}`, { text: 'x' });
});

const open = async (group, author, target) => {
  const created = await bot(201, 'POST', '/ban-votes', {
    author: { id: author.telegramId }, target: { id: target.telegramId }, chatId: group.chatId, messageId: ++lastMessage, text: 'golpe' });
  await bot(200, 'PATCH', `/ban-votes/${created.vote.id}`, { topic: { chatId: -1, threadId: 2, messageId: 3 }, restricted: true, open: true });
  return created;
};
const ballot = (status, id, person) => bot(status, 'POST', `/ban-votes/${id}/ballots`, { user: { id: person.telegramId } });
const execute = (id, people) => bot(200, 'POST', `/ban-votes/${id}/execute`, { presentIds: people.map((person) => person.telegramId) });
const ON = { status: true, minutes: 10, votes: 3 };

test('the vote is off by default and protects the staff, the requester and repeated cases', options, async () => {
  const author = await subscriber();
  const target = { telegramId: unique() };
  const body = (group, who = target, by = author) => ({ author: { id: by.telegramId }, target: { id: who.telegramId }, chatId: group.chatId, messageId: ++lastMessage });
  await Promise.all([1, 2, 3].map(() => subscriber()));
  await bot(409, 'POST', '/ban-votes', body(await place()));

  const group = await place(true, ON);
  await bot(403, 'POST', '/ban-votes', body(group, target, { telegramId: unique() }));
  await bot(409, 'POST', '/ban-votes', body(group, author));
  await bot(403, 'POST', '/ban-votes', body(group, { telegramId: OWNER }));
  const simultaneous = await Promise.all([author, await subscriber()].map((by) => call('POST', `${runtime}/ban-votes`, body(group, target, by), 'service-test')));
  assert.deepEqual(simultaneous.map((item) => item.status).sort(), [201, 409]);
  // Benefício retirado de quem usou mal: não pede nem vota.
  const misuser = await subscriber();
  await panel(200, 'PATCH', `/vips/${misuser.id}/benefits`, { benefitKey: 'votarBan', isActive: false });
  await bot(403, 'POST', '/ban-votes', body(group, { telegramId: unique() }, misuser));
});

test('the requester plus two does not ban; plus three bans once', options, async () => {
  const group = await place(true, ON);
  const [author, a, b, c, d] = await Promise.all([1, 2, 3, 4, 5].map(() => subscriber()));
  const target = { telegramId: unique() };
  const { vote } = await open(group, author, target);
  await ballot(409, vote.id, author);
  await ballot(403, vote.id, target);
  await ballot(403, vote.id, { telegramId: unique() });
  await ballot(200, vote.id, a);
  const repeated = await ballot(200, vote.id, a);
  assert.deepEqual([repeated.counted, repeated.vote.count], [false, 1]);
  assert.equal((await ballot(200, vote.id, b)).isReady, false);
  assert.equal((await execute(vote.id, [a, b])).execute, false);

  // A assinatura de `a` acabou depois do voto: com `c` são só dois válidos.
  await panel(200, 'POST', `/vips/${a.id}/cancel`, {});
  assert.equal((await ballot(200, vote.id, c)).isReady, false);
  assert.equal((await ballot(200, vote.id, d)).isReady, true);
  assert.equal((await execute(vote.id, [b, c])).execute, false, 'quem não está mais no grupo do Clubinho não conta');
  const winners = await Promise.all([1, 2, 3].map(() => execute(vote.id, [b, c, d])));
  assert.equal(winners.filter((item) => item.execute).length, 1);

  const { action } = await bot(201, 'POST', '/moderation', { type: 'ban', user: { id: target.telegramId }, chatId: group.chatId, source: 'vip-vote', reason: 'Votação do Clubinho' });
  assert.equal(action.expiresAt, null, 'sem prazo: a revisão é pelo atendimento');
  const closed = await bot(200, 'POST', `/ban-votes/${vote.id}/close`, { status: 'approved', actionId: action.id });
  assert.deepEqual([closed.status, closed.restricted], ['approved', false]);
  await bot(409, 'POST', `/ban-votes/${vote.id}/close`, { status: 'vetoed', moderatorId: OWNER });
});

test('a call to the staff opens a check without a requester: anyone calls, only subscribers vote', options, async () => {
  const group = await place(true, ON);
  const voters = await Promise.all([1, 2, 3].map(() => subscriber()));
  const caller = { telegramId: unique() };
  const target = { telegramId: unique() };
  const report = (status, by, who = target) => bot(status, 'POST', '/ban-votes', {
    author: { id: by.telegramId }, target: { id: who.telegramId }, chatId: group.chatId, messageId: ++lastMessage, kind: 'report' });
  const { vote, isNew } = await report(201, caller);
  assert.deepEqual([vote.kind, isNew, vote.restricted], ['report', true, false]);
  await bot(200, 'PATCH', `/ban-votes/${vote.id}`, { topic: { chatId: -1, threadId: 2, messageId: 3 }, open: true });
  // Outro chamado sobre a mesma pessoa usa a mesma conferência; um pedido formal não abre uma segunda votação.
  const again = await report(201, voters[0]);
  assert.deepEqual([again.vote.id, again.isNew], [vote.id, false]);
  await bot(409, 'POST', '/ban-votes', { author: { id: voters[0].telegramId }, target: { id: target.telegramId }, chatId: group.chatId, messageId: 1 });
  await report(409, caller, voters[1]);
  await ballot(403, vote.id, caller);

  const close = (status, requester) => bot(status, 'POST', `/ban-votes/${vote.id}/close`, { status: 'cancelled', requesterId: requester.telegramId });
  await close(403, voters[0]);
  await ballot(200, vote.id, voters[0]);
  await close(403, caller);
  await ballot(200, vote.id, voters[1]);
  assert.equal((await ballot(200, vote.id, voters[2])).isReady, true);
  assert.equal((await execute(vote.id, voters)).execute, true);

  // Assinante que chamou a equipe não pediu votação nenhuma, então também vota; e quem chamou pode desistir antes do primeiro voto.
  const second = (await report(201, voters[0], { telegramId: unique() })).vote;
  await bot(200, 'PATCH', `/ban-votes/${second.id}`, { topic: { chatId: -1, threadId: 2, messageId: 4 }, open: true });
  await ballot(200, second.id, voters[0]);
  const person = { telegramId: unique() };
  const third = (await report(201, caller, person)).vote;
  await bot(200, 'PATCH', `/ban-votes/${third.id}`, { topic: { chatId: -1, threadId: 2, messageId: 5 }, open: true });
  const closed = await bot(200, 'POST', `/ban-votes/${third.id}/close`, { status: 'cancelled', requesterId: caller.telegramId });
  assert.equal(closed.status, 'cancelled');
  // Um chamado encerrado não impede o pedido formal logo depois, mas impede outro chamado.
  await report(409, caller, person);
  await bot(201, 'POST', '/ban-votes', { author: { id: voters[1].telegramId }, target: { id: person.telegramId }, chatId: group.chatId, messageId: 1 });
});

test('a promoted target, the deadline, a veto and a restart end the vote safely', options, async () => {
  const group = await place(true, ON);
  const [author, a, b, c] = await Promise.all([1, 2, 3, 4].map(() => subscriber()));
  const voted = async (target) => {
    const { vote } = await open(group, author, target);
    for (const person of [a, b, c]) await ballot(200, vote.id, person);
    return vote;
  };
  const stepOf = async (id) => (await bot(200, 'POST', '/ban-votes/due')).find((item) => item.vote.id === id)?.step;

  const promoted = { telegramId: unique() };
  const first = await voted(promoted);
  promoted.id = (await pool.query('SELECT id_user FROM iam.vw_user_profile WHERE telegram_id = $1', [promoted.telegramId])).rows[0].id_user;
  await pool.query(`INSERT INTO bot_engine.tb_bot_admin (fk_id_bot, fk_id_user, role) VALUES ('guardaoi', $1, 'moderator')`, [promoted.id]);
  await bot(403, 'POST', `/ban-votes/${first.id}/execute`, { presentIds: [a, b, c].map((person) => person.telegramId) });
  await bot(403, 'POST', `/ban-votes/${first.id}/close`, { status: 'vetoed', moderatorId: a.telegramId });
  assert.equal((await bot(200, 'POST', `/ban-votes/${first.id}/close`, { status: 'vetoed', moderatorId: OWNER })).status, 'vetoed');
  // O bot caiu antes de desfazer o silêncio: a rotina lembra.
  await pool.query(`UPDATE community.tb_ban_vote SET updated_at = NOW() - INTERVAL '3 minutes' WHERE id_vote = $1`, [first.id]);
  assert.equal(await stepOf(first.id), 'restore');
  await bot(204, 'POST', `/ban-votes/${first.id}/restored`);
  assert.equal(await stepOf(first.id), undefined);

  const person = { telegramId: unique() };
  const second = await voted(person);
  await bot(409, 'POST', `/ban-votes/${second.id}/close`, { status: 'expired' });
  await pool.query(`UPDATE community.tb_ban_vote SET expires_at = NOW() WHERE id_vote = $1`, [second.id]);
  await ballot(409, second.id, a);
  assert.equal((await execute(second.id, [a, b, c])).execute, false);
  assert.equal(await stepOf(second.id), 'expire');
  // Um silêncio dado por um administrador no meio do caminho não é desfeito.
  await bot(201, 'POST', '/moderation', { type: 'mute', user: { id: person.telegramId }, chatId: group.chatId, source: 'manual', moderatorId: OWNER });
  assert.equal((await bot(200, 'POST', `/ban-votes/${second.id}/close`, { status: 'expired' })).releasable, false);
  await bot(409, 'POST', '/ban-votes', { author: { id: author.telegramId }, target: { id: person.telegramId }, chatId: group.chatId, messageId: 1 });

  const third = await voted({ telegramId: unique() });
  assert.equal((await execute(third.id, [a, b, c])).execute, true);
  await pool.query(`UPDATE community.tb_ban_vote SET updated_at = NOW() - INTERVAL '3 minutes' WHERE id_vote = $1`, [third.id]);
  assert.equal(await stepOf(third.id), 'execute');
  await bot(409, 'POST', '/ban-votes', { author: { id: author.telegramId }, target: { id: unique() }, chatId: group.chatId, messageId: 1 }); // quarto pedido do dia
});

test('a punished subscriber loses every benefit in the whole community, and recovers them when it ends', options, async () => {
  const [group, other] = [await place(true), await place(true)];
  const vip = await place(true);
  await pool.query('UPDATE community.tb_comunidade SET is_vip = TRUE WHERE platform_id = $1', [String(vip.chatId)]);
  try {
    const person = await subscriber('elite');
    const punish = (type) => bot(201, 'POST', '/moderation', { type, user: { id: person.telegramId }, chatId: group.chatId, source: 'manual', moderatorId: OWNER });
    const rights = async () => (await bot(200, 'GET', `/club/rights/${person.telegramId}`)).rights;
    const revoke = (type) => bot(200, 'POST', '/moderation/revoke', { type, userId: person.telegramId, chatId: other.chatId, moderatorId: OWNER });

    const mute = await punish('mute');
    assert.deepEqual([mute.clubSuspended, mute.action.groupId], [true, null]);
    assert.ok([group, other].every((item) => mute.chatIds.includes(item.chatId)) && !mute.chatIds.includes(vip.chatId), 'o silêncio não vale no Clubinho');
    const suspended = await rights();
    assert.deepEqual([suspended.isSuspended, Object.values(suspended.benefits).some(Boolean), suspended.group.available], [true, false, 0]);
    assert.equal((await bot(200, 'POST', '/context', { user: { id: person.telegramId } })).isSubscriber, false);
    await bot(409, 'PUT', '/subscriptions/tag', { userId: person.telegramId, tag: 'x' });
    assert.equal((await pin(person, group)).promotionId, null);
    // Silenciado em todo lugar, menos no Clubinho.
    const state = (chatId) => bot(200, 'PATCH', `/members/${person.telegramId}`, { chatId });
    assert.deepEqual([(await state(other.chatId)).isMutedManually, (await state(vip.chatId)).isMutedManually], [true, false]);

    await revoke('mute');
    const restored = await rights();
    assert.deepEqual([restored.isSuspended, restored.benefits.votarBan, restored.group.available > 0], [false, true, true]);

    const ban = await punish('ban');
    assert.ok([group, other, vip].every((item) => ban.chatIds.includes(item.chatId)), 'o banimento vale também no Clubinho');
    assert.deepEqual((await bot(200, 'GET', `/moderation/members/${person.telegramId}`)).globalChatIds.ban.includes(vip.chatId), true);
    await pool.query(`UPDATE community.tb_moderation_action SET expires_at = NOW() WHERE id_action = $1`, [ban.action.id]);
    assert.ok((await bot(200, 'POST', '/moderation/expired')).find((item) => item.id === ban.action.id).chatIds.includes(vip.chatId));
    assert.equal((await rights()).isSuspended, false);

    // Quem não assina continua punido só no grupo do pedido.
    const local = await bot(201, 'POST', '/moderation', { type: 'mute', user: { id: unique() }, chatId: group.chatId, source: 'manual', moderatorId: OWNER });
    assert.deepEqual([local.chatIds, local.clubSuspended], [[group.chatId], false]);
  } finally {
    await pool.query('UPDATE community.tb_comunidade SET is_vip = FALSE WHERE platform_id = $1', [String(vip.chatId)]);
  }
});

test('a report between two subscribers mutes both and never opens a vote', options, async () => {
  const group = await place(true, ON);
  const [author, target] = [await subscriber(), await subscriber()];
  await Promise.all([1, 2, 3].map(() => subscriber()));
  const body = (by, who) => ({ author: { id: by.telegramId }, target: { id: who.telegramId }, chatId: group.chatId });
  await bot(409, 'POST', '/ban-votes', { ...body(author, target), messageId: 1 });
  assert.deepEqual(await bot(200, 'POST', '/club-conflicts', body(author, { telegramId: unique() })), { isConflict: false, outcomes: [] });
  assert.equal((await bot(200, 'POST', '/club-conflicts', body(author, { telegramId: OWNER }))).isConflict, false);
  const both = await Promise.all([bot(200, 'POST', '/club-conflicts', body(author, target)), bot(200, 'POST', '/club-conflicts', body(target, author))]);
  assert.deepEqual(both.map((item) => item.isConflict).sort(), [false, true], 'denúncias cruzadas contam uma vez');
  const { outcomes } = both.find((item) => item.isConflict);
  assert.deepEqual(outcomes.map((item) => [item.action.type, item.action.source, item.clubSuspended]), [['mute', 'club-conflict', true], ['mute', 'club-conflict', true]]);
});

test('a group has one moderator bot, and turning another on turns the previous off', options, async () => {
  const group = await place(true);
  await pool.query(`INSERT INTO bot_engine.tb_bot (id_bot, name, category, bot_token, username, route, fk_id_source_bot) VALUES ('guarda_copia', 'Cópia', 'Moderação', 'x', 'copia_teste', '/bots/guarda_copia', 'guardaoi') ON CONFLICT DO NOTHING`);
  const id = (await pool.query('SELECT id_comunidade FROM community.tb_comunidade WHERE platform_id = $1', [String(group.chatId)])).rows[0].id_comunidade;
  const enabled = async () => (await panel(200, 'GET', `/groups/${id}/moderation-bots`)).filter((item) => item.isEnabled).map((item) => item.id);
  assert.deepEqual(await enabled(), ['guardaoi']);
  await panel(204, 'PUT', `/groups/${id}/moderation-bots/guarda_copia/status`, { isEnabled: true });
  assert.deepEqual(await enabled(), ['guarda_copia']);
  await panel(204, 'PUT', `/groups/${id}/moderation-bots/guardaoi/status`, { isEnabled: true });
  assert.deepEqual(await enabled(), ['guardaoi']);
});

test('a Super Admin has every benefit without subscribing, except the giveaways', options, async () => {
  const [telegramId, group] = [unique(), await place()];
  const rights = async () => (await bot(200, 'GET', `/club/rights/${telegramId}`)).rights;
  const id = await ownerAccount(telegramId);
  const best = Object.values(await plans()).filter((plan) => plan.isActive);
  const current = await rights();
  assert.equal(current.subscriptionId, null);
  assert.equal(current.expiresAt, null);
  assert.deepEqual([current.group.limit, current.channel.limit], [Math.max(...best.map((plan) => plan.groupQuota)), Math.max(...best.map((plan) => plan.channelQuota))]);
  const off = Object.entries(current.benefits).filter(([, isOn]) => !isOn).map(([key]) => key);
  assert.deepEqual(off, ['acoesPromocionais']);

  const { clubRightsService } = require('../dist/modules/vips/club-rights.service.js');
  assert.ok(!(await clubRightsService.holders('acoesPromocionais')).some((person) => person.userId === id));
  assert.ok((await clubRightsService.holders('publicarCombos')).some((person) => person.userId === id));

  // A divulgação sai sem assinatura e gasta a cota do mês.
  const reserved = await pin({ telegramId }, group);
  assert.equal(reserved.outcome, 'reserved', JSON.stringify(reserved));
  assert.equal((await rights()).group.reserved, 1);

  const holder = (await bot(200, 'GET', '/club/title-holders')).find((person) => person.telegramId === telegramId);
  assert.deepEqual([holder.isOwner, holder.benefits.acoesPromocionais !== undefined], [true, true]);
  const supporters = await expect(200, call('GET', '/elementario/supporters', undefined, adminToken));
  assert.ok(!JSON.stringify(supporters).includes('Chefe'), 'quem não paga não é listado como apoiador');

  // Quem deixa o cargo perde tudo na hora.
  await pool.query('UPDATE iam.tb_user SET fk_id_role = (SELECT id_role FROM iam.tb_role WHERE is_default LIMIT 1) WHERE id_user = $1', [id]);
  assert.equal(await rights(), null);
});

test('every link to the staff group is known, and only the ones Telegram revoked leave the list', options, async () => {
  await pool.query('UPDATE community.tb_ticket_invite SET revoked_at = NOW()');
  const person = { id: unique(), firstName: 'Ana' };
  const { ticket } = await bot(200, 'POST', '/tickets', { user: person, type: 'duvida' });
  await bot(200, 'PATCH', `/tickets/${ticket.id}`, { serviceChatId: -100777, serviceMessageId: 5 });
  const links = ['um', 'dois', 'tres'].map((name) => `https://t.me/+${name}${person.id}`);
  for (const inviteLink of links) await bot(200, 'PATCH', `/tickets/${ticket.id}`, { status: 'in_progress', inviteLink });
  assert.deepEqual((await bot(200, 'GET', `/tickets/open?ticketId=${ticket.id}`)).activeLinks, links);
  await bot(204, 'POST', '/tickets/invites/revoked', { links: [links[0]] });
  assert.deepEqual(await panel(200, 'GET', '/tickets/invites/active'), { active: 2 });

  const asked = [];
  const gateway = require('node:http').createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; }).on('end', () => {
      asked.push({ url: request.url, ...JSON.parse(body) });
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ revoked: [links[1]], error: 'sem permissão' }));
    });
  }).listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  const { GATEWAY_URL, GATEWAY_SECRET } = process.env;
  Object.assign(process.env, { GATEWAY_URL: `http://127.0.0.1:${gateway.address().port}`, GATEWAY_SECRET: 'segredo' });
  try {
    assert.deepEqual(await panel(200, 'POST', '/tickets/invites/revoke'), { revoked: 1, remaining: 1, error: 'sem permissão' });
    assert.deepEqual(asked, [{ url: '/internal/tickets/revoke-invites', botId: 'guardaoi', invites: [links[2], links[1]].map((link) => ({ chatId: -100777, link })) }]);
  } finally {
    for (const [key, value] of Object.entries({ GATEWAY_URL, GATEWAY_SECRET })) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    gateway.close();
  }
});

test('the badge of a plan shows on the profile only while the subscription counts, and edits without it keep it', options, async () => {
  const { elite } = await plans();
  const badge = { badgeImageUrl: null, badgeIcon: '👑' };
  await panel(200, 'PUT', `/club-plans/${elite.id}`, { ...editable(elite), ...badge });
  const kept = await panel(200, 'PUT', `/club-plans/${elite.id}`, editable(elite));
  assert.deepEqual([kept.badgeIcon, kept.version], ['👑', elite.version], 'o ícone não cria versão');
  const { planBadge } = require('../dist/modules/vips/club-rights.service.js');
  const badgeOf = async (id) => (await pool.query(`SELECT ${planBadge('u.id_user')} AS badge FROM iam.tb_user u WHERE u.id_user = $1`, [id])).rows[0].badge;
  const person = await subscriber('elite');
  assert.deepEqual(await badgeOf(person.id), { name: elite.name, imageUrl: null, icon: '👑' });
  assert.equal(await badgeOf((await subscriber('simples')).id), null, 'plano sem imagem e sem emoji');
  await pool.query(`UPDATE economy.tb_subscription SET start_date = CURRENT_DATE - 60, end_date = CURRENT_DATE - 5 WHERE fk_id_user = $1`, [person.id]);
  assert.equal(await badgeOf(person.id), null);
  await panel(200, 'PUT', `/club-plans/${elite.id}`, { ...editable(elite), badgeImageUrl: null, badgeIcon: null });
});

test('topics seen by the bots can be chosen, and the General one has no number', options, async () => {
  const chatId = -1000000000000 - unique();
  const seen = (threadId, name, extra = {}) => bot(204, 'PUT', '/topics', { chatId, threadId, name, ...extra });
  await seen(1, 'Geral');
  await seen(12, 'Logs');
  await seen(12, 'Registros');
  await seen(12, 'Logs', { isOriginal: true, isClosed: true });
  await seen(15, 'Avisos');
  assert.deepEqual(await panel(200, 'GET', `/bots/guardaoi/topics?chatId=${chatId}`), {
    isForum: true, topics: [{ threadId: 15, name: 'Avisos', isClosed: false }, { threadId: 12, name: 'Registros', isClosed: true }] });
});

test('the names of the benefits are written once and reach the panel, the sites and the bots', options, async () => {
  const { elite } = await plans();
  const person = await subscriber('elite');
  const perks = async () => (await bot(200, 'GET', `/club/rights/${person.telegramId}`)).rights.perks.map(({ icon, name }) => `${icon} ${name}`);
  const before = await perks();
  assert.match(before[0], /^📢 3 divulgações nos grupos a cada 30 dias \(renovam em \d{2}\/\d{2}\/\d{4}\)$/);
  assert.ok(before.includes('🔨 Votar em banimentos'));
  await panel(400, 'PUT', '/club-benefits', [{ id: 'divulgacao.grupos', name: 'divulgações sem número' }]);
  await panel(400, 'PUT', '/club-benefits', [{ id: 'naoExiste', name: 'x' }]);
  const saved = await panel(200, 'PUT', '/club-benefits', [
    { id: 'votarBan', name: 'Ajudar a moderar', icon: '⚖️' }, { id: 'divulgacao.grupos', name: 'Até {{quantidade}} anúncios nos grupos' }, { id: 'tagCustomizada', name: '  ' }]);
  const { name, original } = saved.find(({ id }) => id === 'votarBan');
  assert.deepEqual([name, original.name], ['Ajudar a moderar', 'Votar em banimentos']);
  // O painel diz em quais planos cada frase aparece nos sites: ligado com quantidade zero não aparece.
  const shown = (id) => saved.find((item) => item.id === id).shownIn;
  const all = await panel(200, 'GET', '/club-plans');
  assert.deepEqual(shown('votarBan'), all.filter(({ benefits }) => benefits.votarBan).map(({ id }) => id));
  assert.deepEqual(shown('cardsLive.cupom'), all.filter(({ benefits, streamCouponQuota }) => benefits.cardsLive && streamCouponQuota > 0).map(({ id }) => id));
  assert.ok(shown('divulgacao.grupos').includes(elite.id));
  assert.deepEqual(shown('divulgacao'), [], 'o nome geral só existe no painel');
  assert.deepEqual((await pool.query('SELECT benefit_texts AS texts FROM economy.tb_cash_config')).rows[0].texts,
    { votarBan: { name: 'Ajudar a moderar', icon: '⚖️' }, 'divulgacao.grupos': { name: 'Até {{quantidade}} anúncios nos grupos' } }, 'só o que mudou');
  const now = await perks();
  assert.match(now[0], /^📢 Até 3 anúncios nos grupos a cada 30 dias/);
  assert.ok(now.includes('⚖️ Ajudar a moderar') && now.includes('🏷 Tag personalizada nos grupos'));
  assert.deepEqual((await bot(200, 'GET', '/club/plans')).find(({ id }) => id === elite.id).quotas.slice(0, 1), ['Até 3 anúncios nos grupos a cada 30 dias']);
  await panel(200, 'PUT', '/vips/site-page', { elementario: true, fortcards: false, intro: null });
  const page = await expect(200, call('GET', '/clubinho?site=elementario'));
  assert.ok(page.plans.some((plan) => plan.benefits.includes('Ajudar a moderar')));
  await panel(200, 'PUT', '/club-benefits', []);
  assert.deepEqual(await perks(), before, 'voltou aos originais');
});

test('what a plan gives in FortCards and on the profile can be turned off for the plan and for the person', options, async () => {
  const { elite } = await plans();
  const { clubRightsService, planBadge } = require('../dist/modules/vips/club-rights.service.js');
  const { tradeQuota } = require('../dist/modules/fortcards/fortcards.quota.js');
  const { benefitTexts } = require('../dist/modules/vips/club-benefit-texts.js');
  const person = await subscriber('elite');
  const members = { planId: null, coupon: { min: 1, max: 1 }, star: { min: 1, max: 1 }, exact: 2, wanted: 2 };
  const pack = ({ planId, coupon, star }) => ({ planId, coupon, star });
  const limit = ({ planId, exact, wanted }) => ({ planId, exact, wanted });
  const mine = { planId: elite.id, coupon: { min: 2, max: 3 }, star: { min: 1, max: 1 }, exact: 9, wanted: 2 };
  await panel(200, 'PUT', '/fortcards/pack-cards', { groups: [pack(members), pack(mine)] });
  await panel(200, 'PUT', '/fortcards/trade-limits', { period: 'month', groups: [limit(members), limit(mine)] });
  await panel(200, 'PUT', `/club-plans/${elite.id}`, { ...editable(elite), badgeImageUrl: null, badgeIcon: '👑' });
  const names = async () => (await bot(200, 'GET', `/club/rights/${person.telegramId}`)).rights.perks.map((perk) => perk.name);
  const badge = async () => (await pool.query(`SELECT ${planBadge('$1::uuid')} AS badge`, [person.id])).rows[0].badge;
  const texts = benefitTexts({});
  const shown = ['maisCards', 'maisTrocas', 'seloPerfil', 'capaJardim'];
  for (const id of shown) assert.ok((await names()).includes(texts.get(id).name), id);
  assert.deepEqual([await clubRightsService.plansWith(person.id, 'maisCards'), (await tradeQuota(person.id)).exact.limit, (await badge()).icon], [[elite.id], 9, '👑']);

  const { benefits } = elite;
  await panel(200, 'PUT', `/club-plans/${elite.id}`, { ...editable(elite), benefits: { ...benefits, maisCards: false, maisTrocas: false, seloPerfil: false }, applyToCurrent: true });
  assert.deepEqual([await clubRightsService.plansWith(person.id, 'maisCards'), (await tradeQuota(person.id)).exact.limit, await badge()], [[], 2, null]);
  await panel(200, 'PATCH', `/vips/${person.id}/benefits`, { benefitKey: 'capaJardim', isActive: false });
  await panel(200, 'PATCH', `/vips/${person.id}/benefits`, { benefitKey: 'seloPerfil', isActive: true });
  assert.equal((await badge()).icon, '👑', 'a exceção da pessoa vale mais que o plano');
  assert.deepEqual((await names()).filter((name) => shown.some((id) => texts.get(id).name === name)), [texts.get('seloPerfil').name]);

  await panel(200, 'PUT', `/club-plans/${elite.id}`, { ...editable(elite), badgeImageUrl: null, badgeIcon: null, applyToCurrent: true });
  await pool.query(`UPDATE bot_engine.tb_bot SET config_data = config_data - 'packCards' - 'tradeLimits' WHERE id_bot = 'fortcards'`);
});
