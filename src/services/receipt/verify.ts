// Shared rule engine: one place that decides whether a parsed receipt belongs
// to a deposit. Missing data fails; it is never skipped.
//
// The unified-receipt-verifier set the expected fields (amount, status,
// receiver name, receiver account, date). Bingo adds two things on top:
//   * the expected values come from the player's chosen manual account,
//   * the payer phone must match when the receipt shows it.

import type { ManualAccount, ManualMethod } from '../../paymentAccounts';
import { parseBoa } from './boa';
import { parseCbe } from './cbe';
import { ageInMinutes } from './date';
import { recognizeReceiptImage, parseOcrText } from './ocr';
import { decodeQrCodes, receiptQrReference } from './qrcode';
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

// Some app receipts print only the first name of the receiver (Telebirr shows
// "Transaction To: Tahir" for "Tahir Adem"). For a screenshot, a single-word
// name that is the first word of the configured holder name is accepted.
function screenshotShortNameMatches(expected: unknown, actual: unknown): boolean {
  const wanted = nameTokens(expected);
  const found = nameTokens(actual);
  if (wanted.length < 2 || found.length !== 1) return false;
  return found[0] === wanted[0];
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
  // Screenshot reads are noisier than a bank page: a field that is missing is
  // sent to admin review, while a field that is present and wrong is rejected.
  const screenshot = options.fromScreenshot === true;
  const missing = (reason: string, receipt: ParsedReceipt): ReceiptCheck =>
    screenshot ? unverifiable(reason, receipt) : fail(reason, receipt);

  // 1. The payment has to be complete.
  if (receipt.status) {
    if (!completedStatus(receipt.status)) {
      return fail(
        `This payment is not complete yet (status: ${receipt.status}).`,
        receipt
      );
    }
  } else if (receipt.provider === 'TELEBIRR' || screenshot) {
    return missing(
      screenshot && receipt.provider !== 'TELEBIRR'
        ? 'The receipt screenshot does not show the payment status, so an admin must check it'
        : 'The receipt does not show the payment status.',
      receipt
    );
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
        'This receipt is for a different transaction.',
        receipt
      );
    }
  }

  // 3. Amount: the player must send at least the amount they typed. If the
  // receipt shows more, the check passes and the deposit is credited with the
  // amount on the receipt.
  if (receipt.amount === null || receipt.amount === undefined) {
    return missing(
      screenshot
        ? 'The receipt screenshot does not show the amount, so an admin must check it'
        : 'The receipt does not show the amount.',
      receipt
    );
  }
  const receiptAmount = Number(receipt.amount);
  if (!Number.isFinite(receiptAmount) || receiptAmount <= 0) {
    return missing('The receipt does not show the amount.', receipt);
  }
  if (receiptAmount < amount - 0.005) {
    return fail(
      `This receipt amount is ${receiptAmount.toFixed(2)} ETB. You entered ${amount.toFixed(2)} ETB.`,
      receipt
    );
  }

  // 4. Receiver account: required for bank receipts. Model-specific app
  // screenshots do not print the account number; for those the receiver name
  // below is the proof.
  const receiptAccount = clean(receipt.account);
  if (!receiptAccount) {
    if (!screenshot) {
      return fail('The receipt does not show the receiving account.', receipt);
    }
    // CBE app receipts only show the receiver's name, never the account.
  } else if (!expected.number) {
    return unverifiable('This payment account has no number set, so an admin must check it', receipt);
  } else if (!numberMatches(expected.number, receiptAccount)) {
    return fail(
      'This receipt is for a different account, not our account.',
      receipt
    );
  }

  // 5. Receiver name: required when the operator configured a holder name.
  if (!clean(expected.name)) {
    return unverifiable('This payment account has no holder name set, so an admin must check it', receipt);
  }
  if (!clean(receipt.name)) {
    return missing(
      screenshot
        ? 'The receipt screenshot does not show the receiver name, so an admin must check it'
        : 'The receipt does not show the receiver name.',
      receipt
    );
  }
  if (!nameMatches(expected.name, receipt.name) && !(screenshot && screenshotShortNameMatches(expected.name, receipt.name))) {
    return fail(
      'This receipt shows a different account holder name.',
      receipt
    );
  }

  // 6. Payer: reject when the receipt shows a different phone.
  if (options.payerPhone && clean(receipt.payerPhone)) {
    if (!numberMatches(options.payerPhone, receipt.payerPhone)) {
      return fail(
        'This receipt was paid from a different phone.',
        receipt
      );
    }
  }

  // 7. Date: not in the future, and not older than the super-admin window.
  if (!receipt.paidAt) {
    if (isCbePdf(receipt) || screenshot) {
      return unverifiable(
        screenshot
          ? 'The receipt screenshot does not show a readable payment date, so an admin must check it'
          : 'The CBE receipt date could not be read, so an admin must check it',
        receipt
      );
    }
    return fail('The receipt does not show a valid payment date.', receipt);
  }

  const age = ageInMinutes(receipt.paidAt, now);
  if (age < -FUTURE_TOLERANCE_MINUTES) {
    return fail('This receipt date is in the future.', receipt);
  }
  if (maxAge > 0 && age > maxAge) {
    return fail(`This receipt is older than ${ageLabel(maxAge)}.`, receipt);
  }

  return baseCheck(receipt);
}

