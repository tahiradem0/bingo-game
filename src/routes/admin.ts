import crypto from 'crypto';
import { Router } from 'express';
import multer from 'multer';
import { prisma } from '../db';
import { io, bot } from '../server';
import { config } from '../config';
import { invalidateSettingsCache } from '../game/engine';
import { promoKeyboard } from '../bot/promo';
import { splitNetPrize } from '../gameEngine';
import { normalizeRooms } from '../rooms';
import {
  creditManualDeposit,
  rejectManualDeposit,
  runManualVerification
} from '../services/manualDeposit';

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 }
});

const loginAttempts = new Map<string, { count: number; resetAt: number }>();

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function issueAdminToken(subject: string): string {
  const payload = Buffer.from(
    JSON.stringify({ sub: subject, exp: Math.floor(Date.now() / 1000) + config.adminSessionTtlSeconds })
  ).toString('base64url');
  const signature = crypto
    .createHmac('sha256', config.adminSessionSecret)
    .update(payload)
    .digest('hex');
  return `${payload}.${signature}`;
}

function verifyAdminToken(token: string | undefined): { sub: string } | null {
  if (!token || !config.adminSessionSecret) return null;
  const [payload, signature] = token.split('.');
  if (!payload || !signature) return null;

  const expected = crypto
    .createHmac('sha256', config.adminSessionSecret)
    .update(payload)
    .digest('hex');
  if (!safeEqual(signature, expected)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed.exp !== 'number' || parsed.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return { sub: String(parsed.sub || '') };
  } catch {
    return null;
  }
}

// Login must be declared before the auth middleware below.
router.post('/login', async (req, res) => {
  try {
    const ip = req.ip || 'unknown';
    const now = Date.now();
    const attempt = loginAttempts.get(ip);
    if (attempt && attempt.resetAt > now && attempt.count >= 10) {
      return res.status(429).json({ error: 'Too many login attempts. Try again later.' });
    }

    if (!config.adminPassword) {
      return res.status(503).json({ error: 'ADMIN_PASSWORD is not configured on the server.' });
    }

    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const passwordOk = safeEqual(password, config.adminPassword);

    if (!passwordOk) {
      loginAttempts.set(ip, {
        count: (attempt && attempt.resetAt > now ? attempt.count : 0) + 1,
        resetAt: now + 15 * 60 * 1000
      });
      return res.status(401).json({ error: 'Unauthorized: invalid admin credentials.' });
    }

    loginAttempts.delete(ip);
    return res.json({
      token: issueAdminToken('admin'),
      expiresInSeconds: config.adminSessionTtlSeconds
    });
  } catch (error) {
    console.error('Admin login failed:', error);
    return res.status(500).json({ error: 'Login failed.' });
  }
});

// All routes below require a valid short-lived admin session token.
router.use(async (req: any, res, next) => {
  const token = req.headers['x-admin-token'] as string | undefined;

  const session = verifyAdminToken(token);
  if (!session) {
    return res.status(401).json({ error: 'Unauthorized: admin session expired. Please log in again.' });
  }

  // Audit trails use the signed session subject, never a client header.
  req.adminSubject = session.sub || 'admin';

  // Only use a real, explicitly configured account for Telegram file uploads;
  // never fall back to a random player.
  let adminUser = await prisma.user.findFirst({ where: { role: 'ADMIN' } });
  if (!adminUser && config.adminTelegramIds.length > 0) {
    adminUser = await prisma.user.findUnique({ where: { telegramId: config.adminTelegramIds[0] } });
  }
  if (adminUser) req.user = adminUser;

  next();
});

const round2 = (value: number) => Math.round(Number(value || 0) * 100) / 100;

