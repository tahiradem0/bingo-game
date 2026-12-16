// Commercial Bank of Ethiopia receipts.
//
// Two public formats exist:
//   * mobile receipts:  ...transaction-detail/FT25292FRPWD-89873710  (JSON)
//   * branch receipts:  apps.cbe.com.et:100/BranchReceipt/FT...&...   (PDF)
//                       apps.cbe.com.et:100/?id=FT...89873710
//
// An unknown reference is a definite rejection. A PDF that downloads but cannot
// be read is "unverifiable", because the payment may still be real.

import { PDFParse } from 'pdf-parse';
import { parseDatedText } from './date';
import { fetchBuffer, fetchText } from './http';
import type { ProviderResult } from './types';

const MOBILE_HEADERS = {
  Accept: 'application/json',
  'x-app-id': 'd1292e42-7400-49de-a2d3-9731caa4c819',
  'x-app-version': '0a01980b-9859-1369-8198-59f403820000'
};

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

function firstMatch(source: string, patterns: RegExp[]): string {
  for (const pattern of patterns) {
    const match = source.match(pattern);
    if (match?.[1]) return text(match[1]);
  }
  return '';
}

// Exported so the parser can be tested against saved API responses.
export function parseCbeJsonBody(body: any): ProviderResult {
  const data = body?.data && typeof body.data === 'object' ? body.data : body;
  if (!data || typeof data !== 'object') {
    return { kind: 'invalid', reason: 'We could not find a CBE receipt with this link or number. Please check the link and try again.' };
  }

  const amountText = pick(data, 'debitAmount', 'amount', 'transferredAmount', 'creditAmount');
  const account = pick(data, 'creditAccountNo', 'creditAccountNumber', 'receiverAccount');
  const name = pick(data, 'creditAccountHolder', 'creditAccountName', 'receiverName');
  const payerName = pick(data, 'debitAccountHolder', 'debitAccountName', 'payerName');
  const dateText = Array.isArray(data.dateTimes) ? text(data.dateTimes[0]) : text(data.date ?? data.paymentDate);
  const referenceText = pick(data, 'transactionReference', 'reference', 'transactionId', 'id');

  if (!amountText && !account && !name) {
    return { kind: 'invalid', reason: 'We could not find a CBE receipt with this link or number. Please check the link and try again.' };
  }

  return {
    kind: 'parsed',
    receipt: {
      provider: 'CBE',
      reference: referenceText || null,
      amount: toAmount(amountText),
      status: pick(data, 'status', 'transactionStatus') || null,
      account: account || null,
      name: name || null,
      payerName: payerName || null,
      // The debit account is an account number, not a phone. It is kept for the
      // admin card, but never used for the payer phone check.
      payerPhone: pick(data, 'payerPhone', 'phoneNumber') || null,
      paidAt: parseDatedText(dateText, 'auto'),
      rawDate: dateText || null,
      fields: Object.fromEntries(
        Object.entries(data as Record<string, unknown>)
          .filter(([, value]) => typeof value !== 'object')
          .map(([key, value]) => [key, text(value)])
      )
    }
  };
}

