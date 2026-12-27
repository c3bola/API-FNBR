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

// ---- Variáveis do comando, composição e limites ----
const { blockingIssues, compose, fill, htmlIssues, unknownVariables, visibleLength } = require('../dist/modules/resources/command-response.js');
const { GARDEN_TEXT, gardenValues, seasonMedal } = require('../dist/modules/fortme/elementals/garden.response.js');

const { FORTME_RESPONSES } = require('../dist/modules/fortme/fortme.responses.js');
const { FORTCARDS_RESPONSES, note, say } = require('../dist/modules/fortcards/fortcards.responses.js');
const { GUARDAOI_RESPONSES, SORTEIO_RESPONSES } = require('../dist/modules/resources/gateway.responses.js');
const { commandCapabilities } = require('../dist/modules/resources/command-capabilities.js');
const { phraseHtml } = require('../dist/modules/fortme/skins/skin.service.js');

const cardSample = FORTCARDS_RESPONSES.card[0].scenarios[0];
const season = (owned, dominated = 0, available = 100) => ({ code: 'C7T1', name: 'Temporada', available, owned, dominated });
const garden = (seasons, extra = {}, row) => gardenValues({ name: 'Ana', seasons, current: { code: 'C7T1', name: 'Temporada <1>' }, helps: 2, isVip: false, ...extra }, row);

test('garden medals separate owned from dominated', () => {
  const medals = [season(69), season(70), season(80), season(100, 99), season(100, 100), season(0, 0, 0)].map(seasonMedal);
  assert.deepEqual(medals, ['🏅', '🥉', '🥈', '🥇', '🏆', '🏅']);
});

test('garden values escape names, keep owned and dominated apart and hide the invitation from subscribers', () => {
  const values = garden([season(72, 20)]);
  assert.equal(values.season_rows, '🥉 C7T1: ███████░░░ 72/100');
  assert.deepEqual([values.owned, values.dominated, values.total, values.season_name], [72, 20, 100, 'Temporada &lt;1&gt;']);
  assert.match(fill(GARDEN_TEXT, values), /dominou 20 elementais[\s\S]*Clubinho/);
  assert.doesNotMatch(fill(GARDEN_TEXT, garden([season(1)], { isVip: true })), /Clubinho|\n$/);
  assert.equal(garden([]).season_rows, 'Nenhuma temporada cadastrada.');
  assert.match(garden([season(0, 0, 0)]).season_rows, /░{10} 0\/0/);
  // Nomes do bot antigo na linha personalizada.
  assert.equal(garden([season(72)], {}, '{{short_sesson}} {{min_value}}-{{max_value}}').season_rows, 'C7T1 72-100');
});

test('say uses the panel text of each situation, and a text Telegram would refuse gives way to the native one', () => {
  const session = (config) => ({ ...makeSession(config), texts: { card: config } });
  const values = { ...cardSample.values };
  const custom = session({ text: '{{card_name}} de {{username}} {{button:Site|https://x.com}}', variants: { star: 'Estrela para {{name}}' } });
  assert.equal(say(custom, 'card', values), 'Bola Amarela de @c3bola');
  // Os botões escritos no texto acompanham a resposta, e o texto não é trocado de novo.
  assert.deepEqual(resolveCommandKeyboard(undefined, custom), [[{ text: 'Site', url: 'https://x.com' }]]);
  assert.equal(resolveCommandText('Bola Amarela de @c3bola', custom), 'Bola Amarela de @c3bola');
  assert.equal(note(custom, 'card/star'), 'Estrela para C3bola');
  const native = say(session({}), 'card', values);
  assert.match(native, /rasgou um pacotinho[\s\S]*Restam: 2$/);
  assert.equal(say(session({ text: '{{default}}!' }), 'card', values), `${native}!`);
  for (const text of ['<b>aberto', 'x'.repeat(1100)]) assert.equal(say(session({ text }), 'card', values), native);
  // Sem `say`, a resposta é um recado: o texto do comando não toma o lugar dele.
  assert.equal(resolveCommandText('Você não tem o card 9.', session({ text: 'Outro' })), 'Você não tem o card 9.');
});

