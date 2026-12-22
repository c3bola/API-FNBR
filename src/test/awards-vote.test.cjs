'use strict';

const assert = require('node:assert/strict');
const { test, beforeEach } = require('node:test');

process.env.JWT_SECRET ??= 'awards-vote-unit-test';
const { pool } = require('../dist/infra/database/postgres.config.js');
const { awardsService } = require('../dist/modules/awards/awards.service.js');
const { AwardsVote, NO_VOTING } = require('../dist/modules/fortme/awards/awards.vote.js');

/** Banco em memória com só o que o /votacao consulta. */
let db;
let submitted;

function reset({ status = 'open', voted = false } = {}) {
  db = {
    event: { id_event: 2, year: 2026, title: 'FNBR Awards 2026', subtitle: null, status, voting_starts_at: null, voting_ends_at: null },
    categories: [
      { id: 7, slug: 'skin', title: 'Melhor skin de 2026', shortTitle: 'Melhor skin', description: null, mode: 'multiple', max: 2 },
      { id: 8, slug: 'temporada', title: 'Melhor temporada', shortTitle: 'Melhor temporada', description: null, mode: 'single', max: null },
    ],
    nominees: [
      { id: 60, categoryId: 7, slug: 'skin-a', name: 'Skin A' },
      { id: 61, categoryId: 7, slug: 'skin-b', name: 'Skin B' },
      { id: 62, categoryId: 7, slug: 'skin-c', name: 'Skin C' },
      { id: 100, categoryId: 8, slug: 'temporada-1', name: 'Temporada 1' },
      { id: 101, categoryId: 8, slug: 'temporada-2', name: 'Temporada 2' },
    ],
    drafts: [],
    voted,
  };
  submitted = null;
}

function query(sql, params = []) {
  const rows = (list) => ({ rows: list, rowCount: list.length });
  if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(sql)) return rows([]);
  if (/FROM fnbrawards\.tb_event/.test(sql)) return rows(db.event.status === 'open' ? [db.event] : []);
  if (/FROM fnbrawards\.tb_category WHERE fk_id_event/.test(sql)) return rows(db.categories);
  if (/FROM fnbrawards\.tb_nominee n JOIN/.test(sql)) return rows(db.nominees);
  if (/FROM fnbrawards\.tb_ballot_draft d/.test(sql)) return rows(db.drafts.map((item) => ({ categoryId: item.category, nomineeId: item.nominee })));
  if (/SELECT 1 FROM fnbrawards\.tb_ballot /.test(sql)) return rows(db.voted ? [{}] : []);
  if (/DELETE FROM fnbrawards\.tb_ballot_draft WHERE fk_id_user = \$1 AND fk_id_nominee/.test(sql)) {
    db.drafts = db.drafts.filter((item) => item.nominee !== params[1]);
    return rows([]);
  }
  if (/DELETE FROM fnbrawards\.tb_ballot_draft WHERE fk_id_user = \$1 AND fk_id_category/.test(sql)) {
    db.drafts = db.drafts.filter((item) => item.category !== params[1]);
    return rows([]);
  }
  if (/DELETE FROM fnbrawards\.tb_ballot_draft WHERE fk_id_event/.test(sql)) {
    db.drafts = [];
    return rows([]);
  }
  if (/INSERT INTO fnbrawards\.tb_ballot_draft/.test(sql)) {
    db.drafts.push({ category: params[2], nominee: params[3] });
    return rows([]);
  }
  throw new Error(`SQL inesperado no teste: ${sql}`);
}

pool.query = async (sql, params) => query(sql.trim(), params);
pool.connect = async () => ({ query: async (sql, params) => query(sql.trim(), params), release() {} });
awardsService.submitBallot = async (eventId, userId, payload, options) => {
  submitted = { eventId, userId, payload, options };
  db.voted = true;
  return { submitted: true };
};

const session = { context: { telegramUserId: 555, botId: 'fortme' }, userId: 'user-1', name: 'Ana', argument: '' };
const vote = new AwardsVote();
const buttons = (reply) => (reply.response.replyMarkup?.inline_keyboard ?? []).flat();

beforeEach(() => reset());

test('/votacao answers the agreed text when no voting is open', async () => {
  reset({ status: 'closed' });
  const reply = await vote.show(session);
  assert.equal(reply.response.text, NO_VOTING);
  assert.equal(NO_VOTING, 'Não há votação aberta ou foi encerrada, até ano que vem.');
});

test('/votacao lists one button per category, every button owned by the caller', async () => {
  const reply = await vote.show(session);
  const all = buttons(reply).filter((item) => item.callback_data);
  assert.deepEqual(all.map((item) => item.callback_data), ['aw_c_7_0_555', 'aw_c_8_0_555', 'aw_s_555', 'aw_x_555']);
  assert.ok(all.every((item) => Buffer.byteLength(item.callback_data) <= 64));
});

test('single choice replaces the previous one and returns to the categories', async () => {
  await vote.pick(session, 100, 0);
  const reply = await vote.pick(session, 101, 0);
  assert.deepEqual(db.drafts, [{ category: 8, nominee: 101 }]);
  assert.match(reply.response.text, /✅ Melhor temporada/);
});

test('multiple choice toggles and respects the maximum', async () => {
  await vote.pick(session, 60, 0);
  await vote.pick(session, 61, 0);
  await assert.rejects(vote.pick(session, 62, 0), /no máximo 2/);
  const reply = await vote.pick(session, 60, 0);
  assert.deepEqual(db.drafts, [{ category: 7, nominee: 61 }]);
  assert.ok(buttons(reply).some((item) => item.text === '✅ Skin B'));
});

test('sending requires every category and submits once, through the site validation', async () => {
  await vote.pick(session, 60, 0);
  await assert.rejects(vote.review(session), /Falta escolher em: Melhor temporada/);
  await vote.pick(session, 101, 0);
  const review = await vote.review(session);
  assert.match(review.response.text, /Melhor skin<\/b>: Skin A/);
  const done = await vote.submit(session);
  assert.match(done.response.text, /Votos enviados/);
  assert.deepEqual(submitted, {
    eventId: 2, userId: 'user-1', payload: { selections: { skin: ['skin-a'], temporada: ['temporada-2'] } }, options: { once: true },
  });
  assert.deepEqual(db.drafts, []);
});

test('whoever already voted cannot open the ballot again', async () => {
  reset({ voted: true });
  for (const reply of [await vote.show(session), await vote.category(session, 7, 0), await vote.submit(session)]) {
    assert.match(reply.response.text, /já votou/);
    assert.equal(reply.response.replyMarkup, undefined);
  }
  assert.equal(submitted, null);
});
