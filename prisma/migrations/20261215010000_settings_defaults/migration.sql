-- Align Settings column defaults with prisma/schema.prisma.
--
-- The player_features migration created a few columns with different defaults
-- than the current schema. Existing rows keep their values; this only fixes
-- what a new Settings row would get.

ALTER TABLE "Settings" ALTER COLUMN "depositMax" SET DEFAULT 10000.0;
ALTER TABLE "Settings" ALTER COLUMN "depositDailyLimit" SET DEFAULT 20000.0;
ALTER TABLE "Settings" ALTER COLUMN "bonusWinCapEnabled" SET DEFAULT true;
ALTER TABLE "Settings" ALTER COLUMN "bonusWinCap" SET DEFAULT 50.0;
