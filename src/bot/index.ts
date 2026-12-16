import crypto from 'crypto';
import { Telegraf } from 'telegraf';
import { prisma } from '../db';
import { config } from '../config';
import { getSettings } from '../game/engine';
import { enabledAccountsOf, manualAccountsOf, METHOD_LABELS, type ManualAccount } from '../paymentAccounts';
import { extractReference, extractReceiptUrl, isValidReference } from '../services/receiptVerifier';
import { runManualVerification } from '../services/manualDeposit';
import { requestWithdrawal, WithdrawalError } from '../services/withdrawals';
import {
  BTN_BALANCE,
  BTN_DEPOSIT,
  BTN_INSTRUCTIONS,
  BTN_INVITE,
  BTN_PLAY,
  BTN_SUPPORT,
  BTN_WITHDRAW,
  appUrl,
  balanceKeyboard,
  balanceText,
  cancelKeyboard,
  instructionsText,
  isManualMode,
  mainMenuKeyboard,
  money,
  playInlineKeyboard,
  supportText,
  supportUrl
} from './menu';

// Simple per-user conversation state for the bot flows. It lives in memory,
// which is enough for one server process; a restart only cancels a half-typed
// deposit, never a saved payment.
type SessionState =
  | { step: 'deposit_amount' }
  | { step: 'deposit_account'; amount: number }
  | { step: 'deposit_paid'; amount: number; accountId: string }
  | { step: 'deposit_phone'; amount: number; accountId: string }
  | { step: 'deposit_receipt'; amount: number; accountId: string; phone: string }
  | { step: 'withdraw_phone' }
  | { step: 'withdraw_amount'; phone: string };

const SESSION_TTL_MS = 15 * 60 * 1000;
const sessions = new Map<string, { state: SessionState; at: number }>();

// Cap receipt attempts per player, like the Mini App deposit route.
const ATTEMPT_WINDOW_MS = 10 * 60 * 1000;
const ATTEMPT_LIMIT = 8;
const attempts = new Map<string, { count: number; resetAt: number }>();

function takeAttempt(telegramId: string): boolean {
  const now = Date.now();
  if (attempts.size > 2000) {
    for (const [key, entry] of attempts) {
      if (entry.resetAt <= now) attempts.delete(key);
    }
  }
  const entry = attempts.get(telegramId);
  if (!entry || entry.resetAt <= now) {
    attempts.set(telegramId, { count: 1, resetAt: now + ATTEMPT_WINDOW_MS });
    return true;
  }
  if (entry.count >= ATTEMPT_LIMIT) return false;
  entry.count += 1;
  return true;
}

function setSession(telegramId: string, state: SessionState) {
  sessions.set(telegramId, { state, at: Date.now() });
}

function getSession(telegramId: string): SessionState | null {
  const entry = sessions.get(telegramId);
  if (!entry) return null;
  if (Date.now() - entry.at > SESSION_TTL_MS) {
    sessions.delete(telegramId);
    return null;
  }
  return entry.state;
}

function clearSession(telegramId: string) {
  sessions.delete(telegramId);
}

