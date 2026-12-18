-- Receipt screenshots let players deposit when the bank app sends no SMS.
ALTER TABLE "Transaction"
  ADD COLUMN IF NOT EXISTS "proofImageBytes" BYTEA,
  ADD COLUMN IF NOT EXISTS "proofImageType" TEXT,
  ADD COLUMN IF NOT EXISTS "proofImageName" TEXT;
