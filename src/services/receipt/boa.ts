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

function pick(source: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = text(source[key]);
    if (value) return value;
  }
  return '';
}

// Exported so the parser can be tested against saved API responses.
export function parseBoaBody(body: any): ProviderResult {
  const list = Array.isArray(body?.body) ? body.body : Array.isArray(body?.data) ? body.data : [];
  const slip = list[0];
  if (!slip || typeof slip !== 'object') {
    return { kind: 'invalid', reason: 'Bank of Abyssinia did not find this transaction number' };
  }

  const payerName = pick(slip, "Payer's Name", 'Payer Name', 'Payer');
  if (/invalid reference/i.test(payerName) || /invalid reference/i.test(text(slip?.message))) {
    return { kind: 'invalid', reason: 'Bank of Abyssinia did not find this transaction number' };
  }

  const amountText = pick(
    slip,
    'Transferred Amount',
    'Transferred Amount(ETB)',
    'Amount',
    'Transaction Amount'
  );
  const account = pick(slip, "Receiver's Account", 'Receiver Account', 'ReceiverAccount', 'Credit Account');
  const name = pick(slip, "Receiver's Name", 'Receiver Name', 'ReceiverName');
  const dateText = pick(slip, 'Transaction Date', 'TransactionDate', 'Date');
  const referenceText = pick(slip, 'Transaction ID', 'Transaction Id', 'Reference', 'Reference Number');
  const statusText = pick(slip, 'Status', 'Transaction Status');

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
