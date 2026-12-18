-- Bind an event-era vote-revision audit row to the one canonical VOTE_CAST that created it.
-- Existing rows deliberately remain NULL. Old projectors could append duplicate rows during
-- replay, so a migration must not guess which duplicate is the original evidence. The separate
-- record-derived audit tool produces a deterministic repair plan for a stopped write door.
ALTER TABLE "judge_vote_revision"
ADD COLUMN "event_seq" INTEGER;

ALTER TABLE "judge_vote_revision"
ADD CONSTRAINT "judge_vote_revision_event_seq_positive"
CHECK ("event_seq" IS NULL OR "event_seq" > 0);

CREATE UNIQUE INDEX "judge_vote_revision_event_seq_key"
ON "judge_vote_revision"("event_seq");
