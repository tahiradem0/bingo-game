// Reads a public payment receipt and compares it with our expected payment.
// It follows the logic of the unified-receipt-verifier folder, but uses the
// native fetch and small parsers so the server needs no new packages.
//
// Outcome:
//   VERIFIED     - the receipt exists, is paid, and the amount and account match
//   FAILED       - the receipt was read and something does not match
//   UNVERIFIABLE - no public checker, or the receipt cannot be read now
//
// UNVERIFIABLE is never a rejection. The deposit goes to the super admin list.

import type { ManualAccount, ManualMethod } from '../paymentAccounts';

export type ReceiptOutcome = 'VERIFIED' | 'FAILED' | 'UNVERIFIABLE';

export interface ReceiptCheck {
  outcome: ReceiptOutcome;
  reason: string;
  amount?: number;
  account?: string;
  name?: string;
  date?: string;
}

const REQUEST_TIMEOUT_MS = 9000;

function clean(value: unknown): string {
  return String(value ?? '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function toNumber(raw: unknown): number | null {
  const match = String(raw ?? '').replace(/,/g, '').match(/(\d+(?:\.\d+)?)/);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

function digits(value: unknown): string {
  return String(value ?? '').replace(/\D/g, '');
}

// Telebirr often shows 251933980707 for the stored number 0933980707.
function normalizePhoneDigits(value: string): string {
  if (value.length === 12 && value.startsWith('251')) return `0${value.slice(3)}`;
  if (value.length === 13 && value.startsWith('00251')) return `0${value.slice(5)}`;
  return value;
}

function accountMatches(expected: string, actual: string): boolean {
  const left = normalizePhoneDigits(digits(expected));
  const right = normalizePhoneDigits(digits(actual));
  if (!left || !right) return false;
  if (left === right) return true;
  // Masked receipts show only the last digits, for example 1****1234. A full
  // number must match exactly, so a receipt for another account never passes.
  const masked = String(actual).includes('*') || right.length < left.length;
  return masked && left.length >= 4 && right.length >= 4 && left.slice(-4) === right.slice(-4);
}

function nameMatches(expected: string, actual: string): boolean {
  const left = expected.toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
  const right = actual.toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!left || !right) return true;
  return right.includes(left) || left.includes(right);
}

function parseDate(raw: string): Date | null {
  const text = String(raw ?? '').trim();
  if (!text) return null;

  // dd-mm-yyyy, dd/mm/yyyy or mm/dd/yyyy with an optional time.
  const match = text.match(/(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (!match) return null;
  const first = Number(match[1]);
  const second = Number(match[2]);
  const year = Number(match[3]);

  // If the first part cannot be a month, the order is day first.
  const month = first > 12 ? second : first;
  const day = first > 12 ? first : second;
  const date = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  return Number.isNaN(date.getTime()) ? null : date;
}

function tooOld(raw: string): boolean {
  const date = parseDate(raw);
  if (!date) return false;
  const age = Date.now() - date.getTime();
  // A receipt from last week is not for this deposit, and a receipt from the
  // future is not a real payment.
  return age > 7 * 24 * 60 * 60 * 1000 || age < -24 * 60 * 60 * 1000;
}

async function requestText(
  url: string,
  headers: Record<string, string> = {}
): Promise<{ status: number; text: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        Accept: '*/*',
        ...headers
      }
    });
    const text = await response.text();
    return { status: response.status, text };
  } finally {
    clearTimeout(timer);
  }
}

// The receipt page is a table with label and value cells.
function cellValue(html: string, label: string): string | null {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(
    `<td[^>]*>(?:(?!</td>)[\\s\\S])*?${escaped}(?:(?!</td>)[\\s\\S])*?</td>\\s*<td[^>]*>([\\s\\S]*?)</td>`,
    'i'
  );
  const match = html.match(pattern);
  if (!match) return null;
  const value = clean(match[1]);
  return value || null;
}

function elementById(html: string, id: string): string | null {
  const pattern = new RegExp(
    `<([a-zA-Z][a-zA-Z0-9]*)[^>]*id=["']${id}["'][^>]*>([\\s\\S]*?)</\\1>`,
    'i'
  );
  const match = html.match(pattern);
  if (!match) return null;
  const value = clean(match[2]);
  return value || null;
}

