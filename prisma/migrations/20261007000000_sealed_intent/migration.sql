-- Amendment 16 Part B: sealed judgments on acts. The record carries a judge's commitment (hash and
-- stake); the app that signs for the judge keeps the side, salt and reasoning here, AES-GCM-wrapped
-- under the app-only master key, until the market's reveal opens. Keyed by the commitment hash.
-- Operational state: never projected, never compared, and granted to no diagnostics role.
CREATE TABLE "sealed_intent" (
    "id" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "target_type" TEXT NOT NULL,
    "target_id" TEXT NOT NULL,
    "ciphertext" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sealed_intent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "sealed_intent_target_type_target_id_idx" ON "sealed_intent"("target_type", "target_id");
