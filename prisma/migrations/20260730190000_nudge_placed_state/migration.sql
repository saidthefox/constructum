-- The pointed finger learns what it pointed at: the target's implied state at placement.
-- "The target moves" (Law 33) = the current implied state differs from this snapshot.
ALTER TABLE "nudge" ADD COLUMN "placed_state" TEXT;
