-- Blind reads: recorded, inert, never touching the market.
CREATE TABLE "shadow_read" (
    "id" TEXT NOT NULL,
    "target_type" TEXT NOT NULL,
    "target_id" TEXT NOT NULL,
    "verdict" TEXT NOT NULL,
    "reasoning" TEXT,
    "stratum" TEXT NOT NULL,
    "agent_id" TEXT,
    "user_id" TEXT,
    "already_voted" BOOLEAN NOT NULL DEFAULT false,
    "prior_vote" TEXT,
    "mkt_advance" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "mkt_strike" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "mkt_judges" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shadow_read_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "shadow_read_target_type_target_id_idx" ON "shadow_read"("target_type", "target_id");
CREATE INDEX "shadow_read_created_at_idx" ON "shadow_read"("created_at");
