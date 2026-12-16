-- Manual deposit receipts can be limited to a configurable age.
ALTER TABLE "Settings"
  ADD COLUMN IF NOT EXISTS "manualReceiptMaxAgeMinutes" INTEGER NOT NULL DEFAULT 1440;
