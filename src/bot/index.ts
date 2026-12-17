import crypto from 'crypto';
import { Telegraf } from 'telegraf';
import { prisma } from '../db';
import { config } from '../config';
import { getSettings } from '../game/engine';
import { enabledAccountsOf, manualAccountsOf, METHOD_LABELS, type ManualAccount } from '../paymentAccounts';
import { extractReference, extractReceiptUrl, isValidReference } from '../services/receiptVerifier';
import { runManualVerification } from '../services/manualDeposit';
import { requestWithdrawal, WithdrawalError } from '../services/withdrawals';
import { attachReferral } from '../services/referrals';
import { adminTelegramIdsOf } from '../services/adminNotify';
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

function normalizePhone(raw: unknown): string {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('251')) return `0${digits.slice(3)}`;
  if (digits.length === 13 && digits.startsWith('00251')) return `0${digits.slice(5)}`;
  if (digits.length === 9 && digits.startsWith('9')) return `0${digits}`;
  return digits;
}

async function ensureUser(ctx: any) {
  const from = ctx.from!;
  const telegramId = from.id.toString();
  const settings = await prisma.settings.findUnique({ where: { id: 'singleton' } });
  const effectiveSettings = settings || (await getSettings());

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

  // A /start ref_<code> payload attaches the new player to their referrer. The
  // referrer is paid later, when the friend's qualifying deposit is credited.
  const payload = String((ctx as any).startPayload || '').trim();
  if (payload && !user.referredById) {
    const attached = await attachReferral(user.id, payload).catch(() => false);
    if (attached) {
      user =
        (await prisma.user.findUnique({ where: { id: user.id } }).catch(() => null)) || user;
    }
  }

  return { user, existingUser, settings };
}

async function sendBalance(ctx: any) {
  const from = ctx.from!;
  const user = await prisma.user.findUnique({ where: { telegramId: from.id.toString() } });
  if (!user) {
    await ctx.reply('እባክዎ መጀመሪያ /start ይላኩ።');
    return;
  }
  await ctx.reply(balanceText(user), { reply_markup: balanceKeyboard() });
}

async function sendInstructions(ctx: any) {
  const settings = await getSettings();
  const keyboard = playInlineKeyboard(undefined, ctx.from?.id);
  await ctx.reply(instructionsText(settings), keyboard ? { reply_markup: keyboard } : undefined);
}

async function sendSupport(ctx: any) {
  const settings = await getSettings();
  await ctx.reply(supportText(settings), {
    reply_markup: { inline_keyboard: [[{ text: '🛎 አስተዳዳሪውን ያነጋግሩ', url: supportUrl(settings) }]] }
  });
}

async function sendInvite(ctx: any) {
  const from = ctx.from!;
  const user = await prisma.user.findUnique({ where: { telegramId: from.id.toString() } });
  if (!user) {
    await ctx.reply('እባክዎ መጀመሪያ /start ይላኩ።');
    return;
  }
  const code = user.referralCode || '';
  const botUsername = String((ctx.botInfo && ctx.botInfo.username) || '');
  const link = botUsername && code ? `https://t.me/${botUsername}?start=ref_${code}` : '';
  const settings = await getSettings();
  const bonus = money(settings?.referralBonus ?? 20);
  const minDeposit = money(settings?.referralMinDeposit ?? 50);
  const text =
    '🎁 ጓደኛ ጋብዝ\n\n' +
    `ጓደኛዎን በዚህ ማገናኛ ወደ Relax Bingo ይጋብዙ። ጓደኛዎ ቢያንስ ${minDeposit} ብር ሲያስገባ ${bonus} ብር ያገኛሉ።\n\n` +
    (link ? `የእርስዎ የግብዣ ማገናኛ:\n${link}` : 'የግብዣ ማገናኛዎ ገና አልተዘጋጀም። ከጥቂት ቆይታ በኋላ ይሞክሩ።');
  const shareUrl = link
    ? `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent('Relax Bingo አብረን እንጫወት!')}`
    : '';
  const keyboard = shareUrl ? { inline_keyboard: [[{ text: '📤 ማገናኛውን አጋራ', url: shareUrl }]] } : undefined;
  await ctx.reply(text, keyboard ? { reply_markup: keyboard } : undefined);
}

