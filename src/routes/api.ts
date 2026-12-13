import crypto from 'crypto';
import express from 'express';
import { Prisma } from '@prisma/client';
import axios from 'axios';
import { prisma } from '../db';
import { generateCardGridFor, checkBingo } from '../gameEngine';
import { io } from '../server';
import {
  getSettings,
  registerBingoCall,
  getEngineDebugState
} from '../game/engine';
import {
  verifyTelegramWebAppData,
  optionalTelegramAuth,
  getRequester
} from '../middleware/telegramAuth';
import { config } from '../config';
import { signSession } from '../session';

const router = express.Router();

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
  '/game/buy-card',
  '/game/bingo',
  '/wallet/deposit',
  '/wallet/verify',
  '/wallet/withdraw',
  '/wallet/withdrawals'
];
router.use(protectedRoutes, verifyTelegramWebAppData);

function publicSettings(settings: any) {
  return {
    cardPrice: settings?.cardPrice ?? 10,
    maxCardsPerGame: settings?.maxCardsPerGame ?? 2,
    gameIntervalSec: settings?.gameIntervalSec ?? 120,
    drawIntervalSec: settings?.drawIntervalSec ?? 2,
    withdrawalFee: settings?.withdrawalFee ?? 20,
    minWithdrawal: settings?.minWithdrawal ?? 50,
    minGamesPlayed: settings?.minGamesPlayed ?? 5,
    welcomeBonus: settings?.welcomeBonus ?? 10,
    platformFeePct: settings?.platformFeePct ?? 10
  };
}

function slimUser(user: any) {
  if (!user) return null;
  return {
    id: user.id,
    username: user.username,
    firstName: user.firstName,
    lastName: user.lastName,
    welcomeBonus: user.welcomeBonus,
    depositBalance: user.depositBalance,
    winningBalance: user.winningBalance,
    gamesPlayed: user.gamesPlayed
  };
}

function totalBalance(user: any): number {
  return (user.welcomeBonus || 0) + (user.depositBalance || 0) + (user.winningBalance || 0);
}

async function findUserByTelegramId(telegramId: string) {
  return prisma.user.findUnique({ where: { telegramId } });
}

