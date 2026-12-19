import crypto from 'crypto';
import express from 'express';
import multer from 'multer';
import { Prisma } from '@prisma/client';
import axios from 'axios';
import { prisma } from '../db';
import {
  generateCardGridFor,
  checkBingo,
  findValidBingoClaimCard,
  splitNetPrize,
  calculatePlatformFee
} from '../gameEngine';
import { bot, io } from '../server';
import {
  getSettings,
  registerBingoCall,
  getEngineDebugState,
  invalidateSettingsCache
} from '../game/engine';
import {
  verifyTelegramWebAppData,
  optionalTelegramAuth,
  getRequester
} from '../middleware/telegramAuth';
import { config } from '../config';
import { signSession } from '../session';
import { enabledAccountsOf, manualAccountsOf, METHOD_LABELS } from '../paymentAccounts';
import {
  extractReference,
  extractReceiptUrl,
  isValidReference
} from '../services/receiptVerifier';
import { runManualVerification } from '../services/manualDeposit';
import { requestWithdrawal, WithdrawalError } from '../services/withdrawals';
import { attachReferral } from '../services/referrals';
import { adminTelegramIdsOf, supportLinkOf } from '../services/adminNotify';
import { roomsOf } from '../rooms';

const router = express.Router();

// Receipt screenshots are kept in memory only for the length of the request,
// then stored with the transaction so they survive a redeploy.
const receiptUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 }
});

const uploadProof = (req: express.Request, res: express.Response, next: express.NextFunction) => {
  receiptUpload.single('proofImage')(req, res, (error: any) => {
    if (error?.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ error: 'The screenshot is too large. Maximum size is 10MB.' });
    }
    if (error) return res.status(400).json({ error: 'The screenshot could not be read.' });
    next();
  });
};

class ApiError extends Error {
  status: number;
  code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// Prisma codes raised when the database is slow, the connection pool is full,
// or a transaction waited too long. They are temporary, not bugs.
const DB_BUSY_CODES = new Set(['P1001', 'P1002', 'P1017', 'P2024', 'P2028']);

function isDatabaseBusy(error: any): boolean {
  return DB_BUSY_CODES.has(error?.code);
}

function sendError(res: express.Response, error: unknown) {
  if (error instanceof ApiError) {
    return res.status(error.status).json({ error: error.message, code: error.code });
  }
  // Name the route in the log so the failing endpoint is visible on Render.
  console.error(`[api] ${res.req?.method} ${res.req?.originalUrl} failed:`, error);
  if (isDatabaseBusy(error)) {
    res.setHeader('Retry-After', '3');
    return res.status(503).json({ error: 'Server is busy. Please try again.', code: 'SERVER_BUSY' });
  }
  return res.status(500).json({ error: 'Internal server error' });
}

// Manual deposits are checked against a public receipt page. Cap the attempts
// so a player cannot hammer the checkers or guess transaction numbers.
const MANUAL_ATTEMPT_WINDOW_MS = 10 * 60 * 1000;
const MANUAL_ATTEMPT_LIMIT = 8;
const manualAttempts = new Map<string, { count: number; resetAt: number }>();

function takeManualAttempt(userId: string): boolean {
  const now = Date.now();
  // Keep the map from growing forever in a long-running process.
  if (manualAttempts.size > 2000) {
    for (const [key, entry] of manualAttempts) {
      if (entry.resetAt <= now) manualAttempts.delete(key);
    }
  }

  const entry = manualAttempts.get(userId);
  if (!entry || entry.resetAt <= now) {
    manualAttempts.set(userId, { count: 1, resetAt: now + MANUAL_ATTEMPT_WINDOW_MS });
    return true;
  }
  if (entry.count >= MANUAL_ATTEMPT_LIMIT) return false;
  entry.count += 1;
  return true;
}

// Retry work that never reached the database because it was unavailable or the
// pool was full. A purchase that already committed is safe: the retry then sees
// the card as taken and returns 409 instead of charging twice.
async function withDbRetry<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error: any) {
    if (!isDatabaseBusy(error)) throw error;
    await new Promise((resolve) => setTimeout(resolve, 300));
    return work();
  }
}

async function runSerializable<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await prisma.$transaction(work, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        maxWait: 10000,
        timeout: 20000
      });
    } catch (error: any) {
      if (error?.code === 'P2034' && attempt < 2) continue;
      throw error;
    }
  }
  throw new Error('Transaction retries exhausted');
}

// Used by card purchases: the `FOR UPDATE` user lock serializes same-user buys,
// and ReadCommitted guarantees later statements see the previous commit (a
// Serializable snapshot taken before the lock could miss a just-inserted card).
async function runLocked<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  // maxWait/timeout are raised from the defaults (2 s / 5 s): on a small free
  // database a query can take 2 s, so the default limits turned a normal card
  // purchase into a P2028 timeout and a 500 error.
  return prisma.$transaction(work, {
    isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
    maxWait: 10000,
    timeout: 20000
  });
}

const protectedRoutes = [
  '/user/wallet',
  '/user/transactions',
  '/user/sync',
  '/user/referral',
  '/user/streak',
  '/user/contact',
  '/game/buy-card',
  '/game/cancel-cards',
  '/game/cancel-card',
  '/game/bingo',
  '/wallet/deposit',
  '/wallet/verify',
  '/wallet/withdraw',
  '/wallet/withdrawals'
];
router.use(protectedRoutes, verifyTelegramWebAppData);

function resolveRoom(settings: any, roomId: unknown) {
  const rooms = roomsOf(settings);
  const wanted = typeof roomId === 'string' ? roomId : '';
  const room = rooms.find((item) => item.id === wanted) || rooms[0]!;
  return { rooms, room };
}

function publicSettings(settings: any) {
  return {
    bingoMode: settings?.bingoMode === 'MANUAL' ? 'MANUAL' : 'AUTO',
    cardPrice: settings?.cardPrice ?? 10,
    rooms: roomsOf(settings),
    maxCardsPerGame: settings?.maxCardsPerGame ?? 5,
    gameIntervalSec: settings?.gameIntervalSec ?? 120,
    drawIntervalSec: settings?.drawIntervalSec ?? 2,
    withdrawalFee: settings?.withdrawalFee ?? 20,
    withdrawalFeeMode: settings?.withdrawalFeeMode ?? 'PERCENT',
    withdrawalFeePct: settings?.withdrawalFeePct ?? 2,
    withdrawalFeeMin: settings?.withdrawalFeeMin ?? 10,
    withdrawalFeeMax: settings?.withdrawalFeeMax ?? 100,
    minWithdrawal: settings?.minWithdrawal ?? 50,
    minGamesPlayed: settings?.minGamesPlayed ?? 5,
    welcomeBonus: settings?.welcomeBonus ?? 10,
    platformFeeMode: settings?.platformFeeMode === 'FLAT' ? 'FLAT' : 'PERCENT',
    platformFeePct: settings?.platformFeePct ?? 10,
    platformFeeFlat: settings?.platformFeeFlat ?? 1,
    minPlayersToStart: settings?.minPlayersToStart ?? 2,
    depositMin: settings?.depositMin ?? 10,
    depositMax: settings?.depositMax ?? 10000,
    depositDailyLimit: settings?.depositDailyLimit ?? 20000,
    wagerMultiplier: settings?.wagerMultiplier ?? 5,
    bonusWinCapEnabled: Boolean(settings?.bonusWinCapEnabled),
    bonusWinCap: settings?.bonusWinCap ?? 0,
    referralBonus: settings?.referralBonus ?? 20,
    referralMinDeposit: settings?.referralMinDeposit ?? 50,
    referralCommissionPct: settings?.referralCommissionPct ?? 0,
    referralMaxPerUser: settings?.referralMaxPerUser ?? 200,
    streakEnabled: Boolean(settings?.streakEnabled),
    streakRewards: settings?.streakRewards ?? '2,3,4,6,8,10,15',
    tickerEnabled: Boolean(settings?.tickerEnabled),
    liveCountEnabled: Boolean(settings?.liveCountEnabled),
    paymentMode: paymentModeOf(settings),
    manualPaymentPhone: settings?.manualPaymentPhone ?? '',
    manualPaymentName: settings?.manualPaymentName ?? '',
    manualPaymentNote: settings?.manualPaymentNote ?? '',
    // Contact agent / support link set by the admin panel.
    supportUrl: supportLinkOf(settings),
    // Show the accounts only in manual mode. In a Chapa mode the player must
    // not see a bank number.
    manualPaymentAccounts:
      paymentModeOf(settings) === 'MANUAL'
        ? enabledAccountsOf(settings).map((account) => ({
            id: account.id,
            method: account.method,
            number: account.number,
            name: account.name
          }))
        : []
  };
}

