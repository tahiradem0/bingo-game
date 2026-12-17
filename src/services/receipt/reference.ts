// Finds the transaction number (and receipt link) in whatever the player
// pastes: a bare number, a receipt URL, or the whole payment SMS.
//
// Bare numbers are never guessed. Each method has its own format, and a value
// has to pass that format before it is used.

import type { ManualMethod } from '../../paymentAccounts';

const REFERENCE_FORMATS: Record<ManualMethod, RegExp> = {
  TELEBIRR: /^[A-Z0-9]{10}$/,
  CBE: /^[A-Z0-9]{12}[&-]\d{8}$/,
  // BOA references vary in length: FT + 5 digits/alphanumerics + 5 alphanumerics
  // + 5 to 8 trailing digits (for example FT253183LQF089873510).
  BOA: /^FT[A-Z0-9]{10}\d{5,12}$/
};

const CBE_PLAIN = /^[A-Z0-9]{12}\d{8}$/;
// New CBE mobile receipt links: mbreciept.cbe.com.et/v2-<token>. The token is
// case-sensitive, so it is kept exactly as the player pasted it.
const CBE_V2 = /^v2-[A-Za-z0-9_-]{8,64}$/;

const LABELED_REFERENCE =
  /(?:transaction|trx|txn|transfer|reference|receipt|invoice)\s*(?:number|no\.?|id|code|#)?\s*[:#\-–]?\s*([A-Za-z0-9][A-Za-z0-9&-]{5,39})/i;

function tidy(raw: unknown): string {
  return String(raw ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/&amp;/gi, '&')
    .trim();
}

function upper(value: string): string {
  return value.replace(/\s+/g, '').replace(/&amp;/gi, '&').toUpperCase();
}

function isCbe(value: string): boolean {
  return CBE_V2.test(value) || REFERENCE_FORMATS.CBE.test(value) || CBE_PLAIN.test(value);
}

function isReference(method: ManualMethod, value: string): boolean {
  if (!value) return false;
  if (method === 'CBE') return isCbe(value);
  if (method === 'TELEBIRR') {
    // A ten-digit code starting with 0 is the payer's phone number, not an
    // invoice number. Real Telebirr invoice ids contain letters.
    if (/^0\d{9}$/.test(value)) return false;
    return REFERENCE_FORMATS.TELEBIRR.test(value);
  }
  return REFERENCE_FORMATS[method].test(value);
}

// True when a value is a well-formed reference for this provider. Used by the
// deposit route to reject junk before a background check is queued.
export function isValidReference(method: ManualMethod, raw: unknown): boolean {
  const text = tidy(raw);
  if (isReference(method, text)) return true;
  return isReference(method, upper(text));
}

// Pull the id out of a receipt link for the given provider.
export function referenceFromUrl(method: ManualMethod, rawUrl: string): string | null {
  const value = tidy(rawUrl);
  if (!/^https?:\/\//i.test(value)) return null;

  try {
    const url = new URL(value);
    const path = decodeURIComponent(url.pathname);

    if (method === 'TELEBIRR') {
      // Links from the SMS can carry the code in the query string, for example
      // /receipt/view?transactionno=DLD9IIV6W9.
      for (const key of ['transactionno', 'transactionNo', 'transaction_no', 'trx', 'id', 'ref']) {
        const value = (url.searchParams.get(key) || '').replace(/\s+/g, '').toUpperCase();
        if (REFERENCE_FORMATS.TELEBIRR.test(value)) return value;
      }
      const marker = path.toLowerCase().indexOf('/receipt/');
      const id = (marker >= 0 ? path.slice(marker + '/receipt/'.length) : path.split('/').pop() || '')
        .replace(/\/+$/, '')
        .toUpperCase();
      return REFERENCE_FORMATS.TELEBIRR.test(id) ? id : null;
    }

    if (method === 'CBE') {
      // mbreciept.cbe.com.et/v2-<token>
      const v2 = path.match(/(v2-[A-Za-z0-9_-]{8,64})/i);
      if (v2?.[1]) return `v2-${v2[1].slice(3)}`;

      const queryId = (url.searchParams.get('id') || '').toUpperCase();
      if (isCbe(queryId)) return queryId;

      // apps.cbe.com.et:100/BranchReceipt/FT25292FRPWD&89873710
      const branch = path.match(/BranchReceipt\/([A-Za-z0-9]{12})&(\d{8})/i);
      if (branch) return `${branch[1]}&${branch[2]}`.toUpperCase();

      // mb.cbe.com.et/.../transaction-detail/FT25292FRPWD-89873710
      const mobile = path.match(/([A-Za-z0-9]{12})-(\d{8})\s*$/);
      if (mobile) return `${mobile[1]}-${mobile[2]}`.toUpperCase();

      // Query ids without a separator are also accepted.
      const plain = path.split('/').filter(Boolean).pop() || '';
      return isCbe(plain.toUpperCase()) ? plain.toUpperCase() : null;
    }

    // BOA: ?trx=FT... or ?id=FT...
    const fromQuery = (url.searchParams.get('trx') || url.searchParams.get('id') || '').toUpperCase();
    if (REFERENCE_FORMATS.BOA.test(fromQuery)) return fromQuery;

    const last = (path.split('/').filter(Boolean).pop() || '').toUpperCase();
    return REFERENCE_FORMATS.BOA.test(last) ? last : null;
  } catch {
    return null;
  }
}

// The first http(s) link in a pasted SMS, so the admin can open the receipt.
export function extractReceiptUrl(raw: unknown): string | null {
  const text = tidy(raw);
  const match = text.match(/https?:\/\/[^\s<>"']+/i);
  if (!match) return null;
  return match[0].replace(/[),.;]+$/, '');
}

function scanForReference(method: ManualMethod, text: string): string | null {
  if (method === 'BOA') {
    const match = text.match(/\bFT[A-Z0-9]{10}\d{5,12}\b/i);
    return match ? match[0].toUpperCase() : null;
  }

  if (method === 'CBE') {
    const v2 = text.match(/\bv2-[A-Za-z0-9_-]{8,64}\b/i);
    if (v2?.[0]) return `v2-${v2[0].slice(3)}`;
    const withSeparator = text.match(/\b[A-Z0-9]{12}[&-]\d{8}\b/i);
    if (withSeparator) return withSeparator[0].toUpperCase();
    const plain = text.match(/\b[A-Z0-9]{12}\d{8}\b/i);
    return plain ? plain[0].toUpperCase() : null;
  }

  // Telebirr: a 10-character code that contains a letter, so a phone number is
  // never mistaken for the transaction number.
  const tokens = text.match(/(?<![A-Z0-9])[A-Z0-9]{10}(?![A-Z0-9])/gi) ?? [];
  for (const token of tokens) {
    if (/[A-Z]/i.test(token)) return token.toUpperCase();
  }
  return null;
}

// The reference the checker will fetch. Returns null when the input cannot be
// a reference for this method.
export function extractReference(method: ManualMethod, raw: unknown): string | null {
  const text = tidy(raw);
  if (!text) return null;

  // 1. The whole input is already a reference.
  if (method === 'CBE' && CBE_V2.test(text)) return text;
  const whole = upper(text);
  if (isReference(method, whole)) return whole;

  // 2. A receipt link (the player may paste a URL, or an SMS containing one).
  const links = text.match(/https?:\/\/[^\s<>"']+/gi) ?? [];
  for (const link of links) {
    const fromLink = referenceFromUrl(method, link.replace(/[),.;]+$/, ''));
    if (fromLink) return fromLink;
  }

  // 3. "Transaction number: ABC..." style text.
  const labeled = text.match(LABELED_REFERENCE);
  if (labeled?.[1]) {
    const candidate = upper(labeled[1]);
    if (isReference(method, candidate)) return candidate;
  }

  // 4. Any token in the text that matches the method format.
  return scanForReference(method, text);
}
