import crypto from 'crypto';
import { Router } from 'express';
import { Prisma } from '@prisma/client';
import { prisma } from '../db';
import { config } from '../config';
import {
  MANUAL_METHODS,
  METHOD_LABELS,
  cleanAccountNumber,
  isManualMethod,
  manualAccountsOf,
  normalizeAccounts
} from '../paymentAccounts';
import { getSettings, invalidateSettingsCache } from '../game/engine';
import { bot, io } from '../server';
import { creditReferralForDeposit } from './api';

const router = Router();

const PAYMENT_MODES = ['CHAPA_LIVE', 'CHAPA_TEST', 'MANUAL'] as const;
type PaymentMode = (typeof PAYMENT_MODES)[number];

const loginAttempts = new Map<string, { count: number; resetAt: number }>();

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function issueSuperAdminToken(): string {
  const payload = Buffer.from(
    JSON.stringify({
      sub: 'superadmin',
      role: 'SUPER_ADMIN',
      exp: Math.floor(Date.now() / 1000) + config.adminSessionTtlSeconds
    })
  ).toString('base64url');
  const signature = crypto
    .createHmac('sha256', config.superAdminSessionSecret)
    .update(payload)
    .digest('hex');
  return `${payload}.${signature}`;
}

function verifySuperAdminToken(token: string | undefined): boolean {
  if (!token || !config.superAdminSessionSecret) return false;
  const [payload, signature] = token.split('.');
  if (!payload || !signature) return false;

  const expected = crypto
    .createHmac('sha256', config.superAdminSessionSecret)
    .update(payload)
    .digest('hex');
  if (!safeEqual(signature, expected)) return false;

  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed.exp !== 'number' || parsed.exp < Math.floor(Date.now() / 1000)) {
      return false;
    }
    return parsed.role === 'SUPER_ADMIN' && parsed.sub === 'superadmin';
  } catch {
    return false;
  }
}

function normalizeMode(raw: unknown): PaymentMode | null {
  const value = String(raw ?? '').toUpperCase();
  return (PAYMENT_MODES as readonly string[]).includes(value) ? (value as PaymentMode) : null;
}

async function paymentState() {
  // A stale deployment (or a database that has not run the schema sync yet)
  // must not turn the whole panel into a 500. Read what we can and flag the
  // rest, so the screen can say exactly what is missing.
  let settings: any = null;
  let degraded = false;
  try {
    settings = await prisma.settings.findUnique({ where: { id: 'singleton' } });
  } catch (error) {
    degraded = true;
    console.error('Super admin: could not read payment settings:', error);
  }

  const count = async (where: Prisma.TransactionWhereInput) => {
    try {
      return await prisma.transaction.count({ where });
    } catch (error) {
      degraded = true;
      console.error('Super admin: could not count manual deposits:', error);
      return 0;
    }
  };

  const [pendingVerifications, approvedToday, rejectedToday] = await Promise.all([
    count({ type: 'DEPOSIT', paymentMethod: 'MANUAL', status: 'PENDING' }),
    count({
      type: 'DEPOSIT',
      paymentMethod: 'MANUAL',
      status: 'COMPLETED',
      createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) }
    }),
    count({
      type: 'DEPOSIT',
      paymentMethod: 'MANUAL',
      status: 'FAILED',
      createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) }
    })
  ]);

  const accounts = manualAccountsOf(settings);

  return {
    mode: normalizeMode(settings?.paymentMode) ?? 'CHAPA_TEST',
    degraded,
    chapaLiveConfigured: Boolean(config.chapaSecretKey),
    chapaTestConfigured: Boolean(config.chapaTestSecretKey || config.chapaSecretKey),
    manualPaymentPhone: settings?.manualPaymentPhone ?? '',
    manualPaymentName: settings?.manualPaymentName ?? '',
    manualPaymentNote: settings?.manualPaymentNote ?? '',
    paymentAccounts: accounts,
    methods: MANUAL_METHODS.map((method) => {
      const own = accounts.filter((account) => account.method === method.value);
      return {
        ...method,
        enabled: own.some((account) => account.enabled),
        accountCount: own.length
      };
    }),
    paymentModeChangedAt: settings?.paymentModeChangedAt ?? null,
    pendingVerifications,
    approvedToday,
    rejectedToday
  };
}

