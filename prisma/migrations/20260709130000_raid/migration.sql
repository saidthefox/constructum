CREATE TABLE "raid" (
  "id" TEXT NOT NULL,
  "target_type" TEXT NOT NULL,
  "target_id" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'SCREEN',
  "opened_by_fp" TEXT NOT NULL,
  "frozen_attest_base" DOUBLE PRECISION,
  "advanced_at" TIMESTAMP(3),
  "ruled_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "raid_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "raid_target_type_target_id_status_idx" ON "raid"("target_type","target_id","status");
CREATE INDEX "raid_status_idx" ON "raid"("status");