function slimUser(user: any) {
  if (!user) return null;
  const totalWagered = Number(user.totalWagered || 0);
  const wagerRequired = Number(user.wagerRequired || 0);
  const winningBalance = Number(user.winningBalance || 0);
  const rolloverRemaining = Math.max(0, wagerRequired - totalWagered);
  const lockedWinning = Math.min(winningBalance, rolloverRemaining);
  return {
    id: user.id,
    username: user.username,
    firstName: user.firstName,
    lastName: user.lastName,
    welcomeBonus: user.welcomeBonus,
    depositBalance: user.depositBalance,
    winningBalance: user.winningBalance,
    gamesPlayed: user.gamesPlayed,
    totalWagered,
    wagerRequired,
    rolloverRemaining,
    lockedWinning,
    withdrawableWinning: Math.max(0, winningBalance - lockedWinning),
    loginStreak: user.loginStreak ?? 0,
    phoneNumber: user.phoneNumber ?? null,
    referralCode: user.referralCode ?? null,
    referralEarnings: user.referralEarnings ?? 0
  };
}

function makeReferralCode(): string {
  return crypto.randomBytes(4).toString('hex');
}

function parseStreakRewards(raw: unknown): number[] {
  const values = String(raw ?? '')
    .split(',')
    .map((value) => Number(value.trim()))
    .filter((value) => Number.isFinite(value) && value >= 0);
  return values.length > 0 ? values : [2, 3, 4, 6, 8, 10, 15];
}

function streakState(user: any, settings: any) {
  const rewards = parseStreakRewards(settings?.streakRewards);
  const now = new Date();
  const last = user?.lastStreakClaim ? new Date(user.lastStreakClaim) : null;
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const lastUtc = last
    ? Date.UTC(last.getUTCFullYear(), last.getUTCMonth(), last.getUTCDate())
    : null;
  const diff = lastUtc === null ? null : Math.round((todayUtc - lastUtc) / 86400000);

  let nextStreak: number;
  if (diff === null) nextStreak = 1;
  else if (diff <= 0) nextStreak = Math.max(1, Number(user.loginStreak || 0));
  else if (diff === 1) nextStreak = Math.min(7, Number(user.loginStreak || 0) + 1);
  else nextStreak = 1;

  const claimedToday = diff === 0;
  const currentStreak = claimedToday ? Number(user?.loginStreak || nextStreak) : nextStreak;
  const reward = rewards[Math.min(6, currentStreak - 1)] ?? rewards[0] ?? 0;
  return {
    enabled: Boolean(settings?.streakEnabled),
    rewards,
    streak: currentStreak,
    claimedToday,
    claimable: Boolean(settings?.streakEnabled) && !claimedToday,
    reward: claimedToday ? 0 : reward
  };
}

// Referral bookkeeping lives in services/referrals so the deposit helpers and
// the admin routes can use it without importing this router.
import { creditReferralForDeposit } from '../services/referrals';
export { creditReferralForDeposit } from '../services/referrals';

function totalBalance(user: any): number {
  return (user.welcomeBonus || 0) + (user.depositBalance || 0) + (user.winningBalance || 0);
}

async function findUserByTelegramId(telegramId: string) {
  return prisma.user.findUnique({ where: { telegramId } });
}

