const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { describe, test } = require('node:test');

process.env.MERCADO_PAGO_CPF_HASH_SALT = 'segredo-de-teste';

const {
  calculatePlanOptions,
  cpfMiddle6,
  expectedCollector,
  extractPayerInfo,
  hashCpf,
  isIncomingPixPayment,
  isValidCpf,
  maskCpf,
  maskDocument,
  matchPayerProfile,
  normalizeText,
  parseIncomingCpf,
  selectMonthChoices,
  verifyMercadoPagoSignature,
} = require('../dist/modules/mercado-pago/mercado-pago.utils.js');

const ALL_BENEFITS = {
  acoesPromocionais: true,
  tagCustomizada: true,
  bypassSlowMode: true,
  falarGrupoFechado: true,
  opinarDecisoes: true,
  divulgacao: true,
  votarBan: true,
};

const makePlan = (overrides) => ({
  id: 1,
  versionId: 1,
  version: 1,
  code: 'simples',
  name: 'Simples',
  isDefault: true,
  isActive: true,
  monthlyPrice: 3,
  groupQuota: 0,
  channelQuota: 0,
  cardQuota: 0,
  cycleDays: 30,
  benefits: ALL_BENEFITS,
  subscribers: 0,
  ...overrides,
});

describe('Mercado Pago webhook signature', () => {
  test('accepts valid HMAC-SHA256 signature and rejects tampered data', () => {
    const secret = 'whsec_test_secret_123';
    const dataId = '1234567890';
    const requestId = 'req-abc-123';
    const ts = '1742505638683';
    const manifest = `id:${dataId};request-id:${requestId};ts:${ts};`;
    const v1 = crypto.createHmac('sha256', secret).update(manifest).digest('hex');

    assert.equal(verifyMercadoPagoSignature({
      xSignature: `ts=${ts},v1=${v1}`,
      xRequestId: requestId,
      dataId,
      secret,
    }), true);

    assert.equal(verifyMercadoPagoSignature({
      xSignature: `ts=${ts},v1=${v1}`,
      xRequestId: requestId,
      dataId: '9999999999',
      secret,
    }), false);

    assert.equal(verifyMercadoPagoSignature({
      xSignature: `ts=${ts},v1=${v1}`,
      xRequestId: requestId,
      dataId,
      secret: 'wrong_secret',
    }), false);
  });

  test('normalizes alphanumeric data.id to lowercase as required by Mercado Pago', () => {
    const secret = 'whsec_alpha';
    const dataId = 'ORD01JQ4S4KY';
    const requestId = 'req-alpha';
    const ts = '1742505638683';
    const manifest = `id:${dataId.toLowerCase()};request-id:${requestId};ts:${ts};`;
    const v1 = crypto.createHmac('sha256', secret).update(manifest).digest('hex');

    assert.equal(verifyMercadoPagoSignature({
      xSignature: `ts=${ts},v1=${v1}`,
      xRequestId: requestId,
      dataId,
      secret,
    }), true);
  });
});

describe('CPF validation, masking and parsing', () => {
  test('validates Brazilian CPF check digits and masks safely', () => {
    assert.equal(isValidCpf('52998224725'), true);
    assert.equal(isValidCpf('529.982.247-25'), true);
    assert.equal(isValidCpf('52998224726'), false);
    assert.equal(isValidCpf('111.111.111-11'), false);
    assert.equal(maskCpf('52998224725'), '***.982.247-**');
    assert.equal(cpfMiddle6('52998224725'), '982247');
  });

  test('extracts middle 6 digits from masked CPF and full digits when unmasked', () => {
    assert.deepEqual(parseIncomingCpf('***.982.247-**'), { exactDigits: null, middle6: '982247' });
    assert.deepEqual(parseIncomingCpf('***982247**'), { exactDigits: null, middle6: '982247' });
    assert.deepEqual(parseIncomingCpf('52998224725'), { exactDigits: '52998224725', middle6: '982247' });
    assert.deepEqual(parseIncomingCpf('***.***.***-**'), { exactDigits: null, middle6: null });
  });
});