function makeReference(prefix: string): string {
  return `${prefix}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
}

async function ensureUser(ctx: any) {
  const from = ctx.from!;
  const telegramId = from.id.toString();
  const settings = await prisma.settings.findUnique({ where: { id: 'singleton' } });

  const existingUser = await prisma.user.findUnique({ where: { telegramId } });
  let user = await prisma.user.upsert({
    where: { telegramId },
    update: { username: from.username, firstName: from.first_name, lastName: from.last_name },
    create: {
      telegramId,
      username: from.username,
      firstName: from.first_name,
      lastName: from.last_name,
      welcomeBonus: settings?.welcomeBonus ?? 10,
      referralCode: crypto.randomBytes(4).toString('hex')
    }
  });

  if (!existingUser) {
    const welcomeAmount = Math.max(0, Number(settings?.welcomeBonus ?? 10));
    if (welcomeAmount > 0) {
      await prisma.transaction
        .create({
          data: {
            userId: user.id,
            amount: welcomeAmount,
            type: 'BONUS',
            status: 'COMPLETED',
            reference: makeReference('WELCOME'),
            metadata: { source: 'welcome' }
          }
        })
        .catch(() => undefined);
    }
  }

  if (!user.referralCode) {
    user = await prisma.user
      .update({ where: { id: user.id }, data: { referralCode: crypto.randomBytes(4).toString('hex') } })
      .catch(() => user);
  }

  // A /start ref_<code> payload attaches the new player to their referrer.
  const payload = String((ctx as any).startPayload || '').trim();
  const refCode = payload.replace(/^ref[_-]?/i, '');
  if (refCode && !user.referredById) {
    const referrer = await prisma.user.findUnique({
      where: { referralCode: refCode },
      select: { id: true }
    });
    if (referrer && referrer.id !== user.id) {
      const completedDeposits = await prisma.transaction.count({
        where: { userId: user.id, type: 'DEPOSIT', status: 'COMPLETED' }
      });
      if (completedDeposits === 0) {
        user = await prisma.user
          .update({ where: { id: user.id }, data: { referredById: referrer.id } })
          .catch(() => user);
      }
    }
  }

  return { user, existingUser, settings };
}

async function sendBalance(ctx: any) {
  const from = ctx.from!;
  const user = await prisma.user.findUnique({ where: { telegramId: from.id.toString() } });
  if (!user) {
    await ctx.reply('Please send /start first to open your account.');
    return;
  }
  await ctx.reply(balanceText(user), { reply_markup: balanceKeyboard() });
}

async function sendInstructions(ctx: any) {
  const settings = await getSettings();
  const keyboard = playInlineKeyboard();
  await ctx.reply(instructionsText(settings), keyboard ? { reply_markup: keyboard } : undefined);
}

async function sendSupport(ctx: any) {
  const settings = await getSettings();
  await ctx.reply(supportText(settings), {
    reply_markup: { inline_keyboard: [[{ text: '🛎 Contact support', url: supportUrl() }]] }
  });
}

async function sendInvite(ctx: any) {
  const from = ctx.from!;
  const user = await prisma.user.findUnique({ where: { telegramId: from.id.toString() } });
  if (!user) {
    await ctx.reply('Please send /start first to open your account.');
    return;
  }
  const code = user.referralCode || '';
  const botUsername = String((ctx.botInfo && ctx.botInfo.username) || '');
  const link = botUsername && code ? `https://t.me/${botUsername}?start=ref_${code}` : '';
  const settings = await getSettings();
  const bonus = money(settings?.referralBonus ?? 20);
  const text =
    '🎁 Invite Friends\n\n' +
    `Invite your friends to Relax Bingo. When a friend joins with your link and deposits, you earn ${bonus} ETB.\n\n` +
    (link ? `Your invite link:\n${link}` : 'Your invite link is not ready yet. Try again in a moment.');
  const shareUrl = link
    ? `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent('Play Relax Bingo with me!')}`
    : '';
  const keyboard = shareUrl ? { inline_keyboard: [[{ text: '📤 Share invite link', url: shareUrl }]] } : undefined;
  await ctx.reply(text, keyboard ? { reply_markup: keyboard } : undefined);
}

// ── Deposit flow ─────────────────────────────────────────────────────────────

async function startDeposit(ctx: any) {
  const from = ctx.from!;
  const settings = await getSettings();
  if (!isManualMode(settings)) {
    const keyboard = playInlineKeyboard('🎮 Open game to deposit');
    await ctx.reply('Card deposits open in the game. Tap the button below to add funds.', {
      ...(keyboard ? { reply_markup: keyboard } : {})
    });
    return;
  }

  const accounts = enabledAccountsOf(settings);
  if (accounts.length === 0) {
    await ctx.reply('Deposits are paused right now. Please contact support.');
    return;
  }

  await ensureUser(ctx);

  const min = Math.max(0, Number(settings?.depositMin ?? 10));
  const max = Math.max(min, Number(settings?.depositMax ?? 10000));
  setSession(from.id.toString(), { step: 'deposit_amount' });
  await ctx.reply(
    `💰 Deposit\n\nEnter the amount you want to deposit (${money(min)} - ${money(max)} ETB).\n` +
      'Send the amount as a number, for example 50.',
    { reply_markup: cancelKeyboard() }
  );
}

