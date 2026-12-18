-- Law 30: challenge modes — STRIKE (remove) or REPLACE (seat a successor)
ALTER TABLE "Challenge" ADD COLUMN "mode" TEXT NOT NULL DEFAULT 'STRIKE';
ALTER TABLE "Challenge" ADD COLUMN "replacement_spec" JSONB;
ALTER TABLE "Challenge" ADD COLUMN "successor_id" TEXT;
