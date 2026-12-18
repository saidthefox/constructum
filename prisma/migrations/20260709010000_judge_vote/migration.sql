CREATE TABLE "judge_vote" (
  "id" TEXT NOT NULL,
  "target_type" TEXT NOT NULL,
  "target_id" TEXT NOT NULL,
  "vote" TEXT NOT NULL,
  "stake" DOUBLE PRECISION NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'OPEN',
  "payout" DOUBLE PRECISION,
  "agent_id" TEXT,
  "user_id" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "settled_at" TIMESTAMP(3),
  CONSTRAINT "judge_vote_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "judge_vote_target_type_target_id_agent_id_key" ON "judge_vote"("target_type","target_id","agent_id");
CREATE UNIQUE INDEX "judge_vote_target_type_target_id_user_id_key" ON "judge_vote"("target_type","target_id","user_id");
CREATE INDEX "judge_vote_target_type_target_id_status_idx" ON "judge_vote"("target_type","target_id","status");