// Login must be declared before the auth middleware below.
router.post('/login', (req, res) => {
  const ip = req.ip || 'unknown';
  const now = Date.now();
  const attempt = loginAttempts.get(ip);
  if (attempt && attempt.resetAt > now && attempt.count >= 10) {
    return res.status(429).json({ error: 'Too many login attempts. Try again later.' });
  }

  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!safeEqual(password, config.superAdminPassword)) {
    loginAttempts.set(ip, {
      count: (attempt && attempt.resetAt > now ? attempt.count : 0) + 1,
      resetAt: now + 15 * 60 * 1000
    });
    return res.status(401).json({ error: 'Invalid super admin password.' });
  }

  loginAttempts.delete(ip);
  return res.json({ token: issueSuperAdminToken(), expiresInSeconds: config.adminSessionTtlSeconds });
});

router.use((req, res, next) => {
  const token = req.headers['x-superadmin-token'] as string | undefined;
  if (!verifySuperAdminToken(token)) {
    return res.status(401).json({ error: 'Unauthorized: super admin session expired. Please log in again.' });
  }
  return next();
});

router.get('/payment-settings', async (_req, res) => {
  try {
    res.json(await paymentState());
  } catch (error) {
    console.error('Super admin payment state error:', error);
    res.status(500).json({ error: 'Failed to load payment settings.' });
  }
});

router.post('/payment-mode', async (req, res) => {
  try {
    const mode = normalizeMode(req.body?.mode);
    if (!mode) {
      return res.status(400).json({ error: 'Mode must be CHAPA_LIVE, CHAPA_TEST or MANUAL.' });
    }

    const accounts = normalizeAccounts(req.body?.manualPaymentAccounts);
    if (mode === 'MANUAL') {
      // Name the exact problem instead of the old vague "add one account".
      const rawAccounts = Array.isArray(req.body?.manualPaymentAccounts)
        ? (req.body.manualPaymentAccounts as unknown[])
        : [];
      const missingNumbers = new Map<string, string>();
      for (const item of rawAccounts) {
        if (!item || typeof item !== 'object') continue;
        const source = item as Record<string, unknown>;
        if (source.enabled === false) continue;
        const method = String(source.method ?? '').toUpperCase();
        if (!isManualMethod(method)) continue;
        if (cleanAccountNumber(source.number).length >= 6) continue;
        missingNumbers.set(method, METHOD_LABELS[method]);
      }

      if (missingNumbers.size > 0) {
        const [label] = missingNumbers.values();
        return res.status(400).json({
          error: `${label} is switched on but has no account number. Add the number or switch ${label} off.`,
          code: 'MISSING_NUMBER',
          missingMethods: [...missingNumbers.keys()]
        });
      }

      if (accounts.length === 0) {
        return res.status(400).json({
          error:
            'Manual mode needs at least one payment method. Turn on Telebirr, CBE, or BOA and add its account number.',
          code: 'NO_METHODS'
        });
      }

      if (!accounts.some((account) => account.enabled)) {
        return res.status(400).json({
          error: 'All payment methods are switched off. Turn on at least one of Telebirr, CBE, or BOA.',
          code: 'ALL_DISABLED'
        });
      }
    }

    const note = String(req.body?.manualPaymentNote ?? '').trim().slice(0, 500);
    // Keep the old single Telebirr fields in step with the first account, so
    // older clients and messages still show the right number.
    const firstAccount = accounts.find((item) => item.method === 'TELEBIRR') ?? accounts[0];

    const updateData = {
      paymentMode: mode,
      paymentModeChangedAt: new Date(),
      manualPaymentAccounts: accounts as unknown as Prisma.InputJsonValue,
      manualPaymentPhone: firstAccount?.number ?? null,
      manualPaymentName: firstAccount?.name || null,
      manualPaymentNote: note || null
    };

    await prisma.settings.upsert({
      where: { id: 'singleton' },
      update: updateData,
      create: updateData
    });

    invalidateSettingsCache();
    const state = await paymentState();
    io.emit('config_updated', { paymentMode: mode });
    res.json({ success: true, ...state });
  } catch (error) {
    console.error('Super admin payment mode error:', error);
    res.status(500).json({ error: 'Failed to save the payment mode.' });
  }
});

