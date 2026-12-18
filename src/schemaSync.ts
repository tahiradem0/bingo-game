import { prisma } from './db';

// The production database was created with `prisma db push` before the payout
// fields existed, and the Render start command does not run migrations. This
// keeps the database in step with prisma/schema.prisma on every boot.
// Every statement is idempotent, so it is safe to run many times.
const STATEMENTS = [
  'ALTER TYPE "TransactionType" ADD VALUE IF NOT EXISTS \'BONUS\'',
  'ALTER TYPE "TransactionType" ADD VALUE IF NOT EXISTS \'REFERRAL\'',

  'ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "totalWagered" DOUBLE PRECISION NOT NULL DEFAULT 0.0',
  'ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "wagerRequired" DOUBLE PRECISION NOT NULL DEFAULT 0.0',
  'ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "loginStreak" INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "lastStreakClaim" TIMESTAMP(3)',
  'ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "phoneNumber" TEXT',
  'ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "referredById" TEXT',
  'ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "referralCode" TEXT',
  'ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "referralEarnings" DOUBLE PRECISION NOT NULL DEFAULT 0.0',
  'ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "referralRewardedAt" TIMESTAMP(3)',
  'ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "lastActiveAt" TIMESTAMP(3)',
  'CREATE UNIQUE INDEX IF NOT EXISTS "User_referralCode_key" ON "User" ("referralCode")',

  'ALTER TABLE "Game" ADD COLUMN IF NOT EXISTS "platformFee" DOUBLE PRECISION NOT NULL DEFAULT 0.0',
  'ALTER TABLE "Game" ADD COLUMN IF NOT EXISTS "winnerPrizes" DOUBLE PRECISION[] DEFAULT ARRAY[]::DOUBLE PRECISION[]',

  'ALTER TABLE "Card" ADD COLUMN IF NOT EXISTS "bonusStake" DOUBLE PRECISION NOT NULL DEFAULT 0.0',
  'ALTER TABLE "Card" ADD COLUMN IF NOT EXISTS "depositStake" DOUBLE PRECISION NOT NULL DEFAULT 0.0',
  'ALTER TABLE "Card" ADD COLUMN IF NOT EXISTS "winningStake" DOUBLE PRECISION NOT NULL DEFAULT 0.0',
  'ALTER TABLE "Card" ADD COLUMN IF NOT EXISTS "wagerApplied" DOUBLE PRECISION NOT NULL DEFAULT 0.0',
  'ALTER TABLE "Card" ADD COLUMN IF NOT EXISTS "feeAmount" DOUBLE PRECISION NOT NULL DEFAULT 0.0',

  'ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "minPlayersToStart" INTEGER NOT NULL DEFAULT 2',
  'ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "depositMin" DOUBLE PRECISION NOT NULL DEFAULT 10.0',
  'ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "depositMax" DOUBLE PRECISION NOT NULL DEFAULT 10000.0',
  'ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "depositDailyLimit" DOUBLE PRECISION NOT NULL DEFAULT 20000.0',
  'ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "wagerMultiplier" DOUBLE PRECISION NOT NULL DEFAULT 5.0',
  'ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "bonusWinCapEnabled" BOOLEAN NOT NULL DEFAULT true',
  'ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "bonusWinCap" DOUBLE PRECISION NOT NULL DEFAULT 50.0',
  'ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "platformFeeMode" TEXT NOT NULL DEFAULT \'PERCENT\'',
  'ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "platformFeeFlat" DOUBLE PRECISION NOT NULL DEFAULT 1.0',
  // The jackpot was removed from the game. Drop the old columns so no stale
  // balance can be paid or shown again.
  'ALTER TABLE "Settings" DROP COLUMN IF EXISTS "jackpotEnabled"',
  'ALTER TABLE "Settings" DROP COLUMN IF EXISTS "jackpotPct"',
  'ALTER TABLE "Settings" DROP COLUMN IF EXISTS "jackpotSeed"',
  'ALTER TABLE "Settings" DROP COLUMN IF EXISTS "jackpotBalance"',
  'ALTER TABLE "Settings" DROP COLUMN IF EXISTS "jackpotMaxCalls"',
  'ALTER TABLE "Game" DROP COLUMN IF EXISTS "jackpotWon"',
  'ALTER TABLE "Game" DROP COLUMN IF EXISTS "jackpotWinnerIds"',
  'ALTER TABLE "Card" DROP COLUMN IF EXISTS "jackpotStake"',
  'ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "referralBonus" DOUBLE PRECISION NOT NULL DEFAULT 20.0',
  'ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "referralMinDeposit" DOUBLE PRECISION NOT NULL DEFAULT 50.0',
  'ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "referralCommissionPct" DOUBLE PRECISION NOT NULL DEFAULT 0.0',
  'ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "referralMaxPerUser" DOUBLE PRECISION NOT NULL DEFAULT 200.0',
  'ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "streakEnabled" BOOLEAN NOT NULL DEFAULT true',
  'ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "streakRewards" TEXT NOT NULL DEFAULT \'2,3,4,6,8,10,15\'',
  'ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "tickerEnabled" BOOLEAN NOT NULL DEFAULT true',
  'ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "liveCountEnabled" BOOLEAN NOT NULL DEFAULT true',
  'ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "withdrawalFeeMode" TEXT NOT NULL DEFAULT \'PERCENT\'',
  'ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "withdrawalFeePct" DOUBLE PRECISION NOT NULL DEFAULT 2.0',
  'ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "withdrawalFeeMin" DOUBLE PRECISION NOT NULL DEFAULT 10.0',
  'ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "withdrawalFeeMax" DOUBLE PRECISION NOT NULL DEFAULT 100.0',

  'ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "paymentMode" TEXT NOT NULL DEFAULT \'CHAPA_TEST\'',
  'ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "manualPaymentPhone" TEXT',
  'ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "manualPaymentName" TEXT',
  'ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "manualPaymentNote" TEXT',
  'ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "manualPaymentAccounts" JSONB',
  'ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "paymentModeChangedAt" TIMESTAMP(3)',
  'ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "manualReceiptMaxAgeMinutes" INTEGER NOT NULL DEFAULT 1440',

  // Manual Bingo claims (AUTO = server detects, MANUAL = player presses Bingo).
  'ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "bingoMode" TEXT NOT NULL DEFAULT \'AUTO\'',
  'ALTER TABLE "Game" ADD COLUMN IF NOT EXISTS "bingoMode" TEXT NOT NULL DEFAULT \'AUTO\'',
  'ALTER TABLE "Game" ADD COLUMN IF NOT EXISTS "bingoClaimDeadline" TIMESTAMP(3)',


  'ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "paymentMethod" TEXT',
  'ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "proofRef" TEXT',
  'ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "proofUrl" TEXT',
  'ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "proofImageBytes" BYTEA',
  'ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "proofImageType" TEXT',
  'ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "proofImageName" TEXT',
  'CREATE UNIQUE INDEX IF NOT EXISTS "Transaction_proofRef_key" ON "Transaction" ("proofRef")',

  'ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "adminTelegramIds" TEXT',
  'ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "contactAgentUsername" TEXT',
  'ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "telebirrProxyUrl" TEXT',
  'ALTER TABLE "Settings" ALTER COLUMN "maxCardsPerGame" SET DEFAULT 5',
  // Stake rooms and per-game room / card price.
  'ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "rooms" JSONB',
  'ALTER TABLE "Game" ADD COLUMN IF NOT EXISTS "roomId" TEXT',
  'ALTER TABLE "Game" ADD COLUMN IF NOT EXISTS "cardPrice" DOUBLE PRECISION NOT NULL DEFAULT 10.0',
  'CREATE INDEX IF NOT EXISTS "Game_roomId_status_idx" ON "Game" ("roomId", "status")'
];

export async function ensureSchema(): Promise<void> {
  for (const sql of STATEMENTS) {
    await prisma.$executeRawUnsafe(sql);
  }
  console.log('[schema] database columns are up to date');
}