// ── Deposit flow ─────────────────────────────────────────────────────────────

async function startDeposit(ctx: any) {
  const from = ctx.from!;
  const settings = await getSettings();
  if (!isManualMode(settings)) {
    const keyboard = playInlineKeyboard('🎮 ገንዘብ ለማስገባት ጨዋታውን ይክፈቱ', ctx.from?.id);
    await ctx.reply('የካርድ ተቀማጭ በጨዋታው ውስጥ ይገባል። ከታች ያለውን ቁልፍ ተጭነው ገንዘብ ያስገቡ።', {
      ...(keyboard ? { reply_markup: keyboard } : {})
    });
    return;
  }

  const accounts = enabledAccountsOf(settings);
  if (accounts.length === 0) {
    await ctx.reply('ተቀማጭ በአሁኑ ጊዜ ተዘግቷል። እባክዎ ድጋፍ ያግኙ።');
    return;
  }

  await ensureUser(ctx);

  const min = Math.max(0, Number(settings?.depositMin ?? 10));
  const max = Math.max(min, Number(settings?.depositMax ?? 10000));
  setSession(from.id.toString(), { step: 'deposit_amount' });
  await ctx.reply(
    `💰 ገንዘብ ማስገባት\n\n` +
      `ማስገባት የሚፈልጉትን መጠን ያስገቡ (${money(min)} - ${money(max)} ብር)።\n` +
      'መጠኑን እንደ ቁጥር ይላኩ፤ ለምሳሌ 50።',
    { reply_markup: cancelKeyboard() }
  );
}

