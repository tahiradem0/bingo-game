// Receipt screenshots.
//
// Some payment apps do not send an SMS, and public receipt pages can be
// unreachable (or login-gated). When the bank page cannot be read, OCR reads
// the player's screenshot and the same strict field rules are applied. Anything
// OCR cannot read confidently is left PENDING for an admin instead of being
// rejected.

import os from 'os';
import path from 'path';
import { createWorker } from 'tesseract.js';
import type { ManualMethod } from '../../paymentAccounts';
import { parseDatedText } from './date';
import { extractReference } from './reference';
import type { ParsedReceipt } from './types';

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

type OcrOptions = {
  // Injectable for tests.
  recognize?: (buffer: Buffer) => Promise<string>;
};

function linesOf(text: string): string[] {
  return String(text ?? '')
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

function valueAfter(lines: string[], label: RegExp): string {
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line || !label.test(line)) continue;
    const sameLine = line.replace(label, '').replace(/^[\s:=-]+/, '').trim();
    if (sameLine) return sameLine;
    return lines[i + 1] || '';
  }
  return '';
}

function pickAmount(text: string, lines: string[]): number | null {
  const money = (line: string): number | null => {
    const match = line.replace(/,/g, '').match(/(\d+(?:\.\d{2}))/);
    if (!match) return null;
    const value = Number(match[1]);
    return Number.isFinite(value) && value > 0 ? value : null;
  };

  // A leading "+" is how the mobile apps show money that arrived.
  for (const line of lines) {
    if (/^\s*\+/.test(line)) {
      const value = money(line);
      if (value !== null) return value;
    }
  }
  for (const pattern of [
    /Transferred Amount/i,
    /Settled Amount/i,
    /Amount\s*(?:Paid|Debited|Received)/i,
    /^\s*Amount\b/i
  ]) {
    for (const line of lines) {
      if (!pattern.test(line) || /Total Amount Debited/i.test(line)) continue;
      const value = money(line);
      if (value !== null) return value;
    }
  }
  return money(text);
}

function pickName(lines: string[]): string | null {
  for (const label of [/credited party name/i, /receiver(?:'s)? name/i, /^receiver\b/i, /beneficiary/i]) {
    const value = valueAfter(lines, label).replace(/\b[A-Z]{2,}-\d+\b/gi, '').trim();
    const cleaned = value.match(/^[A-Za-z][A-Za-z .'-]{2,60}$/)?.[0]?.trim();
    if (cleaned) return cleaned;
  }
  return null;
}

function pickAccount(lines: string[], text: string): string | null {
  for (const line of lines) {
    if (!/account| credited/i.test(line)) continue;
    const match = line.match(/([0-9]{1,4}\*{2,}[0-9]{3,6}|[0-9]{9,})/);
    if (match?.[1]) return match[1];
  }
  return text.match(/([0-9]{1,4}\*{2,}[0-9]{3,6}|[0-9]{9,})/)?.[1] ?? null;
}

function pickPhone(lines: string[]): string | null {
  for (const label of [/payer telebirr/i, /payer phone/i, /from phone/i, /source account/i]) {
    const value = valueAfter(lines, label);
    const match = value.match(/(\+?251\d{9}|0\d{9}|[0-9]{1,4}\*{2,}[0-9]{3,6})/);
    if (match?.[1]) return match[1];
  }
  return null;
}

function pickDate(text: string, lines: string[]): { paidAt: Date | null; rawDate: string | null } {
  const labelled = valueAfter(lines, /date(?:\s*(?:&|and)\s*time)?|payment date|transaction date/i);
  const candidates = [labelled, text];
  for (const candidate of candidates) {
    const raw = String(candidate || '').replace(/\s+/g, ' ').trim();
    if (!raw) continue;
    const paidAt = parseDatedText(raw, 'auto');
    if (paidAt) return { paidAt, rawDate: raw };
  }
  return { paidAt: null, rawDate: null };
}

// Exported so the extracted fields can be tested without running OCR.
export function parseOcrText(text: string, method: ManualMethod, submittedReference: string): ParsedReceipt | null {
  const lines = linesOf(text);
  if (lines.length === 0) return null;

  const lower = text.toLowerCase();
  const status = /\b(completed|successful|success|paid|approved)\b/.test(lower)
    ? 'Completed'
    : /\b(pending|processing|failed|cancelled)\b/.test(lower)
      ? 'Pending'
      : null;

  const amount = pickAmount(text, lines);
  const account = pickAccount(lines, text);
  const name = pickName(lines);
  const { paidAt, rawDate } = pickDate(text, lines);
  const reference =
    (method === 'CBE' && /^v2-/i.test(submittedReference) ? submittedReference : null) ||
    extractReference(method, text) ||
    (submittedReference || null);

  // No point running the strict rules on an image that yielded nothing.
  if (amount === null && !account && !name && !reference) return null;

  return {
    provider: method,
    reference,
    amount,
    status,
    account,
    name,
    payerName: valueAfter(lines, /payer name/i) || null,
    payerPhone: pickPhone(lines),
    paidAt,
    rawDate,
    fields: { text: text.slice(0, 3000) }
  };
}

let sharedWorkerPromise: Promise<any> | null = null;

async function getWorker(): Promise<any> {
  if (!sharedWorkerPromise) {
    // One worker is reused: launching a new WASM worker per screenshot makes
    // the first deposit painfully slow.
    sharedWorkerPromise = createWorker('eng', 1, {
      logger: () => undefined,
      // Keep downloaded language data out of the app directory (and out of git).
      cachePath: path.join(os.tmpdir(), 'relax-bingo-tesseract')
    } as any).catch((error: any) => {
      sharedWorkerPromise = null;
      throw error;
    });
  }
  return sharedWorkerPromise;
}

export async function recognizeReceiptImage(buffer: Buffer): Promise<string> {
  if (!buffer?.length) return '';
  if (buffer.length > MAX_IMAGE_BYTES) return '';
  const worker = await getWorker();
  const result = await worker.recognize(buffer);
  return String(result?.data?.text ?? '');
}