// Exported so the PDF field extraction can be tested with saved text.
export function parseCbePdfText(flat: string): ProviderResult {
  const source = flat.replace(/\u00a0/g, ' ').replace(/[ \t]+/g, ' ');
  if (!source.trim()) {
    return { kind: 'unreadable', reason: 'The CBE receipt PDF is empty' };
  }

  const amountText = firstMatch(source, [
    /Transferred Amount[^\d]{0,20}([\d,]+(?:\.\d+)?)/i,
    /Amount[^\d]{0,10}([\d,]+\.\d{2})/i
  ]);

  const dateText = firstMatch(source, [
    /Payment Date\s*&\s*Time[^\d]{0,20}(\d{1,2}\/\d{1,2}\/\d{4}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?)/i,
    /Payment Date[^\d]{0,20}(\d{1,2}\/\d{1,2}\/\d{4}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?)/i,
    /(\d{1,2}\/\d{1,2}\/\d{4}\s+\d{1,2}:\d{2}(?::\d{2})?)/
  ]);

  const account = firstMatch(source, [
    /Receiver[\s\S]{0,120}?Account[^\d]{0,10}([0-9*]{6,})/i,
    /Receiver['’]?s?\s*Account[^\d]{0,10}([0-9*]{6,})/i,
    /\b(1\*{3,}\d{4})\b/
  ]);

  const name = firstMatch(source, [
    /Receiver['’]?s?\s*Name[^\S\n]*[:\-]?\s*([A-Z][A-Z\s.'’-]{2,}?)(?=\s*Account)/i,
    /Receiver\s+([A-Z][A-Z\s.'’-]{2,}?)(?=\s*Account)/i
  ]);

  const referenceText = firstMatch(source, [
    /Transaction (?:Reference|ID|No\.?)[^\S\n]*[:\-]?\s*([A-Z0-9&-]{8,})/i
  ]);

  if (!amountText && !account) {
    return { kind: 'unreadable', reason: 'The CBE receipt PDF could not be read' };
  }

  return {
    kind: 'parsed',
    receipt: {
      provider: 'CBE',
      reference: referenceText || null,
      amount: toAmount(amountText),
      status: null,
      account: account || null,
      name: name || null,
      payerName: null,
      payerPhone: null,
      paidAt: parseDatedText(dateText, 'auto'),
      rawDate: dateText || null,
      fields: {
        text: source.slice(0, 2000)
      }
    }
  };
}

async function parseCbeMobile(reference: string): Promise<ProviderResult> {
  const url = `https://mb.cbe.com.et/api/v1/transactions/public/transaction-detail/${encodeURIComponent(reference)}`;

  let response: { status: number; text: string };
  try {
    response = await fetchText(url, { headers: MOBILE_HEADERS });
  } catch {
    return { kind: 'unreadable', reason: 'The CBE receipt could not be reached' };
  }

  if (response.status === 404 || response.status === 400) {
    return { kind: 'invalid', reason: 'We could not find a CBE receipt with this link or number. Please check the link and try again.' };
  }
  if (response.status >= 500) {
    // The API sometimes reports a bad reference with HTTP 500 and a message.
    // This includes "Invalid V2 token" for an old or false receipt link.
    if (/not (?:found|correct)|does not exist|invalid/i.test(response.text)) {
      return { kind: 'invalid', reason: 'We could not find a CBE receipt with this link or number. Please check the link and try again.' };
    }
    return { kind: 'unreadable', reason: `The CBE receipt returned ${response.status}` };
  }
  if (response.status !== 200) {
    return { kind: 'unreadable', reason: `The CBE receipt returned ${response.status}` };
  }

  let body: any;
  try {
    body = JSON.parse(response.text);
  } catch {
    return { kind: 'unreadable', reason: 'The CBE reply is not readable' };
  }

  return parseCbeJsonBody(body);
}

async function parseCbePdf(reference: string): Promise<ProviderResult> {
  const branch = reference.includes('&');
  const url = branch
    ? `https://apps.cbe.com.et:100/BranchReceipt/${encodeURIComponent(reference)}`
    : `https://apps.cbe.com.et:100/?id=${encodeURIComponent(reference)}`;

  let response: { status: number; buffer: Buffer; contentType: string };
  try {
    response = await fetchBuffer(url, { headers: { Accept: 'application/pdf,*/*' } });
  } catch {
    return { kind: 'unreadable', reason: 'The CBE receipt could not be reached' };
  }

  if (response.status === 404 || response.status === 410) {
    return { kind: 'invalid', reason: 'We could not find a CBE receipt with this link or number. Please check the link and try again.' };
  }
  if (response.status !== 200) {
    // A wrong reference commonly answers with HTTP 500 and a short HTML page.
    const body = response.buffer.toString('utf8');
    if (/receipt data is not correct|not allowed to see this data|not found/i.test(body)) {
      return { kind: 'invalid', reason: 'We could not find a CBE receipt with this link or number. Please check the link and try again.' };
    }
    return { kind: 'unreadable', reason: `The CBE receipt returned ${response.status}` };
  }

  const isPdf =
    response.contentType.toLowerCase().includes('pdf') ||
    response.buffer.subarray(0, 4).toString('latin1') === '%PDF';

  if (!isPdf) {
    const body = response.buffer.toString('utf8');
    if (/receipt data is not correct|not allowed to see this data|not found/i.test(body)) {
      return { kind: 'invalid', reason: 'We could not find a CBE receipt with this link or number. Please check the link and try again.' };
    }
    return { kind: 'unreadable', reason: 'The CBE receipt is not a readable PDF' };
  }

  let pdfText = '';
  const parser = new PDFParse({ data: response.buffer });
  try {
    const parsed = await parser.getText();
    pdfText = parsed.text || '';
  } catch {
    return { kind: 'unreadable', reason: 'The CBE receipt PDF could not be read' };
  } finally {
    await parser.destroy().catch(() => undefined);
  }

  return parseCbePdfText(pdfText);
}

export async function parseCbe(reference: string): Promise<ProviderResult> {
  // Mobile receipts carry a dash. Branch receipts carry an ampersand or are a
  // bare 12+8 query id.
  if (reference.includes('-')) return parseCbeMobile(reference);
  return parseCbePdf(reference);
}
