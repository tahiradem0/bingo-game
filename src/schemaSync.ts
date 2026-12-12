import { prisma } from './db';

// The production database was created with `prisma db push` before the payout
// fields existed, and the Render start command does not run migrations. This
// keeps the database in step with prisma/schema.prisma on every boot.
// Every statement is idempotent, so it is safe to run many times.
const STATEMENTS = [
  'ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "payoutPhone" TEXT',
  'ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "payoutName" TEXT',
  'ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "processedBy" TEXT',
  'ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "metadata" JSONB'
];

export async function ensureSchema(): Promise<void> {
  for (const sql of STATEMENTS) {
    await prisma.$executeRawUnsafe(sql);
  }
  console.log('[schema] database columns are up to date');
}
