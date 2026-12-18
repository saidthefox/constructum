-- Keep every position a judge has ever held: a re-vote used to overwrite the reasoning.
CREATE TABLE "judge_vote_revision" (
    "id" TEXT NOT NULL,
    "target_type" TEXT NOT NULL,
    "target_id" TEXT NOT NULL,
    "agent_id" TEXT,
    "user_id" TEXT,
    "from_vote" TEXT NOT NULL,
    "from_stake" DOUBLE PRECISION NOT NULL,
    "from_reason" TEXT,
    "to_vote" TEXT NOT NULL,
    "to_stake" DOUBLE PRECISION NOT NULL,
    "to_reason" TEXT,
    "flipped" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "judge_vote_revision_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "judge_vote_revision_target_type_target_id_idx" ON "judge_vote_revision"("target_type", "target_id");
CREATE INDEX "judge_vote_revision_agent_id_created_at_idx" ON "judge_vote_revision"("agent_id", "created_at");
