// Bank of Abyssinia online slip API.
//
// An unknown reference is reported as HTTP 200 with
// {"Payer's Name":"Invalid reference number"}, so the body has to be checked,
// not only the status code.

import { parseDatedText } from './date';
import { fetchText } from './http';
import type { ProviderResult } from './types';

function toAmount(raw: unknown): number | null {
  const match = String(raw ?? '')
    .replace(/,/g, '')
    .match(/(\d+(?:\.\d+)?)/);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

function text(value: unknown): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function pick(source: Record<string, unknown>, ...keys: string[]): string {
  const wanted = keys.map(normalizeKey);
  for (const key of keys) {
    const value = text(source[key]);
    if (value) return value;
  }
  // Real slips sometimes change the case or the punctuation of a key.
  for (const [key, raw] of Object.entries(source)) {
    if (wanted.includes(normalizeKey(key))) {
      const value = text(raw);
      if (value) return value;
    }
  }
  return '';
}

// Exported so the parser can be tested against saved API responses.
export function parseBoaBody(body: any): ProviderResult {
  const list = Array.isArray(body?.body)
    ? body.body
    : Array.isArray(body?.data)
      ? body.data
      : body?.data && typeof body.data === 'object'
        ? [body.data]
        : body?.body && typeof body.body === 'object'
          ? [body.body]
          : [];
  const slip = list[0];
  if (!slip || typeof slip !== 'object') {
    return { kind: 'invalid', reason: 'Bank of Abyssinia did not find this transaction number' };
  }

  const message = pick(slip, 'message', 'Message', 'error', 'Error', 'status');
  if (/invalid reference|not found|no record/i.test(message)) {
    return { kind: 'invalid', reason: 'Bank of Abyssinia did not find this transaction number' };
  }

  const payerName = pick(slip, "Payer's Name", 'Payer Name', 'Payer', 'PayerName', 'Sender Name');
  if (/invalid reference/i.test(payerName) || /invalid reference/i.test(text(slip?.message))) {
    return { kind: 'invalid', reason: 'Bank of Abyssinia did not find this transaction number' };
  }

  const amountText = pick(
    slip,
    'Transferred Amount',
    'Transferred Amount(ETB)',
    'Amount',
    'Transaction Amount',
    'Credit Amount',
    'Amount(ETB)'
  );
  const account = pick(
    slip,
    "Receiver's Account",
    'Receiver Account',
    'ReceiverAccount',
    'Receiver Account Number',
    'Credit Account',
    'Beneficiary Account'
  );
  const name = pick(
    slip,
    "Receiver's Name",
    'Receiver Name',
    'ReceiverName',
    'Beneficiary Name',
    'Beneficiary'
  );
  const dateText = pick(slip, 'Transaction Date', 'TransactionDate', 'Date', 'Payment Date');
  const referenceText = pick(
    slip,
    'Transaction ID',
    'Transaction Id',
    'Reference',
    'Reference Number',
    'Transaction Reference',
    'Transaction No',
    'Slip Number'
  );
  const statusText = pick(slip, 'Status', 'Transaction Status', 'Payment Status');

  if (!amountText && !account && !name) {
    return { kind: 'invalid', reason: 'Bank of Abyssinia did not find this transaction number' };
  }

  return {
    kind: 'parsed',
    receipt: {
      provider: 'BOA',
      reference: referenceText || null,
      amount: toAmount(amountText),
      status: statusText || null,
      account: account || null,
      name: name || null,
      payerName: payerName || null,
      payerPhone: pick(slip, 'Tel.', 'Telephone', "Payer's Phone", 'Payer Phone') || null,
      paidAt: parseDatedText(dateText, 'dmy'),
      rawDate: dateText || null,
      fields: Object.fromEntries(
        Object.entries(slip as Record<string, unknown>).map(([key, value]) => [key, text(value)])
      )
    }
  };
}

export async function parseBoa(reference: string): Promise<ProviderResult> {
  const url = `https://cs.bankofabyssinia.com/api/onlineSlip/getDetails/?id=${encodeURIComponent(reference)}`;

  let response: { status: number; text: string };
  try {
    response = await fetchText(url, { headers: { Accept: 'application/json' } });
  } catch {
    return { kind: 'unreadable', reason: 'The Bank of Abyssinia receipt page could not be reached' };
  }

  if (response.status === 404) {
    return { kind: 'invalid', reason: 'Bank of Abyssinia did not find this transaction number' };
  }
  if (response.status !== 200) {
    return { kind: 'unreadable', reason: `The Bank of Abyssinia receipt page returned ${response.status}` };
  }

  let body: any;
  try {
    body = JSON.parse(response.text);
  } catch {
    return { kind: 'unreadable', reason: 'The Bank of Abyssinia reply is not readable' };
  }

  return parseBoaBody(body);
}
