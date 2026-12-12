-- Baseline schema for Relax Bingo.
--
-- This migration is intentionally idempotent so it can be applied either to a
-- brand-new database or to a database previously created with `prisma db push`.
-- It contains the full current schema (including payout fields and indexes).

-- ── Enums ─────────────────────────────────────────────────────────────────────
DO $$ BEGIN
  CREATE TYPE "GameStatus" AS ENUM ('WAITING', 'ACTIVE', 'FINISHED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "Role" AS ENUM ('USER', 'ADMIN');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "TransactionType" AS ENUM ('DEPOSIT', 'WITHDRAW', 'BUY_CARD', 'WINNING', 'FEE');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "TransactionStatus" AS ENUM ('PENDING', 'COMPLETED', 'FAILED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- ── Tables ────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "User" (
  "id" TEXT NOT NULL,
  "telegramId" TEXT NOT NULL,
  "username" TEXT,
  "firstName" TEXT,
  "lastName" TEXT,
  "welcomeBonus" DOUBLE PRECISION NOT NULL DEFAULT 10.0,
  "depositBalance" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
  "winningBalance" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
  "gamesPlayed" INTEGER NOT NULL DEFAULT 0,
  "role" "Role" NOT NULL DEFAULT 'USER',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "Game" (
  "id" TEXT NOT NULL,
  "status" "GameStatus" NOT NULL DEFAULT 'WAITING',
  "startTime" TIMESTAMP(3),
  "endTime" TIMESTAMP(3),
  "prizePool" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
  "drawnNumbers" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
  "winnerIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "playerCount" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "Game_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "Card" (
  "id" TEXT NOT NULL,
  "gameId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "cardNumber" INTEGER NOT NULL,
  "gridData" JSONB NOT NULL,
  "markedNumbers" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
  "isWinner" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "isDisqualified" BOOLEAN NOT NULL DEFAULT false,
  CONSTRAINT "Card_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "Transaction" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "amount" DOUBLE PRECISION NOT NULL,
  "type" "TransactionType" NOT NULL,
  "status" "TransactionStatus" NOT NULL DEFAULT 'PENDING',
  "reference" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "payoutPhone" TEXT,
  "payoutName" TEXT,
  "processedBy" TEXT,
  "metadata" JSONB,
  CONSTRAINT "Transaction_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "Settings" (
  "id" TEXT NOT NULL DEFAULT 'singleton',
  "platformFeePct" DOUBLE PRECISION NOT NULL DEFAULT 10.0,
  "withdrawalFee" DOUBLE PRECISION NOT NULL DEFAULT 20.0,
  "cardPrice" DOUBLE PRECISION NOT NULL DEFAULT 10.0,
  "welcomeBonus" DOUBLE PRECISION NOT NULL DEFAULT 10.0,
  "minWithdrawal" DOUBLE PRECISION NOT NULL DEFAULT 50.0,
  "minGamesPlayed" INTEGER NOT NULL DEFAULT 5,
  "gameIntervalSec" INTEGER NOT NULL DEFAULT 120,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "drawIntervalSec" INTEGER NOT NULL DEFAULT 2,
  "engineLeaderId" TEXT,
  "engineHeartbeat" TIMESTAMP(3),
  "maxCardsPerGame" INTEGER NOT NULL DEFAULT 2,
  "autoAdvertMessage" TEXT,
  "autoAdvertImageUrl" TEXT,
  "autoAdvertVideoUrl" TEXT,
  "autoAdvertTime" TEXT,
  "lastAutoAdvertDate" TEXT,
  CONSTRAINT "Settings_pkey" PRIMARY KEY ("id")
);

-- Existing databases created with `prisma db push` may predate these columns.
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "payoutPhone" TEXT;
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "payoutName" TEXT;
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "processedBy" TEXT;
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "metadata" JSONB;

-- ── Indexes ───────────────────────────────────────────────────────────────────
CREATE UNIQUE INDEX IF NOT EXISTS "User_telegramId_key" ON "User" ("telegramId");
CREATE INDEX IF NOT EXISTS "Game_status_createdAt_idx" ON "Game" ("status", "createdAt");
CREATE UNIQUE INDEX IF NOT EXISTS "Card_gameId_cardNumber_key" ON "Card" ("gameId", "cardNumber");
CREATE INDEX IF NOT EXISTS "Card_gameId_userId_idx" ON "Card" ("gameId", "userId");
CREATE UNIQUE INDEX IF NOT EXISTS "Transaction_reference_key" ON "Transaction" ("reference");
CREATE INDEX IF NOT EXISTS "Transaction_userId_createdAt_idx" ON "Transaction" ("userId", "createdAt");
CREATE INDEX IF NOT EXISTS "Transaction_type_status_createdAt_idx" ON "Transaction" ("type", "status", "createdAt");

-- ── Foreign keys ──────────────────────────────────────────────────────────────
DO $$ BEGIN
  ALTER TABLE "Card"
    ADD CONSTRAINT "Card_gameId_fkey" FOREIGN KEY ("gameId") REFERENCES "Game" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "Card"
    ADD CONSTRAINT "Card_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "Transaction"
    ADD CONSTRAINT "Transaction_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