router.get('/stats', async (_req, res) => {
  try {
    const [
      totalUsers,
      totalGames,
      totalDepositCount,
      deposits,
      withdrawals,
      pendingWithdrawals,
      pendingPayouts,
      rake,
      bonuses,
      referralPaid,
      wagers,
      welcomeBalances,
      depositBalances,
      winningBalances,
      liveCards,
      totalReferrals,
      settings
    ] = await Promise.all([
      prisma.user.count(),
      prisma.game.count({ where: { status: 'FINISHED' } }),
      prisma.transaction.count({ where: { type: 'DEPOSIT', status: 'COMPLETED' } }),
      prisma.transaction.aggregate({
        where: { type: 'DEPOSIT', status: 'COMPLETED' },
        _sum: { amount: true }
      }),
      prisma.transaction.aggregate({
        where: { type: 'WITHDRAW', status: 'COMPLETED' },
        _sum: { amount: true }
      }),
      prisma.transaction.count({ where: { type: 'WITHDRAW', status: 'PENDING' } }),
      prisma.transaction.aggregate({
        where: { type: 'WITHDRAW', status: 'PENDING' },
        _sum: { amount: true }
      }),
      // Rake = the house fee saved on every finished round.
      prisma.game.aggregate({ _sum: { platformFee: true } }),
      // Bonuses the platform paid: welcome/streak bonuses.
      prisma.transaction.aggregate({
        where: { type: 'BONUS', status: 'COMPLETED' },
        _sum: { amount: true }
      }),
      // Referral money the platform paid.
      prisma.transaction.aggregate({
        where: { type: 'REFERRAL', status: 'COMPLETED' },
        _sum: { amount: true }
      }),
      // Net money played: card purchases minus refunds.
      prisma.user.aggregate({ _sum: { totalWagered: true } }),
      prisma.user.aggregate({ _sum: { welcomeBonus: true } }),
      prisma.user.aggregate({ _sum: { depositBalance: true } }),
      prisma.user.aggregate({ _sum: { winningBalance: true } }),
      prisma.card.findMany({
        where: { game: { status: { in: ['WAITING', 'ACTIVE'] } } },
        select: { userId: true },
        distinct: ['userId']
      }),
      prisma.user.count({ where: { referredById: { not: null } } }),
      prisma.settings.findUnique({ where: { id: 'singleton' } })
    ]);

    const totalDeposits = round2(deposits._sum.amount ?? 0);
    const totalWithdrawn = round2(withdrawals._sum.amount ?? 0);
    const rakeRevenue = round2(rake._sum.platformFee ?? 0);
    const bonusesGiven = round2(bonuses._sum.amount ?? 0);
    const referralCommissions = round2(referralPaid._sum.amount ?? 0);
    const promoSpend = round2(bonusesGiven + referralCommissions);
    const totalWagers = round2(wagers._sum.totalWagered ?? 0);
    const liability = round2(
      (welcomeBalances._sum.welcomeBonus ?? 0) +
        (depositBalances._sum.depositBalance ?? 0) +
        (winningBalances._sum.winningBalance ?? 0)
    );

    res.json({
      totalUsers,
      totalGames,
      rakeRevenue,
      totalRevenue: round2(rakeRevenue - promoSpend),
      bonusesGiven,
      referralCommissions,
      promoSpend,
      totalDeposits,
      totalDepositCount,
      totalWithdrawn,
      totalWagers,
      liability,
      livePlayers: liveCards.length,
      totalReferrals,
      pendingWithdrawals,
      pendingPayoutAmount: round2(pendingPayouts._sum.amount ?? 0),
      settings: settings || {}
    });
  } catch (error) {
    console.error('Stats error:', error);
    res.status(500).json({ error: 'Failed to fetch stats' });
  }
});

// Who invited whom, and what the invitation paid.
router.get('/referrals', async (_req, res) => {
  try {
    const invited = await prisma.user.findMany({
      where: { referredById: { not: null } },
      orderBy: { createdAt: 'desc' },
      take: 200,
      select: {
        id: true,
        username: true,
        firstName: true,
        telegramId: true,
        createdAt: true,
        referredById: true,
        referralRewardedAt: true
      }
    });

    const referrerIds = Array.from(
      new Set(invited.map((user) => user.referredById).filter(Boolean))
    ) as string[];
    const referrers = referrerIds.length
      ? await prisma.user.findMany({
          where: { id: { in: referrerIds } },
          select: { id: true, username: true, firstName: true, telegramId: true, referralEarnings: true }
        })
      : [];
    const referrerById = new Map(referrers.map((user) => [user.id, user]));

    const [deposits, rewards, settings] = await Promise.all([
      prisma.transaction.groupBy({
        by: ['userId'],
        where: {
          type: 'DEPOSIT',
          status: 'COMPLETED',
          userId: { in: invited.map((user) => user.id) }
        },
        _sum: { amount: true }
      }),
      prisma.transaction.findMany({
        where: { type: 'REFERRAL', status: 'COMPLETED' },
        select: { amount: true, metadata: true }
      }),
      prisma.settings.findUnique({ where: { id: 'singleton' } })
    ]);

    const depositByUser = new Map(
      deposits.map((row) => [row.userId, round2(row._sum.amount ?? 0)])
    );

    // Each REFERRAL transaction carries the id of the friend who earned it.
    const rewardByFriend = new Map<string, number>();
    for (const reward of rewards) {
      const metadata = (reward.metadata || {}) as { referredUserId?: string };
      if (!metadata.referredUserId) continue;
      rewardByFriend.set(
        metadata.referredUserId,
        round2((rewardByFriend.get(metadata.referredUserId) || 0) + reward.amount)
      );
    }

    const minDeposit = round2(settings?.referralMinDeposit ?? 0);

    res.json({
      rules: {
        bonus: round2(settings?.referralBonus ?? 0),
        minDeposit,
        commissionPct: round2(settings?.referralCommissionPct ?? 0),
        maxPerUser: round2(settings?.referralMaxPerUser ?? 0)
      },
      referrals: invited.map((user) => {
        const referrer = user.referredById ? referrerById.get(user.referredById) : null;
        const depositTotal = depositByUser.get(user.id) ?? 0;
        const reward = rewardByFriend.get(user.id) ?? 0;
        const status = user.referralRewardedAt
          ? 'Paid'
          : depositTotal <= 0
            ? 'No deposit yet'
            : depositTotal < minDeposit
              ? 'Below min deposit'
              : 'Due';
        return {
          id: user.id,
          name: user.username ? `@${user.username}` : user.firstName || user.telegramId,
          telegramId: user.telegramId,
          joinedAt: user.createdAt,
          referrerName: referrer
            ? referrer.username
              ? `@${referrer.username}`
              : referrer.firstName || referrer.telegramId
            : '-',
          referrerTelegramId: referrer?.telegramId || null,
          referrerEarnings: round2(referrer?.referralEarnings ?? 0),
          depositTotal,
          reward,
          status
        };
      })
    });
  } catch (error) {
    console.error('Referrals fetch error:', error);
    res.status(500).json({ error: 'Failed to fetch referrals' });
  }
});

