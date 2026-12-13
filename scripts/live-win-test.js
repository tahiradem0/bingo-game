// Live win test. Runs against a real server with the draw loop ON.
//
// It creates one ACTIVE round where two different players are exactly one ball
// away from BINGO on the SAME ball. When the engine draws that ball, both cards
// win together and the pot must split. One player's phone calls /game/bingo at
// that moment (fast phone); the other phone stays quiet (slow/offline phone).
//
// Usage (isolated schema, never the live data):
//   TEST_DB="postgresql://...?schema=engine_test" node scripts/live-win-test.js prepare
//   (start the server with the draw loop ON)
//   TEST_DB="..." API_URL=http://127.0.0.1:5056 node scripts/live-win-test.js watch <gameId>
const { PrismaClient } = require('@prisma/client');
const { generateCardGridFor, checkBingo } = require('../dist/gameEngine.js');

const TEST_DB = process.env.TEST_DB;
const API_URL = process.env.API_URL || 'http://127.0.0.1:5056';
if (!TEST_DB) {
  console.error('TEST_DB is required');
  process.exit(1);
}

const TARGET = 42;
const POOL = 100;
const prisma = new PrismaClient({ datasourceUrl: TEST_DB });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const money = (value) => Math.round(value * 100) / 100;

function lines(grid) {
  const result = [];
  for (let r = 0; r < 5; r++) result.push(grid[r]);
  for (let c = 0; c < 5; c++) result.push(grid.map((row) => row[c]));
  result.push([grid[0][0], grid[1][1], 0, grid[3][3], grid[4][4]]);
  result.push([grid[0][4], grid[1][3], 0, grid[3][1], grid[4][0]]);
  result.push([grid[0][0], grid[0][4], grid[4][0], grid[4][4]]);
  return result;
}

// A line that contains the target ball may be "one away". Every other line
// must be at least 3 balls away, so no other draw can ever finish a card first.
function lineStates(grid, values) {
  const set = new Set(values);
  set.add(0);
  return lines(grid).map((line) => ({
    line,
    missing: line.filter((value) => !set.has(value)).length,
    hasTarget: line.includes(TARGET)
  }));
}

function safeForTie(grid, values) {
  const states = lineStates(grid, values);
  if (checkBingo(grid, values)) return false;
  const oneAway = states.filter((state) => state.missing === 1);
  if (oneAway.length !== 1 || !oneAway[0].hasTarget) return false;
  return states.every((state) => state.hasTarget || state.missing >= 3);
}

function pickTwoCards(gameId) {
  const candidates = [];
  for (let number = 1; number <= 400; number++) {
    const grid = generateCardGridFor(gameId, number);
    const needing = lines(grid)
      .filter((line) => line.includes(TARGET))
      .map((line) => line.filter((value) => value !== TARGET && value !== 0));
    candidates.push({ number, grid, needing: needing.filter((list) => list.length === 4) });
  }

  for (let i = 0; i < candidates.length; i++) {
    for (const restA of candidates[i].needing) {
      for (let j = 0; j < candidates.length; j++) {
        if (j === i) continue;
        for (const restB of candidates[j].needing) {
          const drawn = Array.from(new Set([...restA, ...restB]));
          if (drawn.length >= 12) continue;
          const a = candidates[i];
          const b = candidates[j];
          if (!checkBingo(a.grid, [...drawn, TARGET])) continue;
          if (!checkBingo(b.grid, [...drawn, TARGET])) continue;

          // Add balls only while both cards stay safe: exactly one line (the
          // target line) is one ball away, all other lines stay 3+ away.
          const drawnSet = new Set(drawn);
          for (let value = 1; value <= 75; value++) {
            if (value === TARGET || drawnSet.has(value)) continue;
            const test = Array.from(new Set([...drawnSet, value]));
            if (!safeForTie(a.grid, test) || !safeForTie(b.grid, test)) continue;
            drawnSet.add(value);
          }
          if (!safeForTie(a.grid, Array.from(drawnSet))) continue;
          if (!safeForTie(b.grid, Array.from(drawnSet))) continue;
          return { drawn: Array.from(drawnSet).sort((x, y) => x - y), a, b };
        }
      }
    }
  }
  throw new Error('no card pair found');
}

