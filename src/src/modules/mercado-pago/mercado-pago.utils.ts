import crypto from 'crypto';
import { HttpError } from '../../shared/http';
import { BenefitKey, ClubPlan } from '../vips/club-plans.service';

export const MAX_PLANS_SHOWN = 4;
export const MAX_MONTH_OPTIONS_PER_PLAN = 3; // + 1 botão "Falar com adm" = máximo 4 opções por plano

export interface MercadoPagoPaymentPayload {
  id?: string | number;
  status?: string;
  status_detail?: string;
  operation_type?: string;
  payment_method_id?: string;
  payment_type_id?: string;
  transaction_amount?: number;
  currency_id?: string;
  collector_id?: string | number;
  collector?: { id?: string | number | null } | null;
  date_approved?: string | null;
  date_created?: string | null;
  payer?: {
    id?: string | number | null;
    email?: string | null;
    first_name?: string | null;
    last_name?: string | null;
    identification?: {
      type?: string | null;
      number?: string | null;
    } | null;
  } | null;
  point_of_interaction?: {
    type?: string | null;
    sub_type?: string | null;
    transaction_data?: {
      e2e_id?: string | null;
      transaction_id?: string | null;
      bank_info?: {
        payer?: {
          first_name?: string | null;
          last_name?: string | null;
          account_holder_name?: string | null;
          long_name?: string | null;
          email?: string | null;
          branch?: string | null;
          account_id?: string | number | null;
          identification?: {
            type?: string | null;
            number?: string | null;
          } | null;
        } | null;
      } | null;
    } | null;
  } | null;
}

export interface ExtractedPayerInfo {
  name: string | null;
  normalizedName: string | null;
  cpfRaw: string | null;
  cpfExactDigits: string | null;
  cpfMiddle6: string | null;
  emailRaw: string | null;
  emailNormalized: string | null;
  /** Banco de onde o Pix saiu: num Pix de outro banco é só isto que o Mercado Pago informa sobre a origem. */
  bankName: string | null;
  /** Identificador do Pix (E2E), o mesmo que aparece no comprovante de quem pagou. */
  endToEndId: string | null;
}

export interface StoredPayerProfile {
  userId: string;
  telegramId: number | null;
  telegramName: string;
  telegramUsername: string | null;
  fullName: string;
  normalizedName: string;
  cpfMasked: string;
  cpfMiddle6: string;
  cpfHash: string;
  email: string | null;
  emailNormalized: string | null;
}

export type MatchResult =
  | { status: 'matched'; profile: StoredPayerProfile; method: 'cpf_exact' | 'cpf_middle_name' | 'cpf_middle_email' | 'cpf_middle_unique' | 'email' | 'name' }
  | { status: 'ambiguous'; candidates: StoredPayerProfile[] }
  | { status: 'unmatched' };

export interface CalculatedMonthOption {
  months: number;
  totalPrice: number;
}

export interface CalculatedPlanOption {
  planId: number;
  planCode: string;
  planName: string;
  monthlyPrice: number;
  maxMonths: number;
  groupQuota: number;
  channelQuota: number;
  cycleDays: number;
  description: string;
  monthOptions: CalculatedMonthOption[];
}

/** Na ordem em que aparecem nos sites. As linhas do bot, com emoji, ficam em `clubNotice.ts` do gateway: mude os dois juntos. */
const BENEFIT_DESCRIPTIONS: Record<BenefitKey, string> = {
  acoesPromocionais: 'Sorteios especiais',
  tagCustomizada: 'Tag personalizada nos grupos',
  bypassSlowMode: 'Sem espera no modo lento',
  falarGrupoFechado: 'Falar mesmo com o grupo fechado',
  opinarDecisoes: 'Opinar em decisões da comunidade',
  divulgacao: 'Divulgações',
  votarBan: 'Votar em banimentos',
  publicarCombos: 'Publicar combos no Elementário',
  receberCards: 'Skins do Clube no FortCards',
};

/** Normaliza texto para comparação: remove acentos, pontuações extras e colapsa espaços. */
export function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeEmail(value: string | null | undefined): string | null {
  if (!value) return null;
  const cleaned = value.trim().toLowerCase();
  if (!cleaned || cleaned.includes('*') || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned)) return null;
  return cleaned;
}

export function stripDigits(value: string): string {
  return value.replace(/\D/g, '');
}

