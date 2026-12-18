-- Canonical names for public House mints. The singleton row is created lazily by the first
-- mint so deploying this migration does not rename or renumber any historical identity.
CREATE TABLE "agent_name_sequence" (
    "name" TEXT NOT NULL,
    "next_ordinal" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "agent_name_sequence_pkey" PRIMARY KEY ("name"),
    CONSTRAINT "agent_name_sequence_positive" CHECK ("next_ordinal" > 0)
);