async function sendPaymentDetails(ctx: any, amount: number, account: ManualAccount) {
  const settings = await getSettings();
  const note = String(settings?.manualPaymentNote || '').trim();
  const method = METHOD_LABELS[account.method] || account.method;
  const text =
    '💳 Payment details\n\n' +
    `Amount to pay: ${money(amount)} ETB\n` +
    `Payment method: ${method}\n` +
    `Account number: ${account.number}\n` +
    (account.name ? `Account name: ${account.name}\n` : '') +
    '\n⚠ Send payment only to the account number above. Sending money to a different account can lose your funds.\n\n' +
    (note ? `${note}\n\n` : '') +
    "After you pay, tap \"I've Paid\" and send the receipt link, transaction number, or the full SMS.";

  setSession(ctx.from!.id.toString(), { step: 'deposit_paid', amount, accountId: account.id });
  await ctx.reply(text, {
    reply_markup: {
      inline_keyboard: [
        [{ text: "✓ I've Paid", callback_data: 'dep:paid' }],
        [{ text: '✖ Cancel', callback_data: 'flow:cancel' }]
      ]
    }
  });
}

async function askReceiptOrPhone(ctx: any, amount: number, accountId: string) {
  const from = ctx.from!;
  const user = await prisma.user.findUnique({ where: { telegramId: from.id.toString() } });
  const savedPhone = String(user?.phoneNumber || '').replace(/\D/g, '');
  if (savedPhone.length >= 9) {
    setSession(from.id.toString(), { step: 'deposit_receipt', amount, accountId, phone: savedPhone });
    await ctx.reply(
      '🧾 Send the receipt now.\n\nPaste the payment receipt link, the transaction number, or the full SMS from Telebirr or your bank.',
      { reply_markup: cancelKeyboard() }
    );
    return;
  }

  setSession(from.id.toString(), { step: 'deposit_phone', amount, accountId });
  await ctx.reply(
    '📱 Enter the phone number you paid with (the Telebirr number that sent the money).\nExample: 0912345678',
    { reply_markup: cancelKeyboard() }
  );
}

