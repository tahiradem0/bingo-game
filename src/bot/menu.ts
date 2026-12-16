// Telegram bot menu: button labels, keyboards and message texts.

import type { InlineKeyboardMarkup, ReplyKeyboardMarkup } from 'telegraf/types';
import { config } from '../config';

export const BTN_PLAY = '🎮 Play Game';
export const BTN_DEPOSIT = '💰 Deposit';
export const BTN_WITHDRAW = '💸 Withdraw';
export const BTN_BALANCE = '💳 Balance';
export const BTN_SUPPORT = '🛎 Support';
export const BTN_INSTRUCTIONS = '📖 Instructions';
export const BTN_INVITE = '🎁 Invite Friends';

export function money(value: unknown): string {
  return Number(value || 0).toFixed(2);
}

export function appUrl(): string {
  return (config.miniAppUrl || config.frontendUrl || '').trim().replace(/\/$/, '');
}

export function supportUrl(): string {
  return (process.env.SUPPORT_URL || 'https://t.me/relaxbingo0_bot').trim();
}

export function isManualMode(settings: any): boolean {
  return String(settings?.paymentMode || '').toUpperCase() === 'MANUAL';
}

// Inline "open the game" button for messages.
export function playInlineKeyboard(text = '🎮 Play Relax Bingo'): InlineKeyboardMarkup | undefined {
  const url = appUrl();
  if (!url) return undefined;
  if (url.startsWith('https://')) {
    return { inline_keyboard: [[{ text, web_app: { url } }]] };
  }
  return { inline_keyboard: [[{ text, url }]] };
}

// Persistent menu shown under the message box, like the reference bot.
export function mainMenuKeyboard(): ReplyKeyboardMarkup {
  const url = appUrl();
  const playButton =
    url && url.startsWith('https://')
      ? { text: BTN_PLAY, web_app: { url } }
      : { text: BTN_PLAY };

  return {
    keyboard: [
      [playButton],
      [{ text: BTN_DEPOSIT }, { text: BTN_WITHDRAW }],
      [{ text: BTN_BALANCE }],
      [{ text: BTN_SUPPORT }, { text: BTN_INSTRUCTIONS }],
      [{ text: BTN_INVITE }]
    ],
    resize_keyboard: true,
    is_persistent: true
  };
}

export function cancelKeyboard(): InlineKeyboardMarkup {
  return { inline_keyboard: [[{ text: '✖ Cancel', callback_data: 'flow:cancel' }]] };
}

export function balanceText(user: any): string {
  const bonus = Number(user?.welcomeBonus || 0);
  const deposit = Number(user?.depositBalance || 0);
  const winning = Number(user?.winningBalance || 0);
  const total = bonus + deposit + winning;
  return (
    '💳 Your balance\n\n' +
    `🎁 Bonus: ${money(bonus)} ETB\n` +
    `💰 Deposit: ${money(deposit)} ETB\n` +
    `🏆 Winning: ${money(winning)} ETB\n\n` +
    `💵 Total: ${money(total)} ETB\n` +
    `🎮 Games played: ${Number(user?.gamesPlayed || 0)}`
  );
}

export function balanceKeyboard(): InlineKeyboardMarkup {
  return { inline_keyboard: [[{ text: '🔄 Refresh', callback_data: 'bal:refresh' }]] };
}

export function instructionsText(settings: any): string {
  const cardPrice = money(settings?.cardPrice ?? 10);
  const minDeposit = money(settings?.depositMin ?? 10);
  const maxDeposit = money(settings?.depositMax ?? 10000);
  const minWithdrawal = money(settings?.minWithdrawal ?? 50);
  const minGames = Number(settings?.minGamesPlayed ?? 5);
  const welcome = money(settings?.welcomeBonus ?? 10);

  return (
    '📖 Instructions\n\n' +
    '🎮 How to play\n' +
    `1. Tap Play Game to open Relax Bingo.\n` +
    `2. Choose a card. Each card costs ${cardPrice} ETB.\n` +
    '3. Wait for the round to start and mark your numbers.\n' +
    '4. The game marks numbers for you. Tap BINGO when you complete a line.\n\n' +
    '💰 How to deposit\n' +
    `1. Tap Deposit and enter the amount (${minDeposit} - ${maxDeposit} ETB).\n` +
    '2. Choose Telebirr or your bank and send the exact amount to the account shown.\n' +
    '3. Send the receipt link, transaction number, or the full SMS to this bot.\n' +
    '4. We check the receipt and message you when it is confirmed.\n\n' +
    '💸 How to withdraw\n' +
    '1. Tap Withdraw and send the Telebirr phone number.\n' +
    '2. Enter the amount.\n' +
    `3. You can withdraw from ${minWithdrawal} ETB after ${minGames} finished games.\n` +
    '4. An admin reviews the request and sends the money to your Telebirr.\n\n' +
    `🎁 New players get a ${welcome} ETB welcome bonus.`
  );
}

export function supportText(settings: any): string {
  const note = String(settings?.manualPaymentNote || '').trim();
  return (
    '🛎 Support\n\n' +
    'Need help with a deposit, withdrawal, or your balance?\n' +
    'Tap the button below and send your message. Tell us your transaction number so we can find it fast.' +
    (note ? `\n\n📌 ${note}` : '')
  );
}
