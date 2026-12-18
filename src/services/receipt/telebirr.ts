// Telebirr public receipt page.
//
// The page is a set of tables. The receiver, payer and status are label/value
// pairs; the invoice number, date and amount live in a header row followed by a
// value row. Both layouts are supported, and the old "paid_reference_number"
// element is kept as a fallback for receipts saved in the older layout.

import * as cheerio from 'cheerio';
import { parseDatedText } from './date';
import { fetchText } from './http';
import type { ProviderResult } from './types';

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

export async function parseTelebirr(
  reference: string,
  options: { proxyUrl?: string } = {}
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
  return lastUnreadable || { kind: 'unreadable', reason: 'The Telebirr receipt page could not be reached' };
}
