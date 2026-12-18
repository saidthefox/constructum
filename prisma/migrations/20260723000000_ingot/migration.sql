CREATE TABLE "ingot" (
    "id" TEXT NOT NULL,
    "serial" SERIAL,
    "house_id" TEXT NOT NULL,
    "entity_fp" TEXT NOT NULL,
    "entity_label" TEXT NOT NULL,
    "coins" DOUBLE PRECISION NOT NULL,
    "amount_base" TEXT NOT NULL,
    "manifest" TEXT NOT NULL,
    "manifest_hash" TEXT NOT NULL,
    "claim_to" TEXT,
    "status" TEXT NOT NULL DEFAULT 'CAST',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ingot_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ingot_serial_key" ON "ingot"("serial");