test('every native response only uses its own variables and is accepted by Telegram', () => {
  const families = { fortme: FORTME_RESPONSES, fortcards: FORTCARDS_RESPONSES, sorteio: SORTEIO_RESPONSES, guardaoi: GUARDAOI_RESPONSES };
  for (const [family, commands] of Object.entries(families)) {
    for (const [command, variants] of Object.entries(commands)) {
      assert.equal(variants[0].code, 'main', `${family}/${command}`);
      assert.equal(new Set(variants.map((item) => item.code)).size, variants.length, `${family}/${command}`);
      for (const variant of variants) {
        const label = `${family}/${command}/${variant.code}`;
        const known = [...variant.variables.map((item) => item.tag), 'user', 'username', 'userid', 'group', 'name'];
        assert.deepEqual(unknownVariables(variant.defaultText, known), [], label);
        const text = fill(variant.defaultText, { user: 'Ana', name: 'Ana', username: '@ana', userid: 1, group: 'G', ...variant.scenarios[0].values });
        assert.ok(text, label);
        assert.deepEqual(blockingIssues(text, Boolean(variant.hasImage)), [], label);
      }
      assert.deepEqual(commandCapabilities({ family, commandTrigger: `/${command}`, isCustom: false }).variants, variants, `${family}/${command}`);
    }
  }
});

test('catalogue phrases written in Markdown become HTML without breaking names', () => {
  const session = makeSession();
  assert.equal(phraseHtml('*{user}* é _top_ <3', session), '<b><a href="tg://user?id=42">c3bola</a></b> é <i>top</i> &lt;3');
  assert.equal(phraseHtml('snake_case_name 2*3*4', session), 'snake_case_name 2*3*4');
});

test('html is checked as Telegram does and the limit counts only visible text', () => {
  assert.deepEqual(htmlIssues('<b>a <i>b</i></b> <a href="https://x.com">c</a> &lt;'), []);
  for (const wrong of ['<b>a', '<b><i>a</b></i>', '<p>a</p>', '<a>b</a>', '1 < 2']) assert.equal(htmlIssues(wrong).length, 1, wrong);
  assert.equal(visibleLength('<b>a&amp;b</b>'), 3);
});

test('a group text wins over the command response, which wins over the native text', () => {
  const base = { variant: null, defaultText: 'nativo {{warns}}', values: { warns: 2 }, suffix: ' +' };
  const of = (config, groupText) => { const { text, origin } = compose({ ...base, config, groupText }); return [text, origin]; };
  assert.deepEqual(of({}), ['nativo 2 +', 'default']);
  assert.deepEqual(of({ text: 'painel {{warns}} ({{default}})' }), ['painel 2 (nativo 2) +', 'command']);
  assert.deepEqual(of({ text: 'painel' }, 'grupo {{warns}}'), ['grupo 2 +', 'group']);
});

test('replacing the keyboard keeps vote and duel buttons, and buttons written in the text are shown', () => {
  const vote = [[{ text: '❤️', callback_data: 'fortme_heart_1' }], [{ text: 'Outro', callback_data: 'x' }]];
  const extra = [{ text: 'Site', type: 'url', value: 'https://x.com' }];
  assert.deepEqual(resolveCommandKeyboard(vote, makeSession({ buttonsMode: 'replace', buttons: extra })), [vote[0], [{ text: 'Site', url: 'https://x.com' }]]);
  assert.deepEqual(resolveCommandKeyboard(vote, makeSession({ buttonsEnabled: false })), [vote[0]]);
  const inline = makeSession({ text: 'Oi {{button:Regras|https://x.com}}' });
  assert.equal(resolveCommandText('padrão', inline), 'Oi');
  assert.deepEqual(resolveCommandKeyboard(undefined, inline), [[{ text: 'Regras', url: 'https://x.com' }]]);
});
