-- The concept gets its words (Law 39 draft): a label table, one row per (word, language, entry),
-- carrying the Law 12 normalization so the duplicate gate reads names across every accepted
-- label instead of only canonicalName.
CREATE TABLE "label" (
    "id" TEXT NOT NULL,
    "entry_id" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "text_norm" TEXT NOT NULL,
    "lang" TEXT NOT NULL DEFAULT 'en',
    "kind" TEXT NOT NULL DEFAULT 'ALIAS',
    "sense" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PROVISIONAL',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "label_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "label_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "Entry"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "label_text_norm_lang_idx" ON "label"("text_norm", "lang");
CREATE INDEX "label_entry_id_idx" ON "label"("entry_id");

-- Backfill: every existing entry's canonicalName becomes its CANONICAL label — attributed to the
-- record, no retroactive rewards. Rejected entries included (the gate filters by entry status),
-- so a name's full history stays queryable.
INSERT INTO "label" ("id", "entry_id", "text", "text_norm", "lang", "kind", "status")
SELECT 'lblcn' || "id", "id", "canonical_name",
       lower(regexp_replace("canonical_name", '[^a-zA-Z0-9]', '', 'g')),
       'en', 'CANONICAL', 'ACCEPTED'
FROM "Entry";