async function bingoState() {
  const [settings, waitingGame, activeGame] = await Promise.all([
    getSettings(),
    prisma.game.findFirst({
      where: { status: 'WAITING' },
      orderBy: { createdAt: 'desc' },
      select: { bingoMode: true }
    }),
    prisma.game.findFirst({
      where: { status: 'ACTIVE' },
      orderBy: { createdAt: 'desc' },
      select: { bingoMode: true }
    })
  ]);
  return {
      bingoMode: settings?.bingoMode === 'MANUAL' ? 'MANUAL' : 'AUTO',
      nextGameMode: waitingGame?.bingoMode === 'MANUAL' ? 'MANUAL' : waitingGame ? 'AUTO' : null,
      activeGameMode: activeGame?.bingoMode === 'MANUAL' ? 'MANUAL' : activeGame ? 'AUTO' : null
  };
}

router.get('/bingo-settings', async (_req, res) => {
  try {
    res.json(await bingoState());
  } catch (error) {
    console.error('Super admin Bingo settings error:', error);
    res.status(500).json({ error: 'Failed to load Bingo settings.' });
  }
});

router.post('/bingo-settings', async (req, res) => {
  try {
    const mode = String(req.body?.bingoMode ?? '').toUpperCase();
    if (mode !== 'AUTO' && mode !== 'MANUAL') {
      return res.status(400).json({ error: 'Bingo mode must be AUTO or MANUAL.' });
    }

    await prisma.$transaction(async (tx) => {
      await tx.settings.upsert({
        where: { id: 'singleton' },
        update: { bingoMode: mode },
        create: { bingoMode: mode }
      });

      // A waiting game has not started yet, so it can take the new choice.
      // Active games retain their original mode and payout behavior.
      await tx.game.updateMany({
        where: { status: 'WAITING' },
        data: { bingoMode: mode }
      });
    });

    invalidateSettingsCache();
    const waitingGame = await prisma.game.findFirst({
      where: { status: 'WAITING' },
      orderBy: { createdAt: 'desc' },
      select: { id: true }
    });
    if (waitingGame) {
      io.emit('game_mode_updated', { gameId: waitingGame.id, bingoMode: mode });
    }
    res.json({ success: true, ...(await bingoState()) });
  } catch (error) {
    console.error('Super admin Bingo settings update error:', error);
    res.status(500).json({ error: 'Failed to update Bingo settings.' });
  }
});

