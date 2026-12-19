// Telegram bot menu: button labels, keyboards and message texts (Amharic).

import type { InlineKeyboardMarkup, ReplyKeyboardMarkup } from 'telegraf/types';
import { config } from '../config';
import { signSession } from '../session';
import { supportLinkOf } from '../services/adminNotify';
import { roomsOf } from '../rooms';

export const BTN_PLAY = '🎮 ተጫወት';
export const BTN_DEPOSIT = '💰 ገንዘብ ማስገባት';
export const BTN_WITHDRAW = '💸 ገንዘብ ማውጣት';
export const BTN_BALANCE = '💳 ቀሪ ሂሳብ';
export const BTN_SUPPORT = '🛎 ድጋፍ';
export const BTN_INSTRUCTIONS = '📖 መመሪያ';
export const BTN_INVITE = '🎁 ጓደኛ ጋብዝ';
export const BTN_SHARE_CONTACT = '📱 የቴሌግራም መረጃዎን ያጋሩ';

export function money(value: unknown): string {
  return Number(value || 0).toFixed(2);
}

export function appUrl(): string {
  return (config.miniAppUrl || config.frontendUrl || '').trim().replace(/\/$/, '');
}

export function supportUrl(settings?: any): string {
  return supportLinkOf(settings);
}

export function isManualMode(settings: any): boolean {
  return String(settings?.paymentMode || '').toUpperCase() === 'MANUAL';
}

// The Mini App link for one player. A signed token in the URL lets the app
// sign in even when the Telegram client opens the link without initData.
export function userAppUrl(telegramId?: string | number | null): string {
  const base = appUrl();
  if (!base) return '';
  const id = String(telegramId ?? '').trim();
  const token = id ? signSession(id, config.playLinkTtlSeconds) : null;
  if (!token) return base;
  try {
    const url = new URL(base);
    url.searchParams.set('auth', token);
    return url.toString();
  } catch {
    const sep = base.includes('?') ? '&' : '?';
    return `${base}${sep}auth=${encodeURIComponent(token)}`;
  }
}

// Inline "open the game" button for messages.
export function playInlineKeyboard(
  text = '🎮 Relax Bingoን ይክፈቱ',
  telegramId?: string | number | null
): InlineKeyboardMarkup | undefined {
  const url = userAppUrl(telegramId);
  if (!url) return undefined;
  if (url.startsWith('https://')) {
    return { inline_keyboard: [[{ text, web_app: { url } }]] };
  }
  return { inline_keyboard: [[{ text, url }]] };
}

// Persistent menu shown under the message box. When the player has no saved
// phone yet, the "share Telegram info" button asks Telegram for the contact.
export function mainMenuKeyboard(
  options: { askContact?: boolean; telegramId?: string | number | null } = {}
): ReplyKeyboardMarkup {
  const url = appUrl();
  const userUrl = userAppUrl(options.telegramId);
  const playButton =
    url && url.startsWith('https://')
      ? { text: BTN_PLAY, web_app: { url: userUrl } }
      : { text: BTN_PLAY };

  const rows: any[] = [
    [playButton],
    [{ text: BTN_DEPOSIT }, { text: BTN_WITHDRAW }],
    [{ text: BTN_BALANCE }],
    [{ text: BTN_SUPPORT }, { text: BTN_INSTRUCTIONS }],
    [{ text: BTN_INVITE }]
  ];
  if (options.askContact) {
    rows.unshift([{ text: BTN_SHARE_CONTACT, request_contact: true }]);
  }

  return {
    keyboard: rows,
    resize_keyboard: true,
    is_persistent: true
  };
}

export function cancelKeyboard(): InlineKeyboardMarkup {
  return { inline_keyboard: [[{ text: '✖ ሰርዝ', callback_data: 'flow:cancel' }]] };
}

