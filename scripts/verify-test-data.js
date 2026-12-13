// Read-only check of the test data against the real game rules.
require('dotenv/config');
const { PrismaClient } = require('@prisma/client');
const { checkBingo, splitPrizePool } = require('../dist/gameEngine.js');

const prisma = new PrismaClient();
const money = (v) => Math.round(v * 100) / 100;

async function main() {
  const settings = await prisma.settings.findUnique({ where: { id: 'singleton' } });
  const games = await prisma.game.findMany({
    where: { id: { startsWith: 'simgame-' } },
    orderBy: { id: 'asc' },
    include: { cards: true }
  });

  let problems = [];
  for (const game of games) {
    const drawn = game.drawnNumbers || [];
    const cards = game.cards;
    const numbers = cards.map((c) => c.cardNumber);
    const uniqueNumbers = new Set(numbers);
    const keys = new Set(cards.map((c) => JSON.stringify(c.gridData)));
    const bingoCards = cards.filter((c) => checkBingo(c.gridData, drawn));
    const markedWinners = cards.filter((c) => c.isWinner);
    const expectedPool = cards.length * settings.cardPrice;
    const expectedFee = money(expectedPool * (game.prizePool && settings.platformFeePct / 100));

    console.log(`\n${game.id} status=${game.status}`);
    console.log(`  cards=${cards.length} uniqueCardNumbers=${uniqueNumbers.size} uniqueGrids=${keys.size}`);
    console.log(`  drawn=${drawn.length} bingoCards=${bingoCards.length} winners=${game.winnerIds.length} markedWinnerRows=${markedWinners.length}`);
    if (bingoCards.length !== game.winnerIds.length) {
      problems.push(`${game.id}: bingo card count ${bingoCards.length} != winnerIds ${game.winnerIds.length}`);
    }
    for (const card of bingoCards) {
      if (!game.winnerIds.includes(card.userId)) problems.push(`${game.id}: bingo card of ${card.userId} not paid`);
    }
    if (!drawn.length) problems.push(`${game.id}: no drawn numbers`);
    if (game.playerCount !== new Set(cards.map((c) => c.userId)).size) {
      problems.push(`${game.id}: playerCount ${game.playerCount} != real players`);
    }
    if (uniqueNumbers.size !== cards.length) problems.push(`${game.id}: duplicate card numbers`);
    if (keys.size !== cards.length) problems.push(`${game.id}: duplicate card grids`);
    if (game.prizePool !== expectedPool) problems.push(`${game.id}: pool ${game.prizePool} != ${expectedPool}`);
    console.log(`  prizeOnDisplay=${expectedFee}`);

    const tx = await prisma.transaction.findMany({ where: { reference: { startsWith: `SIM-WIN-${game.id.slice(-3)}-` } } });
    const paid = money(tx.reduce((s, t) => s + t.amount, 0));
    const expected = splitPrizePool(game.prizePool, settings.platformFeePct, game.winnerIds.length);
    const expectedTotal = money(expected.reduce((s, v) => s + v, 0));
    const amounts = tx.map((t) => t.amount).sort((a, b) => a - b);
    console.log(`  winnerTx=${tx.length} paidTotal=${paid} netPrize=${expectedTotal} each=${expected.join(',')}`);
    if (tx.length !== game.winnerIds.length) problems.push(`${game.id}: winner payouts ${tx.length} != ${game.winnerIds.length}`);
    if (paid !== expectedTotal) problems.push(`${game.id}: payouts ${paid} != net prize ${expectedTotal}`);
    if (JSON.stringify(amounts) !== JSON.stringify([...expected].sort((a, b) => a - b))) {
      problems.push(`${game.id}: paid amounts ${amounts.join(',')} != split ${expected.join(',')}`);
    }
  }

  const users = await prisma.user.findMany({ where: { telegramId: { startsWith: 'test-sim-' } } });
  const deps = await prisma.transaction.aggregate({ where: { reference: { startsWith: 'SIM-DEP-' } }, _sum: { amount: true } });
  const pending = await prisma.transaction.findMany({ where: { reference: { startsWith: 'SIM-WD-' }, status: 'PENDING' }, include: { user: true } });
  const totalPending = money(pending.reduce((s, t) => s + t.amount, 0));
  const bigBalance = users.filter((u) => Number(u.winningBalance) > 0);

  console.log(`\nusers=${users.length} deposits=${deps._sum.amount} pendingWithdrawals=${pending.length} pendingTotal=${totalPending}`);
  console.log(`liveSettings: cardPrice=${settings.cardPrice} feePct=${settings.platformFeePct} withdrawalFee=${settings.withdrawalFee} minWithdrawal=${settings.minWithdrawal}`);
  for (const w of pending) {
    const meta = w.metadata || {};
    console.log(`  ${w.reference} user=${w.user.username} amount=${w.amount} fee=${meta.fee} net=${meta.finalAmount} userWinningBalance=${w.user.winningBalance}`);
    if (Number(meta.fee) !== settings.withdrawalFee) problems.push(`${w.reference}: stored fee ${meta.fee} != live setting ${settings.withdrawalFee}`);
  }
  console.log(`usersWithWinningBalanceLeft=${bigBalance.length}`);

  console.log(problems.length ? `\nPROBLEMS (${problems.length}):\n- ${problems.join('\n- ')}` : '\nNo consistency problems found.');
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