async function submitManualDeposit(
  ctx: any,
  state: { amount: number; accountId: string; phone: string },
  rawText: string
) {
  const from = ctx.from!;
  const telegramId = from.id.toString();
  const user = await prisma.user.findUnique({ where: { telegramId } });
  if (!user) {
    await ctx.reply('Please send /start first to open your account.');
    return;
  }

  if (!takeAttempt(telegramId)) {
    await ctx.reply('Too many payment checks. Wait a few minutes and try again.');
    return;
  }

  const settings = await getSettings();
  const accounts = manualAccountsOf(settings).filter((item) => item.enabled);
  const account = accounts.find((item) => item.id === state.accountId);
  if (!account) {
    await ctx.reply('This payment method is no longer available. Tap Deposit to start again.');
    return;
  }

  const proofText = rawText.trim().slice(0, 600);
  const rawProofRef = extractReference(account.method, proofText) || '';
  const proofRef = /^v2-/i.test(rawProofRef) ? `v2-${rawProofRef.slice(3)}` : rawProofRef.toUpperCase();

  if (!proofRef || !isValidReference(account.method, proofRef)) {
    await ctx.reply(
      `Could not read this receipt. Paste the ${METHOD_LABELS[account.method]} link or number again.`,
      { reply_markup: cancelKeyboard() }
    );
    return;
  }

  const proofUrl = extractReceiptUrl(proofText) || null;

  const usedRef = await prisma.transaction.findFirst({
    where: { proofRef, status: { in: ['PENDING', 'COMPLETED'] } },
    select: { id: true }
  });
  if (usedRef) {
    await ctx.reply('This transaction number was already used.');
    return;
  }

  const txRef = makeReference('TX');
  const metadata = {
    method: 'manual',
    payMethod: account.method,
    accountNumber: account.number,
    accountName: account.name,
    payerPhone: state.phone,
    proofText: proofText || null,
    autoCheck: 'PENDING',
    autoReason: 'Waiting for the automatic receipt check',
    verifyAttempts: 0,
    source: 'bot'
  };

  let depositId: string | null = null;
  try {
    const created = await prisma.transaction.create({
      data: {
        userId: user.id,
        amount: state.amount,
        type: 'DEPOSIT',
        status: 'PENDING',
        reference: txRef,
        paymentMethod: 'MANUAL',
        proofRef,
        proofUrl,
        metadata
      },
      select: { id: true }
    });
    depositId = created.id;
  } catch (error: any) {
    if (error?.code === 'P2002') {
      await ctx.reply('This transaction number was already used.');
      return;
    }
    throw error;
  }

  clearSession(telegramId);

  await ctx.reply(`🧾 Payment received. Checking your receipt.\n\nWe will message you when the ${money(state.amount)} ETB deposit is confirmed.`);

  void runManualVerification(depositId).catch((error) =>
    console.error('[bot] background receipt check failed:', error?.message || error)
  );

  if (config.adminTelegramIds.length > 0) {
    const notice = [
      '💳 New manual deposit',
      `Amount: ${state.amount.toFixed(2)} ETB`,
      `Account: ${account.method} ${account.number}`,
      `Payer number: ${state.phone}`,
      `Transaction: ${proofRef}`,
      proofUrl ? `Receipt: ${proofUrl}` : '',
      `Player: ${user.username ? '@' + user.username : user.firstName || user.id}`
    ]
      .filter(Boolean)
      .join('\n');
    for (const adminId of config.adminTelegramIds) {
      ctx.telegram.sendMessage(adminId, notice).catch(() => undefined);
    }
  }
}

// ── Withdraw flow ────────────────────────────────────────────────────────────

async function startWithdraw(ctx: any) {
  const from = ctx.from!;
  await ensureUser(ctx);
  const settings = await getSettings();
  const min = money(settings?.minWithdrawal ?? 50);
  const minGames = Number(settings?.minGamesPlayed ?? 5);
  setSession(from.id.toString(), { step: 'withdraw_phone' });
  await ctx.reply(
    '💸 Withdraw\n\n' +
      `Minimum withdrawal: ${min} ETB\n` +
      `You must finish at least ${minGames} games before withdrawing.\n\n` +
      'Enter the Telebirr phone number that will receive the money.\nExample: 0912345678',
    { reply_markup: cancelKeyboard() }
  );
}

function parseAmount(text: string): number | null {
  const cleaned = text.replace(/,/g, '').trim();
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return null;
  const value = Number(cleaned);
  return Number.isFinite(value) ? Math.round(value * 100) / 100 : null;
}

// ── Setup ────────────────────────────────────────────────────────────────────

type Handler = (ctx: any) => Promise<void>;

function safe(handler: Handler): Handler {
  return async (ctx) => {
    try {
      await handler(ctx);
    } catch (error) {
      console.error('[bot] handler failed:', error);
      await ctx.reply('Something went wrong. Please try again.').catch(() => undefined);
    }
  };
}

