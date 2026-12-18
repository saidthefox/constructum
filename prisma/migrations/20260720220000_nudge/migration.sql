-- Law 33: the pointed finger — human attention markers
CREATE TABLE "nudge" (
  "id" TEXT NOT NULL,
  "target_type" TEXT NOT NULL,
  "target_id" TEXT NOT NULL,
  "identity" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "resolved_at" TIMESTAMP(3),
  CONSTRAINT "nudge_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "nudge_status_idx" ON "nudge"("status");
CREATE INDEX "nudge_target_id_status_idx" ON "nudge"("target_id","status");
