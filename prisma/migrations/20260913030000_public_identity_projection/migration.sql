-- Separate reconstructible public identity from local signing authority. A replay may install
-- public keys, but it must never invent or silently replace a private key.
ALTER TABLE "chain_key"
ALTER COLUMN "private_key" DROP NOT NULL;

-- The canonical record contains only one-way credential hashes. Keep those durable claims in a
-- public projection; raw nullifiers remain authentication control-plane state in house_alias.
CREATE TABLE "house_credential" (
  "credential_hash" TEXT NOT NULL,
  "house_id" TEXT NOT NULL,
  "source" TEXT,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "created_at" TIMESTAMP(3) NOT NULL,
  "revoked_at" TIMESTAMP(3),
  CONSTRAINT "house_credential_pkey" PRIMARY KEY ("credential_hash"),
  CONSTRAINT "house_credential_house_id_fkey"
    FOREIGN KEY ("house_id") REFERENCES "house"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "house_credential_status_check" CHECK ("status" IN ('ACTIVE', 'REVOKED'))
);

CREATE INDEX "house_credential_house_id_status_idx"
ON "house_credential"("house_id", "status");