function makeReference(prefix: string): string {
  return `${prefix}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
}

type PaymentMode = 'CHAPA_LIVE' | 'CHAPA_TEST' | 'MANUAL';

// The super admin picks exactly one mode. A bad stored value falls back to the
// Chapa test mode so deposits never take an unexpected path.
function paymentModeOf(settings: any): PaymentMode {
  const value = String(settings?.paymentMode || 'CHAPA_TEST').toUpperCase();
  if (value === 'CHAPA_LIVE' || value === 'CHAPA_TEST' || value === 'MANUAL') return value;
  return 'CHAPA_TEST';
}

function chapaKeyForMode(mode: 'CHAPA_LIVE' | 'CHAPA_TEST'): string {
  if (mode === 'CHAPA_LIVE') return config.chapaSecretKey;
  return config.chapaTestSecretKey || config.chapaSecretKey;
}

// Only allow post-payment redirects back to origins we control, so a crafted
// request cannot bounce users to a phishing page after a real Chapa checkout.
function safeReturnUrl(candidate: string, fallback: string): string {
  if (!candidate) return fallback;

  const allowedOrigins = new Set<string>();
  const addOrigin = (value: string) => {
    if (!value) return;
    try {
      allowedOrigins.add(new URL(value).origin);
    } catch {
      // Not a URL; ignore.
    }
  };

  config.allowedOrigins.forEach(addOrigin);
  addOrigin(config.miniAppUrl);
  addOrigin(config.frontendUrl);
  addOrigin(config.backendUrl);

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return fallback;
    return allowedOrigins.has(parsed.origin) ? candidate : fallback;
  } catch {
    return fallback;
  }
}

function requireTelegramId(req: express.Request): string {
  const requester = getRequester(req);
  if (!requester) throw new ApiError(401, 'Unauthorized: missing Telegram identity.');
  return requester.telegramId;
}

// Exchange verified short-lived initData for a longer signed session token.
router.post('/auth/session', verifyTelegramWebAppData, (req, res) => {
  const requester = getRequester(req);
  if (!requester) return res.status(401).json({ error: 'Unauthorized: missing Telegram identity.' });

  const token = signSession(requester.telegramId);
  if (!token) {
    return res.status(503).json({ error: 'Session signing is not configured on the server.' });
  }
  res.json({ token, expiresIn: config.sessionTtlSeconds });
});

// Public runtime configuration for the Mini App.
router.get('/config', async (_req, res) => {
  try {
    const settings = await getSettings();
    res.json(publicSettings(settings));
  } catch (error) {
    sendError(res, error);
  }
});

router.get('/user/wallet', async (req, res) => {
  try {
    const telegramId = requireTelegramId(req);
    const user = await findUserByTelegramId(telegramId);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const pendingWithdrawals = await prisma.transaction.count({
      where: { userId: user.id, type: 'WITHDRAW', status: 'PENDING' }
    });

    res.json({ ...slimUser(user), pendingWithdrawals });
  } catch (error) {
    sendError(res, error);
  }
});

router.get('/user/transactions', async (req, res) => {
  try {
    const telegramId = requireTelegramId(req);
    const user = await findUserByTelegramId(telegramId);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const transactions = await prisma.transaction.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: 'desc' },
      take: 30
    });
    res.json(transactions);
  } catch (error) {
    sendError(res, error);
  }
});

// Identity always comes from signed Telegram initData, never from the body.
router.post('/user/sync', async (req, res) => {
  try {
    const requester = getRequester(req);
    if (!requester) return res.status(401).json({ error: 'Unauthorized: missing Telegram identity.' });

    const signedUser = requester.user;
    const body = req.body || {};
    const settings = await getSettings();

    // Only overwrite profile fields that were actually provided. A session
    // token carries no Telegram profile, so sending nulls would erase it.
    const profile: { username?: string; firstName?: string; lastName?: string } = {};
    const username = signedUser?.username ?? body.username;
    const firstName = signedUser?.first_name ?? body.firstName;
    const lastName = signedUser?.last_name ?? body.lastName;
    if (typeof username === 'string' && username) profile.username = username;
    if (typeof firstName === 'string' && firstName) profile.firstName = firstName;
    if (typeof lastName === 'string' && lastName) profile.lastName = lastName;

    const existingUser = await prisma.user.findUnique({
      where: { telegramId: requester.telegramId },
      select: { id: true }
    });
    const welcomeAmount = Math.max(0, Number(settings?.welcomeBonus ?? 10));

    let user = await prisma.user.upsert({
      where: { telegramId: requester.telegramId },
      update: { ...profile, lastActiveAt: new Date() },
      create: {
        telegramId: requester.telegramId,
        welcomeBonus: welcomeAmount,
        referralCode: makeReferralCode(),
        lastActiveAt: new Date(),
        ...profile
      }
    });

    // Record the welcome bonus as a real transaction, so the admin dashboard
    // shows the true amount of bonus money the platform gave away.
    if (!existingUser && welcomeAmount > 0) {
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

    // Older accounts predate referral codes.
    if (!user.referralCode) {
      try {
        user = await prisma.user.update({
          where: { id: user.id },
          data: { referralCode: makeReferralCode() }
        });
      } catch {
        // A rare unique collision just leaves the code for the next sync.
      }
    }

    // A friend can only be attached before their first completed deposit.
    // The referrer is paid later, when the friend's qualifying deposit is
    // credited (creditReferralForDeposit).
    const rawRef =
      typeof body.referralCode === 'string'
        ? body.referralCode
        : typeof body.startParam === 'string'
          ? body.startParam
          : '';
    if (rawRef && !user.referredById) {
      const attached = await attachReferral(user.id, rawRef).catch(() => false);
      if (attached) {
        user = await prisma.user.findUnique({ where: { id: user.id } }).then((row) => row || user);
      }
    }

    res.json(slimUser(user));
  } catch (error) {
    sendError(res, error);
  }
});

// Stake rooms with their current round. Used by the wager lobby.
router.get('/game/rooms', async (_req, res) => {
  try {
    const settings = await getSettings();
    const rooms = roomsOf(settings);
    const games = await prisma.game.findMany({
      where: {
        status: { in: ['WAITING', 'ACTIVE'] },
        roomId: { in: rooms.map((room) => room.id) }
      },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        roomId: true,
        status: true,
        playerCount: true,
        prizePool: true,
        startTime: true
      }
    });
    const byRoom = new Map<string, (typeof games)[number]>();
    for (const game of games) {
      if (game.roomId && !byRoom.has(game.roomId)) byRoom.set(game.roomId, game);
    }
    res.json({
      rooms: rooms.map((room) => {
        const game = byRoom.get(room.id);
        return {
          id: room.id,
          name: room.name,
          price: room.price,
          status: game?.status || 'NONE',
          gameId: game?.id || null,
          playerCount: game?.playerCount || 0,
          prizePool: game?.prizePool || 0,
          startTime: game?.startTime || null
        };
      }),
      serverTime: Date.now()
    });
  } catch (error) {
    sendError(res, error);
  }
});

// Public game state; signed-in users additionally receive their own cards.
router.get('/game/current', optionalTelegramAuth, async (req, res) => {
  try {
    const requester = getRequester(req);
    const settings = await getSettings();
    const { rooms, room } = resolveRoom(settings, req.query.roomId);
    const game = await prisma.game.findFirst({
      where: { status: { in: ['WAITING', 'ACTIVE'] }, roomId: room.id },
      orderBy: { createdAt: 'desc' }
    });

    if (!game) {
      return res.json({
        status: 'NONE',
        message: 'No active game. A new round will start shortly.',
        roomId: room.id,
        rooms,
        user: null,
        cards: [],
        takenCardNumbers: [],
        serverTime: Date.now(),
        livePlayers: io.engine.clientsCount || 0,
        settings: publicSettings(settings)
      });
    }

    const user = requester ? await findUserByTelegramId(requester.telegramId) : null;

    // The cards and the taken-card list are independent; fetch them together
    // so the endpoint makes one round of queries, not two.
    const [cards, taken] = await Promise.all([
      user
        ? prisma.card.findMany({ where: { gameId: game.id, userId: user.id } })
        : Promise.resolve([] as any[]),
      game.status === 'WAITING'
        ? prisma.card.findMany({
            where: { gameId: game.id },
            select: { cardNumber: true }
          })
        : Promise.resolve([] as { cardNumber: number }[])
    ]);
    const takenCardNumbers = taken.map((card) => card.cardNumber);

    res.json({
      ...game,
      roomId: game.roomId || room.id,
      rooms,
      cards,
      user: slimUser(user),
      takenCardNumbers,
      serverTime: Date.now(),
      livePlayers: io.engine.clientsCount || 0,
      settings: publicSettings(settings)
    });
  } catch (error) {
    sendError(res, error);
  }
});

router.get('/game/current/cards', optionalTelegramAuth, async (req, res) => {
  try {
    const settings = await getSettings();
    const { room } = resolveRoom(settings, req.query.roomId);
    const game = await prisma.game.findFirst({
      where: { status: 'WAITING', roomId: room.id },
      orderBy: { createdAt: 'desc' },
      select: { id: true }
    });
    if (!game) return res.json([]);

    const cards = await prisma.card.findMany({
      where: { gameId: game.id },
      select: { cardNumber: true }
    });
    res.json(cards.map((card) => card.cardNumber));
  } catch (error) {
    sendError(res, error);
  }
});

// Debug state is development-only.
router.get('/game/debug-engine', async (_req, res) => {
  if (config.isProduction) return res.status(404).json({ error: 'Not found' });
  res.json(getEngineDebugState());
});

router.post('/game/buy-card', async (req, res) => {
  try {
    const telegramId = requireTelegramId(req);
    const cardNumber = Number(req.body?.cardNumber);
    if (!Number.isInteger(cardNumber) || cardNumber < 1 || cardNumber > 400) {
      return res.status(400).json({ error: 'Card number must be between 1 and 400.' });
    }

    const settings = await getSettings();
    const { rooms, room } = resolveRoom(settings, req.body?.roomId);
    const cardPrice = Number(room.price);
    const maxCards = settings?.maxCardsPerGame ?? 5;
    // The house fee is taken from every card at the moment it is bought, not
    // at the end of the round. FLAT = ETB for each card. PERCENT = a share of
    // the card price. Only the rest goes to the prize pot.
    const cardFee = calculatePlatformFee({
      pool: cardPrice,
      mode: settings?.platformFeeMode,
      percent: settings?.platformFeePct,
      flatPerCard: settings?.platformFeeFlat,
      cardCount: 1
    });
    const potContribution = Math.max(0, Math.round((cardPrice - cardFee) * 100) / 100);

    const result = await withDbRetry(() => runLocked(async (tx) => {
      const game = await tx.game.findFirst({
        where: { status: 'WAITING', roomId: room.id },
        orderBy: { createdAt: 'desc' }
      });
      if (!game) throw new ApiError(400, 'No game is currently open for buying cards in this room.');
      if (game.startTime && game.startTime.getTime() <= Date.now()) {
        throw new ApiError(400, 'Too late to buy: this round has already started.');
      }

      const locked = await tx.$queryRaw<
        Array<{
          id: string;
          welcomeBonus: number;
          depositBalance: number;
          winningBalance: number;
          wagerRequired: number;
        }>
      >`
        SELECT "id", "welcomeBonus", "depositBalance", "winningBalance", "wagerRequired"
        FROM "User"
        WHERE "telegramId" = ${telegramId}
        FOR UPDATE
      `;
      const user = locked[0];
      if (!user) throw new ApiError(404, 'User not found.');

      const existingUserCards = await tx.card.count({
        where: { gameId: game.id, userId: user.id }
      });
      if (existingUserCards >= maxCards) {
        throw new ApiError(400, `You can only buy up to ${maxCards} cards per game.`);
      }

      const alreadyTaken = await tx.card.findUnique({
        where: { gameId_cardNumber: { gameId: game.id, cardNumber } }
      });
      if (alreadyTaken) throw new ApiError(409, 'Card already taken. Please choose another one.', 'CARD_TAKEN');

      if (totalBalance(user) < cardPrice) {
        throw new ApiError(400, 'Insufficient balance.', 'INSUFFICIENT_BALANCE');
      }

      let remaining = cardPrice;
      const initialBonus = user.welcomeBonus;
      let welcomeBonus = user.welcomeBonus;
      let depositBalance = user.depositBalance;
      let winningBalance = user.winningBalance;

      if (welcomeBonus >= remaining) {
        welcomeBonus -= remaining;
        remaining = 0;
      } else {
        remaining -= welcomeBonus;
        welcomeBonus = 0;
      }
      if (remaining > 0) {
        if (depositBalance >= remaining) {
          depositBalance -= remaining;
          remaining = 0;
        } else {
          remaining -= depositBalance;
          depositBalance = 0;
        }
      }
      if (remaining > 0) {
        winningBalance -= remaining;
      }

      const bonusStake = Math.max(0, Math.round((initialBonus - welcomeBonus) * 100) / 100);
      const depositStake = Math.max(
        0,
        Math.round((user.depositBalance - depositBalance) * 100) / 100
      );
      const winningStake = Math.max(
        0,
        Math.round((user.winningBalance - winningBalance) * 100) / 100
      );
      // Each purchased card counts toward the bonus play-through exactly once.
      const wagerApplied = Math.min(
        cardPrice,
        Math.max(0, Number(user.wagerRequired || 0))
      );

      const updatedUser = await tx.user.update({
        where: { id: user.id },
        data: {
          welcomeBonus,
          depositBalance,
          winningBalance,
          wagerRequired: Math.max(0, Number(user.wagerRequired || 0) - cardPrice),
          totalWagered: { increment: cardPrice }
        }
      });

      const card = await tx.card.create({
        data: {
          gameId: game.id,
          userId: user.id,
          cardNumber,
          bonusStake,
          depositStake,
          winningStake,
          wagerApplied,
          feeAmount: cardFee,
          gridData: generateCardGridFor(game.id, cardNumber)
        }
      });

      const updatedGame = await tx.game.update({
        where: { id: game.id },
        data: {
          prizePool: { increment: potContribution },
          platformFee: { increment: cardFee },
          ...(existingUserCards === 0 ? { playerCount: { increment: 1 } } : {})
        }
      });

      await tx.transaction.create({
        data: {
          userId: user.id,
          amount: cardPrice,
          type: 'BUY_CARD',
          status: 'COMPLETED',
          reference: makeReference('BUY')
        }
      });

      return { card, user: updatedUser, game: updatedGame, isNewPlayer: existingUserCards === 0 };
    }));

    io.emit('card_purchased', { gameId: result.game.id, roomId: room.id, cardNumber });
    io.emit('prize_pool_updated', {
      gameId: result.game.id,
      roomId: room.id,
      prizePool: result.game.prizePool
    });
    if (result.isNewPlayer) {
      io.emit('player_count_updated', {
        gameId: result.game.id,
        roomId: room.id,
        playerCount: result.game.playerCount
      });
    }

    res.json({ card: result.card, user: slimUser(result.user), roomId: room.id, rooms });
  } catch (error: any) {
    if (error?.code === 'P2002') {
      return res.status(409).json({ error: 'Card already taken. Please choose another one.', code: 'CARD_TAKEN' });
    }
    sendError(res, error);
  }
});

// Waiting-room escape hatch: a player who is alone (or changes their mind)
// can get every card for the current round refunded before it starts.
router.post('/game/cancel-cards', async (req, res) => {
  try {
    const telegramId = requireTelegramId(req);
    const settings = await getSettings();
    const { room } = resolveRoom(settings, req.body?.roomId);

    const result = await runSerializable(async (tx) => {
      const game = await tx.game.findFirst({
        where: { status: 'WAITING', roomId: room.id },
        orderBy: { createdAt: 'desc' }
      });
      if (!game) throw new ApiError(400, 'There is no waiting round to cancel.');
      if (game.startTime && game.startTime.getTime() <= Date.now()) {
        throw new ApiError(400, 'Too late to cancel: this round already started.');
      }

      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "User" WHERE "telegramId" = ${telegramId} FOR UPDATE
      `;
      const user = locked[0];
      if (!user) throw new ApiError(404, 'User not found.');

      const cards = await tx.card.findMany({
        where: { gameId: game.id, userId: user.id },
        select: {
          id: true,
          bonusStake: true,
          depositStake: true,
          winningStake: true,
          wagerApplied: true,
          feeAmount: true
        }
      });
      if (cards.length === 0) throw new ApiError(400, 'You have no cards in this round.');

      // Refund every card to the exact balance it was paid from. This keeps the
      // play-through lock intact: locked winnings come back as locked winnings.
      let bonusRefund = 0;
      let depositRefund = 0;
      let winningRefund = 0;
      let potRefund = 0;
      let wagerRestore = 0;
      let feeRefund = 0;
      for (const card of cards) {
        const bonus = Math.max(0, Number(card.bonusStake || 0));
        const deposit = Math.max(0, Number(card.depositStake || 0));
        const winning = Math.max(0, Number(card.winningStake || 0));
        const fee = Math.max(0, Number(card.feeAmount || 0));
        bonusRefund += bonus;
        depositRefund += deposit;
        winningRefund += winning;
        wagerRestore += Math.max(0, Number(card.wagerApplied || 0));
        feeRefund += fee;
        // Only the pot part of the price leaves the prize pool.
        potRefund += Math.max(0, bonus + deposit + winning - fee);
      }
      feeRefund = Math.round(feeRefund * 100) / 100;
      bonusRefund = Math.round(bonusRefund * 100) / 100;
      depositRefund = Math.round(depositRefund * 100) / 100;
      winningRefund = Math.round(winningRefund * 100) / 100;
      wagerRestore = Math.round(wagerRestore * 100) / 100;
      potRefund = Math.round(potRefund * 100) / 100;
      const pricePerCard = Math.round((bonusRefund + depositRefund + winningRefund) * 100) / 100;

      await tx.card.deleteMany({ where: { gameId: game.id, userId: user.id } });
      const updatedUser = await tx.user.update({
        where: { id: user.id },
        data: {
          welcomeBonus: { increment: bonusRefund },
          depositBalance: { increment: depositRefund },
          winningBalance: { increment: winningRefund },
          wagerRequired: { increment: wagerRestore },
          totalWagered: { decrement: pricePerCard }
        }
      });

      const updatedGame = await tx.game.update({
        where: { id: game.id },
        data: {
          prizePool: { decrement: Math.min(game.prizePool, potRefund) },
          platformFee: { decrement: Math.min(game.platformFee, feeRefund) },
          playerCount: game.playerCount > 0 ? { decrement: 1 } : undefined
        }
      });

      return {
        game: updatedGame,
        user: updatedUser,
        refund: Math.round((bonusRefund + depositRefund + winningRefund) * 100) / 100
      };
    });

    invalidateSettingsCache();
    io.emit('prize_pool_updated', { gameId: result.game.id, prizePool: result.game.prizePool });
    io.emit('player_count_updated', { gameId: result.game.id, playerCount: result.game.playerCount });
    res.json({
      success: true,
      message: `${result.refund.toFixed(2)} ETB refunded to your balance.`,
      refund: result.refund,
      user: slimUser(result.user)
    });
  } catch (error) {
    sendError(res, error);
  }
});

