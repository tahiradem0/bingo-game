const { PrismaClient } = require('@prisma/client'); 
const p = new PrismaClient(); 
p.game.updateMany({ where: { status: 'ACTIVE' }, data: { status: 'FINISHED', endTime: new Date() } })
  .then(console.log)
  .finally(() => p.$disconnect());
