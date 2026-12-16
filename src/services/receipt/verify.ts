// Shared rule engine: one place that decides whether a parsed receipt belongs
// to a deposit. Missing data fails; it is never skipped.
//
// The unified-receipt-verifier set the expected fields (amount, status,
// receiver name, receiver account, date). Bingo adds two things on top:
//   * the expected values come from the player's chosen manual account,
//   * the payer phone must match when the receipt shows it.

import type { ManualAccount } from '../../paymentAccounts';
import { parseBoa } from './boa';
import { parseCbe } from './cbe';
import { ageInMinutes } from './date';
import { parseTelebirr } from './telebirr';
import type { ParsedReceipt, ProviderResult, ReceiptCheck, VerifyOptions } from './types';

const DEFAULT_MAX_AGE_MINUTES = 1440;
const FUTURE_TOLERANCE_MINUTES = 15;

function digits(value: unknown): string {
  return String(value ?? '').replace(/\D/g, '');
}

// Telebirr prints 2519... for a stored 09... number.
function normalizePhone(value: string): string {
  if (value.length === 12 && value.startsWith('251')) return `0${value.slice(3)}`;
  if (value.length === 13 && value.startsWith('00251')) return `0${value.slice(5)}`;
  if (value.length === 14 && value.startsWith('2510')) return `0${value.slice(4)}`;
  return value;
}

function internationalPhone(value: string): string {
  if (value.length === 10 && value.startsWith('0')) return `251${value.slice(1)}`;
  if (value.length === 9 && value.startsWith('9')) return `251${value}`;
  return value;
}

function compareForms(value: string): string[] {
  const local = normalizePhone(digits(value));
  return Array.from(new Set([local, internationalPhone(local)])).filter(Boolean);
}

// Compares a full or masked number. Masked values (2519****3151, 1****1234,
// 1******95) are compared on every visible part: the prefix before the first
// star and the suffix after the last one.
export function numberMatches(expected: unknown, actual: unknown): boolean {
  const rawActual = String(actual ?? '');
  const right = normalizePhone(digits(rawActual));
  if (!right) return false;

  const forms = compareForms(String(expected));
  if (forms.length === 0) return false;

  if (rawActual.includes('*')) {
    const prefix = rawActual.match(/^\s*\+?(\d+)/)?.[1] ?? '';
    const suffix = rawActual.match(/(\d+)\s*$/)?.[1] ?? '';
    if (!prefix && !suffix) return false;
    return forms.some(
      (form) => (!prefix || form.startsWith(prefix)) && (!suffix || form.endsWith(suffix))
    );
  }

  return forms.includes(right) || forms.includes(normalizePhone(right));
}