router.get('/history', async (_req, res) => {
  try {
    const games = await prisma.game.findMany({
      where: { status: 'FINISHED' },
      orderBy: { createdAt: 'desc' },
      take: 50
    });

    const allWinnerIds = Array.from(new Set(games.flatMap((game) => game.winnerIds || [])));
    const winners = allWinnerIds.length
      ? await prisma.user.findMany({
          where: { id: { in: allWinnerIds } },
          select: { id: true, username: true, firstName: true, telegramId: true }
        })
      : [];
    const winnerById = new Map(winners.map((winner) => [winner.id, winner]));

    const history = games.map((game) => {
      const drawnNumbers = game.drawnNumbers || [];
      const winnerIds = game.winnerIds || [];
      const stored = game.winnerPrizes || [];
      const payouts =
        stored.length === winnerIds.length
          ? stored.map((value) => Number(value || 0))
          : splitNetPrize(game.prizePool, 0, winnerIds.length);
      return {
        id: game.id,
        endTime: game.endTime,
        prizePool: game.prizePool,
        platformFee: game.platformFee,
        drawnCount: drawnNumbers.length,
        winningNumber: drawnNumbers.length > 0 ? drawnNumbers[drawnNumbers.length - 1] : null,
        winners: winnerIds
          .map((winnerId, index) => {
            const winner = winnerById.get(winnerId);
            return winner ? { ...winner, prize: payouts[index] ?? 0 } : null;
          })
          .filter(Boolean)
      };
    });

    res.json(history);
  } catch (error) {
    console.error('History fetch error:', error);
    res.status(500).json({ error: 'Failed to fetch history' });
  }
});

const numericSettings = [
  'gameIntervalSec',
  'drawIntervalSec',
  'maxCardsPerGame',
  'minPlayersToStart',
  'platformFeePct',
  'platformFeeFlat',
  'withdrawalFee',
  'withdrawalFeePct',
  'withdrawalFeeMin',
  'withdrawalFeeMax',
  'cardPrice',
  'welcomeBonus',
  'minWithdrawal',
  'minGamesPlayed',
  'depositMin',
  'depositMax',
  'depositDailyLimit',
  'wagerMultiplier',
  'bonusWinCap',
  'referralBonus',
  'referralMinDeposit',
  'referralCommissionPct',
  'referralMaxPerUser'
] as const;

const integerSettings = [
  'gameIntervalSec',
  'drawIntervalSec',
  'maxCardsPerGame',
  'minPlayersToStart',
  'minGamesPlayed'
];

const booleanSettings = [
  'bonusWinCapEnabled',
  'streakEnabled',
  'tickerEnabled',
  'liveCountEnabled'
] as const;

