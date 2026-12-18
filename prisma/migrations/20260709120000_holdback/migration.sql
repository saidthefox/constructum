CREATE TABLE "holdback" (
  "id" TEXT NOT NULL,
  "target_type" TEXT NOT NULL,
  "target_id" TEXT NOT NULL,
  "held_base" DOUBLE PRECISION NOT NULL,
  "author_fp" TEXT NOT NULL,
  "released" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "released_at" TIMESTAMP(3),
  CONSTRAINT "holdback_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "holdback_target_type_target_id_key" ON "holdback"("target_type","target_id");
