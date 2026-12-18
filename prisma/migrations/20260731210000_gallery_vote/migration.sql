-- The gallery: verified humans may record a verdict on a pending act. Recorded and INERT —
-- its own table precisely so it can never be mistaken for, or joined into, the binding
-- judge_vote market (quorum, staked tallies, settlement, the activeFingerprints bar).
CREATE TABLE "gallery_vote" (
    "id" TEXT NOT NULL,
    "target_type" TEXT NOT NULL,
    "target_id" TEXT NOT NULL,
    "verdict" TEXT NOT NULL,
    "reasoning" TEXT,
    "identity" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "gallery_vote_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "gallery_vote_identity_target_type_target_id_key" ON "gallery_vote"("identity", "target_type", "target_id");
CREATE INDEX "gallery_vote_target_type_target_id_idx" ON "gallery_vote"("target_type", "target_id");