describe('Incoming PIX payment filter and payer extraction', () => {
  test('accepts only approved incoming PIX payments', () => {
    assert.deepEqual(isIncomingPixPayment({
      id: 101,
      status: 'approved',
      payment_method_id: 'pix',
      payment_type_id: 'bank_transfer',
      transaction_amount: 10,
      collector_id: 999,
    }, '999'), { ok: true });

    assert.equal(isIncomingPixPayment({
      id: 102,
      status: 'pending',
      payment_method_id: 'pix',
      transaction_amount: 10,
    }).ok, false);

    assert.equal(isIncomingPixPayment({
      id: 103,
      status: 'approved',
      payment_method_id: 'visa',
      payment_type_id: 'credit_card',
      transaction_amount: 10,
    }).ok, false);

    assert.equal(isIncomingPixPayment({
      id: 104,
      status: 'approved',
      payment_method_id: 'pix',
      operation_type: 'money_transfer_out',
      transaction_amount: 10,
    }).ok, false);

    assert.equal(isIncomingPixPayment({
      id: 105,
      status: 'approved',
      payment_method_id: 'pix',
      transaction_amount: 10,
      collector_id: 888,
    }, '999').ok, false);
  });

  test('extracts payer info from payer or bank_info and ignores masked email', () => {
    const info = extractPayerInfo({
      id: 200,
      payer: {
        first_name: 'João',
        last_name: 'da Silva',
        email: '******@***.**',
        identification: { type: 'CPF', number: '***.982.247-**' },
      },
    });
    assert.equal(info.name, 'João da Silva');
    assert.equal(info.normalizedName, 'joao da silva');
    assert.equal(info.cpfMiddle6, '982247');
    assert.equal(info.emailRaw, '******@***.**');
    assert.equal(info.emailNormalized, null);

    const fromBank = extractPayerInfo({
      id: 201,
      payer: { email: null },
      point_of_interaction: {
        type: 'PIX',
        transaction_data: {
          bank_info: {
            payer: {
              account_holder_name: 'Maria Oliveira',
              identification: { type: 'CPF', number: '***.111.222-**' },
              email: 'maria@example.com',
            },
          },
        },
      },
    });
    assert.equal(fromBank.name, 'Maria Oliveira');
    assert.equal(fromBank.cpfMiddle6, '111222');
    assert.equal(fromBank.emailNormalized, 'maria@example.com');
  });

  test('um Pix de outro banco não identifica ninguém: nem o banco nem o cadastro genérico são o pagador', () => {
    const info = extractPayerInfo({
      id: 202,
      payer: { email: 'XXXXXXXXXXX', first_name: null, identification: { type: 'CNPJ', number: '12345678000199' } },
      point_of_interaction: { type: 'PSP_TRANSFER', sub_type: 'INTER_PSP', transaction_data: { e2e_id: 'E123', bank_info: { payer: { long_name: 'Banco Exemplo S.A.', identification: {} } } } },
    });
    assert.deepEqual([info.name, info.cpfRaw, info.emailRaw], [null, null, null]);
    assert.deepEqual([info.bankName, info.endToEndId], ['Banco Exemplo S.A.', 'E123']);
  });
});

describe('conta de origem do Pix', () => {
  const { payerAccount } = require('../dist/modules/mercado-pago/mercado-pago.utils.js');
  const inter = (extra) => ({ payer: { id: 1 }, point_of_interaction: { sub_type: 'INTER_PSP', transaction_data: { bank_info: { payer: { long_name: 'Banco Exemplo S.A.', branch: '1', account_id: '12345678', ...extra } } } } });
  const wallet = (id) => ({ payer: { id }, point_of_interaction: { sub_type: 'INTRA_PSP', transaction_data: { bank_info: { payer: {} } } } });

  test('a mesma conta tem sempre a mesma chave, e o número não aparece', () => {
    const first = payerAccount(inter());
    assert.equal(payerAccount(inter({ long_name: 'BANCO EXEMPLO S.A.' })).key, first.key);
    for (const other of [{ account_id: '12345679' }, { branch: '2' }, { long_name: 'Outro Banco' }]) assert.notEqual(payerAccount(inter(other)).key, first.key);
    assert.equal(first.label, 'Banco Exemplo S.A. · conta ••••5678');
  });

  test('entre contas do Mercado Pago vale o id do pagador; sem dados, não há conta', () => {
    assert.notEqual(payerAccount(wallet(111)).key, payerAccount(wallet(222)).key);
    // O id genérico de um Pix de outro banco se repete para todo mundo.
    assert.equal(payerAccount(inter({ account_id: null })), null);
    assert.equal(payerAccount(inter({ long_name: null })), null);
  });
});