// Tap a card again in the waiting room to release just that card. The player
// gets the exact stakes back and the number becomes available to everyone.
router.post('/game/cancel-card', async (req, res) => {
  try {
    const telegramId = requireTelegramId(req);
    const cardNumber = Number(req.body?.cardNumber);
    if (!Number.isInteger(cardNumber) || cardNumber < 1 || cardNumber > 400) {
      return res.status(400).json({ error: 'Card number must be between 1 and 400.' });
    }

    const settings = await getSettings();
    const { room } = resolveRoom(settings, req.body?.roomId);

    const result = await withDbRetry(() => runLocked(async (tx) => {
      const game = await tx.game.findFirst({
        where: { status: 'WAITING', roomId: room.id },
        orderBy: { createdAt: 'desc' }
      });
      if (!game) throw new ApiError(409, 'There is no waiting round to change.');
      if (game.startTime && game.startTime.getTime() <= Date.now()) {
        throw new ApiError(400, 'Too late to cancel: this round already started.', 'ROUND_STARTED');
      }

      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "User" WHERE "telegramId" = ${telegramId} FOR UPDATE
      `;
      const user = locked[0];
      if (!user) throw new ApiError(404, 'User not found.');

      const card = await tx.card.findUnique({
        where: { gameId_cardNumber: { gameId: game.id, cardNumber } }
      });
      if (!card || card.userId !== user.id) {
        throw new ApiError(404, 'You have not selected this card.', 'CARD_NOT_OWNED');
      }

      const bonusRefund = Math.max(0, Number(card.bonusStake || 0));
      const depositRefund = Math.max(0, Number(card.depositStake || 0));
      const winningRefund = Math.max(0, Number(card.winningStake || 0));
      const feeRefund = Math.max(0, Number(card.feeAmount || 0));
      const wagerRestore = Math.max(0, Number(card.wagerApplied || 0));
      const pricePerCard = Math.round((bonusRefund + depositRefund + winningRefund) * 100) / 100;
      const potRefund = Math.max(0, Math.round((bonusRefund + depositRefund + winningRefund - feeRefund) * 100) / 100);

      await tx.card.delete({ where: { id: card.id } });
      const remainingCards = await tx.card.count({
        where: { gameId: game.id, userId: user.id }
      });

      const updatedUser = await tx.user.update({
        where: { id: user.id },
        data: {
          welcomeBonus: { increment: bonusRefund },
          depositBalance: { increment: depositRefund },
          winningBalance: { increment: winningRefund },
          wagerRequired: { increment: wagerRestore },
          totalWagered: { decrement: pricePerCard }
        }
      });

      const updatedGame = await tx.game.update({
        where: { id: game.id },
        data: {
          prizePool: { decrement: Math.min(game.prizePool, potRefund) },
          platformFee: { decrement: Math.min(game.platformFee, feeRefund) },
          playerCount:
            remainingCards === 0 && game.playerCount > 0 ? { decrement: 1 } : undefined
        }
      });

      return {
        game: updatedGame,
        user: updatedUser,
        refund: Math.round((bonusRefund + depositRefund + winningRefund) * 100) / 100,
        leftGame: remainingCards === 0
      };
    }));

    io.emit('card_released', { gameId: result.game.id, cardNumber });
    io.emit('prize_pool_updated', { gameId: result.game.id, prizePool: result.game.prizePool });
    if (result.leftGame) {
      io.emit('player_count_updated', {
        gameId: result.game.id,
        playerCount: result.game.playerCount
      });
    }

    res.json({
      success: true,
      message: `${result.refund.toFixed(2)} ETB refunded. Card ${cardNumber} is available again.`,
      refund: result.refund,
      cardNumber,
      user: slimUser(result.user)
    });
  } catch (error) {
    if (error instanceof ApiError) return sendError(res, error);
    const code = (error as any)?.code;
    if (code === 'P2002' || code === 'P2025') {
      return res.status(409).json({ error: 'Card was already released. Please try again.' });
    }
    sendError(res, error);
  }
});

router.post('/game/bingo', async (req, res) => {
  try {
    const telegramId = requireTelegramId(req);
    const user = await findUserByTelegramId(telegramId);
    if (!user) return res.status(404).json({ error: 'User not found.' });

    const game = await prisma.game.findFirst({
      where: { status: 'ACTIVE', cards: { some: { userId: user.id } } },
      orderBy: { createdAt: 'desc' }
    });
    if (!game) {
      const anyActive = await prisma.game.findFirst({
        where: { status: 'ACTIVE' },
        select: { id: true }
      });
      if (anyActive) {
        return res.status(400).json({ error: 'You do not have a card for this game.' });
      }
      // The server checks every card on every draw. A phone that was slow or
      // offline can call BINGO after the round is already settled: tell the
      // player the win was paid instead of showing a "too late" error.
      const paidRound = await prisma.game.findFirst({
        where: { status: 'FINISHED', winnerIds: { has: user.id } },
        orderBy: { endTime: 'desc' },
        select: { id: true }
      });
      if (paidRound) {
        return res.json({
          success: true,
          message: 'BINGO! The server already paid this win for you.'
        });
      }
      return res.status(400).json({ error: 'No active game to call BINGO on.' });
    }

    const cards = await prisma.card.findMany({
      where: { gameId: game.id, userId: user.id }
    });
    if (cards.length === 0) return res.status(400).json({ error: 'You do not have a card for this game.' });

    if (cards.every((card: any) => card.isDisqualified)) {
      return res.status(400).json({ error: 'You are disqualified from this round.' });
    }

    const manualMode = game.bingoMode === 'MANUAL';
    const requestedCardId = typeof req.body?.cardId === 'string' ? req.body.cardId : '';
    if (
      manualMode &&
      game.bingoClaimDeadline &&
      Date.now() >= game.bingoClaimDeadline.getTime()
    ) {
      return res.status(400).json({ error: 'The Bingo claim window has closed.' });
    }
    let validCard: (typeof cards)[number] | null = null;

    if (manualMode) {
      if (!requestedCardId) {
        return res.status(400).json({ error: 'Choose the card you want to claim Bingo on.' });
      }
      const selectedCard = cards.find((card) => card.id === requestedCardId);
      if (!selectedCard) {
        return res.status(404).json({ error: 'That card is not yours in this round.' });
      }
      if (selectedCard.isDisqualified) {
        return res.status(400).json({ error: 'This card is disqualified from the round.' });
      }
      validCard = findValidBingoClaimCard(
        cards.map((card) => ({ ...card, gridData: card.gridData as number[][] })),
        requestedCardId,
        game.drawnNumbers || []
      );
    } else {
      for (const card of cards) {
        if (card.isDisqualified) continue;
        if (checkBingo(card.gridData as number[][], game.drawnNumbers || [])) {
          validCard = card;
          break;
        }
      }
    }

    if (!validCard) {
      if (manualMode) {
        const outcome = await prisma.$transaction(async (tx) => {
          const locked = await tx.$queryRaw<
            Array<{ status: string; bingoClaimDeadline: Date | null }>
          >`
            SELECT "status"::text, "bingoClaimDeadline"
            FROM "Game"
            WHERE "id" = ${game.id}
            FOR UPDATE
          `;
          const current = locked[0];
          if (!current || current.status !== 'ACTIVE') return 'CLOSED';
          if (current.bingoClaimDeadline && current.bingoClaimDeadline.getTime() <= Date.now()) {
            return 'CLOSED';
          }
          const disqualified = await tx.card.updateMany({
            where: {
              id: requestedCardId,
              gameId: game.id,
              userId: user.id,
              isDisqualified: false,
              isWinner: false
            },
            data: { isDisqualified: true }
          });
          return disqualified.count > 0 ? 'DISQUALIFIED' : 'ALREADY';
        });
        if (outcome === 'CLOSED') {
          return res.status(400).json({ error: 'The Bingo claim window has closed.' });
        }
        if (outcome !== 'DISQUALIFIED') {
          return res.status(409).json({ error: 'This card is already disqualified.' });
        }
        return res.status(400).json({
          error: 'FALSE BINGO! This card has been disqualified from the round.',
          code: 'FALSE_BINGO',
          cardId: requestedCardId
        });
      }

      const penaltySettings = await getSettings();
      const penaltyAmount = Math.max(0, Number((game as any).cardPrice || penaltySettings?.cardPrice || 10));
      const reference = makeReference(`PENALTY-${game.id.substring(0, 8)}-${user.id.substring(0, 4)}`);

      await runSerializable(async (tx) => {
        // Claim the cards first. The conditional update takes a row lock, so a
        // second simultaneous false call updates 0 rows and cannot fine again.
        const disqualified = await tx.card.updateMany({
          where: { gameId: game.id, userId: user.id, isDisqualified: false },
          data: { isDisqualified: true }
        });
        if (disqualified.count === 0) return;

        const locked = await tx.$queryRaw<
          Array<{ depositBalance: number; winningBalance: number }>
        >`SELECT "depositBalance", "winningBalance" FROM "User" WHERE "id" = ${user.id} FOR UPDATE`;
        const balances = locked[0];
        if (!balances) return;

        const available = balances.depositBalance + balances.winningBalance;
        const fine = Math.min(penaltyAmount, Math.max(0, available));

        let depositBalance = balances.depositBalance;
        let winningBalance = balances.winningBalance;
        if (fine > 0) {
          if (depositBalance >= fine) {
            depositBalance -= fine;
          } else {
            const remainder = fine - depositBalance;
            depositBalance = 0;
            winningBalance = Math.max(0, winningBalance - remainder);
          }
        }

        await tx.user.update({
          where: { id: user.id },
          data: { depositBalance, winningBalance }
        });
        if (fine > 0) {
          await tx.transaction.create({
            data: {
              userId: user.id,
              amount: fine,
              type: 'FEE',
              status: 'COMPLETED',
              reference
            }
          });
        }
      });

      return res.status(400).json({
        error:
          penaltyAmount > 0
            ? 'FALSE BINGO! You have been disqualified and fined.'
            : 'FALSE BINGO! You have been disqualified from this round.',
        code: 'FALSE_BINGO'
      });
    }

    const winnerName = user.username || user.firstName || 'A Player';
    let claimDeadline: Date | undefined;
    if (manualMode) {
      const outcome = await prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<
          Array<{ status: string; bingoMode: string; bingoClaimDeadline: Date | null }>
        >`
          SELECT "status"::text, "bingoMode", "bingoClaimDeadline"
          FROM "Game"
          WHERE "id" = ${game.id}
          FOR UPDATE
        `;
        const current = locked[0];
        if (!current || current.status !== 'ACTIVE' || current.bingoMode !== 'MANUAL') {
          return { state: 'CLOSED' as const };
        }
        if (current.bingoClaimDeadline && current.bingoClaimDeadline.getTime() <= Date.now()) {
          return { state: 'CLOSED' as const };
        }

        const previousClaim = await tx.card.findFirst({
          where: { gameId: game.id, userId: user.id, isWinner: true },
          select: { id: true }
        });
        if (previousClaim) return { state: 'ALREADY' as const };

        const deadline = current.bingoClaimDeadline ?? new Date(Date.now() + 1000);
        if (!current.bingoClaimDeadline) {
          await tx.game.update({
            where: { id: game.id },
            data: { bingoClaimDeadline: deadline }
          });
        }
        const claimed = await tx.card.updateMany({
          where: {
            id: validCard.id,
            gameId: game.id,
            userId: user.id,
            isDisqualified: false,
            isWinner: false
          },
          data: { isWinner: true }
        });
        if (claimed.count === 0) return { state: 'ALREADY' as const };
        return { state: 'ACCEPTED' as const, deadline };
      });

      if (outcome.state === 'CLOSED') {
        return res.status(400).json({ error: 'The Bingo claim window has closed.' });
      }
      if (outcome.state === 'ALREADY') {
        return res.json({ success: true, message: 'Your Bingo claim is already recorded.' });
      }

      claimDeadline = outcome.deadline;
    }

    const result = await registerBingoCall(
      game.id,
      user.id,
      validCard.id,
      winnerName,
      claimDeadline?.getTime()
    );
    if (!result.success && !manualMode) {
      const settled = await prisma.game.findUnique({
        where: { id: game.id },
        select: { winnerIds: true }
      });
      if (settled?.winnerIds.includes(user.id)) {
        return res.json({
          success: true,
          message: 'BINGO! The server already paid this win for you.'
        });
      }
      return res.status(400).json({ error: result.reason || 'BINGO call rejected.' });
    }

    res.json({ success: true, message: 'BINGO call received. Checking for ties...' });
  } catch (error) {
    sendError(res, error);
  }
});

router.post('/wallet/deposit', uploadProof, async (req, res) => {
  let transactionId: string | null = null;
  try {
    const telegramId = requireTelegramId(req);
    const user = await findUserByTelegramId(telegramId);
    if (!user) return res.status(404).json({ error: 'User not found.' });

    const settings = await getSettings();
    const depositMin = Math.max(0, Number(settings?.depositMin ?? 10));
    const depositMax = Math.max(depositMin, Number(settings?.depositMax ?? 10000));
    const dailyLimit = Math.max(0, Number(settings?.depositDailyLimit ?? 0));

    // Remember the paying phone number so the user does not retype it. It is
    // saved only after a manual payment is actually confirmed, so a mistyped or
    // failed attempt never overwrites the real number.
    const depositPhone = String(req.body?.phoneNumber ?? '').replace(/[^0-9]/g, '');
    if (depositPhone.length < 9 || depositPhone.length > 15) {
      return res.status(400).json({ error: 'Please provide a valid Telebirr phone number.' });
    }

    const amount = Math.round(Number(req.body?.amount) * 100) / 100;
    if (!Number.isFinite(amount) || amount < depositMin || amount > depositMax) {
      return res.status(400).json({
        error: `Deposit amount must be between ${depositMin.toFixed(2)} and ${depositMax.toFixed(2)} ETB.`
      });
    }

    if (dailyLimit > 0) {
      const startOfDay = new Date();
      startOfDay.setUTCHours(0, 0, 0, 0);
      const today = await prisma.transaction.aggregate({
        where: {
          userId: user.id,
          type: 'DEPOSIT',
          status: { in: ['PENDING', 'COMPLETED'] },
          createdAt: { gte: startOfDay }
        },
        _sum: { amount: true }
      });
      if (Number(today._sum.amount || 0) + amount > dailyLimit) {
        return res.status(400).json({
          error: `Daily deposit limit is ${dailyLimit.toFixed(2)} ETB. Try again tomorrow.`
        });
      }
    }

    const txRef = makeReference('TX');
    const paymentMode = paymentModeOf(settings);

    // Manual mode: the player pays one of the accounts, then sends the
    // transaction number. A public receipt check runs first. A clear match
    // credits at once. Everything else waits for the super admin.
    if (paymentMode === 'MANUAL') {
      const allAccounts = manualAccountsOf(settings);
      const accounts = allAccounts.filter((item) => item.enabled);
      if (accounts.length === 0) {
        return res.status(503).json({
          error: 'Manual payment is not available right now. Please try again later.',
          code: 'MANUAL_OFF'
        });
      }

      if (!takeManualAttempt(user.id)) {
        return res.status(429).json({
          error: 'Too many payment checks. Wait a few minutes and try again.',
          code: 'TOO_MANY_CHECKS'
        });
      }

      const requestedAccount = String(req.body?.payMethod ?? '').trim();
      const requestedNumber = String(req.body?.payNumber ?? '').replace(/[^0-9]/g, '');
      const account =
        accounts.find((item) => item.id === requestedAccount) ??
        (requestedNumber ? accounts.find((item) => item.number === requestedNumber) : undefined) ??
        (accounts.length === 1 ? accounts[0] : null);
      if (!account) {
        const turnedOff = allAccounts.find(
          (item) =>
            item.id === requestedAccount || (requestedNumber ? item.number === requestedNumber : false)
        );
        if (turnedOff) {
          return res.status(400).json({
            error: `${METHOD_LABELS[turnedOff.method]} is turned off right now. Choose another payment method.`,
            code: 'METHOD_OFF'
          });
        }
        return res.status(400).json({ error: 'Choose a payment method.', code: 'NO_METHOD' });
      }

      // The player can type the number, paste the receipt link, or paste the
      // whole SMS. Everything is normalised to the reference the checker needs.
      const typedRef = String(req.body?.proofRef ?? '')
        .replace(/[^A-Za-z0-9&_-]/g, '')
        .slice(0, 80);
      const proofTextRaw =
        typeof req.body?.proofText === 'string' ? req.body.proofText.trim().slice(0, 600) : '';
      const rawProofRef =
        (proofTextRaw ? extractReference(account.method, proofTextRaw) : null) ||
        extractReference(account.method, typedRef) ||
        typedRef ||
        '';
      // CBE v2 receipt tokens are case-sensitive; every other reference is
      // stored in upper case.
      const proofRef = /^v2-/i.test(rawProofRef)
        ? `v2-${rawProofRef.slice(3)}`
        : rawProofRef.toUpperCase();

      const imageFile = (req as any).file as Express.Multer.File | undefined;
      const allowedImageTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
      if (imageFile && !allowedImageTypes.has(imageFile.mimetype)) {
        return res.status(400).json({ error: 'Use a JPG, PNG, or WebP screenshot.' });
      }
      if (imageFile && imageFile.size > 10 * 1024 * 1024) {
        return res.status(400).json({ error: 'The screenshot is too large. Maximum size is 10MB.' });
      }

      // A screenshot alone is valid when the payment app sent no SMS. The OCR
      // check falls back to an admin review when the image cannot be read.
      if (!imageFile && (!proofRef || !isValidReference(account.method, proofRef))) {
        return res.status(400).json({
          error: `Could not read this receipt. Paste the ${METHOD_LABELS[account.method]} link or number, or upload a screenshot.`,
          code: 'INVALID_REFERENCE'
        });
      }
      const finalRef = proofRef && isValidReference(account.method, proofRef) ? proofRef : null;

      const providedUrl = typeof req.body?.proofUrl === 'string' ? req.body.proofUrl.trim() : '';
      const proofUrlRaw = providedUrl || extractReceiptUrl(proofTextRaw) || '';
      if (proofUrlRaw && !/^https?:\/\/[^\s]+$/i.test(proofUrlRaw)) {
        return res.status(400).json({ error: 'The receipt link must start with http:// or https://.' });
      }

      if (finalRef) {
        const usedRef = await prisma.transaction.findFirst({
          where: { proofRef: finalRef, status: { in: ['PENDING', 'COMPLETED'] } },
          select: { id: true }
        });
        if (usedRef) {
          return res.status(409).json({
            error: 'This transaction number was already used.',
            code: 'REFERENCE_USED'
          });
        }
      }

      // The deposit is stored as pending first. The public receipt check runs
      // after the reply, because the bank pages regularly take longer than the
      // browser's request timeout. The result credits or rejects the row.
      const metadata = {
        method: 'manual',
        payMethod: account.method,
        accountNumber: account.number,
        accountName: account.name,
        payerPhone: depositPhone,
        proofText: proofTextRaw || null,
        proofSource: imageFile && !finalRef ? 'screenshot' : 'sms',
        hasProofImage: Boolean(imageFile),
        proofImageName: imageFile?.originalname || null,
        autoCheck: 'PENDING',
        autoReason: 'Waiting for the automatic receipt check',
        verifyAttempts: 0
      };

      let depositId: string | null = null;
      try {
        const created = await prisma.transaction.create({
          data: {
            userId: user.id,
            amount,
            type: 'DEPOSIT',
            status: 'PENDING',
            reference: txRef,
            paymentMethod: 'MANUAL',
            proofRef: finalRef,
            proofUrl: proofUrlRaw || null,
            proofImageBytes: imageFile?.buffer ? Uint8Array.from(imageFile.buffer) : null,
            proofImageType: imageFile?.mimetype ?? null,
            proofImageName: imageFile?.originalname ?? null,
            metadata
          },
          select: { id: true }
        });
        depositId = created.id;
      } catch (error: any) {
        if (error?.code === 'P2002') {
          return res.status(409).json({
            error: 'This transaction number was already used.',
            code: 'REFERENCE_USED'
          });
        }
        throw error;
      }

      if (depositId) {
        void runManualVerification(depositId).catch((error) =>
          console.error('[deposit] background receipt check failed:', error?.message || error)
        );
      }

      const adminIds = adminTelegramIdsOf(settings);
      if (bot && adminIds.length > 0) {
        const notice = [
          '💳 New manual deposit',
          `Amount: ${amount.toFixed(2)} ETB`,
          `Account: ${account.method} ${account.number}`,
          `Payer number: ${depositPhone}`,
          `Transaction: ${finalRef || 'from screenshot'}`,
          imageFile ? 'Screenshot: attached' : '',
          proofUrlRaw ? `Receipt: ${proofUrlRaw}` : '',
          `Player: ${user.username ? '@' + user.username : user.firstName || user.id}`
        ]
          .filter(Boolean)
          .join('\n');
        for (const adminId of adminIds) {
          bot.telegram.sendMessage(adminId, notice).catch(() => undefined);
        }
      }

      return res.status(202).json({
        success: true,
        manual: true,
        checking: true,
        autoVerified: false,
        status: 'PENDING',
        checkOutcome: 'PENDING',
        txRef,
        amount,
        message: 'Payment received. Checking your receipt.',
        instructions: {
          phone: account.number,
          name: account.name,
          method: account.method,
          note: settings?.manualPaymentNote || ''
        }
      });
    }

    const chapaMode: 'CHAPA_LIVE' | 'CHAPA_TEST' =
      paymentMode === 'CHAPA_LIVE' ? 'CHAPA_LIVE' : 'CHAPA_TEST';
    const chapaKey = chapaKeyForMode(chapaMode);
    if (!chapaKey) {
      return res.status(503).json({
        error:
          chapaMode === 'CHAPA_LIVE'
            ? 'Live card payments are not set up yet. Please use another deposit method.'
            : 'Card payments are not set up yet. Please use another deposit method.'
      });
    }

    const transaction = await prisma.transaction.create({
      data: {
        userId: user.id,
        amount,
        type: 'DEPOSIT',
        status: 'PENDING',
        reference: txRef,
        paymentMethod: 'CHAPA',
        metadata: { chapaMode: chapaMode === 'CHAPA_LIVE' ? 'live' : 'test' }
      }
    });
    transactionId = transaction.id;

    if (config.allowMockDeposits) {
      await prisma.$transaction(async (tx) => {
        const completed = await tx.transaction.updateMany({
          where: { id: transaction.id, status: 'PENDING' },
          data: { status: 'COMPLETED' }
        });
        if (completed.count === 1) {
          await tx.user.update({
            where: { id: user.id },
            data: { depositBalance: { increment: amount } }
          });
          await creditReferralForDeposit(tx, user.id, amount, settings);
        }
      });
      return res.json({ success: true, message: 'Mock deposit completed (development only).', txRef });
    }

    const backendUrl = config.backendUrl || `http://localhost:${config.port}`;
    const fallbackReturn = config.miniAppUrl || config.frontendUrl || backendUrl;
    const returnUrlRaw = typeof req.body?.returnUrl === 'string' ? req.body.returnUrl.trim() : '';
    const returnUrl = safeReturnUrl(returnUrlRaw, fallbackReturn);

    const chapaResponse = await axios.post(
      'https://api.chapa.co/v1/transaction/initialize',
      {
        amount: amount.toString(),
        currency: 'ETB',
        email: user.username ? `${user.username}@t.me` : 'test@relaxbingo.com',
        first_name: user.firstName || 'Player',
        last_name: user.lastName || 'RelaxBingo',
        phone_number: depositPhone,
        tx_ref: txRef,
        callback_url: `${backendUrl}/api/wallet/webhook`,
        return_url: returnUrl.includes('?') ? `${returnUrl}&tx_ref=${txRef}` : `${returnUrl}?tx_ref=${txRef}`,
        customization: {
          title: 'RelaxBingo',
          description: `Deposit ${amount} ETB to Relax Bingo wallet`
        }
      },
      {
        headers: {
          Authorization: `Bearer ${chapaKey}`,
          'Content-Type': 'application/json'
        },
        timeout: 20000
      }
    );

    if (chapaResponse.data?.status === 'success' && chapaResponse.data?.data?.checkout_url) {
      return res.json({
        success: true,
        checkoutUrl: chapaResponse.data.data.checkout_url,
        txRef
      });
    }

    await prisma.transaction.update({ where: { id: transaction.id }, data: { status: 'FAILED' } });
    return res.status(400).json({ error: 'Failed to initialize the payment. Please try again.' });
  } catch (error: any) {
    if (transactionId) {
      await prisma.transaction
        .update({ where: { id: transactionId }, data: { status: 'FAILED' } })
        .catch(() => undefined);
    }
    console.error('Deposit error:', error.response?.data || error);
    res.status(500).json({ error: error.response?.data?.message || 'Failed to start the deposit.' });
  }
});

// Chapa webhook. Signature is computed over the raw request body.
router.post('/wallet/webhook', async (req, res) => {
  try {
    const secret = config.chapaWebhookSecret || config.chapaSecretKey;
    if (!secret) return res.status(503).send('Webhook secret not configured');

    const signatureHeader = req.headers['x-chapa-signature'] || req.headers['chapa-signature'];
    const signature = Array.isArray(signatureHeader) ? signatureHeader[0] : signatureHeader;
    const rawBody = (req as any).rawBody as Buffer | undefined;
    if (!signature || !rawBody) return res.status(400).send('Missing signature');

    const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    const provided = Buffer.from(String(signature), 'hex');
    const expectedBuffer = Buffer.from(expected, 'hex');
    if (provided.length !== expectedBuffer.length || !crypto.timingSafeEqual(provided, expectedBuffer)) {
      console.warn('Invalid Chapa webhook signature');
      return res.status(401).send('Forbidden');
    }

    const { event, data } = req.body || {};
    if (event === 'charge.success' && data?.tx_ref) {
      const transaction = await prisma.transaction.findUnique({ where: { reference: data.tx_ref } });
      if (!transaction) return res.sendStatus(200);
      // Manual deposits are checked by the super admin, never by Chapa.
      if (transaction.paymentMethod === 'MANUAL') return res.sendStatus(200);
      if (transaction.status !== 'PENDING') return res.sendStatus(200);

      if (data.amount !== undefined && Number(data.amount) !== transaction.amount) {
        console.warn('Chapa webhook amount mismatch', { expected: transaction.amount, received: data.amount });
        return res.status(400).send('Amount mismatch');
      }
      if (data.currency !== undefined && String(data.currency).toUpperCase() !== 'ETB') {
        return res.status(400).send('Currency mismatch');
      }

      const settings = await getSettings();
      await prisma.$transaction(async (tx) => {
        const completed = await tx.transaction.updateMany({
          where: { id: transaction.id, status: 'PENDING' },
          data: { status: 'COMPLETED' }
        });
        if (completed.count === 0) return;
        await tx.user.update({
          where: { id: transaction.userId },
          data: { depositBalance: { increment: transaction.amount } }
        });
        await creditReferralForDeposit(tx, transaction.userId, transaction.amount, settings);
      });
    }

    return res.sendStatus(200);
  } catch (error) {
    console.error('Webhook error:', error);
    // Return 500 so Chapa retries transient failures. Invalid signatures never reach this point.
    return res.sendStatus(500);
  }
});

router.get('/wallet/verify/:tx_ref', async (req, res) => {
  try {
    const telegramId = requireTelegramId(req);
    const user = await findUserByTelegramId(telegramId);
    if (!user) return res.status(404).json({ error: 'User not found.' });

    const transaction = await prisma.transaction.findUnique({ where: { reference: req.params.tx_ref } });
    if (!transaction || transaction.userId !== user.id) {
      return res.status(404).json({ error: 'Transaction not found.' });
    }
    if (transaction.status !== 'PENDING') {
      const metadata = (transaction.metadata as any) || {};
      return res.json({
        success: transaction.status === 'COMPLETED',
        status: transaction.status,
        reason: metadata.rejectReason || metadata.autoReason || null,
        message:
          transaction.status === 'COMPLETED'
            ? 'Payment already processed.'
            : metadata.rejectReason || 'This payment could not be confirmed.'
      });
    }
    if (transaction.paymentMethod === 'MANUAL') {
      const metadata = (transaction.metadata as any) || {};
      return res.json({
        success: false,
        status: 'PENDING',
        checking: true,
        checkOutcome: metadata.autoCheck || 'PENDING',
        reason: metadata.autoReason || null,
        message: 'Still checking your payment. Please wait.'
      });
    }

    const chapaMode = (transaction.metadata as any)?.chapaMode === 'live' ? 'CHAPA_LIVE' : 'CHAPA_TEST';
    const chapaKey = chapaKeyForMode(chapaMode);
    if (!chapaKey) {
      return res.status(503).json({ error: 'Payments are temporarily unavailable.' });
    }

    const verifyResponse = await axios.get(
      `https://api.chapa.co/v1/transaction/verify/${encodeURIComponent(req.params.tx_ref)}`,
      {
        headers: { Authorization: `Bearer ${chapaKey}` },
        timeout: 20000
      }
    );

    const payment = verifyResponse.data?.data;
    if (payment?.status !== 'success') {
      return res.status(400).json({ error: 'Payment has not completed yet.' });
    }
    if (payment.tx_ref !== undefined && String(payment.tx_ref) !== transaction.reference) {
      return res.status(400).json({ error: 'Payment reference does not match.' });
    }
    if (payment.amount !== undefined && Number(payment.amount) !== transaction.amount) {
      return res.status(400).json({ error: 'Payment amount does not match.' });
    }
    if (payment.currency !== undefined && String(payment.currency).toUpperCase() !== 'ETB') {
      return res.status(400).json({ error: 'Payment currency does not match.' });
    }

    const settings = await getSettings();
    let credited = false;
    await prisma.$transaction(async (tx) => {
      const completed = await tx.transaction.updateMany({
        where: { id: transaction.id, status: 'PENDING' },
        data: { status: 'COMPLETED' }
      });
      if (completed.count === 0) return;
      credited = true;
      await tx.user.update({
        where: { id: transaction.userId },
        data: { depositBalance: { increment: transaction.amount } }
      });
      await creditReferralForDeposit(tx, transaction.userId, transaction.amount, settings);
    });

    return res.json({
      success: true,
      status: 'COMPLETED',
      message: credited ? 'Payment verified successfully!' : 'Payment already processed.'
    });
  } catch (error) {
    sendError(res, error);
  }
});

router.post('/wallet/withdraw', async (req, res) => {
  try {
    const telegramId = requireTelegramId(req);
    const result = await requestWithdrawal(telegramId, {
      amount: req.body?.amount,
      phoneNumber: req.body?.phoneNumber,
      fullName: req.body?.fullName
    });

    res.json({
      success: true,
      status: 'PENDING',
      message: 'Withdrawal request submitted. An admin will review it.',
      amount: Math.round(Number(req.body?.amount) * 100) / 100,
      fee: result.fee,
      finalAmount: result.finalAmount,
      reference: result.payout.reference,
      balance: slimUser(result.user)
    });
  } catch (error) {
    if (error instanceof WithdrawalError) {
      return res.status(error.status).json({ error: error.message, code: error.code });
    }
    sendError(res, error);
  }
});


router.get('/wallet/withdrawals', async (req, res) => {
  try {
    const telegramId = requireTelegramId(req);
    const user = await findUserByTelegramId(telegramId);
    if (!user) return res.status(404).json({ error: 'User not found.' });

    const withdrawals = await prisma.transaction.findMany({
      where: { userId: user.id, type: 'WITHDRAW' },
      orderBy: { createdAt: 'desc' },
      take: 20
    });
    res.json(withdrawals);
  } catch (error) {
    sendError(res, error);
  }
});

// Save the phone number the player shared with the bot (Telegram contact).
router.post('/user/contact', async (req, res) => {
  try {
    const telegramId = requireTelegramId(req);
    const digits = String(req.body?.phoneNumber ?? '').replace(/[^0-9]/g, '');
    if (digits.length < 9 || digits.length > 15) {
      return res.status(400).json({ error: 'Please share a valid phone number.' });
    }
    const user = await prisma.user.findUnique({ where: { telegramId }, select: { id: true } });
    if (!user) return res.status(404).json({ error: 'User not found.' });
    const updated = await prisma.user.update({
      where: { id: user.id },
      data: { phoneNumber: digits }
    });
    res.json({ success: true, phoneNumber: updated.phoneNumber, user: slimUser(updated) });
  } catch (error) {
    sendError(res, error);
  }
});

// ── Referral programme ───────────────────────────────────────────────────────

router.get('/user/referral', async (req, res) => {
  try {
    const telegramId = requireTelegramId(req);
    let user = await findUserByTelegramId(telegramId);
    if (!user) return res.status(404).json({ error: 'User not found.' });

    if (!user.referralCode) {
      try {
        user = await prisma.user.update({
          where: { id: user.id },
          data: { referralCode: makeReferralCode() }
        });
      } catch {
        // A collision leaves the code missing; the next request retries.
      }
    }

    const settings = await getSettings();
    const [invited, rewarded] = await Promise.all([
      prisma.user.count({ where: { referredById: user.id } }),
      prisma.user.count({ where: { referredById: user.id, referralRewardedAt: { not: null } } })
    ]);

    let botUsername: string | null = null;
    try {
      const { bot } = await import('../server');
      botUsername = bot?.botInfo?.username || null;
    } catch {
      // Bot is optional (API-only deployments).
    }

    res.json({
      code: user.referralCode,
      link: botUsername ? `https://t.me/${botUsername}?start=ref_${user.referralCode}` : null,
      invited,
      rewarded,
      earnings: Number(user.referralEarnings || 0),
      bonus: Number(settings?.referralBonus ?? 0),
      minDeposit: Number(settings?.referralMinDeposit ?? 0),
      commissionPct: Number(settings?.referralCommissionPct ?? 0),
      maxPerUser: Number(settings?.referralMaxPerUser ?? 0)
    });
  } catch (error) {
    sendError(res, error);
  }
});

// ── Daily login streak ───────────────────────────────────────────────────────

router.get('/user/streak', async (req, res) => {
  try {
    const telegramId = requireTelegramId(req);
    const [user, settings] = await Promise.all([findUserByTelegramId(telegramId), getSettings()]);
    if (!user) return res.status(404).json({ error: 'User not found.' });
    res.json(streakState(user, settings));
  } catch (error) {
    sendError(res, error);
  }
});

router.post('/user/streak/claim', async (req, res) => {
  try {
    const telegramId = requireTelegramId(req);
    const settings = await getSettings();
    if (!settings?.streakEnabled) {
      return res.status(400).json({ error: 'The daily streak is not available right now.' });
    }

    const result = await runSerializable(async (tx) => {
      const locked = await tx.$queryRaw<
        Array<{ id: string; loginStreak: number; lastStreakClaim: Date | null }>
      >`
        SELECT "id", "loginStreak", "lastStreakClaim"
        FROM "User"
        WHERE "telegramId" = ${telegramId}
        FOR UPDATE
      `;
      const user = locked[0];
      if (!user) throw new ApiError(404, 'User not found.');

      const state = streakState(user, settings);
      if (!state.claimable) {
        throw new ApiError(400, 'You already claimed today. Come back tomorrow!', 'STREAK_CLAIMED');
      }

      const updated = await tx.user.update({
        where: { id: user.id },
        data: {
          welcomeBonus: { increment: state.reward },
          loginStreak: state.streak,
          lastStreakClaim: new Date()
        }
      });

      if (state.reward > 0) {
        await tx.transaction.create({
          data: {
            userId: user.id,
            amount: state.reward,
            type: 'BONUS',
            status: 'COMPLETED',
            reference: makeReference('STREAK'),
            metadata: { streak: state.streak }
          }
        });
      }

      return { state, user: updated };
    });

    res.json({
      success: true,
      message: `Day ${result.state.streak} claimed! ${result.state.reward.toFixed(2)} ETB bonus added.`,
      streak: result.state.streak,
      reward: result.state.reward,
      user: slimUser(result.user)
    });
  } catch (error) {
    sendError(res, error);
  }
});

// ── Public social proof ──────────────────────────────────────────────────────

router.get('/game/winners', async (_req, res) => {
  try {
    const settings = await getSettings();
    if (!settings?.tickerEnabled) return res.json([]);

    const games = await prisma.game.findMany({
      where: { status: 'FINISHED' },
      orderBy: { endTime: 'desc' },
      take: 24,
      select: {
        id: true,
        prizePool: true,
        platformFee: true,
        winnerIds: true,
        winnerPrizes: true,
        endTime: true
      }
    });
    const finished = games.filter((game) => (game.winnerIds || []).length > 0).slice(0, 10);
    const winnerIds = Array.from(new Set(finished.flatMap((game) => game.winnerIds || [])));
    const users = winnerIds.length
      ? await prisma.user.findMany({
          where: { id: { in: winnerIds } },
          select: { id: true, username: true, firstName: true }
        })
      : [];
    const userById = new Map(users.map((user) => [user.id, user]));

    const entries = finished.flatMap((game) => {
      const ids = game.winnerIds || [];
      const stored = game.winnerPrizes || [];
      const payouts =
        stored.length === ids.length
          ? stored.map((value) => Number(value || 0))
          : splitNetPrize(game.prizePool, 0, ids.length);
      return ids.map((id, index) => {
        const user = userById.get(id);
        return {
          id: `${game.id}-${index}`,
          name: user?.username || user?.firstName || 'A player',
          prize: Math.round((payouts[index] ?? 0) * 100) / 100,
          endedAt: game.endTime
        };
      });
    });

    res.json(entries);
  } catch (error) {
    sendError(res, error);
  }
});

// Hide most of a winner's name for privacy: first 2 letters + last letter.
function maskWinnerName(name: unknown): string {
  const clean = String(name ?? '').trim();
  if (!clean) return 'A player';
  if (clean.length <= 3) return `${clean.charAt(0)}•••`;
  return `${clean.slice(0, 2)}•••${clean.slice(-1)}`;
}

// Last 10 winners, shown on the History page.
router.get('/game/recent-winners', async (_req, res) => {
  try {
    const games = await prisma.game.findMany({
      where: { status: 'FINISHED' },
      orderBy: { endTime: 'desc' },
      take: 30,
      select: {
        id: true,
        prizePool: true,
        winnerIds: true,
        winnerPrizes: true,
        endTime: true,
        cardPrice: true
      }
    });
    const finished = games.filter((game) => (game.winnerIds || []).length > 0);
    const winnerIds = Array.from(new Set(finished.flatMap((game) => game.winnerIds || [])));
    const users = winnerIds.length
      ? await prisma.user.findMany({
          where: { id: { in: winnerIds } },
          select: { id: true, firstName: true }
        })
      : [];
    const userById = new Map(users.map((user) => [user.id, user]));

    const entries = finished.flatMap((game) => {
      const ids = game.winnerIds || [];
      const stored = game.winnerPrizes || [];
      const payouts =
        stored.length === ids.length
          ? stored.map((value) => Number(value || 0))
          : splitNetPrize(game.prizePool, 0, ids.length);
      return ids.map((id, index) => {
        const user = userById.get(id);
        return {
          id: `${game.id}-${index}`,
          // Show a masked first name here, never the Telegram username.
          name: maskWinnerName(user?.firstName),
          prize: Math.round((payouts[index] ?? 0) * 100) / 100,
          cardPrice: Number(game.cardPrice || 0),
          endedAt: game.endTime
        };
      });
    });

    res.json(entries.slice(0, 10));
  } catch (error) {
    sendError(res, error);
  }
});

export default router;