router.post('/settings', upload.single('file'), async (req: any, res) => {
  try {
    const updateData: any = {};

    for (const field of numericSettings) {
      if (req.body[field] === undefined || req.body[field] === '') continue;
      const value = Number(req.body[field]);
      if (!Number.isFinite(value) || value < 0) {
        return res.status(400).json({ error: `Invalid value for ${field}.` });
      }
      updateData[field] = integerSettings.includes(field) ? Math.floor(value) : value;
    }

    for (const field of booleanSettings) {
      if (req.body[field] === undefined) continue;
      const raw = req.body[field];
      updateData[field] = raw === true || raw === 'true' || raw === 'on' || raw === '1' || raw === 1;
    }

    if (req.body.contactAgentUsername !== undefined) {
      const raw = String(req.body.contactAgentUsername ?? '').trim().replace(/^@/, '');
      if (raw && !/^[A-Za-z0-9_]{3,32}$/.test(raw)) {
        return res.status(400).json({ error: 'Contact agent username must be a Telegram username (letters, numbers, underscore).' });
      }
      updateData.contactAgentUsername = raw || null;
    }

    if (req.body.withdrawalFeeMode !== undefined) {
      const mode = String(req.body.withdrawalFeeMode).toUpperCase();
      if (mode !== 'PERCENT' && mode !== 'FLAT') {
        return res.status(400).json({ error: 'withdrawalFeeMode must be PERCENT or FLAT.' });
      }
      updateData.withdrawalFeeMode = mode;
    }

    if (req.body.streakRewards !== undefined && String(req.body.streakRewards).trim() !== '') {
      const rewards = String(req.body.streakRewards)
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean);
      const parsed = rewards.map((value) => Number(value));
      if (parsed.length === 0 || parsed.some((value) => !Number.isFinite(value) || value < 0)) {
        return res.status(400).json({ error: 'streakRewards must be comma-separated non-negative numbers.' });
      }
      updateData.streakRewards = parsed.join(',');
    }

    if (updateData.gameIntervalSec !== undefined && updateData.gameIntervalSec < 10) {
      return res.status(400).json({ error: 'gameIntervalSec must be at least 10 seconds.' });
    }
    if (updateData.drawIntervalSec !== undefined && updateData.drawIntervalSec < 1) {
      return res.status(400).json({ error: 'drawIntervalSec must be at least 1 second.' });
    }
    if (
      updateData.maxCardsPerGame !== undefined &&
      (updateData.maxCardsPerGame < 1 || updateData.maxCardsPerGame > 10)
    ) {
      return res.status(400).json({ error: 'maxCardsPerGame must be between 1 and 10.' });
    }
    if (
      updateData.minPlayersToStart !== undefined &&
      (updateData.minPlayersToStart < 1 || updateData.minPlayersToStart > 10)
    ) {
      return res.status(400).json({ error: 'minPlayersToStart must be between 1 and 10.' });
    }
    if (updateData.platformFeePct !== undefined && updateData.platformFeePct > 100) {
      return res.status(400).json({ error: 'platformFeePct cannot exceed 100.' });
    }
    if (updateData.cardPrice !== undefined && updateData.cardPrice <= 0) {
      return res.status(400).json({ error: 'cardPrice must be greater than 0.' });
    }
    if (updateData.depositDailyLimit !== undefined && updateData.depositDailyLimit > 0 && updateData.depositDailyLimit < 10) {
      return res.status(400).json({ error: 'depositDailyLimit must be 0 (unlimited) or at least 10.' });
    }
    if (
      updateData.wagerMultiplier !== undefined &&
      (updateData.wagerMultiplier < 0 || updateData.wagerMultiplier > 50)
    ) {
      return res.status(400).json({ error: 'wagerMultiplier must be between 0 and 50.' });
    }

    if (req.body.platformFeeMode !== undefined) {
      const mode = String(req.body.platformFeeMode).toUpperCase();
      if (mode !== 'PERCENT' && mode !== 'FLAT') {
        return res.status(400).json({ error: 'platformFeeMode must be PERCENT or FLAT.' });
      }
      updateData.platformFeeMode = mode;
    }

    const currentSettings = await prisma.settings.findUnique({ where: { id: 'singleton' } });

    if (req.body.rooms !== undefined) {
      let rawRooms = req.body.rooms;
      if (typeof rawRooms === 'string') {
        try {
          rawRooms = JSON.parse(rawRooms);
        } catch {
          return res.status(400).json({ error: 'Rooms must be a valid list.' });
        }
      }
      if (!Array.isArray(rawRooms) || rawRooms.length === 0) {
        return res.status(400).json({ error: 'Add at least one room.' });
      }
      if (rawRooms.length > 12) {
        return res.status(400).json({ error: 'You can have up to 12 rooms.' });
      }
      for (const item of rawRooms) {
        const price = Number(item?.price);
        if (!Number.isFinite(price) || price <= 0) {
          return res.status(400).json({ error: 'Each room needs a card price greater than 0.' });
        }
      }
      updateData.rooms = normalizeRooms(rawRooms, Number(currentSettings?.cardPrice ?? 10));
    }

    // A flat fee per card must leave some money in the prize pot.
    const effectiveCardPrice = Number(updateData.cardPrice ?? currentSettings?.cardPrice ?? 10);
    const effectiveFlat = Number(updateData.platformFeeFlat ?? currentSettings?.platformFeeFlat ?? 0);
    const effectiveFeeMode =
      updateData.platformFeeMode ?? currentSettings?.platformFeeMode ?? 'PERCENT';
    if (effectiveFeeMode === 'FLAT' && effectiveFlat >= effectiveCardPrice) {
      return res.status(400).json({
        error: 'Flat fee per card must be less than the card price.'
      });
    }
    const effectiveMinWithdrawal = updateData.minWithdrawal ?? currentSettings?.minWithdrawal ?? 50;
    const effectiveDepositMin = updateData.depositMin ?? currentSettings?.depositMin ?? 10;
    const effectiveDepositMax = updateData.depositMax ?? currentSettings?.depositMax ?? 100000;
    if (effectiveDepositMax <= effectiveDepositMin) {
      return res.status(400).json({ error: 'depositMax must be greater than depositMin.' });
    }

    const effectiveWithdrawalFeeMode =
      updateData.withdrawalFeeMode ?? currentSettings?.withdrawalFeeMode ?? 'PERCENT';

    // The minimum withdrawal must still leave a positive net payout after the
    // fee charged on that minimum amount (not after the global fee cap).
    let feeAtMinimum: number;
    if (effectiveWithdrawalFeeMode === 'FLAT') {
      feeAtMinimum = Number(updateData.withdrawalFee ?? currentSettings?.withdrawalFee ?? 20);
    } else {
      const pct = Number(updateData.withdrawalFeePct ?? currentSettings?.withdrawalFeePct ?? 2);
      const feeMin = Number(updateData.withdrawalFeeMin ?? currentSettings?.withdrawalFeeMin ?? 0);
      const feeMax = Number(updateData.withdrawalFeeMax ?? currentSettings?.withdrawalFeeMax ?? 0);
      feeAtMinimum = Math.max(feeMin, (effectiveMinWithdrawal * pct) / 100);
      if (feeMax > 0) feeAtMinimum = Math.min(feeMax, feeAtMinimum);
    }
    if (feeAtMinimum > 0 && effectiveMinWithdrawal <= feeAtMinimum) {
      return res.status(400).json({
        error: 'minWithdrawal must be greater than the withdrawal fee charged at that amount.'
      });
    }

    const effectiveFeeMin = Number(
      updateData.withdrawalFeeMin ?? currentSettings?.withdrawalFeeMin ?? 0
    );
    const effectiveFeeMax = Number(
      updateData.withdrawalFeeMax ?? currentSettings?.withdrawalFeeMax ?? 0
    );
    if (effectiveFeeMax > 0 && effectiveFeeMax < effectiveFeeMin) {
      return res.status(400).json({ error: 'withdrawalFeeMax must be greater than withdrawalFeeMin (or 0 for no cap).' });
    }
    if (
      updateData.referralCommissionPct !== undefined &&
      updateData.referralCommissionPct > 100
    ) {
      return res.status(400).json({ error: 'referralCommissionPct cannot exceed 100.' });
    }

    if (
      updateData.autoAdvertTime &&
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(updateData.autoAdvertTime))
    ) {
      return res.status(400).json({ error: 'autoAdvertTime must use 24-hour HH:MM format.' });
    }

    for (const field of ['autoAdvertMessage', 'autoAdvertImageUrl', 'autoAdvertVideoUrl', 'autoAdvertTime']) {
      if (req.body[field] !== undefined) {
        updateData[field] = req.body[field] === '' ? null : req.body[field];
      }
    }

    if (req.file && bot) {
      const telegramId = (req as any).user?.telegramId;
      if (!telegramId) {
        return res.status(400).json({
          error: 'No admin Telegram account is linked. Set ADMIN_TELEGRAM_IDS and log in as that account, or use an image/video URL.'
        });
      }

      if (req.file.mimetype.startsWith('video/')) {
        const msg = await bot.telegram.sendVideo(telegramId, { source: req.file.buffer });
        updateData.autoAdvertVideoUrl = (msg as any).video.file_id;
        updateData.autoAdvertImageUrl = null;
      } else {
        const msg = await bot.telegram.sendPhoto(telegramId, { source: req.file.buffer });
        updateData.autoAdvertImageUrl = (msg as any).photo[(msg as any).photo.length - 1].file_id;
        updateData.autoAdvertVideoUrl = null;
      }
    }

    const settings = await prisma.settings.upsert({
      where: { id: 'singleton' },
      update: updateData,
      create: {
        gameIntervalSec: updateData.gameIntervalSec ?? 120,
        drawIntervalSec: updateData.drawIntervalSec ?? 2,
        maxCardsPerGame: updateData.maxCardsPerGame ?? 5,
        ...updateData
      }
    });

    invalidateSettingsCache();
    io.emit('config_updated', { settings });
    res.json(settings);
  } catch (error) {
    console.error('Settings update error:', error);
    res.status(500).json({ error: 'Failed to update settings' });
  }
});