function makeReference(prefix: string): string {
  return `${prefix}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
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

    const user = await prisma.user.upsert({
      where: { telegramId: requester.telegramId },
      update: profile,
      create: {
        telegramId: requester.telegramId,
        welcomeBonus: settings?.welcomeBonus ?? 10,
        ...profile
      }
    });

    res.json(slimUser(user));
  } catch (error) {
    sendError(res, error);
  }
});

// Public game state; signed-in users additionally receive their own cards.
router.get('/game/current', optionalTelegramAuth, async (req, res) => {
  try {
    const requester = getRequester(req);
    const [game, settings] = await Promise.all([
      prisma.game.findFirst({
        where: { status: { in: ['WAITING', 'ACTIVE'] } },
        orderBy: { createdAt: 'desc' }
      }),
      getSettings()
    ]);

    if (!game) {
      return res.json({
        status: 'NONE',
        message: 'No active game. A new round will start shortly.',
        user: null,
        cards: [],
        takenCardNumbers: [],
        serverTime: Date.now(),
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
      cards,
      user: slimUser(user),
      takenCardNumbers,
      serverTime: Date.now(),
      settings: publicSettings(settings)
    });
  } catch (error) {
    sendError(res, error);
  }
});

router.get('/game/current/cards', optionalTelegramAuth, async (_req, res) => {
  try {
    const game = await prisma.game.findFirst({
      where: { status: 'WAITING' },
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
    const cardPrice = settings?.cardPrice ?? 10;
    const maxCards = settings?.maxCardsPerGame ?? 2;

    const result = await withDbRetry(() => runLocked(async (tx) => {
      const game = await tx.game.findFirst({
        where: { status: 'WAITING' },
        orderBy: { createdAt: 'desc' }
      });
      if (!game) throw new ApiError(400, 'No game is currently open for buying cards.');
      if (game.startTime && game.startTime.getTime() <= Date.now()) {
        throw new ApiError(400, 'Too late to buy: this round has already started.');
      }

      const locked = await tx.$queryRaw<
        Array<{
          id: string;
          welcomeBonus: number;
          depositBalance: number;
          winningBalance: number;
        }>
      >`
        SELECT "id", "welcomeBonus", "depositBalance", "winningBalance"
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

      const updatedUser = await tx.user.update({
        where: { id: user.id },
        data: { welcomeBonus, depositBalance, winningBalance }
      });

      const card = await tx.card.create({
        data: {
          gameId: game.id,
          userId: user.id,
          cardNumber,
          gridData: generateCardGridFor(game.id, cardNumber)
        }
      });

      const updatedGame = await tx.game.update({
        where: { id: game.id },
        data: {
          prizePool: { increment: cardPrice },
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

    io.emit('card_purchased', { gameId: result.game.id, cardNumber });
    io.emit('prize_pool_updated', { gameId: result.game.id, prizePool: result.game.prizePool });
    if (result.isNewPlayer) {
      io.emit('player_count_updated', { gameId: result.game.id, playerCount: result.game.playerCount });
    }

    res.json({ card: result.card, user: slimUser(result.user) });
  } catch (error: any) {
    if (error?.code === 'P2002') {
      return res.status(409).json({ error: 'Card already taken. Please choose another one.', code: 'CARD_TAKEN' });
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
      where: { status: 'ACTIVE' },
      orderBy: { createdAt: 'desc' }
    });
    if (!game) {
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

    let validCard: (typeof cards)[number] | null = null;
    for (const card of cards) {
      if ((card as any).isDisqualified) continue;
      if (checkBingo(card.gridData as number[][], game.drawnNumbers || [])) {
        validCard = card;
        break;
      }
    }

    if (!validCard) {
      const penaltySettings = await getSettings();
      const penaltyAmount = Math.max(0, penaltySettings?.cardPrice ?? 10);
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
    const result = await registerBingoCall(game.id, user.id, validCard.id, winnerName);
    if (!result.success) {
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

router.post('/wallet/deposit', async (req, res) => {
  let transactionId: string | null = null;
  try {
    const telegramId = requireTelegramId(req);
    const user = await findUserByTelegramId(telegramId);
    if (!user) return res.status(404).json({ error: 'User not found.' });

    const amount = Number(req.body?.amount);
    if (!Number.isFinite(amount) || amount < 10 || amount > 100000) {
      return res.status(400).json({ error: 'Deposit amount must be between 10 and 100,000 ETB.' });
    }

    const txRef = makeReference('TX');
    const transaction = await prisma.transaction.create({
      data: {
        userId: user.id,
        amount,
        type: 'DEPOSIT',
        status: 'PENDING',
        reference: txRef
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
        }
      });
      return res.json({ success: true, message: 'Mock deposit completed (development only).', txRef });
    }

    if (!config.chapaSecretKey) {
      await prisma.transaction.update({
        where: { id: transaction.id },
        data: { status: 'FAILED' }
      });
      return res.status(503).json({ error: 'Payments are temporarily unavailable. Please try again later.' });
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
        phone_number: typeof req.body?.phoneNumber === 'string' ? req.body.phoneNumber : undefined,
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
          Authorization: `Bearer ${config.chapaSecretKey}`,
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
      if (transaction.status !== 'PENDING') return res.sendStatus(200);

      if (data.amount !== undefined && Number(data.amount) !== transaction.amount) {
        console.warn('Chapa webhook amount mismatch', { expected: transaction.amount, received: data.amount });
        return res.status(400).send('Amount mismatch');
      }
      if (data.currency !== undefined && String(data.currency).toUpperCase() !== 'ETB') {
        return res.status(400).send('Currency mismatch');
      }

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
      return res.json({
        success: transaction.status === 'COMPLETED',
        status: transaction.status,
        message:
          transaction.status === 'COMPLETED'
            ? 'Payment already processed.'
            : 'This payment did not complete.'
      });
    }
    if (!config.chapaSecretKey) {
      return res.status(503).json({ error: 'Payments are temporarily unavailable.' });
    }

    const verifyResponse = await axios.get(
      `https://api.chapa.co/v1/transaction/verify/${encodeURIComponent(req.params.tx_ref)}`,
      {
        headers: { Authorization: `Bearer ${config.chapaSecretKey}` },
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
    const rawAmount = Number(req.body?.amount);
    const amount = Math.round(rawAmount * 100) / 100;
    const payoutPhoneRaw = typeof req.body?.phoneNumber === 'string' ? req.body.phoneNumber.trim() : '';
    const payoutName = typeof req.body?.fullName === 'string' ? req.body.fullName.trim() : null;

    const digits = payoutPhoneRaw.replace(/[^0-9]/g, '');
    if (digits.length < 9 || digits.length > 15) {
      return res.status(400).json({ error: 'Please provide a valid Telebirr phone number.' });
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ error: 'Invalid withdrawal amount.' });
    }

    const settings = await getSettings();
    const withdrawalFee = settings?.withdrawalFee ?? 20;
    const minWithdrawal = settings?.minWithdrawal ?? 50;
    const minGamesPlayed = settings?.minGamesPlayed ?? 5;

    if (amount < minWithdrawal) {
      return res.status(400).json({ error: `Minimum withdrawal is ${minWithdrawal} ETB.` });
    }
    if (amount <= withdrawalFee) {
      return res.status(400).json({ error: `Withdrawal amount must be greater than the ${withdrawalFee} ETB fee.` });
    }

    const result = await runSerializable(async (tx) => {
      const locked = await tx.$queryRaw<
        Array<{
          id: string;
          depositBalance: number;
          winningBalance: number;
          gamesPlayed: number;
        }>
      >`
        SELECT "id", "depositBalance", "winningBalance", "gamesPlayed"
        FROM "User"
        WHERE "telegramId" = ${telegramId}
        FOR UPDATE
      `;
      const user = locked[0];
      if (!user) throw new ApiError(404, 'User not found.');

      if (user.gamesPlayed < minGamesPlayed) {
        throw new ApiError(400, `You must finish at least ${minGamesPlayed} games before withdrawing.`);
      }

      const available = user.depositBalance + user.winningBalance;
      if (available < amount) {
        throw new ApiError(400, 'Insufficient withdrawable funds.', 'INSUFFICIENT_BALANCE');
      }

      const fromWinning = Math.min(user.winningBalance, amount);
      const fromDeposit = amount - fromWinning;

      const updatedUser = await tx.user.update({
        where: { id: user.id },
        data: {
          winningBalance: user.winningBalance - fromWinning,
          depositBalance: user.depositBalance - fromDeposit
        }
      });

      const payout = await tx.transaction.create({
        data: {
          userId: user.id,
          amount,
          type: 'WITHDRAW',
          status: 'PENDING',
          reference: makeReference('WD'),
          payoutPhone: digits,
          payoutName,
          metadata: {
            fromWinning,
            fromDeposit,
            fee: withdrawalFee,
            finalAmount: Math.round((amount - withdrawalFee) * 100) / 100
          }
        }
      });

      return {
        payout,
        user: updatedUser,
        fee: withdrawalFee,
        finalAmount: Math.round((amount - withdrawalFee) * 100) / 100
      };
    });

    // Notify configured admin Telegram accounts (best effort, non-blocking).
    if (config.adminTelegramIds.length > 0) {
      import('../server')
        .then(({ bot }) => {
          if (!bot) return;
          const text = `💸 Withdrawal request\nUser: @${result.user.username || result.user.id}\nAmount: ${amount} ETB\nPhone: ${payoutPhoneRaw}\nNet: ${result.finalAmount} ETB\nRef: ${result.payout.reference}`;
          Promise.all(
            config.adminTelegramIds.map((adminId) =>
              bot.telegram.sendMessage(adminId, text).catch(() => undefined)
            )
          );
        })
        .catch(() => undefined);
    }

    res.json({
      success: true,
      status: 'PENDING',
      message: 'Withdrawal request submitted. An admin will review it.',
      amount,
      fee: result.fee,
      finalAmount: result.finalAmount,
      reference: result.payout.reference,
      balance: slimUser(result.user)
    });
  } catch (error) {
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

export default router;
