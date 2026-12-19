// Shared types for the public receipt checkers.
//
// Outcome:
//   VERIFIED     - the receipt exists, is paid, and every field matches this deposit
//   FAILED       - the receipt was read (or the provider said "not found") and it
//                  does not belong to this deposit
//   UNVERIFIABLE - the provider could not be reached, or the receipt loaded but
//                  its fields could not be read. This is never a rejection.

import type { ManualMethod } from '../../paymentAccounts';

export type ReceiptOutcome = 'VERIFIED' | 'FAILED' | 'UNVERIFIABLE';

export interface ParsedReceipt {
  provider: ManualMethod;
  // The invoice / transaction number printed on the receipt.
  reference?: string | null;
  // Amount that reached the receiver (never the amount including fees).
  amount?: number | null;
  status?: string | null;
  // Receiver (the account the player paid into).
  account?: string | null;
  name?: string | null;
  // Payer (the player).
  payerName?: string | null;
  payerPhone?: string | null;
  // When the payment happened, normalised to a real Date.
  paidAt?: Date | null;
  rawDate?: string | null;
  // Everything else printed on the receipt, kept for the admin card.
  fields?: Record<string, string>;
}

export interface ReceiptCheck {
  outcome: ReceiptOutcome;
  reason: string;
  amount?: number;
  account?: string;
  name?: string;
  payer?: string;
  date?: string;
  status?: string;
  reference?: string;
  receipt?: ParsedReceipt;
  // Where the decision came from. Screenshot checks are recorded for admins.
  // 'qr' means the provider itself confirmed the receipt QR code printed on a
  // screenshot, so it is as trustworthy as 'bank'.
  source?: 'bank' | 'screenshot' | 'qr';
}

export interface VerifyOptions {
  // Receipts older than this are rejected. Set by the super admin.
  maxAgeMinutes?: number;
  // The number the player says they paid from. Checked when the receipt shows it.
  payerPhone?: string | null;
  // Proxy / relay URL for Telebirr receipts (set in the super admin panel).
  proxyUrl?: string | null;
  // Set when the receipt was read from a screenshot instead of a bank page.
  // App screenshots do not print the account number, and OCR can miss a field
  // without the receipt being wrong: a missing field goes to admin review
  // instead of being rejected. A field that is present and does not match is
  // still rejected.
  fromScreenshot?: boolean;
  // Optional receipt screenshot when no SMS was sent or the bank page cannot
  // be read. OCR falls back to an admin review when it cannot read the image.
  image?: Buffer;
  imageType?: string;
  // Injectable clock for tests.
  now?: Date;
}

// The result of one provider parser before the shared rules run.
export type ProviderResult =
  | { kind: 'invalid'; reason: string }
  | { kind: 'unreadable'; reason: string }
  | { kind: 'parsed'; receipt: ParsedReceipt };