function nameTokens(value: unknown): string[] {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z\s'-]/g, ' ')
    .split(/[\s'-]+/)
    .map((token) => token.trim())
    .filter(Boolean);
}

// Every word of the expected holder name must appear on the receipt. Extra
// middle names are allowed; a different person is not.
export function nameMatches(expected: unknown, actual: unknown): boolean {
  const wanted = nameTokens(expected);
  const found = new Set(nameTokens(actual));
  if (wanted.length === 0 || found.size === 0) return false;
  return wanted.every((token) => found.has(token));
}

function completedStatus(status: unknown): boolean {
  return /^(completed|complete|success|successful|paid|approved)$/i.test(String(status ?? '').trim());
}

function ageLabel(minutes: number): string {
  if (minutes >= 60 && minutes % 60 === 0) {
    const hours = minutes / 60;
    return `${hours} hour${hours === 1 ? '' : 's'}`;
  }
  if (minutes >= 1) return `${Math.round(minutes)} minute${Math.round(minutes) === 1 ? '' : 's'}`;
  return '1 minute';
}

function clean(value: string | null | undefined): string | null {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text || null;
}

function isCbePdf(receipt: ParsedReceipt): boolean {
  return receipt.provider === 'CBE' && Boolean(receipt.fields?.text);
}

function baseCheck(receipt: ParsedReceipt): ReceiptCheck {
  return {
    outcome: 'VERIFIED',
    reason: 'The receipt matches this deposit',
    amount: receipt.amount ?? undefined,
    account: receipt.account ?? undefined,
    name: receipt.name ?? undefined,
    payer: receipt.payerPhone ?? undefined,
    date: receipt.paidAt ? receipt.paidAt.toISOString() : receipt.rawDate ?? undefined,
    status: receipt.status ?? undefined,
    reference: receipt.reference ?? undefined,
    receipt
  };
}

function fail(reason: string, receipt: ParsedReceipt): ReceiptCheck {
  return { ...baseCheck(receipt), outcome: 'FAILED', reason };
}

function unverifiable(reason: string, receipt?: ParsedReceipt): ReceiptCheck {
  if (!receipt) return { outcome: 'UNVERIFIABLE', reason };
  return { ...baseCheck(receipt), outcome: 'UNVERIFIABLE', reason };
}

export function evaluateReceipt(
  expected: ManualAccount,
  amount: number,
  receipt: ParsedReceipt,
  submittedReference: string,
  options: VerifyOptions = {}
): ReceiptCheck {
  const now = options.now ?? new Date();
  const maxAge = Number(options.maxAgeMinutes ?? DEFAULT_MAX_AGE_MINUTES);

  // 1. The payment has to be complete.
  if (receipt.status) {
    if (!completedStatus(receipt.status)) {
      return fail(
        `This payment is not complete yet (status: ${receipt.status}). Please wait a moment and try again.`,
        receipt
      );
    }
  } else if (receipt.provider === 'TELEBIRR') {
    return fail('This receipt does not show the payment status. Please send the full receipt message.', receipt);
  }

  // 2. The receipt has to be the transaction the player submitted. Providers
  // print the number in slightly different shapes; compare without spaces.
  // A CBE v2 link token is not printed on the receipt, so it is skipped.
  const printed = clean(receipt.reference);
  const isV2Token = /^v2-/i.test(String(submittedReference ?? ''));
  if (printed && !isV2Token) {
    // CBE prints the same transaction as ...-... on the mobile receipt and
    // ...&... on the branch link, so the separator is ignored as well.
    const normalize = (value: string) => value.replace(/[\s-&]/g, '').toUpperCase();
    if (normalize(printed) !== normalize(submittedReference)) {
      return fail(
        'This receipt is for a different transaction. Please send the receipt for this payment.',
        receipt
      );
    }
  }

  // 3. Amount: the player must send at least the amount they typed. If the
  // receipt shows more, the check passes and the deposit is credited with the
  // amount on the receipt.
  if (receipt.amount === null || receipt.amount === undefined) {
    return fail('The receipt does not show the amount. Please send the full receipt message.', receipt);
  }
  const receiptAmount = Number(receipt.amount);
  if (!Number.isFinite(receiptAmount) || receiptAmount <= 0) {
    return fail('The receipt does not show the amount. Please send the full receipt message.', receipt);
  }
  if (receiptAmount < amount - 0.005) {
    return fail(
      `This receipt shows ${receiptAmount.toFixed(2)} ETB, but you entered ${amount.toFixed(2)} ETB. Please check the amount and try again.`,
      receipt
    );
  }

  // 4. Receiver account: required, and must be the account the player chose.
  if (!clean(receipt.account)) {
    return fail('The receipt does not show the receiving account. Please send the full receipt message.', receipt);
  }
  if (!expected.number) {
    return unverifiable('This payment account has no number set, so an admin must check it', receipt);
  }
  if (!numberMatches(expected.number, receipt.account)) {
    return fail(
      'This receipt is not for our account. It is a payment to a different account. Please send the receipt of your payment to our account.',
      receipt
    );
  }

  // 5. Receiver name: required when the operator configured a holder name.
  if (!clean(expected.name)) {
    return unverifiable('This payment account has no holder name set, so an admin must check it', receipt);
  }
  if (!clean(receipt.name)) {
    return fail('The receipt does not show the receiver name. Please send the full receipt message.', receipt);
  }
  if (!nameMatches(expected.name, receipt.name)) {
    return fail(
      'This receipt shows a different account holder name. It is not a payment to our account. Please send the correct receipt.',
      receipt
    );
  }

  // 6. Payer: reject when the receipt shows a different phone.
  if (options.payerPhone && clean(receipt.payerPhone)) {
    if (!numberMatches(options.payerPhone, receipt.payerPhone)) {
      return fail(
        'This receipt was paid from a different phone number. Please use the phone number that made the payment.',
        receipt
      );
    }
  }

  // 7. Date: not in the future, and not older than the super-admin window.
  if (!receipt.paidAt) {
    if (isCbePdf(receipt)) {
      return unverifiable('The CBE receipt date could not be read, so an admin must check it', receipt);
    }
    return fail('The receipt does not show a valid payment date. Please send the full receipt message.', receipt);
  }

  const age = ageInMinutes(receipt.paidAt, now);
  if (age < -FUTURE_TOLERANCE_MINUTES) {
    return fail('This receipt date is in the future. Please check the date on the receipt.', receipt);
  }
  if (maxAge > 0 && age > maxAge) {
    return fail(`This receipt is older than ${ageLabel(maxAge)}, so we cannot accept it. Please send a new receipt.`, receipt);
  }

  return baseCheck(receipt);
}

export async function checkReceipt(
  expected: ManualAccount,
  reference: string,
  amount: number,
  options: VerifyOptions = {}
): Promise<ReceiptCheck> {
  const ref = String(reference ?? '').trim();
  if (!ref) {
    return { outcome: 'FAILED', reason: 'The transaction number is missing' };
  }

  let result: ProviderResult;
  try {
    if (expected.method === 'TELEBIRR') result = await parseTelebirr(ref);
    else if (expected.method === 'CBE') result = await parseCbe(ref);
    else if (expected.method === 'BOA') result = await parseBoa(ref);
    else return { outcome: 'UNVERIFIABLE', reason: 'This payment method cannot be checked automatically' };
  } catch (error: any) {
    const aborted = error?.name === 'AbortError' || error?.name === 'TimeoutError';
    return {
      outcome: 'UNVERIFIABLE',
      reason: aborted
        ? 'The bank check took too long, so an admin will check it'
        : 'The bank check is not available right now, so an admin will check it'
    };
  }

  if (result.kind === 'invalid') {
    return { outcome: 'FAILED', reason: result.reason };
  }
  if (result.kind === 'unreadable') {
    return { outcome: 'UNVERIFIABLE', reason: result.reason };
  }

  return evaluateReceipt(expected, amount, result.receipt, ref, options);
}
