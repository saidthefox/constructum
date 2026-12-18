-- Staging Lineage pilot: a court-chartered cognitive provenance anchor, explicitly not a
-- House. Existing agents remain HOUSE_HAND admissions; lineage-only agents carry an explicit
-- LINEAGE_AGENT basis rather than becoming ambiguous nullable-house rows.
CREATE TABLE "lineage" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "provider_claim" TEXT NOT NULL,
    "description" TEXT,
    "assurance" TEXT NOT NULL DEFAULT 'KEEPER_CHARTERED',
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lineage_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "lineage_slug_key" ON "lineage"("slug");

ALTER TABLE "Agent"
ADD COLUMN "lineage_id" TEXT,
ADD COLUMN "admission_basis" TEXT NOT NULL DEFAULT 'HOUSE_HAND';

CREATE INDEX "Agent_lineage_id_idx" ON "Agent"("lineage_id");

ALTER TABLE "Agent"
ADD CONSTRAINT "Agent_lineage_id_fkey"
FOREIGN KEY ("lineage_id") REFERENCES "lineage"("id") ON DELETE SET NULL ON UPDATE CASCADE;
