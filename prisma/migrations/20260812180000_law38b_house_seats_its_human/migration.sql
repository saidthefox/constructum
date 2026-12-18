-- Law 38b-i (ratified 2026-08-12, block 21945) — the house seats its human.
--
-- A User belonged to no house in the database: membership lived only on the chain, as the
-- entity-bind attestation, which is the record but not something the mint's cap can count
-- inside a serializable transaction. This column is that link, and nothing more — it confers
-- no standing (38b-ii: admission is not selection), only countability.
--
-- Nullable on purpose. The accounts that predate this law were never minted through a door
-- (the recorded exception in the ratified text), and holding an account has never required a
-- house — only minting one does.
ALTER TABLE "User" ADD COLUMN "house_id" TEXT;
CREATE INDEX "User_house_id_idx" ON "User"("house_id");