type ProviderParser = (
  method: ManualMethod,
  reference: string,
  options: VerifyOptions
) => Promise<ProviderResult>;

async function parseProvider(
  method: ManualMethod,
  reference: string,
  options: VerifyOptions
): Promise<ProviderResult> {
  if (method === 'TELEBIRR') {
    return parseTelebirr(reference, { proxyUrl: options.proxyUrl || undefined });
  }
  if (method === 'CBE') return parseCbe(reference);
  if (method === 'BOA') return parseBoa(reference);
  return { kind: 'unreadable', reason: 'This payment method cannot be checked automatically' };
}

// Decide what a screenshot proves. Two sources of evidence are combined:
//   * the QR code, checked with the provider's own API (definitive),
//   * the OCR text, used only to spot a clear mismatch or to give an admin
//     something to read.
// OCR alone NEVER marks a receipt VERIFIED: a forged screenshot can copy any
// text, but it cannot produce a QR token the bank will accept. Screenshots
// without a confirmed QR code go to an admin instead of being credited.
export async function evaluateScreenshot(
  expected: ManualAccount,
  amount: number,
  submittedReference: string,
  data: { text?: string | null; qrPayloads?: string[] },
  options: VerifyOptions = {},
  parse: ProviderParser = parseProvider
): Promise<ReceiptCheck> {
  const text = String(data.text ?? '');
  const ocrReceipt = text ? parseOcrText(text, expected.method, submittedReference) : null;
  const ocrCheck = ocrReceipt
    ? evaluateReceipt(expected, amount, ocrReceipt, submittedReference || ocrReceipt.reference || '', {
        ...options,
        fromScreenshot: true
      })
    : null;

  const qrReferences = Array.from(
    new Set(
      (data.qrPayloads ?? [])
        .map((payload) => receiptQrReference(expected.method, payload))
        .filter((value): value is string => Boolean(value))
    )
  );

  for (const qrReference of qrReferences.slice(0, 3)) {
    let result: ProviderResult;
    try {
      result = await parse(expected.method, qrReference, options);
    } catch {
      continue;
    }

    if (result.kind === 'invalid') {
      return {
        outcome: 'FAILED',
        reason: 'The bank did not accept the QR code on this receipt. Upload the original receipt screenshot.',
        source: 'qr'
      };
    }
    if (result.kind === 'unreadable') continue;

    const receipt: ParsedReceipt = {
      ...result.receipt,
      // If the bank did not return a printed reference, the QR token is still
      // unique and stops the same receipt being credited twice.
      reference: result.receipt.reference || qrReference,
      ...(ocrReceipt
        ? { fields: { ...result.receipt.fields, text: text.slice(0, 3000) } }
        : {})
    };
    const check = evaluateReceipt(
      expected,
      amount,
      receipt,
      submittedReference || receipt.reference || qrReference,
      options
    );
    return {
      ...check,
      reason:
        check.outcome === 'VERIFIED'
          ? 'Verified with the bank from the QR code on the receipt'
          : check.reason,
      source: 'qr'
    };
  }

  // No QR code to prove the receipt. A clear mismatch in the screenshot can
  // still be rejected, but a matching screenshot goes to an admin instead of
  // being credited automatically.
  if (qrReferences.length === 0 && ocrCheck?.outcome === 'FAILED') {
    return { ...ocrCheck, source: 'screenshot' };
  }

  const reason =
    qrReferences.length > 0
      ? 'The bank could not confirm the QR code on this receipt right now, so an admin will check it'
      : ocrReceipt
        ? 'Screenshots are not credited automatically. An admin will check this receipt against the bank.'
        : 'We attached your receipt screenshot, but an admin needs to read it';

  return {
    outcome: 'UNVERIFIABLE',
    reason,
    source: 'screenshot',
    ...(ocrCheck
      ? {
          amount: ocrCheck.amount,
          account: ocrCheck.account,
          name: ocrCheck.name,
          payer: ocrCheck.payer,
          date: ocrCheck.date,
          status: ocrCheck.status,
          reference: ocrCheck.reference,
          receipt: ocrCheck.receipt
        }
      : {})
  };
}