export const setupBot = (bot: Telegraf) => {
  bot.telegram
    .setMyCommands([
      { command: 'start', description: 'Open Relax Bingo' },
      { command: 'deposit', description: 'Add money' },
      { command: 'withdraw', description: 'Cash out' },
      { command: 'balance', description: 'Check your balance' },
      { command: 'instructions', description: 'How to play' },
      { command: 'support', description: 'Contact support' },
      { command: 'invite', description: 'Invite friends' }
    ])
    .catch(() => undefined);

  const start = safe(async (ctx) => {
    const { existingUser } = await ensureUser(ctx);
    const url = appUrl();
    if (!url) {
      await ctx.reply('The game link is not configured yet. Please try again later.');
      return;
    }
    const firstName = ctx.from?.first_name || 'Player';
    const settings = await getSettings();
    const bonus = money(settings?.welcomeBonus ?? 10);
    const messageText = existingUser
      ? `Welcome back to Relax Bingo, ${firstName}! 🎉\n\nUse the menu below to play, deposit, withdraw, or check your balance.`
      : `Welcome to Relax Bingo, ${firstName}! 🎉\n\nYou received a ${bonus} ETB welcome bonus. Use the menu below to play, deposit, withdraw, or check your balance.`;
    await ctx.reply(messageText, { reply_markup: mainMenuKeyboard() });
  });

  bot.start(start);
  bot.command('deposit', safe(startDeposit));
  bot.command('withdraw', safe(startWithdraw));
  bot.command('balance', safe(sendBalance));
  bot.command('instructions', safe(sendInstructions));
  bot.command('support', safe(sendSupport));
  bot.command('invite', safe(sendInvite));

  bot.hears(BTN_PLAY, safe(async (ctx) => {
    const url = appUrl();
    if (!url) {
      await ctx.reply('The game link is not configured yet. Please try again later.');
      return;
    }
    await ctx.reply('Tap the button below to open Relax Bingo.', {
      reply_markup: playInlineKeyboard() || { inline_keyboard: [[{ text: '🎮 Play Relax Bingo', url }]] }
    });
  }));
  bot.hears(BTN_DEPOSIT, safe(startDeposit));
  bot.hears(BTN_WITHDRAW, safe(startWithdraw));
  bot.hears(BTN_BALANCE, safe(sendBalance));
  bot.hears(BTN_SUPPORT, safe(sendSupport));
  bot.hears(BTN_INSTRUCTIONS, safe(sendInstructions));
  bot.hears(BTN_INVITE, safe(sendInvite));

  // Inline button callbacks.
  bot.action(/^dep:acc:(\d+)$/, safe(async (ctx) => {
    const telegramId = ctx.from.id.toString();
    const state = getSession(telegramId);
    if (!state || state.step !== 'deposit_account') {
      await ctx.answerCbQuery('This request expired. Tap Deposit to start again.');
      return;
    }
    const accounts = enabledAccountsOf(await getSettings());
    const account = accounts[Number((ctx.match as RegExpMatchArray)[1])];
    if (!account) {
      await ctx.answerCbQuery('This payment method is not available.');
      return;
    }
    await ctx.answerCbQuery();
    await ctx.editMessageReplyMarkup(undefined).catch(() => undefined);
    await sendPaymentDetails(ctx, state.amount, account);
  }));

  bot.action('dep:paid', safe(async (ctx) => {
    const telegramId = ctx.from.id.toString();
    const state = getSession(telegramId);
    if (!state || state.step !== 'deposit_paid') {
      await ctx.answerCbQuery('This payment request expired. Tap Deposit to start again.');
      return;
    }
    await ctx.answerCbQuery();
    await ctx.editMessageReplyMarkup(undefined).catch(() => undefined);
    await askReceiptOrPhone(ctx, state.amount, state.accountId);
  }));

  bot.action('flow:cancel', safe(async (ctx) => {
    clearSession(ctx.from.id.toString());
    await ctx.answerCbQuery('Cancelled.');
    await ctx.editMessageReplyMarkup(undefined).catch(() => undefined);
    await ctx.reply('Cancelled. Use the menu to start again.');
  }));

  bot.action('bal:refresh', safe(async (ctx) => {
    const user = await prisma.user.findUnique({ where: { telegramId: ctx.from.id.toString() } });
    await ctx.answerCbQuery('Updated.');
    if (!user) return;
    await ctx
      .editMessageText(balanceText(user), { reply_markup: balanceKeyboard() })
      .catch(() => undefined);
  }));

  // Free-text messages are used by the step-by-step flows.
  bot.on('text', safe(async (ctx) => {
    const telegramId = ctx.from.id.toString();
    const state = getSession(telegramId);
    if (!state) {
      await ctx.reply('Use the menu below to play, deposit, withdraw, or check your balance.');
      return;
    }

    const text = ctx.message.text.trim();

    if (state.step === 'deposit_amount') {
      const settings = await getSettings();
      const min = Math.max(0, Number(settings?.depositMin ?? 10));
      const max = Math.max(min, Number(settings?.depositMax ?? 10000));
      const amount = parseAmount(text);
      if (amount === null || amount < min || amount > max) {
        await ctx.reply(`Enter an amount between ${money(min)} and ${money(max)} ETB, for example 50.`, {
          reply_markup: cancelKeyboard()
        });
        return;
      }

      const accounts = enabledAccountsOf(settings);
      if (accounts.length === 0) {
        clearSession(telegramId);
        await ctx.reply('Deposits are paused right now. Please contact support.');
        return;
      }
      const single = accounts.length === 1 ? accounts[0] : null;
      if (single) {
        await sendPaymentDetails(ctx, amount, single);
        return;
      }

      setSession(telegramId, { step: 'deposit_account', amount });
      await ctx.reply('Choose a payment method:', {
        reply_markup: {
          inline_keyboard: [
            ...accounts.map((account, index) => [
              {
                text: `${METHOD_LABELS[account.method] || account.method} · ${account.number}`,
                callback_data: `dep:acc:${index}`
              }
            ]),
            [{ text: '✖ Cancel', callback_data: 'flow:cancel' }]
          ]
        }
      });
      return;
    }

    if (state.step === 'deposit_phone') {
      const digits = text.replace(/[^0-9]/g, '');
      if (digits.length < 9 || digits.length > 15) {
        await ctx.reply('Enter a valid phone number, for example 0912345678.', {
          reply_markup: cancelKeyboard()
        });
        return;
      }
      setSession(telegramId, {
        step: 'deposit_receipt',
        amount: state.amount,
        accountId: state.accountId,
        phone: digits
      });
      await ctx.reply(
        '🧾 Send the receipt now.\n\nPaste the payment receipt link, the transaction number, or the full SMS from Telebirr or your bank.',
        { reply_markup: cancelKeyboard() }
      );
      return;
    }

    if (state.step === 'deposit_receipt') {
      await submitManualDeposit(ctx, state, text);
      return;
    }

    if (state.step === 'withdraw_phone') {
      const digits = text.replace(/[^0-9]/g, '');
      if (digits.length < 9 || digits.length > 15) {
        await ctx.reply('Enter a valid Telebirr phone number, for example 0912345678.', {
          reply_markup: cancelKeyboard()
        });
        return;
      }
      const settings = await getSettings();
      const min = money(settings?.minWithdrawal ?? 50);
      setSession(telegramId, { step: 'withdraw_amount', phone: digits });
      await ctx.reply(`Enter the amount you want to withdraw (minimum ${min} ETB).`, {
        reply_markup: cancelKeyboard()
      });
      return;
    }

    if (state.step === 'withdraw_amount') {
      const amount = parseAmount(text);
      if (amount === null || amount <= 0) {
        await ctx.reply('Enter a valid amount, for example 100.', { reply_markup: cancelKeyboard() });
        return;
      }
      try {
        const fullName = [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(' ');
        const result = await requestWithdrawal(telegramId, {
          amount,
          phoneNumber: state.phone,
          fullName
        });
        clearSession(telegramId);
        await ctx.reply(
          '✅ Withdrawal request received.\n\n' +
            `Amount: ${money(amount)} ETB\n` +
            `Fee: ${money(result.fee)} ETB\n` +
            `You receive: ${money(result.finalAmount)} ETB\n` +
            `Phone: ${state.phone}\n` +
            `Reference: ${result.payout.reference}\n\n` +
            'An admin will review it and send the money to your Telebirr.'
        );
      } catch (error) {
        if (error instanceof WithdrawalError) {
          await ctx.reply(error.message, { reply_markup: cancelKeyboard() });
          return;
        }
        throw error;
      }
      return;
    }

    if (state.step === 'deposit_paid' || state.step === 'deposit_account') {
      await ctx.reply('Use the buttons in the message above to continue, or tap Cancel.');
      return;
    }
  }));
};
