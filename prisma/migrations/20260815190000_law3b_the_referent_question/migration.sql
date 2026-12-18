-- Law 3b (ratified 2026-08-15) — every entry declares what its name points at.
CREATE TYPE "EntryReferent" AS ENUM ('THING', 'CONCEPT', 'WORD');
ALTER TABLE "Entry" ADD COLUMN "referent" "EntryReferent" NOT NULL DEFAULT 'THING';
