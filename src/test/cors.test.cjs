const assert = require('node:assert/strict');
const { test } = require('node:test');
const express = require('express');

process.env.CORS_ORIGIN = 'https://parceiro.example';
const { corsPolicy } = require('../dist/shared/cors-origins.js');

test('CORS: os sites do domínio entram sozinhos, os outros não', async (t) => {
  const app = express().use(corsPolicy).get(['/x', '/uploads/x.png'], (_request, response) => response.end());
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise((resolve) => server.once('listening', resolve));
  const allowed = async (origin, path = '/x') =>
    (await fetch(`http://127.0.0.1:${server.address().port}${path}`, { headers: { origin } })).headers.get('access-control-allow-origin');

  for (const origin of ['https://fortcards.me', 'https://www.fortcards.me', 'https://projeto-novo.fortcards.me', 'http://localhost:4320', 'https://parceiro.example']) {
    assert.equal(await allowed(origin), origin);
  }
  for (const origin of ['http://fortcards.me', 'https://fortcards.me.example', 'https://falsofortcards.me', 'https://fortcards.me:8443', 'null']) {
    assert.equal(await allowed(origin), null, origin);
  }
  assert.equal(await allowed('https://falso.example', '/uploads/x.png'), '*');
});