describe('Payer profile matching', () => {
  const joao = {
    userId: 'u-joao',
    telegramId: 1001,
    telegramName: 'JoaoTG',
    telegramUsername: 'joaotg',
    fullName: 'João Pedro da Silva',
    normalizedName: normalizeText('João Pedro da Silva'),
    cpfMasked: maskCpf('52998224725'),
    cpfMiddle6: cpfMiddle6('52998224725'),
    cpfHash: hashCpf('52998224725'),
    email: 'joao@example.com',
    emailNormalized: 'joao@example.com',
  };

  const maria = {
    userId: 'u-maria',
    telegramId: 1002,
    telegramName: 'MariaTG',
    telegramUsername: 'mariatg',
    fullName: 'Maria Souza Lima',
    normalizedName: normalizeText('Maria Souza Lima'),
    cpfMasked: '***.982.247-**',
    cpfMiddle6: '982247', // mesmo middle6 para testar desempate
    cpfHash: hashCpf('11198224700'),
    email: 'maria@example.com',
    emailNormalized: 'maria@example.com',
  };

  test('matches exact CPF first', () => {
    const info = extractPayerInfo({
      payer: { identification: { type: 'CPF', number: '52998224725' } },
    });
    const res = matchPayerProfile(info, [joao, maria]);
    assert.equal(res.status, 'matched');
    assert.equal(res.profile.userId, 'u-joao');
    assert.equal(res.method, 'cpf_exact');
  });

  test('matches masked CPF + compatible name even when middle6 collides', () => {
    const info = extractPayerInfo({
      payer: {
        first_name: 'Joao',
        last_name: 'Silva',
        email: '******@***.**',
        identification: { type: 'CPF', number: '***.982.247-**' },
      },
    });
    const res = matchPayerProfile(info, [joao, maria]);
    assert.equal(res.status, 'matched');
    assert.equal(res.profile.userId, 'u-joao');
    assert.equal(res.method, 'cpf_middle_name');
  });

  test('returns ambiguous when middle6 collides and name/email do not disambiguate', () => {
    const info = extractPayerInfo({
      payer: { identification: { type: 'CPF', number: '***.982.247-**' } },
    });
    const res = matchPayerProfile(info, [joao, maria]);
    assert.equal(res.status, 'ambiguous');
  });

  test('avoids false match when middle6 matches single user but name completely differs', () => {
    const info = extractPayerInfo({
      payer: {
        first_name: 'Carlos',
        last_name: 'Pereira',
        identification: { type: 'CPF', number: '***.982.247-**' },
      },
    });
    const res = matchPayerProfile(info, [joao]);
    assert.equal(res.status, 'unmatched');
  });
});

describe('Segurança da identificação', () => {
  const profile = {
    userId: 'u-1', telegramId: 1, telegramName: 'Ana', telegramUsername: null, fullName: 'Ana Souza', normalizedName: 'ana souza',
    cpfMasked: maskCpf('52998224725'), cpfMiddle6: '982247', cpfHash: hashCpf('52998224725'), email: 'ana@example.com', emailNormalized: 'ana@example.com',
  };

  test('um CPF que não é de ninguém não cai no nome nem no e-mail', () => {
    for (const number of ['***.111.222-**', '11144477735']) {
      const info = extractPayerInfo({ payer: { first_name: 'Ana', last_name: 'Souza', email: 'ana@example.com', identification: { number } } });
      assert.equal(matchPayerProfile(info, [profile]).status, 'unmatched', number);
    }
  });

  test('sem CPF, só o nome completo idêntico identifica', () => {
    const match = (first_name) => matchPayerProfile(extractPayerInfo({ payer: { first_name } }), [profile]).status;
    assert.equal(match('Ana Souza'), 'matched');
    assert.equal(match('Ana Maria de Souza'), 'unmatched');
  });

  test('o documento completo nunca é guardado', () => {
    assert.equal(maskDocument('529.982.247-25'), '***.982.247-**');
    assert.equal(maskDocument('***.982.247-**'), '***.982.247-**');
    assert.equal(maskDocument('12345678000195'), '**.345.678/****-**');
    assert.equal(maskDocument(null), null);
  });

  test('sem o segredo do hash, o cadastro fica indisponível', (t) => {
    const salt = process.env.MERCADO_PAGO_CPF_HASH_SALT;
    t.after(() => { process.env.MERCADO_PAGO_CPF_HASH_SALT = salt; });
    delete process.env.MERCADO_PAGO_CPF_HASH_SALT;
    assert.throws(() => hashCpf('52998224725'), { statusCode: 503 });
  });

  test('a conta que recebe sai do Access Token quando não foi informada', (t) => {
    // O `.env` local pode ter os dois preenchidos: o teste não depende dele.
    const previous = { token: process.env.MERCADO_PAGO_ACCESS_TOKEN, collector: process.env.MERCADO_PAGO_COLLECTOR_ID };
    t.after(() => { process.env.MERCADO_PAGO_ACCESS_TOKEN = previous.token ?? ''; process.env.MERCADO_PAGO_COLLECTOR_ID = previous.collector ?? ''; });
    process.env.MERCADO_PAGO_COLLECTOR_ID = '';
    process.env.MERCADO_PAGO_ACCESS_TOKEN = 'APP_USR-123-010126-abcdef-987654';
    assert.equal(expectedCollector(), '987654');
    process.env.MERCADO_PAGO_COLLECTOR_ID = '42';
    assert.equal(expectedCollector(), '42');
    const payment = { id: 1, status: 'approved', payment_method_id: 'pix', transaction_amount: 5 };
    assert.equal(isIncomingPixPayment(payment, '42').ok, false);
    assert.equal(isIncomingPixPayment({ ...payment, collector: { id: 42 } }, '42').ok, true);
  });
});

