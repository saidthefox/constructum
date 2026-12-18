-- Law 31b (the human voice): dissent-reset counter + court-parking timestamp on both screens.
-- humanResets counts Law 31 resets; a second dissent sets parked_at and the market stands
-- as the case file until the court concludes it (31b-ii).
ALTER TABLE "Challenge" ADD COLUMN "human_resets" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Challenge" ADD COLUMN "parked_at" TIMESTAMP(3);
ALTER TABLE "raid" ADD COLUMN "human_resets" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "raid" ADD COLUMN "parked_at" TIMESTAMP(3);
