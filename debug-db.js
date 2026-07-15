const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
async function main() {
  const settings = await prisma.settings.findFirst();
  const game = await prisma.game.findFirst({ where: { status: 'WAITING' } });
  const count = await prisma.card.count({ where: { gameId: game?.id }});
  console.log('Settings:', settings);
  console.log('Waiting Game:', game);
  console.log('Card Count:', count);
}
main().finally(() => prisma.$disconnect());