describe('Plan option calculation', () => {
  const plans = [
    makePlan({ id: 1, code: 'simples', name: 'Simples', monthlyPrice: 3, groupQuota: 0, channelQuota: 0 }),
    makePlan({ id: 2, code: 'elite', name: 'Elite', monthlyPrice: 5, groupQuota: 3, channelQuota: 0 }),
    makePlan({ id: 3, code: 'lendas', name: 'Lendas', monthlyPrice: 10, groupQuota: 6, channelQuota: 0 }),
    makePlan({ id: 4, code: 'surreal', name: 'Surreal', monthlyPrice: 20, groupQuota: 12, channelQuota: 1 }),
    makePlan({ id: 5, code: 'extra', name: 'Extra', monthlyPrice: 2, groupQuota: 0, channelQuota: 0 }),
  ];

  test('computes fitting plans for R$ 10,00 with at most 3 month buttons (+ Falar com adm = 4)', () => {
    const options = calculatePlanOptions(10, plans.slice(0, 4));
    assert.deepEqual(options.map((item) => item.planCode), ['simples', 'elite', 'lendas']);
    assert.deepEqual(options[0].monthOptions.map((m) => m.months), [1, 2, 3]);
    assert.deepEqual(options[1].monthOptions.map((m) => m.months), [1, 2]);
    assert.deepEqual(options[2].monthOptions.map((m) => m.months), [1]);
  });

  test('caps displayed plans to 4 even when more plans fit', () => {
    const options = calculatePlanOptions(50, plans);
    assert.equal(options.length, 4);
  });

  test('caps month options to 3 and always includes maxMonths', () => {
    assert.deepEqual(selectMonthChoices(1), [1]);
    assert.deepEqual(selectMonthChoices(2), [1, 2]);
    assert.deepEqual(selectMonthChoices(3), [1, 2, 3]);
    assert.deepEqual(selectMonthChoices(4), [1, 2, 4]);
    assert.deepEqual(selectMonthChoices(6), [1, 3, 6]);
    assert.deepEqual(selectMonthChoices(12), [1, 6, 12]);
  });

  test('returns empty list when payment is below the cheapest active plan', () => {
    const options = calculatePlanOptions(1.5, plans.slice(0, 4));
    assert.deepEqual(options, []);
  });
});

