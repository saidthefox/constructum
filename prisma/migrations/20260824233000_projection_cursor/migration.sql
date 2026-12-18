-- A durable, transactionally advanced watermark for the PostgreSQL read model.
-- Deliberately empty after migration: operators bootstrap an existing kingdom only at a
-- stopped, replay/diff-verified log cut. Fresh kingdoms may bootstrap at their GENESIS cut.
CREATE TABLE "projection_cursor" (
    "name" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "event_hash" TEXT NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "projection_cursor_pkey" PRIMARY KEY ("name"),
    CONSTRAINT "projection_cursor_seq_nonnegative" CHECK ("seq" >= 0)
);
