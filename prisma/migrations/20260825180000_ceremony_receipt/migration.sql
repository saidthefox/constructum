-- Durable, encrypted response reconciliation for DB-first identity ceremonies.
-- The primary key hashes scope + authenticated actor + caller idempotency key; neither the
-- actor credential nor the caller key is stored. Generated plans and HTTP responses are
-- AES-GCM envelopes under the same app-only master key used for custodial signing keys.
CREATE TABLE "ceremony_receipt" (
    "id" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "actor_hash" TEXT NOT NULL,
    "request_hash" TEXT NOT NULL,
    "plan_ciphertext" TEXT NOT NULL,
    "response_ciphertext" TEXT,
    "status_code" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ceremony_receipt_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ceremony_receipt_terminal_pair" CHECK (
        ("response_ciphertext" IS NULL AND "status_code" IS NULL) OR
        ("response_ciphertext" IS NOT NULL AND "status_code" BETWEEN 200 AND 499)
    )
);

CREATE INDEX "ceremony_receipt_scope_actor_hash_idx"
    ON "ceremony_receipt"("scope", "actor_hash");
