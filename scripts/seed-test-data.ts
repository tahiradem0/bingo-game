// Test data for the admin dashboard.
//
// Plays real rounds against the database: test users buy cards, numbers are
// drawn until a card has BINGO, the pot is split and winners are paid.
//
// Usage (needs DATABASE_URL in .env):
//   npm run seed:test                 # 100 users, 5 rounds
//   npm run seed:test -- --users=50 --games=3
//   npm run seed:test -- --clear      # remove all test data
//
// Every row it creates is marked: users have telegramId "test-sim-*", games
// have id "simgame-*", transactions have reference "SIM-*". Nothing else is
// touched.
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { generateCardGridFor, checkBingo, splitPrizePool } from '../src/gameEngine';

const prisma = new PrismaClient();

const DEPOSIT_AMOUNT = 100;
const WITHDRAWALS = 20;

function argValue(name: string, fallback: number): number {
  const prefix = `--${name}=`;
  const found = process.argv.find((arg) => arg.startsWith(prefix));
  if (!found) return fallback;
  const value = Number(found.slice(prefix.length));
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

const USERS = argValue('users', 100);
const GAMES = argValue('games', 5);
// Retry the draw order until this many cards win on the same draw.
const MIN_WINNERS = argValue('minWinners', 1);
const MAX_TRIES = 20000;

const FIRST = [
  'abebe', 'kebede', 'sara', 'hana', 'dawit', 'mimi', 'yonas', 'tigist', 'samuel', 'meron',
  'bety', 'nahom', 'leul', 'rahel', 'fikru', 'selam', 'eyob', 'biruk', 'marta', 'temesgen'
];
const LAST = ['t', 'k', 'b', 'g', 'm', 'a', 'd', 's', 'h', 'w'];

function shuffle(count: number): number[] {
  const values = Array.from({ length: count }, (_, index) => index + 1);
  for (let i = values.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = values[i]!;
    values[i] = values[j]!;
    values[j] = tmp;
  }
  return values;
}

function username(index: number): string {
  return `${FIRST[index % FIRST.length]}${LAST[Math.floor(index / FIRST.length) % LAST.length]}${index + 1}`;
}

const money = (value: number) => Math.round(value * 100) / 100;

async function clearTestData() {
  const users = await prisma.user.findMany({
    where: { telegramId: { startsWith: 'test-sim-' } },
    select: { id: true }
  });
  const userIds = users.map((user) => user.id);

  const removedTransactions = await prisma.transaction.deleteMany({
    where: { OR: [{ reference: { startsWith: 'SIM-' } }, { userId: { in: userIds } }] }
  });
  const removedCards = await prisma.card.deleteMany({
    where: { OR: [{ gameId: { startsWith: 'simgame-' } }, { userId: { in: userIds } }] }
  });
  const removedGames = await prisma.game.deleteMany({ where: { id: { startsWith: 'simgame-' } } });
  const removedUsers = await prisma.user.deleteMany({
    where: { telegramId: { startsWith: 'test-sim-' } }
  });

  console.log(
    `Removed ${removedUsers.count} test users, ${removedGames.count} games, ` +
      `${removedCards.count} cards, ${removedTransactions.count} transactions.`
  );
}

type RoundReport = {
  gameId: string;
  pool: number;
  fee: number;
  winners: string[];
  prizeEach: number;
  balls: number;
  tries: number;
  lastBall: number;
};

async function seedTestData() {
  await clearTestData();

  // Use the live platform settings, so the test money matches a real round.
  const settings = await prisma.settings.findUnique({ where: { id: 'singleton' } });
  const CARD_PRICE = settings?.cardPrice ?? 10;
  const FEE_PCT = settings?.platformFeePct ?? 10;
  const WITHDRAWAL_FEE = settings?.withdrawalFee ?? 20;

  // 1. Users, one completed deposit each.
  const users = await prisma.user.createManyAndReturn({
    data: Array.from({ length: USERS }, (_, index) => ({
      telegramId: `test-sim-${String(index + 1).padStart(4, '0')}`,
      username: username(index),
      firstName: FIRST[index % FIRST.length]!,
      lastName: 'Test',
      welcomeBonus: 0,
      depositBalance: DEPOSIT_AMOUNT,
      winningBalance: 0,
      gamesPlayed: GAMES
    })),
    select: { id: true, username: true }
  });

  await prisma.transaction.createMany({
    data: users.map((user, index) => ({
      userId: user.id,
      amount: DEPOSIT_AMOUNT,
      type: 'DEPOSIT' as const,
      status: 'COMPLETED' as const,
      reference: `SIM-DEP-${String(index + 1).padStart(4, '0')}`,
      createdAt: new Date(Date.now() - (USERS - index) * 60 * 1000)
    }))
  });

  // 2. Play the rounds with the real card generation and the real win check.
  const reports: RoundReport[] = [];
  const balances = new Map<string, number>(users.map((user) => [user.id, 0]));

  for (let round = 0; round < GAMES; round++) {
    const gameId = `simgame-${String(round + 1).padStart(3, '0')}`;
    const pool = USERS * CARD_PRICE;
    const fee = money(pool * (FEE_PCT / 100));

    const cards = users.map((user, index) => ({
      userId: user.id,
      username: user.username || `Player ${index + 1}`,
      cardNumber: index + 1,
      grid: generateCardGridFor(gameId, index + 1)
    }));

    const startTime = new Date(Date.now() - (GAMES - round) * 4 * 60 * 1000);
    await prisma.game.create({
      data: {
        id: gameId,
        status: 'ACTIVE',
        prizePool: pool,
        playerCount: USERS,
        drawnNumbers: [],
        startTime,
        createdAt: new Date(startTime.getTime() - 60 * 1000)
      }
    });

    await prisma.card.createMany({
      data: cards.map((card) => ({
        gameId,
        userId: card.userId,
        cardNumber: card.cardNumber,
        gridData: card.grid,
        createdAt: new Date(startTime.getTime() - 30 * 1000)
      }))
    });

    // Draw until at least one card has a line, exactly like the server does.
    // With MIN_WINNERS > 1, try new ball orders until the first BINGO draw
    // has that many winning cards, so the pot is really split.
    let drawn: number[] = [];
    let winners: typeof cards = [];
    let tries = 0;
    for (tries = 1; tries <= MAX_TRIES; tries++) {
      const order = shuffle(75);
      drawn = [];
      winners = [];
      for (const number of order) {
        drawn.push(number);
        winners = cards.filter((card) => checkBingo(card.grid, drawn));
        if (winners.length > 0) break;
      }
      if (winners.length >= MIN_WINNERS) break;
    }
    if (winners.length < MIN_WINNERS) {
      throw new Error(`${gameId}: no draw with ${MIN_WINNERS} winners in ${MAX_TRIES} tries`);
    }

    const payouts = splitPrizePool(pool, FEE_PCT, winners.length);
    const prizeEach = payouts[0] ?? 0;
    const endTime = new Date(startTime.getTime() + drawn.length * 2000);

    await prisma.game.update({
      where: { id: gameId },
      data: {
        status: 'FINISHED',
        drawnNumbers: drawn,
        winnerIds: winners.map((winner) => winner.userId),
        endTime
      }
    });

    await prisma.card.updateMany({
      where: {
        gameId,
        userId: { in: winners.map((winner) => winner.userId) },
        cardNumber: { in: winners.map((winner) => winner.cardNumber) }
      },
      data: { isWinner: true }
    });

    winners.forEach((winner, index) => {
      balances.set(winner.userId, (balances.get(winner.userId) || 0) + (payouts[index] ?? 0));
    });

    await prisma.transaction.createMany({
      data: winners.map((winner, index) => ({
        userId: winner.userId,
        amount: payouts[index] ?? 0,
        type: 'WINNING' as const,
        status: 'COMPLETED' as const,
        reference: `SIM-WIN-${String(round + 1).padStart(3, '0')}-${index + 1}`,
        createdAt: endTime
      }))
    });

    reports.push({
      gameId,
      pool,
      fee,
      winners: winners.map((winner) => winner.username),
      prizeEach,
      balls: drawn.length,
      tries,
      lastBall: drawn[drawn.length - 1]!
    });
  }

  // 3. Pay the winnings into the accounts.
  for (const [userId, amount] of balances) {
    if (amount <= 0) continue;
    await prisma.user.update({ where: { id: userId }, data: { winningBalance: amount } });
  }

  // 4. Pending withdrawal requests, held from the winning balance.
  const paidUsers = [...balances.entries()]
    .filter(([, amount]) => amount > WITHDRAWAL_FEE)
    .map(([userId]) => userId)
    .slice(0, WITHDRAWALS);

  for (const [index, userId] of paidUsers.entries()) {
    const balance = balances.get(userId) || 0;
    const amount = money(Math.min(balance, [100, 200, 500, 1000, 2000][index % 5]!));
    await prisma.transaction.create({
      data: {
        userId,
        amount,
        type: 'WITHDRAW',
        status: 'PENDING',
        reference: `SIM-WD-${String(index + 1).padStart(4, '0')}`,
        payoutPhone: `09${String(10000000 + index).slice(-8)}`,
        payoutName: `${FIRST[index % FIRST.length]} Test`,
        metadata: { fee: WITHDRAWAL_FEE, finalAmount: money(amount - WITHDRAWAL_FEE), fromWinning: amount, fromDeposit: 0 }
      }
    });
    await prisma.user.update({
      where: { id: userId },
      data: { winningBalance: money(balance - amount) }
    });
  }

  const [userCount, gameCount, deposits, pending] = await Promise.all([
    prisma.user.count({ where: { telegramId: { startsWith: 'test-sim-' } } }),
    prisma.game.count({ where: { id: { startsWith: 'simgame-' } } }),
    prisma.transaction.aggregate({
      where: { reference: { startsWith: 'SIM-DEP-' } },
      _sum: { amount: true }
    }),
    prisma.transaction.count({ where: { reference: { startsWith: 'SIM-WD-' }, status: 'PENDING' } })
  ]);

  console.log('\nRounds played:');
  for (const report of reports) {
    console.log(
      `  ${report.gameId} | pool ${report.pool} | fee ${report.fee} | winners ${report.winners.length}` +
        ` | each ${report.prizeEach.toFixed(2)} | ended on ball ${report.balls} (${report.lastBall})` +
        ` | tries ${report.tries}` +
        ` | ${report.winners.slice(0, 4).join(', ')}`
    );
  }

  console.log('\nAdmin dashboard now shows:');
  console.log(`  users: ${userCount}`);
  console.log(`  finished games: ${gameCount}`);
  console.log(`  total deposits: ${deposits._sum.amount ?? 0} ETB`);
  console.log(`  pending withdrawals: ${pending}`);
}

async function main() {
  if (process.argv.includes('--clear')) {
    await clearTestData();
  } else {
    await seedTestData();
  }
}

main()
  .catch((error) => {
    console.error('Seed failed:', error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
