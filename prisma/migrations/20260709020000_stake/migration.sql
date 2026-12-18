CREATE TABLE "stake" (
  "id" TEXT NOT NULL,
  "target_type" TEXT NOT NULL,
  "target_id" TEXT NOT NULL,
  "side" TEXT NOT NULL,
  "amount" DOUBLE PRECISION NOT NULL,
  "fingerprint" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'OPEN',
  "payout" DOUBLE PRECISION,
  "agent_id" TEXT,
  "user_id" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "settled_at" TIMESTAMP(3),
  CONSTRAINT "stake_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "stake_target_type_target_id_status_idx" ON "stake"("target_type","target_id","status");