function compare(
  expected: ManualAccount,
  amount: number,
  receipt: { amount: number | null; account?: string | null; name?: string | null; date?: string | null }
): ReceiptCheck {
  if (receipt.amount === null) {
    return { outcome: 'UNVERIFIABLE', reason: 'The receipt does not show the amount' };
  }
  if (Math.abs(receipt.amount - amount) > 0.01) {
    return {
      outcome: 'FAILED',
      reason: `The receipt amount is ${receipt.amount.toFixed(2)} ETB, but this deposit is ${amount.toFixed(2)} ETB`,
      amount: receipt.amount
    };
  }
  if (receipt.account && !accountMatches(expected.number, receipt.account)) {
    return {
      outcome: 'FAILED',
      reason: 'The receipt was paid to a different account number',
      amount: receipt.amount,
      account: receipt.account
    };
  }
  if (receipt.name && expected.name && !nameMatches(expected.name, receipt.name)) {
    return {
      outcome: 'FAILED',
      reason: 'The receipt shows a different account holder name',
      amount: receipt.amount,
      name: receipt.name
    };
  }
  if (receipt.date && tooOld(receipt.date)) {
    return {
      outcome: 'FAILED',
      reason: 'The receipt date is older than 7 days',
      amount: receipt.amount,
      date: receipt.date
    };
  }

  return {
    outcome: 'VERIFIED',
    reason: 'The receipt matches this deposit',
    amount: receipt.amount,
    account: receipt.account ?? undefined,
    name: receipt.name ?? undefined
  };
}

async function checkTelebirr(reference: string, expected: ManualAccount, amount: number): Promise<ReceiptCheck> {
  const { status, text } = await requestText(
    `https://transactioninfo.ethiotelecom.et/receipt/${encodeURIComponent(reference)}`
  );
  if (status !== 200) {
    return { outcome: 'UNVERIFIABLE', reason: 'The Telebirr receipt page did not load' };
  }
  if (/This request is not correct/i.test(text)) {
    return { outcome: 'FAILED', reason: 'Telebirr did not find this transaction number' };
  }

  const amountText =
    cellValue(text, 'Settled Amount') ??
    cellValue(text, 'Transferred Amount') ??
    cellValue(text, 'Total Paid');
  const statusText = cellValue(text, 'Transaction status') ?? '';
  const date = cellValue(text, 'Payment date') ?? cellValue(text, 'Transaction date');
  const paidTo = elementById(text, 'paid_reference_number') ?? '';
  const [account, ...nameParts] = paidTo.split(/\s+/);
  const name = nameParts.join(' ');

  if (statusText && !/completed|success/i.test(statusText)) {
    return {
      outcome: 'FAILED',
      reason: `The Telebirr payment is "${statusText}", not completed`,
      amount: toNumber(amountText) ?? undefined
    };
  }

  return compare(expected, amount, {
    amount: toNumber(amountText),
    account: account || null,
    name: name || null,
    date
  });
}

async function checkBoa(reference: string, expected: ManualAccount, amount: number): Promise<ReceiptCheck> {
  const { status, text } = await requestText(
    `https://cs.bankofabyssinia.com/api/onlineSlip/getDetails/?id=${encodeURIComponent(reference)}`
  );
  if (status !== 200) {
    return { outcome: 'UNVERIFIABLE', reason: 'The Bank of Abyssinia receipt page did not load' };
  }

  let body: any;
  try {
    body = JSON.parse(text);
  } catch {
    return { outcome: 'UNVERIFIABLE', reason: 'The Bank of Abyssinia reply is not readable' };
  }

  const slip = Array.isArray(body?.body) ? body.body[0] : body?.data;
  if (!slip || typeof slip !== 'object') {
    return { outcome: 'FAILED', reason: 'Bank of Abyssinia did not find this transaction number' };
  }

  return compare(expected, amount, {
    amount: toNumber(slip['Transferred Amount'] ?? slip['Amount']),
    account: slip["Receiver's Account"] ?? slip['ReceiverAccount'] ?? null,
    name: slip["Receiver's Name"] ?? slip['ReceiverName'] ?? null,
    date: slip['Transaction Date'] ?? slip['TransactionDate'] ?? null
  });
}

async function checkCbeMobile(reference: string, expected: ManualAccount, amount: number): Promise<ReceiptCheck> {
  const { status, text } = await requestText(
    `https://mb.cbe.com.et/api/v1/transactions/public/transaction-detail/${encodeURIComponent(reference)}`,
    {
      Accept: 'application/json',
      'x-app-id': 'd1292e42-7400-49de-a2d3-9731caa4c819',
      'x-app-version': '0a01980b-9859-1369-8198-59f403820000'
    }
  );
  if (status !== 200) {
    return { outcome: 'UNVERIFIABLE', reason: 'The CBE receipt did not load' };
  }

  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    return { outcome: 'UNVERIFIABLE', reason: 'The CBE reply is not readable' };
  }

  if (!data || typeof data !== 'object' || (!data.debitAmount && !data.creditAccountNo)) {
    return { outcome: 'FAILED', reason: 'CBE did not find this transaction number' };
  }

  return compare(expected, amount, {
    amount: toNumber(data.debitAmount ?? data.amount ?? data.transferredAmount),
    account: data.creditAccountNo ?? null,
    name: data.creditAccountHolder ?? null,
    date: Array.isArray(data.dateTimes) ? data.dateTimes[0] : (data.date ?? null)
  });
}