router.post('/force-start', async (_req, res) => {
  try {
    const waitingGames = await prisma.game.findMany({
      where: { status: 'WAITING' },
      select: { id: true, roomId: true }
    });
    if (waitingGames.length === 0) return res.status(400).json({ error: 'No waiting game to start.' });

    const targetStart = new Date(Date.now() + 2000);
    await prisma.game.updateMany({
      where: { status: 'WAITING' },
      data: { startTime: targetStart }
    });
    for (const waitingGame of waitingGames) {
      io.emit('game_sync', {
        gameId: waitingGame.id,
        roomId: waitingGame.roomId,
        startTime: targetStart.toISOString(),
        serverTime: Date.now()
      });
    }

    res.json({ success: true, message: 'Game start forced in 2 seconds.' });
  } catch (error) {
    console.error('Force start error:', error);
    res.status(500).json({ error: 'Failed to force start game' });
  }
});

router.get('/payouts', async (req, res) => {
  try {
    const requestedStatus = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : 'PENDING';
    const allowedStatuses = ['PENDING', 'COMPLETED', 'FAILED'];
    if (requestedStatus !== 'ALL' && !allowedStatuses.includes(requestedStatus)) {
      return res.status(400).json({ error: 'Invalid payout status filter.' });
    }

    const payouts = await prisma.transaction.findMany({
      where: {
        type: 'WITHDRAW',
        status: requestedStatus === 'ALL' ? undefined : (requestedStatus as any)
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: {
        user: { select: { id: true, username: true, firstName: true, lastName: true, telegramId: true } }
      }
    });

    // Surface the amount the admin must actually send (gross minus fee).
    res.json(
      payouts.map((payout) => {
        const metadata = (payout.metadata || {}) as { fee?: number; finalAmount?: number };
        const fee = Number(metadata.fee || 0);
        const netAmount =
          metadata.finalAmount !== undefined
            ? Number(metadata.finalAmount)
            : Math.round((payout.amount - fee) * 100) / 100;
        return { ...payout, fee, netAmount };
      })
    );
  } catch (error) {
    console.error('Payout list error:', error);
    res.status(500).json({ error: 'Failed to fetch payouts' });
  }
});

router.post('/payouts/:id/approve', async (req, res) => {
  try {
    const processedBy = `admin:${(req as any).adminSubject || 'unknown'}`;
    const telebirrRef =
      typeof req.body?.telebirrRef === 'string' ? req.body.telebirrRef.trim().slice(0, 120) : '';
    const payout = await prisma.transaction.findUnique({
      where: { id: req.params.id },
      select: {
        userId: true,
        type: true,
        status: true,
        metadata: true,
        payoutPhone: true,
        amount: true,
        user: { select: { telegramId: true } }
      }
    });
    if (!payout || payout.type !== 'WITHDRAW' || payout.status !== 'PENDING') {
      return res.status(409).json({ error: 'Payout is not pending anymore.' });
    }

    const metadata = {
      ...((payout.metadata as Record<string, unknown> | null) || {}),
      ...(telebirrRef ? { telebirrRef } : {}),
      paidAt: new Date().toISOString(),
      paidBy: processedBy
    };

    const result = await prisma.transaction.updateMany({
      where: { id: req.params.id, type: 'WITHDRAW', status: 'PENDING' },
      data: { status: 'COMPLETED', processedBy, metadata }
    });
    if (result.count === 0) {
      return res.status(409).json({ error: 'Payout is not pending anymore.' });
    }
    if (payout.user?.telegramId) {
      io.to(`user:${payout.user.telegramId}`).emit('payout_updated', {
        userId: payout.userId,
        status: 'COMPLETED',
        telebirrRef: telebirrRef || null
      });
    }
    // Tell the player in Telegram too, so the paid status arrives even when
    // the mini app is closed.
    if (bot && payout.user?.telegramId) {
      const netAmount = Number((payout.metadata as any)?.finalAmount ?? payout.amount);
      const text = [
        '✅ የገንዘብ ማውጣት ጥያቄዎ ተከፍሏል።',
        `መጠን: ${netAmount.toFixed(2)} ብር`,
        telebirrRef ? `የቴሌብር ማጣቀሻ: ${telebirrRef}` : '',
        'Relax Bingo ስለተጫወቱ እናመሰግናለን!'
      ]
        .filter(Boolean)
        .join('\n');
      bot.telegram.sendMessage(payout.user.telegramId, text).catch(() => undefined);
    }
    res.json({
      success: true,
      message: telebirrRef
        ? `Withdrawal marked as paid (Telebirr ref ${telebirrRef}).`
        : 'Withdrawal marked as paid.',
      telebirrRef: telebirrRef || null
    });
  } catch (error) {
    console.error('Payout approve error:', error);
    res.status(500).json({ error: 'Failed to approve payout' });
  }
});

router.post('/payouts/:id/reject', async (req, res) => {
  try {
    const payout = await prisma.transaction.findUnique({
      where: { id: req.params.id },
      include: { user: { select: { telegramId: true } } }
    });
    if (!payout || payout.type !== 'WITHDRAW' || payout.status !== 'PENDING') {
      return res.status(409).json({ error: 'Payout is not pending anymore.' });
    }

    const metadata = (payout.metadata || {}) as { fromWinning?: number; fromDeposit?: number };
    let fromWinning = Number(metadata.fromWinning || 0);
    const fromDeposit = Number(metadata.fromDeposit || 0);
    // Legacy PENDING rows without metadata: refund the full held amount.
    if (fromWinning + fromDeposit <= 0) fromWinning = payout.amount;
    const processedBy = `admin:${(req as any).adminSubject || 'unknown'}`;

    const rejected = await prisma.$transaction(async (tx) => {
      const updated = await tx.transaction.updateMany({
        where: { id: payout.id, status: 'PENDING' },
        data: { status: 'FAILED', processedBy }
      });
      if (updated.count === 0) return false;

      await tx.user.update({
        where: { id: payout.userId },
        data: {
          winningBalance: { increment: fromWinning },
          depositBalance: { increment: fromDeposit }
        }
      });
      return true;
    });

    if (!rejected) {
      return res.status(409).json({ error: 'Payout is not pending anymore.' });
    }

    if (payout.user?.telegramId) {
      io.to(`user:${payout.user.telegramId}`).emit('payout_updated', {
        userId: payout.userId,
        status: 'FAILED'
      });
    }
    if (bot && payout.user?.telegramId) {
      bot.telegram
        .sendMessage(
          payout.user.telegramId,
          `❌ የ${Number(payout.amount || 0).toFixed(2)} ብር የገንዘብ ማውጣት ጥያቄዎ ተቀባይነት አላገኘም። ገንዘቡ ወደ ሂሳብዎ ተመላሽ ሆኗል።`
        )
        .catch(() => undefined);
    }
    res.json({ success: true, message: 'Withdrawal rejected and funds returned.' });
  } catch (error) {
    console.error('Payout reject error:', error);
    res.status(500).json({ error: 'Failed to reject payout' });
  }
});

router.post('/broadcast', upload.single('file'), async (req: any, res) => {
  try {
    if (!bot) return res.status(503).json({ error: 'Telegram Bot is not running on this server instance.' });

    const { message, imageUrl, videoUrl, buttonText } = req.body;
    if (!message && !imageUrl && !videoUrl && !req.file) {
      return res.status(400).json({ error: 'Message, image, or video is required.' });
    }

    // The button opens the Mini App. No link configured → send without a button.
    const replyMarkup = promoKeyboard(buttonText);

    const users = await prisma.user.findMany({ select: { telegramId: true } });
    if (users.length === 0) return res.status(400).json({ error: 'No registered users to broadcast to.' });

    res.json({
      success: true,
      button: Boolean(replyMarkup),
      message: `Broadcast started to ${users.length} users in the background.`
    });

    (async () => {
      let successCount = 0;
      let failCount = 0;
      let cachedFileId: string | null = null;

      for (const user of users) {
        try {
          const userMarkup = promoKeyboard(buttonText, user.telegramId);
          const extra = userMarkup ? { reply_markup: userMarkup } : {};
          if (req.file) {
            if (req.file.mimetype.startsWith('video/')) {
              if (cachedFileId) {
                await bot!.telegram.sendVideo(user.telegramId, cachedFileId, { caption: message, ...extra });
              } else {
                const msg = await bot!.telegram.sendVideo(user.telegramId, { source: req.file.buffer }, { caption: message, ...extra });
                cachedFileId = (msg as any).video.file_id;
              }
            } else {
              if (cachedFileId) {
                await bot!.telegram.sendPhoto(user.telegramId, cachedFileId, { caption: message, ...extra });
              } else {
                const msg = await bot!.telegram.sendPhoto(user.telegramId, { source: req.file.buffer }, { caption: message, ...extra });
                cachedFileId = (msg as any).photo[(msg as any).photo.length - 1].file_id;
              }
            }
          } else if (videoUrl) {
            await bot.telegram.sendVideo(user.telegramId, videoUrl, { caption: message, ...extra });
          } else if (imageUrl) {
            await bot.telegram.sendPhoto(user.telegramId, imageUrl, { caption: message, ...extra });
          } else if (message) {
            await bot.telegram.sendMessage(user.telegramId, message, extra);
          }
          successCount++;
          await new Promise((resolve) => setTimeout(resolve, 50));
        } catch {
          failCount++;
        }
      }
      console.log(`[Broadcast Finished] Success: ${successCount}, Failed: ${failCount}`);
    })();
  } catch (error) {
    console.error('Broadcast error:', error);
    res.status(500).json({ error: 'Failed to broadcast message' });
  }
});

router.get('/ping', (_req, res) => {
  res.json({ success: true, message: 'Server is awake and running!' });
});

// ---------------------------------------------------------------------------
// Manual deposit verification.
//
// The public receipt check runs in the background; this queue is the fallback
// for receipts the bank could not confirm (timeouts, unreadable PDFs) and for
// players who paid from someone else's phone. Approving is always an explicit
// override and is recorded with the admin's identity.
// ---------------------------------------------------------------------------

function parseStatusFilter(raw: unknown): 'PENDING' | 'COMPLETED' | 'FAILED' | 'ALL' | null {
  const status = String(raw ?? 'PENDING').toUpperCase();
  const allowed = ['PENDING', 'COMPLETED', 'FAILED', 'ALL'];
  return allowed.includes(status) ? (status as any) : null;
}

router.get('/verifications', async (req, res) => {
  try {
    const status = parseStatusFilter(req.query.status);
    if (!status) return res.status(400).json({ error: 'Invalid status filter.' });

    const deposits = await prisma.transaction.findMany({
      where: {
        type: 'DEPOSIT',
        paymentMethod: 'MANUAL',
        ...(status === 'ALL' ? {} : { status: status as any })
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
      select: {
        id: true,
        amount: true,
        status: true,
        createdAt: true,
        reference: true,
        proofRef: true,
        proofUrl: true,
        proofImageName: true,
        proofImageType: true,
        metadata: true,
        user: {
          select: {
            id: true,
            telegramId: true,
            username: true,
            firstName: true,
            lastName: true,
            phoneNumber: true
          }
        }
      }
    });

    res.json(deposits);
  } catch (error) {
    console.error('Verification list error:', error);
    res.status(500).json({ error: 'Failed to load manual deposits.' });
  }
});

// The screenshot is served separately so the queue stays light.
router.get('/verifications/:id/proof', async (req, res) => {
  try {
    const deposit = await prisma.transaction.findUnique({
      where: { id: req.params.id },
      select: {
        type: true,
        paymentMethod: true,
        proofImageBytes: true,
        proofImageType: true
      }
    });
    if (!deposit || deposit.type !== 'DEPOSIT' || deposit.paymentMethod !== 'MANUAL') {
      return res.status(404).json({ error: 'Receipt screenshot not found.' });
    }
    if (!deposit.proofImageBytes) {
      return res.status(404).json({ error: 'This deposit has no screenshot.' });
    }
    res.set('Content-Type', deposit.proofImageType || 'image/png');
    res.set('Cache-Control', 'private, no-store');
    res.send(Buffer.from(deposit.proofImageBytes));
  } catch (error) {
    console.error('Verification proof error:', error);
    res.status(500).json({ error: 'Failed to load the screenshot.' });
  }
});

// Re-run the public receipt check. This is what the admin presses when the
// bank was down during the first attempt.
router.post('/verifications/:id/recheck', async (req, res) => {
  try {
    const deposit = await prisma.transaction.findUnique({
      where: { id: req.params.id },
      select: { id: true, type: true, status: true, paymentMethod: true }
    });
    if (
      !deposit ||
      deposit.type !== 'DEPOSIT' ||
      deposit.paymentMethod !== 'MANUAL' ||
      deposit.status !== 'PENDING'
    ) {
      return res.status(409).json({ error: 'This deposit is not pending anymore.' });
    }

    const result = await runManualVerification(deposit.id);
    res.json({
      success: true,
      outcome: result.outcome,
      reason: result.reason,
      message:
        result.outcome === 'VERIFIED'
          ? 'The receipt matches. The player was credited.'
          : result.outcome === 'COMPLETED'
            ? 'This deposit is already completed.'
            : result.outcome === 'FAILED'
              ? `The receipt was rejected: ${result.reason}`
              : `The bank could not confirm it yet: ${result.reason}`
    });
  } catch (error) {
    console.error('Verification recheck error:', error);
    res.status(500).json({ error: 'Failed to check this deposit.' });
  }
});

// Approve a pending deposit. `override` means the admin is crediting it even
// though the automatic check did not verify it, so a reason is required.
router.post('/verifications/:id/approve', async (req, res) => {
  try {
    const override = req.body?.override === true || req.body?.override === 'true';
    const reason = String(req.body?.reason ?? '').trim().slice(0, 300);
    if (override && reason.length < 3) {
      return res.status(400).json({ error: 'Please write why you are approving this receipt.' });
    }

    const result = await creditManualDeposit(req.params.id, {
      processedBy: 'admin',
      override,
      overrideReason: reason || undefined
    });
    if (result.duplicateRef) {
      return res.status(409).json({
        error: `Receipt ${result.duplicateRef} was already used for another deposit.`
      });
    }
    if (!result.credited || !result.deposit) {
      return res.status(409).json({ error: 'This deposit is not pending anymore.' });
    }

    res.json({
      success: true,
      message: `Deposit of ${Number(result.deposit.amount).toFixed(2)} ETB approved.`
    });
  } catch (error) {
    console.error('Verification approve error:', error);
    res.status(500).json({ error: 'Failed to approve the deposit.' });
  }
});

router.post('/verifications/:id/reject', async (req, res) => {
  try {
    const reason = String(req.body?.reason ?? '').trim().slice(0, 300);
    if (reason.length < 3) {
      return res.status(400).json({ error: 'Please write why this receipt was rejected.' });
    }

    const result = await rejectManualDeposit(req.params.id, {
      processedBy: 'admin',
      reason
    });
    if (!result.rejected) {
      return res.status(409).json({ error: 'This deposit is not pending anymore.' });
    }

    res.json({ success: true, message: 'Deposit rejected. No money was added.' });
  } catch (error) {
    console.error('Verification reject error:', error);
    res.status(500).json({ error: 'Failed to reject the deposit.' });
  }
});

export default router;
