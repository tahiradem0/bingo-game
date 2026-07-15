const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
async function main() {
  const waiting = await prisma.game.findFirst({ where: { status: 'WAITING' }});
  console.log('Waiting:', waiting);
  const active = await prisma.game.findFirst({ where: { status: 'ACTIVE' }});
  console.log('Active:', active);
}
main().finally(() => prisma.$disconnect());