async function sendPaymentDetails(ctx: any, amount: number, account: ManualAccount) {
  const settings = await getSettings();
  const note = String(settings?.manualPaymentNote || '').trim();
  const method = METHOD_LABELS[account.method] || account.method;
  const text =
    '💳 የክፍያ መረጃ\n\n' +
    `የሚከፍሉት መጠን: ${money(amount)} ብር\n` +
    `የክፍያ ዘዴ: ${method}\n` +
    `የአካውንት ቁጥር: ${account.number}\n` +
    (account.name ? `የአካውንት ስም: ${account.name}\n` : '') +
    '\n⚠ ክፍያውን ከላይ ወደተጠቀሰው አካውንት ብቻ ይላኩ። ወደ ሌላ አካውንት መላክ ገንዘብዎን ሊያጣ ይችላል።\n\n' +
    (note ? `${note}\n\n` : '') +
    'ከከፈሉ በኋላ «ከፍያለሁ» የሚለውን ቁልፍ ተጭነው የደረሰብ ማገናኛ፣ የግብይት ቁጥር ወይም ሙሉ መልእክቱን ይላኩ።';

  setSession(ctx.from!.id.toString(), { step: 'deposit_paid', amount, accountId: account.id });
  await ctx.reply(text, {
    reply_markup: {
      inline_keyboard: [
        [{ text: '✓ ከፍያለሁ', callback_data: 'dep:paid' }],
        [{ text: '✖ ሰርዝ', callback_data: 'flow:cancel' }]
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
      '🧾 አሁን ደረሰቡን ይላኩ።\n\nከቴሌብር ወይም ከባንክ የተቀበሉትን የክፍያ ማገናኛ፣ የግብይት ቁጥር ወይም ሙሉ መልእክት ይላጩ።',
      { reply_markup: cancelKeyboard() }
    );
    return;
  }

  setSession(from.id.toString(), { step: 'deposit_phone', amount, accountId });
  await ctx.reply(
    '📱 የከፈሉበትን ስልክ ቁጥር ያስገቡ (ገንዘቡን የላከው የቴሌብር ቁጥር)።\nለምሳሌ: 0912345678',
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
    await ctx.reply('እባክዎ መጀመሪያ /start ይላኩ።');
    return;
  }

  if (!takeAttempt(telegramId)) {
    await ctx.reply('ብዙ የክፍያ ማረጋገጫ ሙከራዎች ተደርገዋል። ከጥቂት ደቂቃ በኋላ እንደገና ይሞክሩ።');
    return;
  }

  const settings = await getSettings();
  const accounts = manualAccountsOf(settings).filter((item) => item.enabled);
  const account = accounts.find((item) => item.id === state.accountId);
  if (!account) {
    await ctx.reply('ይህ የክፍያ ዘዴ ከአሁን በኋላ አይገኝም። «ገንዘብ ማስገባት» ተጭነው እንደገና ይጀምሩ።');
    return;
  }

  const proofText = rawText.trim().slice(0, 600);
  const rawProofRef = extractReference(account.method, proofText) || '';
  const proofRef = /^v2-/i.test(rawProofRef) ? `v2-${rawProofRef.slice(3)}` : rawProofRef.toUpperCase();

  if (!proofRef || !isValidReference(account.method, proofRef)) {
    await ctx.reply(
      `ይህን ደረሰብ ማንበብ አልተቻለም። የ${METHOD_LABELS[account.method]} ማገናኛውን ወይም ቁጥሩን እንደገና ይላኩ።`,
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
    await ctx.reply('ይህ የግብይት ቁጥር ቀድሞ ተጠቅሟል።');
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
      await ctx.reply('ይህ የግብይት ቁጥር ቀድሞ ተጠቅሟል።');
      return;
    }
    throw error;
  }

  clearSession(telegramId);

  await ctx.reply(
    `🧾 ክፍያዎን ተቀብለናል። ደረሰቡን እያረጋገጥን ነው።\n\n` +
      `የ${money(state.amount)} ብር ተቀማጭዎ ሲረጋገጥ እናሳውቅዎታል።`
  );

  void runManualVerification(depositId).catch((error) =>
    console.error('[bot] background receipt check failed:', error?.message || error)
  );

  const adminIds = adminTelegramIdsOf(settings);
  if (adminIds.length > 0) {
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
    for (const adminId of adminIds) {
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
    '💸 ገንዘብ ማውጣት\n\n' +
      `ዝቅተኛ የማውጣት መጠን: ${min} ብር\n` +
      `ለማውጣት ቢያንስ ${minGames} ዙሮችን መጨርስ አለብዎት።\n\n` +
      'ገንዘቡን የሚቀበለውን የቴሌብር ስልክ ቁጥር ያስገቡ።\nለምሳሌ: 0912345678',
    { reply_markup: cancelKeyboard() }
  );
}

function parseAmount(text: string): number | null {
  const cleaned = text.replace(/,/g, '').trim();
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return null;
  const value = Number(cleaned);
  return Number.isFinite(value) ? Math.round(value * 100) / 100 : null;
}

function withdrawalErrorAmharic(message: string): string {
  const text = String(message || '');
  if (/minimum withdrawal/i.test(text)) {
    const match = text.match(/([\d.]+)\s*ETB/);
    return `ዝቅተኛው የማውጣት መጠን ${match ? match[1] : ''} ብር ነው።`;
  }
  if (/finish at least/i.test(text)) {
    const match = text.match(/(\d+)\s*games/i);
    return `ለማውጣት ቢያንስ ${match ? match[1] : ''} ዙሮችን መጨርስ አለብዎት።`;
  }
  if (/locked by the bonus/i.test(text)) return 'አንዳንድ የማሸነፊያ ገንዘብ ገና ተቆልፏል። ተጨማሪ ጨዋታ ያድርጉ።';
  if (/insufficient/i.test(text)) return 'በቂ የሚወጣ ገንዘብ የለም።';
  if (/phone number/i.test(text)) return 'እባክዎ ትክክለኛ የቴሌብር ስልክ ቁጥር ያስገቡ።';
  if (/greater than.*fee/i.test(text)) return 'መጠኑ ከክፍያው በላይ መሆን አለበት።';
  return 'ማውጣት አልተቻለም። እባክዎ በኋላ ይሞክሩ።';
}

// ── Setup ────────────────────────────────────────────────────────────────────

type Handler = (ctx: any) => Promise<void>;

function safe(handler: Handler): Handler {
  return async (ctx) => {
    try {
      await handler(ctx);
    } catch (error) {
      console.error('[bot] handler failed:', error);
      await ctx.reply('የተሳሳተ ነገር ተከስቷል። እባክዎ እንደገና ይሞክሩ።').catch(() => undefined);
    }
  };
}

export const setupBot = (bot: Telegraf) => {
  bot.telegram
    .setMyCommands([
      { command: 'start', description: 'Relax Bingoን ይክፈቱ' },
      { command: 'deposit', description: 'ገንዘብ ማስገባት' },
      { command: 'withdraw', description: 'ገንዘብ ማውጣት' },
      { command: 'balance', description: 'ቀሪ ሂሳብዎን ይመልከቱ' },
      { command: 'instructions', description: 'መመሪያ' },
      { command: 'support', description: 'ድጋፍ ያግኙ' },
      { command: 'invite', description: 'ጓደኛ ጋብዝ' }
    ])
    .catch(() => undefined);

  const start = safe(async (ctx) => {
    const { user, existingUser } = await ensureUser(ctx);
    const url = appUrl();
    const firstName = ctx.from?.first_name || 'ተጫዋች';
    const settings = await getSettings();
    const bonus = money(settings?.welcomeBonus ?? 10);
    const askContact = !String(user?.phoneNumber || '').replace(/\D/g, '').match(/.{9,}/);
    const contactLine = askContact
      ? '\n\n📱 እባክዎ «የቴሌግራም መረጃዎን ያጋሩ» የሚለውን ቁልፍ ተጭነው ስልክ ቁጥርዎን ያስመዝግቡ።'
      : '';
    const messageText = existingUser
      ? `እንኳን ደህና መጡ Relax Bingo፣ ${firstName}! 🎉\n\nከታች ያለውን ምናሌ ተጠቅመው ይጫወቱ፣ ገንዘብ ያስገቡ፣ ያውጡ ወይም ሂሳብዎን ይመልከቱ።${contactLine}`
      : `እንኳን ደህና መጡ Relax Bingo፣ ${firstName}! 🎉\n\n${bonus} ብር የእንኳን ደህና መጡ ጉርሻ ተሰጥቶዎታል። ከታች ያለውን ምናሌ ተጠቅመው ይጫወቱ፣ ገንዘብ ያስገቡ፣ ያውጡ ወይም ሂሳብዎን ይመልከቱ።${contactLine}`;
    await ctx.reply(messageText, { reply_markup: mainMenuKeyboard({ askContact, telegramId: ctx.from?.id }) });
    if (!url) {
      await ctx.reply('የጨዋታው ማገናኛ ገና አልተዘጋጀም። እባክዎ ቆይተው ይሞክሩ።');
    }
  });

  bot.start(start);
  bot.command('deposit', safe(startDeposit));
  bot.command('withdraw', safe(startWithdraw));
  bot.command('balance', safe(sendBalance));
  bot.command('instructions', safe(sendInstructions));
  bot.command('support', safe(sendSupport));
  bot.command('invite', safe(sendInvite));

  // Telegram contact share: the player pressed "Share Telegram info".
  bot.on(
    'contact',
    safe(async (ctx) => {
      const contact = (ctx.message as any)?.contact;
      const telegramId = ctx.from!.id.toString();
      clearSession(telegramId);
      if (!contact?.phone_number) {
        await ctx.reply('ስልክ ቁጥሩን ማግኘት አልተቻለም። እባክዎ እንደገና ይሞክሩ።');
        return;
      }
      const phone = normalizePhone(contact.phone_number);
      await ensureUser(ctx);
      await prisma.user
        .update({ where: { telegramId }, data: { phoneNumber: phone } })
        .catch(() => undefined);
      await ctx.reply(
        `✅ የቴሌግራም መረጃዎ ተመዝግቧል።\nስልክ ቁጥር: ${phone}`,
        { reply_markup: mainMenuKeyboard({ telegramId: ctx.from?.id }) }
      );
    })
  );

  bot.hears(BTN_PLAY, safe(async (ctx) => {
    const url = appUrl();
    if (!url) {
      await ctx.reply('የጨዋታው ማገናኛ ገና አልተዘጋጀም። እባክዎ ቆይተው ይሞክሩ።');
      return;
    }
    await ctx.reply('Relax Bingoን ለመክፈት ከታች ያለውን ቁልፍ ይጫኑ።', {
      reply_markup: playInlineKeyboard(undefined, ctx.from?.id) || { inline_keyboard: [[{ text: '🎮 Relax Bingoን ይክፈቱ', url }]] }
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
      await ctx.answerCbQuery('ይህ ጥያቄ ጊዜው አልፏል። «ገንዘብ ማስገባት» ተጭነው እንደገና ይጀምሩ።');
      return;
    }
    const accounts = enabledAccountsOf(await getSettings());
    const account = accounts[Number((ctx.match as RegExpMatchArray)[1])];
    if (!account) {
      await ctx.answerCbQuery('ይህ የክፍያ ዘዴ አይገኝም።');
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
      await ctx.answerCbQuery('ይህ ጥያቄ ጊዜው አልፏል። «ገንዘብ ማስገባት» ተጭነው እንደገና ይጀምሩ።');
      return;
    }
    await ctx.answerCbQuery();
    await ctx.editMessageReplyMarkup(undefined).catch(() => undefined);
    await askReceiptOrPhone(ctx, state.amount, state.accountId);
  }));

  bot.action('flow:cancel', safe(async (ctx) => {
    clearSession(ctx.from.id.toString());
    await ctx.answerCbQuery('ተሰርዟል።');
    await ctx.editMessageReplyMarkup(undefined).catch(() => undefined);
    await ctx.reply('ተሰርዟል። እንደገና ለመጀመር ምናሌውን ይጠቀሙ።');
  }));

  bot.action('bal:refresh', safe(async (ctx) => {
    const user = await prisma.user.findUnique({ where: { telegramId: ctx.from.id.toString() } });
    await ctx.answerCbQuery('ተዘምኗል።');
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
      await ctx.reply('ከታች ያለውን ምናሌ ተጠቅመው ይጫወቱ፣ ገንዘብ ያስገቡ፣ ያውጡ ወይም ሂሳብዎን ይመልከቱ።');
      return;
    }

    const text = ctx.message.text.trim();

    if (state.step === 'deposit_amount') {
      const settings = await getSettings();
      const min = Math.max(0, Number(settings?.depositMin ?? 10));
      const max = Math.max(min, Number(settings?.depositMax ?? 10000));
      const amount = parseAmount(text);
      if (amount === null || amount < min || amount > max) {
        await ctx.reply(`ከ${money(min)} እስከ ${money(max)} ብር መጠን ያስገቡ፤ ለምሳሌ 50።`, {
          reply_markup: cancelKeyboard()
        });
        return;
      }

      const accounts = enabledAccountsOf(settings);
      if (accounts.length === 0) {
        clearSession(telegramId);
        await ctx.reply('ተቀማጭ በአሁኑ ጊዜ ተዘግቷል። እባክዎ ድጋፍ ያግኙ።');
        return;
      }
      const single = accounts.length === 1 ? accounts[0] : null;
      if (single) {
        await sendPaymentDetails(ctx, amount, single);
        return;
      }

      setSession(telegramId, { step: 'deposit_account', amount });
      await ctx.reply('የክፍያ ዘዴ ይምረጡ፦', {
        reply_markup: {
          inline_keyboard: [
            ...accounts.map((account, index) => [
              {
                text: `${METHOD_LABELS[account.method] || account.method} · ${account.number}`,
                callback_data: `dep:acc:${index}`
              }
            ]),
            [{ text: '✖ ሰርዝ', callback_data: 'flow:cancel' }]
          ]
        }
      });
      return;
    }

    if (state.step === 'deposit_phone') {
      const digits = normalizePhone(text);
      if (digits.length < 9 || digits.length > 15) {
        await ctx.reply('ትክክለኛ ስልክ ቁጥር ያስገቡ፤ ለምሳሌ 0912345678።', {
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
        '🧾 አሁን ደረሰቡን ይላኩ።\n\nከቴሌብር ወይም ከባንክ የተቀበሉትን የክፍያ ማገናኛ፣ የግብይት ቁጥር ወይም ሙሉ መልእክት ይላጩ።',
        { reply_markup: cancelKeyboard() }
      );
      return;
    }

    if (state.step === 'deposit_receipt') {
      await submitManualDeposit(ctx, state, text);
      return;
    }

    if (state.step === 'withdraw_phone') {
      const digits = normalizePhone(text);
      if (digits.length < 9 || digits.length > 15) {
        await ctx.reply('ትክክለኛ የቴሌብር ስልክ ቁጥር ያስገቡ፤ ለምሳሌ 0912345678።', {
          reply_markup: cancelKeyboard()
        });
        return;
      }
      const settings = await getSettings();
      const min = money(settings?.minWithdrawal ?? 50);
      setSession(telegramId, { step: 'withdraw_amount', phone: digits });
      await ctx.reply(`የሚያወጡትን መጠን ያስገቡ (ዝቅተኛ ${min} ብር)።`, {
        reply_markup: cancelKeyboard()
      });
      return;
    }

    if (state.step === 'withdraw_amount') {
      const amount = parseAmount(text);
      if (amount === null || amount <= 0) {
        await ctx.reply('ትክክለኛ መጠን ያስገቡ፤ ለምሳሌ 100።', { reply_markup: cancelKeyboard() });
        return;
      }
      try {
        const fullName = [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(' ');
        const result = await requestWithdrawal(
          telegramId,
          {
            amount,
            phoneNumber: state.phone,
            fullName
          },
          { notifyUser: false }
        );
        clearSession(telegramId);
        await ctx.reply(
          '✅ የገንዘብ ማውጣት ጥያቄዎ ተቀብሏል።\n\n' +
            `መጠን: ${money(amount)} ብር\n` +
            `ክፍያ: ${money(result.fee)} ብር\n` +
            `የሚቀበሉት: ${money(result.finalAmount)} ብር\n` +
            `ስልክ: ${state.phone}\n` +
            `ማጣቀሻ: ${result.payout.reference}\n\n` +
            'አስተዳዳሪው ያረጋግጠው ከዚያም ገንዘቡን ወደ ቴሌብርዎ ይልካል።'
        );
      } catch (error) {
        if (error instanceof WithdrawalError) {
          await ctx.reply(withdrawalErrorAmharic(error.message), { reply_markup: cancelKeyboard() });
          return;
        }
        throw error;
      }
      return;
    }

    if (state.step === 'deposit_paid' || state.step === 'deposit_account') {
      await ctx.reply('ከላይ ያሉትን ቁልፎች ተጭነው ይቀጥሉ፤ ወይም «ሰርዝ» ይጫኑ።');
      return;
    }
  }));
};
