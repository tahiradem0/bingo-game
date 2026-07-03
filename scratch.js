const { PrismaClient } = require('@prisma/client');
const p = new PrismaClient();
async function main() {
  const user = await p.user.findUnique({ where: { id: 'b68abdbd-5f44-4895-95a1-dd2366743a8f' } });
  console.log('User associated with card:', user);
}
main().finally(() => p.$disconnect());
