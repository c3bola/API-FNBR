import { isValidCpf } from './mercado-pago.utils';

const field = (id: string, value: string): string => `${id}${String(value.length).padStart(2, '0')}${value}`;

function crc16(text: string): string {
  let crc = 0xffff;
  for (const byte of Buffer.from(text)) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

/** A chave como o Banco Central a registra: quem cadastra no painel pode ter usado pontos, espaços ou o telefone sem +55. */
export function normalizePixKey(raw: string): string | null {
  const key = raw.trim();
  if (key.includes('@')) return key.toLowerCase();
  if (/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(key)) return key.toLowerCase();
  if (/[^\d\s().+/-]/.test(key)) return null;
  const digits = key.replace(/\D/g, '');
  if (key.startsWith('+')) return `+${digits}`;
  if (digits.length === 14 || isValidCpf(digits)) return digits;
  return digits.length === 10 || digits.length === 11 ? `+55${digits}` : null;
}

/**
 * Pix "copia e cola" com o valor preenchido, montado aqui: é um Pix comum para a chave, sem cobrança criada no Mercado Pago
 * e por isso sem tarifa. O Mercado Pago não devolve o identificador do código (testado em 29/12/2026), então ele vai vazio.
 */
export function pixCode(key: string, amount: number, holder: string | null): string | null {
  const normalized = normalizePixKey(key);
  if (!normalized || normalized.length > 77 || !(amount > 0)) return null;
  const name = (holder ?? '').normalize('NFD').replace(/[^\x20-\x7e]/g, '').trim().slice(0, 25).trim() || 'FNBR';
  const text = field('00', '01') + field('26', field('00', 'br.gov.bcb.pix') + field('01', normalized)) + field('52', '0000') + field('53', '986')
    + field('54', amount.toFixed(2)) + field('58', 'BR') + field('59', name) + field('60', 'SAO PAULO') + field('62', field('05', '***')) + '6304';
  return text + crc16(text);
}

/**
 * ID da transação do comprovante: E, 8 dígitos do banco, data e hora e 11 caracteres. O Mercado Pago grava o de outros bancos
 * com `PIX` na frente. Aceita o ID no meio de um texto, como no comprovante copiado inteiro.
 */
export function parsePixId(raw: string): string | null {
  const find = (text: string) => /(?:^|[^A-Za-z0-9]|PIX)(E\d{20}[A-Za-z0-9]{11})(?![A-Za-z0-9])/i.exec(text)?.[1];
  // Alguns comprovantes quebram o ID em duas linhas, e o espaço vem junto na cópia.
  return find(raw) ?? find(raw.replace(/\s+/g, '')) ?? null;
}
