-- Amendment 17 Part O item 2 (Law 30): a correction is recorded as its own fact, beside the act's text and contentHash
-- as filed (implementation notes, 2026-10-16: "a correction in a table of its own"). Additive: a new table, no existing
-- row or column changes. Rows are written only by the projector, from CONTEST_FILED mode CORRECT and its ruling.
CREATE TABLE "correction" (
    "id" TEXT NOT NULL,
    "target_type" TEXT NOT NULL,
    "target_id" TEXT NOT NULL,
    "part" TEXT NOT NULL,
    "proposed" TEXT NOT NULL,
    "value_hash" TEXT NOT NULL,
    "replaced_hash" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "shown" TEXT,
    "upheld_seq" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL,
    "upheld_at" TIMESTAMP(3),

    CONSTRAINT "correction_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "correction_target_type_target_id_upheld_seq_idx" ON "correction"("target_type", "target_id", "upheld_seq");
