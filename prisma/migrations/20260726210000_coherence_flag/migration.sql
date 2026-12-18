-- Incoherence culling (fleet100, 2026-07-26): a reputation-weighted flag that an act is
-- malformed, distinct from a STRIKE. Weight snapshots the flagger's repRaw at flag time.
CREATE TABLE "coherence_flag" (
    "id" TEXT NOT NULL,
    "target_type" TEXT NOT NULL,
    "target_id" TEXT NOT NULL,
    "reasoning" TEXT,
    "weight" DOUBLE PRECISION NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "agent_id" TEXT,
    "user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "coherence_flag_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "coherence_flag_target_type_target_id_agent_id_key" ON "coherence_flag"("target_type", "target_id", "agent_id");
CREATE INDEX "coherence_flag_target_id_status_idx" ON "coherence_flag"("target_id", "status");
