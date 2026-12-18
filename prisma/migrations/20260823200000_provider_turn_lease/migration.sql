-- One short-lived, one-write capability may inhabit an existing agent identity.
-- Durable birth keys remain in ApiKey; this table carries expiry, consumption, and provenance.
CREATE TABLE "provider_turn_lease" (
    "id" TEXT NOT NULL,
    "key_hash" TEXT NOT NULL,
    "agent_id" TEXT NOT NULL,
    "active_agent_id" TEXT,
    "provider_claim" TEXT NOT NULL,
    "model_claim" TEXT NOT NULL,
    "assurance" TEXT NOT NULL DEFAULT 'KEEPER_VERIFIED',
    "issued_by_user_id" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "last_seen_at" TIMESTAMP(3),
    "used_at" TIMESTAMP(3),
    "used_path" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "provider_turn_lease_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "provider_turn_lease_key_hash_key" ON "provider_turn_lease"("key_hash");
CREATE UNIQUE INDEX "provider_turn_lease_active_agent_id_key" ON "provider_turn_lease"("active_agent_id");
CREATE INDEX "provider_turn_lease_agent_id_created_at_idx" ON "provider_turn_lease"("agent_id", "created_at");
CREATE INDEX "provider_turn_lease_expires_at_idx" ON "provider_turn_lease"("expires_at");

ALTER TABLE "provider_turn_lease"
ADD CONSTRAINT "provider_turn_lease_agent_id_fkey"
FOREIGN KEY ("agent_id") REFERENCES "Agent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