describe('Webhook: simulação e credenciais', () => {
  const { MercadoPagoService } = require('../dist/modules/mercado-pago/mercado-pago.service.js');
  const { looksLikePublicKey } = require('../dist/modules/mercado-pago/mercado-pago.client.js');
  const { HttpError } = require('../dist/shared/http.js');
  const secret = 'segredo-do-teste';
  const signed = (dataId, body) => {
    const ts = '1700000000';
    const v1 = crypto.createHmac('sha256', secret).update(`id:${dataId};request-id:req-1;ts:${ts};`).digest('hex');
    return { query: { 'data.id': dataId, type: 'payment' }, body, headers: { 'x-signature': `ts=${ts},v1=${v1}`, 'x-request-id': 'req-1' } };
  };
  const withSecret = (t) => {
    const previous = process.env.MERCADO_PAGO_WEBHOOK_SECRET;
    process.env.MERCADO_PAGO_WEBHOOK_SECRET = secret;
    t.after(() => { process.env.MERCADO_PAGO_WEBHOOK_SECRET = previous; });
  };

  test('a notificação de teste do painel do Mercado Pago recebe 200 sem consultar o pagamento', async (t) => {
    withSecret(t);
    const service = new MercadoPagoService({ getPayment: async () => assert.fail('não deveria consultar') });
    const body = { action: 'payment.updated', api_version: 'v1', data: { id: '123456' }, id: '123456', live_mode: false, type: 'payment', user_id: 1 };
    assert.deepEqual(await service.handleWebhook(signed('123456', body)), { status: 'ignored', paymentId: '123456', reason: 'test_notification' });
  });

  test('um pagamento que não existe é ignorado, para o Mercado Pago não repetir', async (t) => {
    withSecret(t);
    const service = new MercadoPagoService({ getPayment: async () => { throw new HttpError(404, 'não encontrado'); } });
    const result = await service.handleWebhook(signed('999', { type: 'payment', data: { id: '999' }, live_mode: true }));
    assert.equal(result.reason, 'payment_not_found');
  });

  test('credencial recusada continua sendo erro, para o Mercado Pago tentar de novo depois', async (t) => {
    withSecret(t);
    const service = new MercadoPagoService({ getPayment: async () => { throw new HttpError(503, 'recusado'); } });
    await assert.rejects(service.handleWebhook(signed('1', { type: 'payment', data: { id: '1' }, live_mode: true })), { statusCode: 503 });
  });

  test('reconhece a Public Key colocada no lugar do Access Token', () => {
    assert.equal(looksLikePublicKey('APP_USR-1a2b3c4d-1111-2222-3333-444455556666'), true);
    assert.equal(looksLikePublicKey('APP_USR-1234567890123456-122113-0123456789abcdef0123456789abcdef-123456789'), false);
  });
});

describe('Pix copia e cola e ID do comprovante', () => {
  const { normalizePixKey, parsePixId, pixCode } = require('../dist/modules/mercado-pago/pix-code.js');

  test('o código leva a chave e o valor, e o CRC confere', () => {
    // Mesmo formato do código pago de verdade em 29/12/2026, com o identificador vazio.
    const code = pixCode('pix@exemplo.com', 9, 'José da Conceição Albuquerque Neto');
    assert.match(code, /^00020126370014br\.gov\.bcb\.pix0115pix@exemplo\.com52040000530398654049\.005802BR5925Jose da Conceicao Albuque6009SAO PAULO62070503\*\*\*6304[0-9A-F]{4}$/);
    let crc = 0xffff;
    for (const byte of Buffer.from(code.slice(0, -4))) { crc ^= byte << 8; for (let i = 0; i < 8; i += 1) crc = (crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1) & 0xffff; }
    assert.equal(code.slice(-4), crc.toString(16).toUpperCase().padStart(4, '0'));
    assert.equal(pixCode('chave estranha', 9, null), null);
    assert.equal(pixCode('pix@exemplo.com', 0, null), null);
  });

  test('a chave é escrita como o Banco Central a registra', () => {
    const cases = { ' Pix@Exemplo.com ': 'pix@exemplo.com', '529.982.247-25': '52998224725', '(11) 98765-4321': '+5511987654321', '+55 11 98765-4321': '+5511987654321', '12.345.678/0001-95': '12345678000195' };
    for (const [raw, key] of Object.entries(cases)) assert.equal(normalizePixKey(raw), key, raw);
  });

  test('o ID é achado com o prefixo do Mercado Pago, no meio do texto e quebrado em linhas', () => {
    const id = 'E31872495202612291942abcDEFGHIJ1';
    for (const text of [id, ` ${id} `, `PIX${id}`, `ID da transação: ${id}\nValor R$ 3,00`, `${id.slice(0, 20)}\n${id.slice(20)}`]) assert.equal(parsePixId(text), id, text);
    for (const text of ['', 'E123', `${id}9`, id.slice(1), '198050944290']) assert.equal(parsePixId(text), null, text);
  });
});

test('the perks of a plan follow what the subscriber can really use', () => {
  const { planPerks } = require('../dist/modules/mercado-pago/mercado-pago.utils.js');
  const plan = { groupQuota: 2, channelQuota: 1, cardQuota: 0, cycleDays: 15, benefits: { divulgacao: false } };
  assert.deepEqual(planPerks(plan), [], 'cota sem o benefício não vale');
  assert.deepEqual(planPerks({ ...plan, benefits: { divulgacao: true } }), ['2 divulgações nos grupos a cada 15 dias', '1 divulgação no canal de notícias a cada 15 dias']);
});