async function prepare() {
  await prisma.transaction.deleteMany({});
  await prisma.card.deleteMany({});
  await prisma.game.deleteMany({});
  await prisma.user.deleteMany({ where: { telegramId: { startsWith: 'liveuser-' } } });

  await prisma.settings.upsert({
    where: { id: 'singleton' },
    create: {
      id: 'singleton',
      cardPrice: 10,
      platformFeePct: 2,
      drawIntervalSec: 1,
      gameIntervalSec: 3600,
      maxCardsPerGame: 2,
      minGamesPlayed: 0
    },
    update: {
      cardPrice: 10,
      platformFeePct: 2,
      drawIntervalSec: 1,
      gameIntervalSec: 3600,
      maxCardsPerGame: 2,
      minGamesPlayed: 0,
      engineLeaderId: null,
      engineHeartbeat: null
    }
  });

  const gameId = `livetest-${Date.now()}`;
  const pick = pickTwoCards(gameId);

  const users = [];
  for (const index of [1, 2]) {
    users.push(
      await prisma.user.create({
        data: {
          telegramId: `liveuser-${index}`,
          username: `liveuser${index}`,
          firstName: `Live${index}`,
          welcomeBonus: 0,
          depositBalance: 100,
          winningBalance: 0
        }
      })
    );
  }

  await prisma.game.create({
    data: {
      id: gameId,
      status: 'ACTIVE',
      prizePool: POOL,
      drawnNumbers: pick.drawn,
      startTime: new Date(),
      createdAt: new Date()
    }
  });

  await prisma.card.createMany({
    data: [
      { gameId, userId: users[0].id, cardNumber: pick.a.number, gridData: pick.a.grid },
      { gameId, userId: users[1].id, cardNumber: pick.b.number, gridData: pick.b.grid }
    ]
  });

  console.log(JSON.stringify({ gameId, drawn: pick.drawn, cards: [pick.a.number, pick.b.number] }, null, 2));
  console.log(`Pre-drawn ${pick.drawn.length} balls. Both cards need ${TARGET}.`);
  return gameId;
}

async function watch(gameId) {
  const pick = pickTwoCards(gameId);
  const users = await prisma.user.findMany({
    where: { telegramId: { startsWith: 'liveuser-' } },
    orderBy: { telegramId: 'asc' }
  });
  if (users.length !== 2) throw new Error('prepare first');

  let calledAt = null;
  let callReply = null;
  let drawnAt = null;
  let finishedAt = null;
  const deadline = Date.now() + 280000;

  while (Date.now() < deadline) {
    const game = await prisma.game.findUnique({
      where: { id: gameId },
      select: { status: true, drawnNumbers: true, winnerIds: true }
    });
    if (!game) throw new Error('round disappeared');

    if (!drawnAt && game.drawnNumbers.includes(TARGET)) {
      drawnAt = Date.now();
      const response = await fetch(`${API_URL}/api/game/bingo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-telegram-id': users[0].telegramId },
        body: '{}'
      });
      calledAt = Date.now();
      callReply = { status: response.status, body: await response.json() };
      console.log(`Fast phone called BINGO ${calledAt - drawnAt}ms after the ball: ${JSON.stringify(callReply)}`);
    }

    if (game.status === 'FINISHED') {
      finishedAt = Date.now();
      break;
    }
    await sleep(25);
  }

  if (!finishedAt) throw new Error(`round did not finish (winning ball seen: ${Boolean(drawnAt)})`);

  const settled = await prisma.game.findUnique({ where: { id: gameId } });
  const payouts = await prisma.transaction.findMany({
    where: { userId: { in: users.map((user) => user.id) }, type: 'WINNING' },
    orderBy: { amount: 'desc' }
  });
  const balances = await prisma.user.findMany({
    where: { id: { in: users.map((user) => user.id) } },
    select: { username: true, depositBalance: true, winningBalance: true }
  });
  const winnerCards = await prisma.card.findMany({
    where: { gameId, isWinner: true },
    select: { cardNumber: true }
  });
  const total = money(payouts.reduce((sum, payout) => sum + payout.amount, 0));

  console.log('\n--- result ---');
  console.log(
    `Winning ball ${TARGET}; draw -> finished: ${drawnAt ? finishedAt - drawnAt : 'not observed'}ms (grace window 1000ms)`
  );
  console.log(`Round status: ${settled.status}; winnerIds: ${settled.winnerIds.length}`);
  console.log(`Winning cards: ${winnerCards.map((card) => card.cardNumber).join(', ')}`);
  console.log(`Payouts: ${payouts.map((payout) => payout.amount.toFixed(2)).join(', ')} (sum ${total.toFixed(2)})`);
  console.log(`Winning balances: ${balances.map((user) => `${user.username}=${user.winningBalance}`).join(', ')}`);

  const expectedNet = money(POOL * (1 - 2 / 100));
  console.log(`Expected net pot: ${expectedNet.toFixed(2)}`);
  const ok =
    settled.status === 'FINISHED' &&
    settled.winnerIds.length === 2 &&
    payouts.length === 2 &&
    total === expectedNet &&
    Math.abs(payouts[0].amount - payouts[1].amount) <= 0.01 &&
    winnerCards.length === 2;
  console.log(ok ? 'CHECK: PASS - both winners on the same draw, split is correct.' : 'CHECK: FAIL');

  const late = await fetch(`${API_URL}/api/game/bingo`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-telegram-id': users[0].telegramId },
    body: '{}'
  });
  console.log(`Late call after settlement: HTTP ${late.status} ${JSON.stringify(await late.json())}`);
  console.log(`Cards used: ${pick.a.number}, ${pick.b.number}`);

  await prisma.$disconnect();
  process.exit(ok ? 0 : 1);
}

const [mode, arg] = process.argv.slice(2);
const run = mode === 'watch' && arg ? watch(arg) : prepare().then(() => prisma.$disconnect());
run.catch(async (error) => {
  console.error(error);
  await prisma.$disconnect();
  process.exit(1);
});