/** Valida os 11 dígitos e os 2 dígitos verificadores de um CPF brasileiro. */
export function isValidCpf(raw: string): boolean {
  const digits = stripDigits(raw);
  if (digits.length !== 11 || /^(\d)\1{10}$/.test(digits)) return false;
  const calc = (sliceLen: number): number => {
    let sum = 0;
    for (let i = 0; i < sliceLen; i += 1) sum += Number(digits[i]) * (sliceLen + 1 - i);
    const mod = (sum * 10) % 11;
    return mod === 10 ? 0 : mod;
  };
  return calc(9) === Number(digits[9]) && calc(10) === Number(digits[10]);
}

/** Ex.: 12345678901 -> ***.456.789-** */
export function maskCpf(raw: string): string {
  const digits = stripDigits(raw);
  if (digits.length !== 11) return '***.***.***-**';
  return `***.${digits.slice(3, 6)}.${digits.slice(6, 9)}-**`;
}

export function cpfMiddle6(raw: string): string {
  return stripDigits(raw).slice(3, 9);
}

/** O que pode ser guardado e mostrado do documento recebido: só os dígitos que o Pix já expõe. */
export function maskDocument(raw: string | null | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;
  if (value.includes('*')) return value;
  const digits = stripDigits(value);
  if (digits.length === 11) return maskCpf(digits);
  if (digits.length === 14) return `**.${digits.slice(2, 5)}.${digits.slice(5, 8)}/****-**`;
  return '***';
}

/**
 * Com os 6 dígitos centrais guardados ao lado, um hash sem segredo é revertido em instantes.
 * Por isso não há valor padrão: sem o segredo, o cadastro fica indisponível.
 */
export function hashCpf(raw: string): string {
  const digits = stripDigits(raw);
  const pepper = process.env.MERCADO_PAGO_CPF_HASH_SALT?.trim();
  if (!pepper) throw new HttpError(503, 'O cadastro para PIX automático ainda não foi configurado.');
  return crypto.createHash('sha256').update(`${pepper}:${digits}`).digest('hex');
}

/**
 * Extrai os 6 dígitos centrais de um CPF vindo do Mercado Pago (completo ou mascarado como ***.123.456-** / ***123456**).
 */
export function parseIncomingCpf(raw: string | null | undefined): { exactDigits: string | null; middle6: string | null } {
  if (!raw) return { exactDigits: null, middle6: null };
  const trimmed = raw.trim();
  const digitsOnly = stripDigits(trimmed);
  if (digitsOnly.length === 11 && !trimmed.includes('*')) {
    return { exactDigits: digitsOnly, middle6: digitsOnly.slice(3, 9) };
  }
  // Formato padrão Bacen/MP: ***.123.456-** ou ***123456** (6 dígitos visíveis no meio)
  if (digitsOnly.length === 6) {
    return { exactDigits: null, middle6: digitsOnly };
  }
  // Alguns PSPs enviam 11 caracteres com asteriscos no início e fim (ex: ***123456**)
  const compact = trimmed.replace(/[.\-\s]/g, '');
  if (compact.length === 11 && /^\*{3}\d{6}\*{2}$/.test(compact)) {
    return { exactDigits: null, middle6: compact.slice(3, 9) };
  }
  return { exactDigits: null, middle6: null };
}

/**
 * Valida a assinatura HMAC-SHA256 enviada pelo Mercado Pago no header `x-signature`.
 * Manifest oficial: `id:<data.id>;request-id:<x-request-id>;ts:<ts>;`
 */
