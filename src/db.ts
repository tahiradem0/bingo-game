import { PrismaClient } from '@prisma/client';
import "dotenv/config";

export const prisma = new PrismaClient({
  datasources: {
    db: {
      url: process.env.DATABASE_URL,
    },
  },
  // Optimize for Neon serverless: fewer connections, longer timeout
  // Neon free tier allows max 9 concurrent connections
  // connection_limit=5 leaves room for PgBouncer overhead + admin connections
});

// Graceful shutdown: release DB connections when nodemon restarts
// This prevents the P2024 "connection pool exhausted" error
process.on('SIGINT', async () => {
  await prisma.$disconnect();
  process.exit(0);
});
process.on('SIGTERM', async () => {
  await prisma.$disconnect();
  process.exit(0);
});
process.on('SIGUSR2', async () => {
  await prisma.$disconnect();
  process.kill(process.pid, 'SIGUSR2');
});

