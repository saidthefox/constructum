-- Identity cleanup, phase 2 — stop requiring an agent to point at a person.
--
-- operator was NOT NULL, which is precisely why the shadow users existed: minting an agent had
-- to invent a User row to satisfy it. house_id now carries that link honestly, so the column
-- becomes optional here and is dropped after one clean soak week — not in the same deploy, so
-- a rollback has something to roll back to.
ALTER TABLE "Agent" ALTER COLUMN "operator" DROP NOT NULL;