export function verifyMercadoPagoSignature(input: {
  xSignature?: string;
  xRequestId?: string;
  dataId?: string;
  secret: string;
}): boolean {
  if (!input.xSignature || !input.xRequestId || !input.dataId || !input.secret) return false;
  const parts = Object.fromEntries(
    input.xSignature
      .split(',')
      .map((part) => part.trim().split('=').map((piece) => piece.trim()))
      .filter((pair): pair is [string, string] => pair.length === 2 && Boolean(pair[0]) && Boolean(pair[1])),
  );
  const ts = parts.ts;
  const v1 = parts.v1;
  if (!ts || !v1 || !/^[a-f0-9]+$/i.test(v1)) return false;

  const normalizedId = /^[a-z0-9]+$/i.test(input.dataId) ? input.dataId.toLowerCase() : input.dataId;
  const manifest = `id:${normalizedId};request-id:${input.xRequestId};ts:${ts};`;
  const expected = crypto.createHmac('sha256', input.secret).update(manifest).digest('hex');

  const expectedBuf = Buffer.from(expected, 'hex');
  const providedBuf = Buffer.from(v1.toLowerCase(), 'hex');
  if (expectedBuf.length !== providedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

/** Conta que recebe os pagamentos: a configurada ou a dona do Access Token (último trecho de `APP_USR-...-<id>`). */
export function expectedCollector(): string | undefined {
  const configured = process.env.MERCADO_PAGO_COLLECTOR_ID?.trim();
  return configured || /-(\d+)$/.exec(process.env.MERCADO_PAGO_ACCESS_TOKEN?.trim() ?? '')?.[1];
}

/** Situações em que o dinheiro voltou, ou pode voltar, para quem pagou. */
export const REVERSED_STATUSES = ['refunded', 'charged_back', 'cancelled', 'in_mediation'];

/** Confirma que o pagamento é estritamente um recebimento de PIX aprovado. */
export function isIncomingPixPayment(payment: MercadoPagoPaymentPayload, expectedCollectorId?: string): { ok: boolean; reason?: string } {
  if (!payment || !payment.id) return { ok: false, reason: 'missing_payment_id' };
  const status = String(payment.status ?? '').toLowerCase();
  if (status !== 'approved') return { ok: false, reason: `status_${status || 'unknown'}` };

  const amount = Number(payment.transaction_amount ?? 0);
  if (!Number.isFinite(amount) || amount <= 0) return { ok: false, reason: 'non_positive_amount' };

  const operationType = String(payment.operation_type ?? '').toLowerCase();
  if (['money_transfer_out', 'payout', 'cashout', 'refund'].includes(operationType)) {
    return { ok: false, reason: `outgoing_${operationType}` };
  }

  const collectorId = payment.collector_id ?? payment.collector?.id;
  if (expectedCollectorId && String(collectorId ?? '') !== expectedCollectorId) {
    return { ok: false, reason: 'collector_mismatch' };
  }

  const method = String(payment.payment_method_id ?? '').toLowerCase();
  const type = String(payment.payment_type_id ?? '').toLowerCase();
  const poiType = String(payment.point_of_interaction?.type ?? '').toUpperCase();

  const isPix = method === 'pix' || poiType === 'PIX' || (type === 'bank_transfer' && (method === 'pix' || poiType === 'PIX'));
  if (!isPix) return { ok: false, reason: `not_pix_${method || type || 'unknown'}` };

  return { ok: true };
}

/**
 * Extrai nome, CPF e e-mail do pagador, combinando `payer` e `point_of_interaction.transaction_data.bank_info.payer`.
 * Num Pix enviado de outro banco direto para a chave (`INTER_PSP`), o Mercado Pago não diz quem pagou: `payer` é um
 * cadastro genérico (e-mail `XXXXXXXXXXX` e um CNPJ que se repete em todos). Esses dados são descartados.
 */
export function extractPayerInfo(payment: MercadoPagoPaymentPayload): ExtractedPayerInfo {
  const data = payment.point_of_interaction?.transaction_data;
  const bankPayer = data?.bank_info?.payer ?? {};
  const generic = /^x+$/i.test(payment.payer?.email?.trim() ?? '');
  const payer = generic ? {} : payment.payer ?? {};

  const fullFromPayer = [payer.first_name, payer.last_name].filter((part) => part && part.trim()).join(' ').trim();
  const fullFromBank = [bankPayer.first_name, bankPayer.last_name].filter((part) => part && part.trim()).join(' ').trim();
  const rawName = fullFromPayer || bankPayer.account_holder_name?.trim() || fullFromBank || null;
  const cleanName = rawName && !/^\*+$/.test(rawName.replace(/\s+/g, '')) ? rawName : null;

  const cpfRaw = payer.identification?.number?.trim() || bankPayer.identification?.number?.trim() || null;
  const { exactDigits, middle6 } = parseIncomingCpf(cpfRaw);

  const emailRaw = payer.email?.trim() || bankPayer.email?.trim() || null;
  const emailNormalized = normalizeEmail(emailRaw);

  return {
    name: cleanName,
    normalizedName: cleanName ? normalizeText(cleanName) : null,
    cpfRaw,
    cpfExactDigits: exactDigits,
    cpfMiddle6: middle6,
    emailRaw,
    emailNormalized,
    // `long_name` é o nome da instituição, não o da pessoa.
    bankName: bankPayer.long_name?.trim() || null,
    endToEndId: data?.e2e_id?.trim() || data?.transaction_id?.trim() || null,
  };
}

export interface PayerAccount { key: string; label: string }

/**
 * Conta de onde o Pix saiu. É o único dado estável sobre a origem num Pix de outro banco (banco, agência e conta);
 * entre contas do Mercado Pago é o id de quem pagou. Só o hash com segredo e os últimos dígitos são guardados.
 */
export function payerAccount(payment: MercadoPagoPaymentPayload): PayerAccount | null {
  const pepper = process.env.MERCADO_PAGO_CPF_HASH_SALT?.trim();
  if (!pepper) return null;
  const poi = payment.point_of_interaction;
  const bank = poi?.transaction_data?.bank_info?.payer;
  const number = bank?.account_id ? String(bank.account_id).trim() : '';
  const wallet = poi?.sub_type === 'INTRA_PSP' && payment.payer?.id ? String(payment.payer.id) : '';
  const bankName = bank?.long_name?.trim();
  // Sem o nome do banco, a mesma conta poderia existir em dois bancos.
  if (!wallet && (!number || !bankName)) return null;
  const [identity, name, digits] = number && bankName
    ? [`${normalizeText(bankName)}|${String(bank?.branch ?? '').trim()}|${number}`, bankName, number]
    : [`mercado pago|${wallet}`, 'Mercado Pago', wallet];
  return {
    key: crypto.createHash('sha256').update(`${pepper}:conta:${identity}`).digest('hex'),
    label: `${name.slice(0, 150)} · conta ••••${digits.slice(-4)}`,
  };
}

/** Compara nomes tolerando abreviações de nomes do meio (ex.: "João Silva" vs "João Pedro da Silva"). */
export function namesCompatible(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const stop = new Set(['de', 'da', 'do', 'dos', 'das', 'e']);
  const tokensA = a.split(' ').filter((token) => token.length > 1 && !stop.has(token));
  const tokensB = b.split(' ').filter((token) => token.length > 1 && !stop.has(token));
  if (tokensA.length < 2 || tokensB.length < 2) return false;
  if (tokensA[0] !== tokensB[0]) return false;
  const lastA = tokensA[tokensA.length - 1];
  const lastB = tokensB[tokensB.length - 1];
  if (lastA === lastB) return true;
  // Todos os tokens da versão mais curta aparecem na mais longa
  const [shorter, longer] = tokensA.length <= tokensB.length ? [tokensA, new Set(tokensB)] : [tokensB, new Set(tokensA)];
  return shorter.every((token) => longer.has(token));
}

/**
 * Cruza os dados do pagador recebidos do Mercado Pago com os perfis cadastrados.
 * Prioriza CPF exato -> CPF mascarado (6 dígitos centrais) + nome/email -> e-mail -> nome completo idêntico e único.
 * Quando o CPF veio e não é de ninguém cadastrado, nome ou e-mail iguais não bastam: pode ser um homônimo, que
 * levaria a assinatura de outra pessoa. A equipe confere.
 */
export function matchPayerProfile(info: ExtractedPayerInfo, profiles: StoredPayerProfile[]): MatchResult {
  if (!profiles.length) return { status: 'unmatched' };

  // 1. CPF completo (match criptográfico exato)
  if (info.cpfExactDigits) {
    const hash = hashCpf(info.cpfExactDigits);
    const exact = profiles.filter((profile) => profile.cpfHash === hash);
    if (exact.length === 1) return { status: 'matched', profile: exact[0], method: 'cpf_exact' };
    return exact.length ? { status: 'ambiguous', candidates: exact } : { status: 'unmatched' };
  }

  // 2. CPF mascarado (6 dígitos centrais)
  if (info.cpfMiddle6) {
    const byMiddle = profiles.filter((profile) => profile.cpfMiddle6 === info.cpfMiddle6);
    if (byMiddle.length === 1) {
      const candidate = byMiddle[0];
      if (info.normalizedName && namesCompatible(info.normalizedName, candidate.normalizedName)) {
        return { status: 'matched', profile: candidate, method: 'cpf_middle_name' };
      }
      if (info.emailNormalized && candidate.emailNormalized && info.emailNormalized === candidate.emailNormalized) {
        return { status: 'matched', profile: candidate, method: 'cpf_middle_email' };
      }
      // Se o MP não enviou nome nem e-mail válido, os 6 dígitos centrais únicos identificam o pagador
      if (!info.normalizedName && !info.emailNormalized) {
        return { status: 'matched', profile: candidate, method: 'cpf_middle_unique' };
      }
    } else if (byMiddle.length > 1) {
      const narrowedByName = info.normalizedName
        ? byMiddle.filter((profile) => namesCompatible(info.normalizedName, profile.normalizedName))
        : [];
      if (narrowedByName.length === 1) return { status: 'matched', profile: narrowedByName[0], method: 'cpf_middle_name' };

      const narrowedByEmail = info.emailNormalized
        ? byMiddle.filter((profile) => profile.emailNormalized === info.emailNormalized)
        : [];
      if (narrowedByEmail.length === 1) return { status: 'matched', profile: narrowedByEmail[0], method: 'cpf_middle_email' };

      return { status: 'ambiguous', candidates: byMiddle };
    }
    return { status: 'unmatched' };
  }

  // 3. E-mail exato (quando não veio mascarado)
  if (info.emailNormalized) {
    const byEmail = profiles.filter((profile) => profile.emailNormalized === info.emailNormalized);
    if (byEmail.length === 1) return { status: 'matched', profile: byEmail[0], method: 'email' };
    if (byEmail.length > 1) return { status: 'ambiguous', candidates: byEmail };
  }

  // 4. Nome completo (exige nome + sobrenome e correspondência única)
  if (info.normalizedName && info.normalizedName.split(' ').length >= 2) {
    const byName = profiles.filter((profile) => info.normalizedName === profile.normalizedName);
    if (byName.length === 1) return { status: 'matched', profile: byName[0], method: 'name' };
    if (byName.length > 1) return { status: 'ambiguous', candidates: byName };
  }

  return { status: 'unmatched' };
}

/**
 * Seleciona até 3 opções de duração (meses) dentro do valor pago (deixando o 4º botão para "Falar com adm").
 * Sempre inclui `maxMonths` (máximo de meses cobertos pelo valor pago).
 */
export function selectMonthChoices(maxMonths: number): number[] {
  if (maxMonths <= 0) return [];
  if (maxMonths <= MAX_MONTH_OPTIONS_PER_PLAN) {
    return Array.from({ length: maxMonths }, (_, index) => index + 1);
  }
  const middle = Math.max(2, Math.min(maxMonths - 1, Math.floor(maxMonths / 2)));
  return [...new Set([1, middle, maxMonths])].sort((a, b) => a - b);
}

/** O que o plano dá, em frases curtas. Também é a lista da página do Clubinho nos sites. */
export function planPerks(plan: ClubPlan): string[] {
  const perks: string[] = [];
  // Como em `club-rights.service.ts`: a cota só vale com o benefício ligado, e o ciclo dela é contado em dias desde o início da assinatura.
  const posts = (quota: number, place: string) => {
    if (plan.benefits?.divulgacao && quota > 0) perks.push(`${quota} ${quota === 1 ? 'divulgação' : 'divulgações'} ${place} a cada ${plan.cycleDays} dias`);
  };
  posts(plan.groupQuota, 'nos grupos');
  posts(plan.channelQuota, 'no canal de notícias');
  for (const [key, label] of Object.entries(BENEFIT_DESCRIPTIONS) as [BenefitKey, string][]) {
    if (key === 'divulgacao') continue;
    if (key === 'receberCards') {
      if (plan.benefits?.[key] && plan.cardQuota > 0) perks.push(`${plan.cardQuota} ${plan.cardQuota === 1 ? 'skin' : 'skins'} do Clube por mês no FortCards`);
    } else if (plan.benefits?.[key]) perks.push(label);
  }
  return perks;
}

/** Monta a descrição amigável do plano para a mensagem privada no Telegram. */
export function describePlan(plan: ClubPlan): string {
  const perks = planPerks(plan);
  const priceText = plan.monthlyPrice !== null ? `R$ ${plan.monthlyPrice.toFixed(2).replace('.', ',')}/mês` : 'valor a definir';
  return `O plano ${plan.name} (${priceText}) oferece: ${perks.length ? perks.join(', ') : 'acesso aos benefícios do Clubinho'}.`;
}

/**
 * Calcula quais planos ativos se encaixam no valor pago (até no máximo 4 planos),
 * com até 3 opções de meses por plano (+ 1 botão "Falar com adm" = no máximo 4 opções).
 */
export function calculatePlanOptions(amount: number, plans: ClubPlan[]): CalculatedPlanOption[] {
  if (!Number.isFinite(amount) || amount <= 0) return [];
  const eligible = plans
    .filter((plan) => plan.isActive && plan.monthlyPrice !== null && plan.monthlyPrice > 0 && amount + 0.001 >= plan.monthlyPrice)
    .slice(0, MAX_PLANS_SHOWN);

  return eligible.map((plan) => {
    const monthlyPrice = plan.monthlyPrice!;
    const maxMonths = Math.max(1, Math.floor((amount + 0.001) / monthlyPrice));
    const months = selectMonthChoices(maxMonths);
    return {
      planId: plan.id,
      planCode: plan.code,
      planName: plan.name,
      monthlyPrice,
      maxMonths,
      groupQuota: plan.groupQuota,
      channelQuota: plan.channelQuota,
      cycleDays: plan.cycleDays,
      description: describePlan(plan),
      monthOptions: months.map((count) => ({
        months: count,
        totalPrice: Math.round(count * monthlyPrice * 100) / 100,
      })),
    };
  });
}
