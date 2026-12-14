// Manual payment accounts. The super admin picks which of these players may pay.
// Each account has a method, the number to pay and the holder name. A method can
// be switched off without losing its saved number, so it can come back later.

export type ManualMethod = 'TELEBIRR' | 'CBE' | 'BOA';

export interface ManualAccount {
  id: string;
  method: ManualMethod;
  number: string;
  name: string;
  // Switched off methods stay saved but are hidden from players.
  enabled: boolean;
}

export interface ManualMethodInfo {
  value: ManualMethod;
  label: string;
  short: string;
  hint: string;
  logo: string;
}

export const MANUAL_METHODS: ManualMethodInfo[] = [
  {
    value: 'TELEBIRR',
    label: 'Telebirr',
    short: 'Telebirr',
    hint: 'Telebirr wallet number',
    logo: '/logos/telebirr.svg'
  },
  {
    value: 'CBE',
    label: 'Commercial Bank of Ethiopia',
    short: 'CBE',
    hint: 'CBE account number',
    logo: '/logos/cbe.svg'
  },
  {
    value: 'BOA',
    label: 'Bank of Abyssinia',
    short: 'BOA',
    hint: 'Bank of Abyssinia account number',
    logo: '/logos/boa.svg'
  }
];

export const METHOD_LABELS: Record<ManualMethod, string> = {
  TELEBIRR: 'Telebirr',
  CBE: 'Commercial Bank of Ethiopia',
  BOA: 'Bank of Abyssinia'
};

// The accounts the operator gave us. They show until the super admin saves
// a different list, so manual mode works on the first day.
export const DEFAULT_MANUAL_ACCOUNTS: ManualAccount[] = [
  { id: 'telebirr-default', method: 'TELEBIRR', number: '0933980707', name: '', enabled: true },
  { id: 'cbe-default', method: 'CBE', number: '1000902902116', name: '', enabled: true },
  { id: 'boa-default', method: 'BOA', number: '179679148', name: '', enabled: true }
];

export function isManualMethod(value: unknown): value is ManualMethod {
  return MANUAL_METHODS.some((item) => item.value === value);
}

export function cleanAccountNumber(raw: unknown): string {
  return String(raw ?? '').replace(/[^0-9]/g, '').slice(0, 24);
}

export function normalizeAccounts(raw: unknown): ManualAccount[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const accounts: ManualAccount[] = [];

  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const source = item as Record<string, unknown>;
    const method = String(source.method ?? '').toUpperCase();
    if (!isManualMethod(method)) continue;

    const number = cleanAccountNumber(source.number);
    if (number.length < 6) continue;

    // Two accounts with the same method and number are the same account.
    const key = `${method}:${number}`;
    if (seen.has(key)) continue;
    seen.add(key);

    accounts.push({
      id: String(source.id ?? '').slice(0, 60) || `${method.toLowerCase()}-${number}`,
      method,
      number,
      name: String(source.name ?? '').trim().slice(0, 80),
      // Old saved lists had no flag, so they stay on.
      enabled: source.enabled !== false
    });

    if (accounts.length >= 12) break;
  }

  return accounts;
}

// Stored list first. Old rows only have the single Telebirr field, so keep
// that working. With nothing stored, show the operator's numbers.
export function manualAccountsOf(settings: any): ManualAccount[] {
  const stored = normalizeAccounts(settings?.manualPaymentAccounts);
  if (stored.length > 0) return stored;

  const legacyPhone = cleanAccountNumber(settings?.manualPaymentPhone);
  if (legacyPhone.length >= 6) {
    return [
      {
        id: 'legacy-telebirr',
        method: 'TELEBIRR',
        number: legacyPhone,
        name: String(settings?.manualPaymentName ?? '').trim().slice(0, 80),
        enabled: true
      }
    ];
  }

  return DEFAULT_MANUAL_ACCOUNTS;
}

// The accounts players may actually pay right now.
export function enabledAccountsOf(settings: any): ManualAccount[] {
  return manualAccountsOf(settings).filter((account) => account.enabled);
}

export function manualModeReady(settings: any): boolean {
  return enabledAccountsOf(settings).length > 0;
}

// A short label for messages, for example "Telebirr 093…0707".
export function maskAccountNumber(number: string): string {
  const digits = cleanAccountNumber(number);
  if (digits.length <= 4) return digits;
  return `${digits.slice(0, 3)}…${digits.slice(-4)}`;
}
