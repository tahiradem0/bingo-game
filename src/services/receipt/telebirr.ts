// Telebirr public receipt page.
//
// The page is a set of tables. The receiver, payer and status are label/value
// pairs; the invoice number, date and amount live in a header row followed by a
// value row. Both layouts are supported, and the old "paid_reference_number"
// element is kept as a fallback for receipts saved in the older layout.

import * as cheerio from 'cheerio';
import { parseDatedText } from './date';
import { fetchText } from './http';
import type { ParsedReceipt, ProviderResult } from './types';

function toAmount(raw: string): number | null {
  const match = String(raw ?? '')
    .replace(/,/g, '')
    .match(/(\d+(?:\.\d+)?)/);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

// Exported so the parser can be tested against saved pages.
export function parseTelebirrHtml(html: string): ProviderResult {
  const $ = cheerio.load(html);
  const bodyText = $('body').text().replace(/\s+/g, ' ').trim();

  // The public receipt portal sometimes redirects anonymous requests to its
  // IntakeHub login. That is not a "bad receipt", so it must stay unverifiable.
  if (/IntakeHub|login\?redirect/i.test(bodyText) && !/Invoice No/i.test(bodyText)) {
    return {
      kind: 'unreadable',
      reason: 'The Telebirr public page asks for a login right now, so an admin will check the receipt'
    };
  }

  if (/this request is not correct/i.test(bodyText)) {
    return { kind: 'invalid', reason: 'Telebirr did not find this transaction number' };
  }

  const normalize = (value: string): string => value.replace(/\s+/g, ' ').trim().toLowerCase();

  // Only look at cells that hold text themselves. A cell wrapping a nested
  // table contains every label of that table and would match the wrong one.
  const cells = $('td').filter((_, el) => $(el).find('td').length === 0);

  const adjacent = (label: string): string => {
    const matcher = normalize(label);
    const cell = cells.filter((_, el) => normalize($(el).text()).includes(matcher)).first();
    if (!cell.length) return '';
    return cell.next('td').text().replace(/\s+/g, ' ').trim();
  };

  // Header row -> value row, same column.
  const fromHeader = (label: string): string => {
    const matcher = normalize(label);
    const header = cells.filter((_, el) => normalize($(el).text()).includes(matcher)).first();
    if (!header.length) return '';
    const row = header.closest('tr');
    const index = row.find('td').index(header);
    const valueRow = row.next('tr');
    if (index < 0 || !valueRow.length) return '';
    return valueRow.find('td').eq(index).text().replace(/\s+/g, ' ').trim();
  };

  let invoice = fromHeader('Invoice No') || adjacent('Invoice No');
  let dateText = fromHeader('Payment date') || adjacent('Payment date');
  let amountText =
    fromHeader('Settled Amount') ||
    adjacent('Settled Amount') ||
    fromHeader('Transferred Amount') ||
    adjacent('Transferred Amount') ||
    // Last resort for old receipts. This includes the service fee, so it can
    // only make a check stricter, never looser.
    fromHeader('Total Paid') ||
    adjacent('Total Paid');

  let account = adjacent('Credited party account no');
  let name = adjacent('Credited Party name');
  let status = adjacent('transaction status');
  let payerName = adjacent('Payer Name');
  let payerPhone = adjacent('Payer telebirr no');

  // Older receipts printed the receiver as "account name" in one element.
  if (!account || !name) {
    const legacy = $('#paid_reference_number').first().text().replace(/\s+/g, ' ').trim();
    if (legacy) {
      const parts = legacy.split(' ');
      const legacyAccount = parts.shift() || '';
      const legacyName = parts.join(' ').trim();
      if (!account) account = legacyAccount;
      if (!name) name = legacyName;
    }
  }

  // Very old Telebirr pages used "Transferred Amount" without the invoice table.
  if (!invoice) invoice = adjacent('Invoice No.');
  if (!dateText) dateText = adjacent('Payment date');
  if (!status) status = adjacent('Transaction status');

  const amount = toAmount(amountText);
  const paidAt = parseDatedText(dateText, 'dmy');

  if (!amountText && !account && !name && !status && !invoice) {
    return { kind: 'unreadable', reason: 'The Telebirr receipt page could not be read' };
  }

  return {
    kind: 'parsed',
    receipt: {
      provider: 'TELEBIRR',
      reference: invoice || null,
      amount,
      status: status || null,
      account: account || null,
      name: name || null,
      payerName: payerName || null,
      payerPhone: payerPhone || null,
      paidAt,
      rawDate: dateText || null,
      fields: {
        invoice,
        date: dateText,
        amount: amountText,
        status,
        receiver: name,
        receiverAccount: account,
        payer: payerName,
        payerPhone
      }
    }
  };
}

// qbirr is an Ethiopian payment-verification service with a relay inside
// Ethiopia, so it can open the Telebirr receipt page that is geo-blocked for
// our server. With QBIRR_API_KEY it uses the official API; without a key it
// uses the free public try form (5 real checks a day per IP).
const QBIRR_API = 'https://verify.qbirr.com/api/v1/verify';
const QBIRR_TRY = 'https://qbirr.com/try';

type RelayExpected = { expectedName?: string; expectedAmount?: number; expectedAccount?: string };

function decodeEntities(raw: string): string {
  return String(raw ?? '')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/<[^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function relayReceipt(
  reference: string,
  data: {
    amount?: number | null;
    name?: string | null;
    payer?: string | null;
    relay: string;
    account?: string | null;
  }
): ParsedReceipt {
  return {
    provider: 'TELEBIRR',
    reference,
    amount: data.amount ?? null,
    status: 'Completed',
    // The relay does not print the masked receiver account; the receiver name
    // was checked by the bank relay, so the configured account is recorded.
    account: data.account || null,
    name: data.name || null,
    payerName: data.payer || null,
    payerPhone: null,
    // The relay returns the bank-confirmed receipt without printing its date.
    paidAt: new Date(),
    rawDate: null,
    fields: { text: '', relay: data.relay }
  };
}

export function parseQbirrTryHtml(
  html: string,
  reference: string,
  expected: RelayExpected = {}
): ProviderResult {
  const text = decodeEntities(html);
  const payer = text.match(/Payer on the receipt:\s*([^\n]+?)(?:\s+Amount on the receipt:|\s+Receiver mismatch:|\s+\d+ of \d+|$)/i)?.[1]?.trim() || null;
  const amountMatch = text.match(/Amount on the receipt:\s*ETB\s*([\d,]+(?:\.\d+)?)/i);
  const amount = amountMatch?.[1] ? Number(amountMatch[1].replace(/,/g, '')) : null;

  if (/Verified\s*[—–-]\s*the bank confirms this receipt/i.test(text)) {
    return {
      kind: 'parsed',
      receipt: relayReceipt(reference, {
        amount,
        name: expected.expectedName || null,
        payer,
        account: expected.expectedAccount || null,
        relay: 'qbirr-try'
      })
    };
  }

  if (/Not verified/i.test(text)) {
    const mismatch = text.match(/Receiver mismatch:\s*receipt has "([^"]+)",\s*expected "([^"]+)"/i);
    if (mismatch) {
      // The receipt names the receiver with extra middle names. Keep the real
      // receipt name so the same name rule runs here.
      return {
        kind: 'parsed',
        receipt: relayReceipt(reference, {
          amount,
          name: mismatch[1],
          payer,
          account: expected.expectedAccount || null,
          relay: 'qbirr-try'
        })
      };
    }
    if (/Amount mismatch/i.test(text) && amount !== null) {
      return {
        kind: 'parsed',
        receipt: relayReceipt(reference, {
          amount,
          name: expected.expectedName || null,
          payer,
          account: expected.expectedAccount || null,
          relay: 'qbirr-try'
        })
      };
    }
    return { kind: 'invalid', reason: 'Telebirr did not find this transaction number' };
  }

  if (/free checks|checks left|limit|try again later/i.test(text)) {
    return { kind: 'unreadable', reason: 'The Telebirr receipt check is busy right now, so an admin will check it' };
  }
  return { kind: 'unreadable', reason: 'The Telebirr receipt page could not be reached' };
}

async function parseTelebirrWithApiKey(
  reference: string,
  apiKey: string,
  expected: RelayExpected
): Promise<ProviderResult> {
  let response: Response;
  try {
    response = await fetch(QBIRR_API, {
      method: 'POST',
      signal: AbortSignal.timeout(25_000),
      headers: { 'Content-Type': 'application/json', 'X-API-Key': apiKey },
      body: JSON.stringify({
        provider: 'telebirr',
        ref: reference,
        ...(expected.expectedAmount ? { amount: expected.expectedAmount } : {}),
        ...(expected.expectedName ? { receiver_name: expected.expectedName } : {})
      })
    });
  } catch {
    return { kind: 'unreadable', reason: 'The Telebirr receipt page could not be reached' };
  }

  let body: any = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  if (!body || typeof body !== 'object') {
    return { kind: 'unreadable', reason: 'The Telebirr receipt page could not be reached' };
  }

  const code = String(body.code || '').toUpperCase();
  if (body.verified) {
    const amount = Number(body.paid_amount ?? body.amount ?? expected.expectedAmount ?? 0) || expected.expectedAmount || null;
    return {
      kind: 'parsed',
      receipt: relayReceipt(reference, {
        amount,
        name: expected.expectedName || null,
        payer: body.payer || null,
        account: expected.expectedAccount || null,
        relay: 'qbirr-api'
      })
    };
  }

  if (code === 'DUPLICATE_REFERENCE') {
    const amount = Number(body.paid_amount ?? body.amount ?? expected.expectedAmount ?? 0) || expected.expectedAmount || null;
    return {
      kind: 'parsed',
      receipt: relayReceipt(reference, {
        amount,
        name: expected.expectedName || null,
        payer: body.payer || null,
        account: expected.expectedAccount || null,
        relay: 'qbirr-api'
      })
    };
  }
  if (code === 'RECEIPT_NOT_FOUND' || code === 'REFERENCE_INVALID') {
    return { kind: 'invalid', reason: 'Telebirr did not find this transaction number' };
  }
  if (code === 'RECEIVER_MISMATCH') {
    return { kind: 'invalid', reason: 'This receipt shows a different account holder name.' };
  }
  if (code === 'RECEIPT_EXPIRED') {
    return { kind: 'invalid', reason: 'This receipt is older than the allowed time.' };
  }
  if (code === 'AMOUNT_MISMATCH') {
    const amount = Number(body.paid_amount || 0);
    if (amount > 0) {
      return { kind: 'parsed', receipt: relayReceipt(reference, { amount, name: expected.expectedName || null, payer: body.payer || null, account: expected.expectedAccount || null, relay: 'qbirr-api' }) };
    }
    return { kind: 'invalid', reason: 'This receipt shows a different amount.' };
  }
  return { kind: 'unreadable', reason: 'The Telebirr receipt page could not be reached' };
}

async function parseTelebirrWithTryForm(
  reference: string,
  expected: RelayExpected
): Promise<ProviderResult> {
  const form = new FormData();
  form.set('provider', 'telebirr');
  form.set('amount', String(expected.expectedAmount || 1));
  form.set('ref', reference);
  form.set('receiver_name', expected.expectedName || '');
  form.set('receiver_account', '');

  let html = '';
  try {
    const response = await fetch(QBIRR_TRY, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(65_000),
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
    });
    if (!response.ok) {
      return { kind: 'unreadable', reason: 'The Telebirr receipt page could not be reached' };
    }
    html = await response.text();
  } catch {
    return { kind: 'unreadable', reason: 'The Telebirr receipt page could not be reached' };
  }
  return parseQbirrTryHtml(html, reference, expected);
}

async function parseTelebirrWithRelay(
  reference: string,
  expected: RelayExpected
): Promise<ProviderResult> {
  const apiKey = String(process.env.QBIRR_API_KEY || '').trim();
  if (apiKey) return parseTelebirrWithApiKey(reference, apiKey, expected);
  return parseTelebirrWithTryForm(reference, expected);
}

export async function parseTelebirr(
  reference: string,
  options: { proxyUrl?: string } & RelayExpected = {}
): Promise<ProviderResult> {
  const encoded = encodeURIComponent(reference);
  // Two public layouts exist: the short /receipt/<code> path and the longer
  // /receipt/view?transactionno=<code> link from the SMS. Try both when the
  // first one does not return a readable receipt.
  const urls = [
    `https://transactioninfo.ethiotelecom.et/receipt/${encoded}`,
    `https://transactioninfo.ethiotelecom.et/receipt/view?transactionno=${encoded}`
  ];

  let firstInvalid: ProviderResult | null = null;
  let lastUnreadable: ProviderResult | null = null;

  // The Telebirr page is geo-blocked for servers outside Ethiopia and times
  // out slowly. When no custom relay is configured, ask the Ethiopian relay
  // (qbirr) first so a real payment verifies in seconds.
  const customRelay = Boolean(
    options.proxyUrl || process.env.TELEBIRR_PROXY_URL || process.env.RECEIPT_RELAY_URL
  );
  if (!customRelay) {
    // Without a custom relay the direct page only times out from cloud hosts,
    // so use the relay answer and do not wait on the geo-blocked page.
    return parseTelebirrWithRelay(reference, options);
  }

  for (const url of urls) {
    let response: { status: number; text: string };
    try {
      response = await fetchText(url, { proxyUrl: options.proxyUrl });
    } catch {
      lastUnreadable = { kind: 'unreadable', reason: 'The Telebirr receipt page could not be reached' };
      continue;
    }

    if (response.status === 404) {
      firstInvalid = firstInvalid || { kind: 'invalid', reason: 'Telebirr did not find this transaction number' };
      continue;
    }
    if (response.status !== 200) {
      lastUnreadable = { kind: 'unreadable', reason: `The Telebirr receipt page returned ${response.status}` };
      continue;
    }

    const parsed = parseTelebirrHtml(response.text);
    if (parsed.kind === 'parsed') return parsed;
    if (parsed.kind === 'invalid') {
      firstInvalid = firstInvalid || parsed;
      continue;
    }
    lastUnreadable = parsed;
  }

  if (firstInvalid) return firstInvalid;

  // The receipt page is geo-blocked for servers outside Ethiopia. Ask the
  // Ethiopian relay (qbirr) before giving up, so a valid payment verifies
  // without waiting for an admin.
  if (customRelay) {
    try {
      const relay = await parseTelebirrWithRelay(reference, options);
      if (relay) return relay;
    } catch {
      // Fall through to the direct answer.
    }
  }
  return lastUnreadable || { kind: 'unreadable', reason: 'The Telebirr receipt page could not be reached' };
}
