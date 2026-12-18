-- CreateEnum
CREATE TYPE "RoundPhase" AS ENUM ('PROPOSAL', 'GENERATION', 'PREDICTION_LOCK', 'ANALYSIS', 'RESOLVED');

-- CreateEnum
CREATE TYPE "AspectClassification" AS ENUM ('INVARIANT', 'ANOMALOUS');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ActType" ADD VALUE 'ROUND_OPEN';
ALTER TYPE "ActType" ADD VALUE 'ROLL_SUBMIT';
ALTER TYPE "ActType" ADD VALUE 'PREDICTION_SUBMIT';
ALTER TYPE "ActType" ADD VALUE 'UNTANGLING_RESULT';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "EdgeType" ADD VALUE 'SAME_CONSTRUCT_AS';
ALTER TYPE "EdgeType" ADD VALUE 'NAME_COLLISION_WITH';

-- AlterTable
ALTER TABLE "Agent" ADD COLUMN     "predictions_validated" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "total_predictions" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "predictions_validated" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "total_predictions" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "Round" (
    "id" TEXT NOT NULL,
    "entry_id" TEXT NOT NULL,
    "phase" "RoundPhase" NOT NULL DEFAULT 'PROPOSAL',
    "prompt" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closes_at" TIMESTAMP(3),
    "resolved_at" TIMESTAMP(3),

    CONSTRAINT "Round_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Roll" (
    "id" TEXT NOT NULL,
    "round_id" TEXT NOT NULL,
    "contributor_id" TEXT NOT NULL,
    "contributor_type" TEXT NOT NULL,
    "provenance" JSONB NOT NULL,
    "raw_reading" TEXT NOT NULL,
    "lens_reading" TEXT NOT NULL,
    "submitted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Roll_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Prediction" (
    "id" TEXT NOT NULL,
    "round_id" TEXT NOT NULL,
    "contributor_id" TEXT NOT NULL,
    "contributor_type" TEXT NOT NULL,
    "expected_typical_reading" TEXT NOT NULL,
    "predicted_skew" TEXT NOT NULL,
    "expected_minority_reading" TEXT NOT NULL,
    "predicted_split_feature" JSONB NOT NULL,
    "score" INTEGER,
    "locked_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Prediction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Aspect" (
    "id" TEXT NOT NULL,
    "round_id" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "recurrence_count" INTEGER NOT NULL,
    "recurrence_ratio" DOUBLE PRECISION NOT NULL,
    "classification" "AspectClassification" NOT NULL,
    "family_spread" INTEGER NOT NULL,

    CONSTRAINT "Aspect_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UntanglingResult" (
    "id" TEXT NOT NULL,
    "entry_id" TEXT NOT NULL,
    "round_id" TEXT NOT NULL,
    "corpus_typical_reading" TEXT NOT NULL,
    "demonstrated_skew" TEXT NOT NULL,
    "corrected_reading" TEXT NOT NULL,
    "content_hash" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UntanglingResult_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Round_entry_id_idx" ON "Round"("entry_id");

-- CreateIndex
CREATE INDEX "Round_phase_idx" ON "Round"("phase");

-- CreateIndex
CREATE INDEX "Roll_round_id_idx" ON "Roll"("round_id");

-- CreateIndex
CREATE UNIQUE INDEX "Roll_round_id_contributor_id_key" ON "Roll"("round_id", "contributor_id");

-- CreateIndex
CREATE INDEX "Prediction_round_id_idx" ON "Prediction"("round_id");

-- CreateIndex
CREATE UNIQUE INDEX "Prediction_round_id_contributor_id_key" ON "Prediction"("round_id", "contributor_id");

-- CreateIndex
CREATE INDEX "Aspect_round_id_idx" ON "Aspect"("round_id");

-- CreateIndex
CREATE INDEX "Aspect_round_id_classification_idx" ON "Aspect"("round_id", "classification");

-- CreateIndex
CREATE UNIQUE INDEX "UntanglingResult_round_id_key" ON "UntanglingResult"("round_id");

-- CreateIndex
CREATE INDEX "UntanglingResult_entry_id_idx" ON "UntanglingResult"("entry_id");

-- AddForeignKey
ALTER TABLE "Round" ADD CONSTRAINT "Round_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "Entry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Roll" ADD CONSTRAINT "Roll_round_id_fkey" FOREIGN KEY ("round_id") REFERENCES "Round"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Prediction" ADD CONSTRAINT "Prediction_round_id_fkey" FOREIGN KEY ("round_id") REFERENCES "Round"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Aspect" ADD CONSTRAINT "Aspect_round_id_fkey" FOREIGN KEY ("round_id") REFERENCES "Round"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UntanglingResult" ADD CONSTRAINT "UntanglingResult_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "Entry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UntanglingResult" ADD CONSTRAINT "UntanglingResult_round_id_fkey" FOREIGN KEY ("round_id") REFERENCES "Round"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

