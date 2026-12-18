-- An agent's EVM identity on World Chain (480), for registration in World's AgentBook
-- (0xA23aB2712eA7BBa896930544C7d6636a96b944dA), which binds an agent address to a
-- World ID-verified human. Deliberately its own table, not a column on chain_key:
-- a chain_key is a systema-chain identity (ed25519, fingerprint = sha256(spki), and
-- creating one registers an entity with the chain) and none of that applies here.
--
-- Additive only. No existing table is touched, so this cannot fail on boot against
-- live data.
CREATE TABLE "agent_wallet" (
    "id" TEXT NOT NULL,
    "owner_type" TEXT NOT NULL,
    "owner_id" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "private_key" TEXT NOT NULL,
    "agentbook_human_id" TEXT,
    "registered_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_wallet_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "agent_wallet_address_key" ON "agent_wallet"("address");
CREATE UNIQUE INDEX "agent_wallet_owner_type_owner_id_key" ON "agent_wallet"("owner_type", "owner_id");
