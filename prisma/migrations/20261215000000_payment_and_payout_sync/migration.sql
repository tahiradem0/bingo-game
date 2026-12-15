-- Bring the migration history in line with prisma/schema.prisma.
--
-- The production database was originally created with `prisma db push`, so
-- these columns exist there already. Every statement is idempotent, which
-- makes this migration safe on both pushed and freshly migrated databases.

-- ── Payout fields ─────────────────────────────────────────────────────────────
ALTER TABLE "Game" ADD COLUMN IF NOT EXISTS "winnerPrizes" DOUBLE PRECISION[] DEFAULT ARRAY[]::DOUBLE PRECISION[];
ALTER TABLE "Card" ADD COLUMN IF NOT EXISTS "feeAmount" DOUBLE PRECISION NOT NULL DEFAULT 0.0;

-- ── Platform fee model ────────────────────────────────────────────────────────
ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "platformFeeMode" TEXT NOT NULL DEFAULT 'PERCENT';
ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "platformFeeFlat" DOUBLE PRECISION NOT NULL DEFAULT 1.0;

-- ── Payment channel (Chapa / manual) ──────────────────────────────────────────
ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "paymentMode" TEXT NOT NULL DEFAULT 'CHAPA_TEST';
ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "manualPaymentPhone" TEXT;
ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "manualPaymentName" TEXT;
ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "manualPaymentNote" TEXT;
ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "manualPaymentAccounts" JSONB;
ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "paymentModeChangedAt" TIMESTAMP(3);

-- ── Manual deposit proof ──────────────────────────────────────────────────────
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "paymentMethod" TEXT;
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "proofRef" TEXT;
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "proofUrl" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "Transaction_proofRef_key" ON "Transaction" ("proofRef");

-- ── Removed feature: jackpot ──────────────────────────────────────────────────
-- An earlier migration re-created these columns. The game no longer has a
-- jackpot, so drop them again to match the Prisma schema.
ALTER TABLE "Settings" DROP COLUMN IF EXISTS "jackpotEnabled";
ALTER TABLE "Settings" DROP COLUMN IF EXISTS "jackpotPct";
ALTER TABLE "Settings" DROP COLUMN IF EXISTS "jackpotSeed";
ALTER TABLE "Settings" DROP COLUMN IF EXISTS "jackpotBalance";
ALTER TABLE "Settings" DROP COLUMN IF EXISTS "jackpotMaxCalls";
ALTER TABLE "Game" DROP COLUMN IF EXISTS "jackpotWon";
ALTER TABLE "Game" DROP COLUMN IF EXISTS "jackpotWinnerIds";
ALTER TABLE "Card" DROP COLUMN IF EXISTS "jackpotStake";