const REFERENCE_FORMATS: Record<ManualMethod, RegExp> = {
  TELEBIRR: /^[A-Za-z0-9]{10}$/,
  CBE: /^[A-Za-z0-9]{12}-\d{8}$/,
  BOA: /^FT\d{5}[A-Za-z0-9]{5}\d{5}$/i
};

// "Transaction number: ABC1234567", "Ref - ABC1234567", "Txn ID #ABC1234567"
const LABELED_REFERENCE =
  /(?:transaction|trx|txn|transfer|reference|ref|receipt)\s*(?:number|no\.?|id|code)?\s*[:#\-–]?\s*([A-Za-z0-9][A-Za-z0-9-]{5,39})/i;

// Players often paste the whole SMS instead of the reference. Pull the
// reference out of that text, but never guess: a result still has to match the
// method's own format before it is used.
export function extractReference(method: ManualMethod, raw: unknown): string | null {
  const text = String(raw ?? '')
    .replace(/\u00a0/g, ' ')
    .trim();
  if (!text) return null;

  const format = REFERENCE_FORMATS[method];
  if (!format) return null;

  // A bare reference has no spaces inside it. (Stripping spaces here turned
  // ordinary words like "hello there" into a fake 10-character Telebirr ref.)
  if (format.test(text)) return text.toUpperCase();

  const labeled = text.match(LABELED_REFERENCE);
  const labeledValue = labeled?.[1];
  if (labeledValue) {
    const candidate = labeledValue.replace(/[^A-Za-z0-9-]/g, '').toUpperCase();
    if (format.test(candidate)) return candidate;
  }

  const scanned = scanForReference(method, text);
  if (scanned && format.test(scanned)) return scanned;
  return null;
}

function scanForReference(method: ManualMethod, text: string): string | null {
  if (method === 'BOA') {
    const match = text.match(/\bFT\d{5}[A-Za-z0-9]{5}\d{5}\b/i);
    return match ? match[0].toUpperCase() : null;
  }
  if (method === 'CBE') {
    const match = text.match(/\b[A-Za-z0-9]{12}-\d{8}\b/);
    return match ? match[0].toUpperCase() : null;
  }
  // Telebirr: a 10-character code that contains a letter, so the payer's phone
  // number is never mistaken for the transaction number.
  const tokens = text.match(/(?<![A-Za-z0-9])[A-Za-z0-9]{10}(?![A-Za-z0-9])/g) ?? [];
  for (const token of tokens) {
    if (/[A-Za-z]/.test(token)) return token.toUpperCase();
  }
  return null;
}

// The automatic check. A slow or broken bank page is not a rejection.
export async function checkReceipt(
  expected: ManualAccount,
  reference: string,
  amount: number
): Promise<ReceiptCheck> {
  const ref = reference.trim();
  const compact = ref.replace(/\s+/g, '');

  try {
    if (expected.method === 'TELEBIRR') {
      if (!REFERENCE_FORMATS.TELEBIRR.test(compact)) {
        return { outcome: 'UNVERIFIABLE', reason: 'This is not a Telebirr transaction number' };
      }
      return await checkTelebirr(compact.toUpperCase(), expected, amount);
    }

    if (expected.method === 'BOA') {
      if (!REFERENCE_FORMATS.BOA.test(compact)) {
        return { outcome: 'UNVERIFIABLE', reason: 'This is not a Bank of Abyssinia transaction number' };
      }
      return await checkBoa(compact.toUpperCase(), expected, amount);
    }

    if (expected.method === 'CBE') {
      // The mobile receipt API is public. The old PDF branch is not readable
      // without a PDF parser, so those go to the super admin.
      if (!REFERENCE_FORMATS.CBE.test(compact)) {
        return { outcome: 'UNVERIFIABLE', reason: 'This CBE receipt needs a manual check' };
      }
      return await checkCbeMobile(compact.toUpperCase(), expected, amount);
    }

    return { outcome: 'UNVERIFIABLE', reason: 'This payment method needs a manual check' };
  } catch (error: any) {
    const aborted = error?.name === 'AbortError';
    return {
      outcome: 'UNVERIFIABLE',
      reason: aborted ? 'The bank check took too long' : 'The bank check is not available now'
    };
  }
}
