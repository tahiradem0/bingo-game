// Shared helpers for admin Telegram notifications and the support link.

import { config } from '../config';

// Admin Telegram IDs come from the super admin settings first. The env value
// ADMIN_TELEGRAM_IDS is the fallback for older deployments.
export function adminTelegramIdsOf(settings: any): string[] {
  const stored = String(settings?.adminTelegramIds ?? '').trim();
  const list = (stored || config.adminTelegramIds.join(','))
    .split(/[\s,]+/)
    .map((value) => value.trim())
    .filter(Boolean);
  return Array.from(new Set(list));
}

// Support / contact agent link. The admin sets the Telegram username in the
// admin panel; the env SUPPORT_URL is the fallback.
export function supportLinkOf(settings: any): string {
  const username = String(settings?.contactAgentUsername ?? '')
    .trim()
    .replace(/^@/, '');
  if (username) return `https://t.me/${username}`;
  return (process.env.SUPPORT_URL || 'https://t.me/relaxbingo0_bot').trim();
}
