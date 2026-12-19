const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  applyCommandResponseConfig,
  configuredButtonsKeyboard,
  resolveCommandKeyboard,
  resolveCommandText,
} = require('../dist/modules/fortme/fortme.session.js');

function makeSession(responseConfig = {}) {
  return {
    context: {
      botId: 'fortme',
      telegramUserId: 42,
      telegramChatId: -1001,
      chatType: 'supergroup',
      correlationId: '00000000-0000-4000-8000-000000000001',
      displayName: 'C3bola',
      username: 'c3bola',
      chatTitle: 'Fortnite Brasil',
    },
    userId: 'u1',
    communityId: 'c1',
    isAdmin: true,
    isVip: true,
    name: 'C3bola',
    argument: '',
    responseConfig,
  };
}

test('resolveCommandText supports disabling text and custom templates with {{default}}', () => {
  assert.equal(resolveCommandText('Texto padrão', makeSession({ textEnabled: false, text: 'Ignorado' })), '');
  assert.equal(resolveCommandText('Texto padrão', makeSession({ textEnabled: true, text: '' })), 'Texto padrão');
  assert.equal(
    resolveCommandText('Ficha do Pato', makeSession({ textEnabled: true, text: 'Oi {{username}} em {{group}}!\n\n{{default}}' })),
    'Oi @c3bola em Fortnite Brasil!\n\nFicha do Pato',
  );
});

test('configuredButtonsKeyboard maps callback, url, row grouping and color styles', () => {
  const keyboard = configuredButtonsKeyboard([
    { text: 'Site', type: 'url', value: 'https://elementario.fnbr.com', color: 'primary', row: 0 },
    { text: 'Mosaico', type: 'callback', value: 'el_updatemosaic', color: 'success', row: 0 },
    { text: 'Fechar', type: 'callback', value: 'el_close', color: 'danger', row: 1 },
    { text: 'Neutro', type: 'callback', value: 'noop', color: 'default', row: 2 },
  ]);
  assert.deepEqual(keyboard, [
    [
      { text: 'Site', url: 'https://elementario.fnbr.com', style: 'primary' },
      { text: 'Mosaico', callback_data: 'el_updatemosaic', style: 'success' },
    ],
    [{ text: 'Fechar', callback_data: 'el_close', style: 'danger' }],
    [{ text: 'Neutro', callback_data: 'noop' }],
  ]);
});

test('resolveCommandKeyboard supports disabling, appending and replacing buttons', () => {
  const base = [[{ text: 'Padrão', callback_data: 'base' }]];
  assert.equal(resolveCommandKeyboard(base, makeSession({ buttonsEnabled: false })), undefined);

  const appended = resolveCommandKeyboard(base, makeSession({
    buttonsEnabled: true,
    buttonsMode: 'append',
    buttons: [{ text: 'Extra', type: 'url', value: 'https://example.com', color: 'primary', row: 0 }],
  }));
  assert.equal(appended.length, 2);
  assert.equal(appended[0][0].text, 'Padrão');
  assert.equal(appended[1][0].text, 'Extra');

  const replaced = resolveCommandKeyboard(base, makeSession({
    buttonsEnabled: true,
    buttonsMode: 'replace',
    buttons: [{ text: 'Só este', type: 'callback', value: 'only', color: 'default', row: 0 }],
  }));
  assert.deepEqual(replaced, [[{ text: 'Só este', callback_data: 'only' }]]);
});

test('applyCommandResponseConfig handles text, fixed image, disabling image and buttons on replies', () => {
  const photoReply = {
    status: 'ok',
    response: {
      type: 'photo',
      fileId: 'cached-id',
      caption: 'Legenda padrão',
      parseMode: 'HTML',
      replyMarkup: { inline_keyboard: [[{ text: 'Botão', callback_data: 'x' }]] },
    },
  };

  const textOnly = applyCommandResponseConfig(photoReply, makeSession({ imageEnabled: false, buttonsEnabled: false }));
  assert.equal(textOnly.response.type, 'text');
  assert.equal(textOnly.response.text, 'Legenda padrão');
  assert.equal(textOnly.response.replyMarkup, undefined);

  const noCaptionFixed = applyCommandResponseConfig(photoReply, makeSession({
    textEnabled: false,
    imageEnabled: true,
    imageMode: 'fixed',
    mediaUrl: '/uploads/assets/fixed.png',
  }));
  assert.equal(noCaptionFixed.response.type, 'photo');
  assert.equal(noCaptionFixed.response.fileUrl, '/uploads/assets/fixed.png');
  assert.equal(noCaptionFixed.response.fileId, undefined);
  assert.equal(noCaptionFixed.response.caption, undefined);
});