export function balanceText(user: any): string {
  const bonus = Number(user?.welcomeBonus || 0);
  const deposit = Number(user?.depositBalance || 0);
  const winning = Number(user?.winningBalance || 0);
  const total = bonus + deposit + winning;
  return (
    '💳 የእርስዎ ቀሪ ሂሳብ\n\n' +
    `🎁 ጉርሻ: ${money(bonus)} ብር\n` +
    `💰 ተቀማጭ: ${money(deposit)} ብር\n` +
    `🏆 ያሸነፉት: ${money(winning)} ብር\n\n` +
    `💵 ጠቅላላ: ${money(total)} ብር\n` +
    `🎮 የተጫወቱት ዙር: ${Number(user?.gamesPlayed || 0)}`
  );
}

export function balanceKeyboard(): InlineKeyboardMarkup {
  return { inline_keyboard: [[{ text: '🔄 አድስ', callback_data: 'bal:refresh' }]] };
}

export function instructionsText(settings: any): string {
  const roomList = roomsOf(settings)
    .map((room) => `${room.name} (${money(room.price)} ብር)`)
    .join(', ');
  const minDeposit = money(settings?.depositMin ?? 10);
  const maxDeposit = money(settings?.depositMax ?? 10000);
  const minWithdrawal = money(settings?.minWithdrawal ?? 50);
  const minGames = Number(settings?.minGamesPlayed ?? 5);
  const welcome = money(settings?.welcomeBonus ?? 10);

  return (
    '📖 መመሪያ\n\n' +
    '🎮 እንዴት መጫወት ይቻላል\n' +
    '1. «ተጫወት» የሚለውን ቁልፍ ተጭነው Relax Bingoን ይክፈቱ።\n' +
    `2. የጨዋታ ክፍል ይምረጡ፤ ክፍሎቹ፦ ${roomList}። ከዚያ ካርድ ይምረጡ።\n` +
    '3. ዙሩ እስኪጀመር ይጠብቁ፤ ቁጥሮች ሲጠሩ በካርድዎ ላይ ምልክት ይደረግበታል።\n' +
    '4. መስመር ሲሞላ «BINGO» ብለው ያረጋግጡ።\n\n' +
    '💰 እንዴት ገንዘብ ማስገባት ይቻላል\n' +
    `1. «ገንዘብ ማስገባት» ተጭነው መጠኑን ያስገቡ (${minDeposit} - ${maxDeposit} ብር)።\n` +
    '2. ቴሌብር ወይም ባንክ ይምረጡ፤ የሚታየውን ቁጥር ትክክለኛውን መጠን ይክፈሉ።\n' +
    '3. የክፍያ ደረሰብ ማገናኛውን፣ የግብይት ቁጥሩን ወይም ሙሉ መልእክቱን ወደዚህ ቦት ይላኩ።\n' +
    '4. ደረሰቡን እንመረምራለን፤ ሲረጋገጥ እናሳውቅዎታል።\n\n' +
    '💸 እንዴት ገንዘብ ማውጣት ይቻላል\n' +
    '1. «ገንዘብ ማውጣት» ተጭነው የቴሌብር ስልክ ቁጥርዎን ይላኩ።\n' +
    '2. የሚያወጡትን መጠን ያስገቡ።\n' +
    `3. ከ${minGames} ዙሮች በኋላ ከ${minWithdrawal} ብር ጀምሮ ማውጣት ይችላሉ።\n` +
    '4. አስተዳዳሪው ጥያቄውን ያረጋግጥና ገንዘቡን ወደ ቴሌብርዎ ይልካል።\n\n' +
    `🎁 አዲስ ተጫዋቾች ${welcome} ብር የእንኳን ደህና መጡ ጉርሻ ያገኛሉ።\n` +
    '🤝 ጓደኛ ጋብዘውም ጉርሻ ያግኙ።'
  );
}

export function supportText(settings: any): string {
  const note = String(settings?.manualPaymentNote || '').trim();
  return (
    '🛎 ድጋፍ\n\n' +
    'ስለ ተቀማጭ፣ ወጪ ወይም ሂሳብዎ እርዳታ ይፈልጋሉ?\n' +
    'ከታች ያለውን ቁልፍ ተጭነው መልእክትዎን ይላኩ። የግብይት ቁጥርዎንም ይንገሩን።' +
    (note ? `\n\n📌 ${note}` : '')
  );
}
