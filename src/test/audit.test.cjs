const assert = require('node:assert/strict');
const fs = require('node:fs');
const { test } = require('node:test');
const yaml = require('js-yaml');

process.env.JWT_SECRET ??= 'audit-test';
process.env.FNBR_API_TOKEN ??= 'audit-test';
const { differences } = require('../dist/modules/audit/audit.diff.js');
const { AUDIT_RULES, auditRule, NOT_AUDITED } = require('../dist/modules/audit/audit.rules.js');
const { PANEL_PREFIXES } = require('../dist/apifnbr.js');

const spec = yaml.load(fs.readFileSync('contract/openapi.yaml', 'utf8'));
const writes = Object.entries(spec.paths).flatMap(([path, item]) => Object.keys(item).filter((method) => ['post', 'put', 'patch', 'delete'].includes(method))
  .map((method) => `${method.toUpperCase()} ${path.replace(/\{(\w+)\}/g, ':$1')}`));
const anonymous = (key) => key.replace(/:\w+/g, ':x');

test('every write of the panel is audited or says why not', () => {
  const panel = writes.filter((key) => PANEL_PREFIXES.some((prefix) => key.split(' ')[1] === prefix || key.split(' ')[1].startsWith(`${prefix}/`)));
  assert.ok(panel.length > 100);
  const known = new Set([...AUDIT_RULES.map((rule) => `${rule.method} ${rule.path}`), ...NOT_AUDITED].map(anonymous));
  assert.deepEqual(panel.filter((key) => !known.has(anonymous(key))), []);
});

test('every rule and exception belongs to a route that exists, and each route finds its own rule', () => {
  const existing = new Set(writes.map(anonymous));
  assert.deepEqual([...AUDIT_RULES.map((rule) => `${rule.method} ${rule.path}`), ...NOT_AUDITED].filter((key) => !existing.has(anonymous(key))), []);
  for (const rule of AUDIT_RULES) assert.equal(auditRule(rule.method, rule.path.replace(/:\w+/g, '1'))?.rule, rule, `${rule.method} ${rule.path}`);
});

test('only what changed is kept, by path and with readable values', () => {
  assert.deepEqual(differences(
    { name: 'A', is_ephemeral: true, updated_at: '1', config_data: { cards: { price: 10, on: true } } },
    { name: 'A', is_ephemeral: false, updated_at: '2', config_data: { cards: { price: 20, on: true } } }),
  [{ field: 'resposta efêmera', before: 'sim', after: 'não' }, { field: 'configuração > cards > preço', before: '10', after: '20' }]);
  assert.deepEqual(differences({ name: 'A' }, { name: 'A' }), []);
  assert.deepEqual(differences({ name: 'A' }, null), [{ field: 'nome', before: 'A', after: null }]);
});

test('secrets, documents and drawings are never written', () => {
  const token = `123456789:${'a'.repeat(35)}`;
  const found = JSON.stringify(differences({ bot_token: token }, { bot_token: `${token}b`, email: 'a@b.c', config: { items: [{ apiSecret: 'x1y2' }] }, text: `use ${token}`, canvas: { objects: ['desenho-secreto'] } }));
  for (const leaked of [token, 'a@b.c', 'x1y2', 'desenho-secreto']) assert.ok(!found.includes(leaked), leaked);
  assert.match(found, /\[oculto\]/);
  assert.ok(differences(null, { text: 'x'.repeat(5000) })[0].after.length < 500);
});
