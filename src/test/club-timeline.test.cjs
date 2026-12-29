const assert = require('node:assert/strict');
const { test } = require('node:test');
const { addPlanDays, applyUpgrade, upgradePrice } = require('../dist/modules/vips/club-timeline.js');

const plan = (planId, price) => ({ planId, versionId: planId * 10, price });
const [simple, plus, elite] = [plan(1, 5), plan(2, 10), plan(3, 20)];
const days = (timeline) => timeline.map((item) => [item.planId, item.days]);

test('o upgrade cobra a diferença só nos dias escolhidos, arredondada para cima', () => {
  const timeline = [{ ...simple, days: 90 }];
  assert.equal(upgradePrice(timeline, elite, 30), 15);
  assert.equal(upgradePrice(timeline, elite, 90), 45);
  assert.equal(upgradePrice(timeline, elite, 1), 0.5);
  assert.equal(upgradePrice([{ ...plus, days: 10 }], plan(4, 10.1), 10), 0.04);
  assert.equal(upgradePrice(timeline, elite, 91), null, 'mais do que falta');
  assert.equal(upgradePrice([{ ...elite, days: 30 }], plus, 30), null, 'plano menor');
});

test('depois do upgrade a pessoa volta ao que já tinha pago, e a validade é a mesma', () => {
  const once = applyUpgrade([{ ...simple, days: 90 }], plus, 30);
  assert.deepEqual(days(once), [[2, 30], [1, 60]]);
  // Outro upgrade por cima: só o que passa do plano atual é cobrado.
  assert.equal(upgradePrice(once, elite, 60), 25);
  assert.deepEqual(days(applyUpgrade(once, elite, 60)), [[3, 60], [1, 30]]);
  assert.deepEqual(days(applyUpgrade(once, plus, 60)), [[2, 60], [1, 30]], 'estender o mesmo plano');
  assert.equal(upgradePrice(once, plus, 60), 5, 'e pagar só os dias novos');
});

test('um pagamento comum nunca muda nem perde os meses pagos', () => {
  const timeline = [{ ...plus, days: 30 }, { ...simple, days: 60 }];
  assert.deepEqual(days(addPlanDays(timeline, simple, 30)), [[2, 30], [1, 90]]);
  assert.deepEqual(days(addPlanDays(timeline, plus, 30)), [[2, 60], [1, 60]]);
  assert.deepEqual(days(addPlanDays(timeline, elite, 30)), [[3, 30], [2, 30], [1, 60]]);
  assert.deepEqual(days(addPlanDays([], simple, 30)), [[1, 30]]);
});
