const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { test } = require('node:test');
Object.assign(process.env, { TWITCH_CLIENT_ID: 'cliente', TWITCH_CLIENT_SECRET: 'segredo', TWITCH_WEBHOOK_SECRET: 'segredo-do-webhook' });
const { verifySignature } = require('../dist/modules/twitch/twitch.webhook.js');
const { seal, unseal } = require('../dist/modules/twitch/twitch.client.js');
const { DEFAULT_STREAMER_SETTINGS, normalizeStreamerSettings } = require('../dist/modules/twitch/twitch.settings.js');

const sign = (id, at, body) => `sha256=${crypto.createHmac('sha256', 'segredo-do-webhook').update(id + at + body).digest('hex')}`;
function message({ body = '{"a":"ç"}', sentBody = body, at = new Date().toISOString(), signature = sign('m1', at, body) } = {}) {
  const headers = { 'twitch-eventsub-message-id': 'm1', 'twitch-eventsub-message-timestamp': at, 'twitch-eventsub-message-signature': signature };
  return { get: (name) => headers[name], rawBody: Buffer.from(sentBody) };
}

test('the webhook only accepts what Twitch signed, over the exact bytes and while it is recent', () => {
  assert.doesNotThrow(() => verifySignature(message()));
  for (const bad of [{ sentBody: '{"a":"c"}' }, { signature: 'sha256=00' }, { signature: '' }, { at: new Date(Date.now() - 11 * 60_000).toISOString() }, { at: 'ontem' }]) {
    assert.throws(() => verifySignature(message(bad)), { statusCode: 403 });
  }
});

test('a stored authorization is unreadable without the secret, and any change to it is noticed', () => {
  const sealed = seal('token');
  assert.ok(!Buffer.from(sealed, 'base64').toString('latin1').includes('token'));
  assert.equal(unseal(sealed), 'token');
  const changed = Buffer.from(sealed, 'base64');
  changed[changed.length - 1] ^= 1;
  assert.equal(unseal(changed.toString('base64')), null);
  process.env.TWITCH_CLIENT_SECRET = 'outro';
  assert.equal(unseal(sealed), null);
  process.env.TWITCH_CLIENT_SECRET = 'segredo';
});

test('the integration is born off, and an invalid number goes back to the default', () => {
  assert.deepEqual(normalizeStreamerSettings(undefined), DEFAULT_STREAMER_SETTINGS);
  assert.equal(DEFAULT_STREAMER_SETTINGS.isEnabled, false);
  // O limite por pessoa, de antes, agora é de cada streamer.
  assert.deepEqual(normalizeStreamerSettings({ coupon: { minCost: 0 }, star: { minCost: 2000 }, maxPerViewer: 0 }), { isEnabled: false, coupon: { minCost: 500 }, star: { minCost: 2000 } });
});