async function checkScreenshot(
  expected: ManualAccount,
  image: Buffer,
  reference: string,
  amount: number,
  options: VerifyOptions
): Promise<ReceiptCheck> {
  let qrPayloads: string[] = [];
  try {
    qrPayloads = await decodeQrCodes(image);
  } catch {
    qrPayloads = [];
  }

  // A receipt QR code is checked with the provider directly. When that gives
  // a definite answer there is no need to run OCR at all.
  if (qrPayloads.some((payload) => receiptQrReference(expected.method, payload))) {
    const qrCheck = await evaluateScreenshot(
      expected,
      amount,
      reference,
      { qrPayloads },
      options
    );
    if (qrCheck.source === 'qr') return qrCheck;
  }

  let text = '';
  try {
    text = await recognizeReceiptImage(image);
  } catch {
    text = '';
  }

  if (!text && qrPayloads.length === 0) {
    return {
      outcome: 'UNVERIFIABLE',
      reason: 'We could not read the receipt screenshot, so an admin will check it',
      source: 'screenshot'
    };
  }

  return evaluateScreenshot(expected, amount, reference, { text, qrPayloads }, options);
}

export async function checkReceipt(
  expected: ManualAccount,
  reference: string,
  amount: number,
  options: VerifyOptions = {}
): Promise<ReceiptCheck> {
  const ref = String(reference ?? '').trim();
  const image = options.image;

  if (!ref && !image) {
    return { outcome: 'FAILED', reason: 'The transaction number is missing' };
  }

  let result: ProviderResult | null = null;

  if (ref) {
    try {
      if (expected.method === 'TELEBIRR') {
        result = await parseTelebirr(ref, {
          proxyUrl: options.proxyUrl || undefined,
          expectedName: expected.name || undefined,
          expectedAmount: amount,
          expectedAccount: expected.number || undefined
        });
      } else if (expected.method === 'CBE') {
        result = await parseCbe(ref);
      } else if (expected.method === 'BOA') {
        result = await parseBoa(ref);
      } else {
        return { outcome: 'UNVERIFIABLE', reason: 'This payment method cannot be checked automatically' };
      }
    } catch (error: any) {
      const aborted = error?.name === 'AbortError' || error?.name === 'TimeoutError';
      result = {
        kind: 'unreadable',
        reason: aborted
          ? 'The bank check took too long, so an admin will check it'
          : 'The bank check is not available right now, so an admin will check it'
      };
    }

    // The provider expressly said "no such receipt". Do not let a screenshot
    // override that; it is a definite rejection.
    if (result.kind === 'invalid') {
      return { outcome: 'FAILED', reason: result.reason, source: 'bank' };
    }

    if (result.kind === 'parsed') {
      return { ...evaluateReceipt(expected, amount, result.receipt, ref, options), source: 'bank' };
    }
  }

  // The bank page was not reachable (or no number was typed). Read the
  // screenshot, but only a QR code the provider confirms can credit it.
  if (image) {
    return checkScreenshot(expected, image, ref, amount, options);
  }

  if (result?.kind === 'unreadable') {
    return { outcome: 'UNVERIFIABLE', reason: result.reason, source: 'bank' };
  }
  return { outcome: 'UNVERIFIABLE', reason: 'No receipt details were provided' };
}
