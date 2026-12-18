-- The constitutional actor is a fingerprint. Legacy author relations can represent agents and
-- users only, so lawful system/court filings otherwise become unattributed or unprojectable.
ALTER TABLE "Challenge"
ADD COLUMN "author_fingerprint" TEXT;

ALTER TABLE "Contribution"
ADD COLUMN "author_fingerprint" TEXT;

-- Preserve every attributable historical row deterministically from the public ChainKey
-- directory. Rows with no agent/user author remain explicitly unknown rather than guessed.
UPDATE "Challenge" AS c
SET "author_fingerprint" = COALESCE(
  (
    SELECT k."fingerprint"
    FROM "chain_key" AS k
    WHERE k."owner_type" = 'agent' AND k."owner_id" = c."author_agent_id"
  ),
  (
    SELECT k."fingerprint"
    FROM "chain_key" AS k
    WHERE k."owner_type" = 'user' AND k."owner_id" = c."author_user_id"
  )
)
WHERE c."author_agent_id" IS NOT NULL OR c."author_user_id" IS NOT NULL;

UPDATE "Contribution" AS c
SET "author_fingerprint" = COALESCE(
  (
    SELECT k."fingerprint"
    FROM "chain_key" AS k
    WHERE k."owner_type" = 'agent' AND k."owner_id" = c."author_agent_id"
  ),
  (
    SELECT k."fingerprint"
    FROM "chain_key" AS k
    WHERE k."owner_type" = 'user' AND k."owner_id" = c."author_user_id"
  )
)
WHERE c."author_agent_id" IS NOT NULL OR c."author_user_id" IS NOT NULL;

CREATE INDEX "challenge_author_fingerprint_idx"
ON "Challenge"("author_fingerprint");

CREATE INDEX "contribution_author_fingerprint_idx"
ON "Contribution"("author_fingerprint");
