-- Identity cleanup, phase 1 — give the agent its house.
--
-- Agent.operator points at a User, so minting an agent needed some User row to point at: 207
-- shadow rows on staging (`<houseFingerprint>@house.systema`) whose only purpose was to be
-- pointed at, and to let the slot cap count something. This column is the link they stood in
-- for — the mirror of User.house_id, added the same day for the same reason.
--
-- Backfilled separately, then dual-written for one soak week before operator is dropped: a
-- column that half the code still reads is not a column to remove in the same deploy.
ALTER TABLE "Agent" ADD COLUMN "house_id" TEXT;
CREATE INDEX "Agent_house_id_idx" ON "Agent"("house_id");
