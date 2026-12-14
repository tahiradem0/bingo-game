// Wipe all players, cards, games and money records. Settings are kept.
// Use this to start the dashboard from zero.
//
// Run with: npm run clear:data
require('dotenv').config();
const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();

async function main() {
  const counts = await prisma.$transaction(async (tx) => {
    const transactions = await tx.transaction.deleteMany();
    const cards = await tx.card.deleteMany();
    const games = await tx.game.deleteMany();
    const users = await tx.user.deleteMany();
    return {
      transactions: transactions.count,
      cards: cards.count,
      games: games.count,
      users: users.count
    };
  });

  console.log('Platform data cleared:');
  console.log(`  users:        ${counts.users}`);
  console.log(`  games:        ${counts.games}`);
  console.log(`  cards:        ${counts.cards}`);
  console.log(`  transactions: ${counts.transactions}`);
  console.log('Settings were kept.');
}

main()
  .catch((error) => {
    console.error('Clear data failed:', error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
