import type { InlineKeyboardMarkup } from 'telegraf/types';
import { config } from '../config';

/**
 * The public link that opens the game. MINI_APP_URL wins over FRONTEND_URL,
 * because Telegram only accepts HTTPS for Mini App buttons.
 */
export function miniAppUrl(): string {
  const url = (config.miniAppUrl || config.frontendUrl || '').trim().replace(/\/$/, '');
  return url;
}

/**
 * A single "start the game" button for promo messages.
 * Empty button text or a missing link gives no keyboard.
 */
export function promoKeyboard(buttonText?: string): InlineKeyboardMarkup | undefined {
  const text = (buttonText || '').replace(/\s+/g, ' ').trim();
  const url = miniAppUrl();
  if (!text || !url) return undefined;

  // https → native Mini App button; http (local/dev) → normal link button.
  if (url.startsWith('https://')) {
    return { inline_keyboard: [[{ text, web_app: { url } }]] };
  }
  return { inline_keyboard: [[{ text, url }]] };
}

/** Button text used by the daily automatic advert. */
export const DEFAULT_PROMO_BUTTON = '▶ Play Now';
