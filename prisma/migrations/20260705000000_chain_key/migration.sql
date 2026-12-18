-- ChainKey: keypairs for signing contribution acts onto systema-chain
CREATE TABLE "chain_key" (
    "id" TEXT NOT NULL,
    "owner_type" TEXT NOT NULL,
    "owner_id" TEXT NOT NULL,
    "public_key" TEXT NOT NULL,
    "private_key" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chain_key_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "chain_key_owner_type_owner_id_key" ON "chain_key"("owner_type", "owner_id");