router.get('/verifications', async (req, res) => {
  try {
    const status = String(req.query.status ?? 'PENDING').toUpperCase();
    const allowed = ['PENDING', 'COMPLETED', 'FAILED', 'ALL'];
    if (!allowed.includes(status)) {
      return res.status(400).json({ error: 'Invalid status filter.' });
    }

    const deposits = await prisma.transaction.findMany({
      where: {
        type: 'DEPOSIT',
        paymentMethod: 'MANUAL',
        ...(status === 'ALL' ? {} : { status: status as any })
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: {
        user: {
          select: { id: true, telegramId: true, username: true, firstName: true, lastName: true, phoneNumber: true }
        }
      }
    });

    res.json(deposits);
  } catch (error) {
    console.error('Super admin verification list error:', error);
    res.status(500).json({ error: 'Failed to load manual deposits.' });
  }
});

router.post('/verifications/:id/approve', async (req, res) => {
  try {
    const deposit = await prisma.transaction.findUnique({
      where: { id: req.params.id },
      select: {
        id: true,
        userId: true,
        amount: true,
        type: true,
        status: true,
        paymentMethod: true,
        proofRef: true,
        metadata: true,
        user: { select: { telegramId: true } }
      }
    });

    if (
      !deposit ||
      deposit.type !== 'DEPOSIT' ||
      deposit.paymentMethod !== 'MANUAL' ||
      deposit.status !== 'PENDING'
    ) {
      return res.status(409).json({ error: 'This deposit is not pending anymore.' });
    }

    const processedBy = 'superadmin';
    const settings = await getSettings();
    const metadata = {
      ...((deposit.metadata as Record<string, unknown> | null) || {}),
      checkedAt: new Date().toISOString(),
      checkedBy: processedBy,
      proofRef: deposit.proofRef
    };

    let credited = false;
    await prisma.$transaction(async (tx) => {
      const completed = await tx.transaction.updateMany({
        where: { id: deposit.id, status: 'PENDING' },
        data: { status: 'COMPLETED', processedBy, metadata }
      });
      if (completed.count === 0) return;
      credited = true;

      await tx.user.update({
        where: { id: deposit.userId },
        data: { depositBalance: { increment: deposit.amount } }
      });
      await creditReferralForDeposit(tx, deposit.userId, deposit.amount, settings);
    });

    if (!credited) {
      return res.status(409).json({ error: 'This deposit is not pending anymore.' });
    }

    if (bot && deposit.user?.telegramId) {
      bot.telegram
        .sendMessage(
          deposit.user.telegramId,
          `✅ Your deposit of ${deposit.amount.toFixed(2)} ETB is confirmed. You can play now.`
        )
        .catch(() => undefined);
    }
    if (deposit.user?.telegramId) {
      io.to(`user:${deposit.user.telegramId}`).emit('deposit_updated', {
        userId: deposit.userId,
        status: 'COMPLETED',
        amount: deposit.amount
      });
    }

    res.json({ success: true, message: `Deposit of ${deposit.amount.toFixed(2)} ETB approved.` });
  } catch (error) {
    console.error('Super admin approve error:', error);
    res.status(500).json({ error: 'Failed to approve the deposit.' });
  }
});

router.post('/verifications/:id/reject', async (req, res) => {
  try {
    const reason = String(req.body?.reason ?? '').trim().slice(0, 200);
    const deposit = await prisma.transaction.findUnique({
      where: { id: req.params.id },
      select: {
        id: true,
        userId: true,
        amount: true,
        type: true,
        status: true,
        paymentMethod: true,
        metadata: true,
        user: { select: { telegramId: true } }
      }
    });

    if (
      !deposit ||
      deposit.type !== 'DEPOSIT' ||
      deposit.paymentMethod !== 'MANUAL' ||
      deposit.status !== 'PENDING'
    ) {
      return res.status(409).json({ error: 'This deposit is not pending anymore.' });
    }

    const metadata = {
      ...((deposit.metadata as Record<string, unknown> | null) || {}),
      checkedAt: new Date().toISOString(),
      checkedBy: 'superadmin',
      rejectReason: reason || null
    };

    const rejected = await prisma.transaction.updateMany({
      where: { id: deposit.id, status: 'PENDING' },
      data: { status: 'FAILED', processedBy: 'superadmin', metadata }
    });
    if (rejected.count === 0) {
      return res.status(409).json({ error: 'This deposit is not pending anymore.' });
    }

    if (bot && deposit.user?.telegramId) {
      bot.telegram
        .sendMessage(
          deposit.user.telegramId,
          `❌ Your deposit of ${deposit.amount.toFixed(2)} ETB was not confirmed.${
            reason ? ` Reason: ${reason}.` : ''
          } Contact support if you did pay.`
        )
        .catch(() => undefined);
    }
    if (deposit.user?.telegramId) {
      io.to(`user:${deposit.user.telegramId}`).emit('deposit_updated', {
        userId: deposit.userId,
        status: 'FAILED',
        amount: deposit.amount
      });
    }

    res.json({ success: true, message: 'Deposit rejected. No money was added.' });
  } catch (error) {
    console.error('Super admin reject error:', error);
    res.status(500).json({ error: 'Failed to reject the deposit.' });
  }
});

export default router;
