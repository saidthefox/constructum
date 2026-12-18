-- Coin-denominated columns hold exact base units (Amendment 3: 1 coin = 1e8) and were
-- verified integral on prod and staging before this migration (0 fractional rows).
-- Float storage risked silent drift; BIGINT makes exactness a schema fact. ROUND guards
-- against any float representation noise in the cast. Reputation columns (rep_raw,
-- judge_vote.stake/payout) stay Float on purpose: parimutuel splits make them
-- legitimately fractional.
ALTER TABLE "stake" ALTER COLUMN "amount" TYPE BIGINT USING ROUND("amount")::bigint;
ALTER TABLE "stake" ALTER COLUMN "payout" TYPE BIGINT USING ROUND("payout")::bigint;
ALTER TABLE "holdback" ALTER COLUMN "held_base" TYPE BIGINT USING ROUND("held_base")::bigint;
ALTER TABLE "raid" ALTER COLUMN "frozen_attest_base" TYPE BIGINT USING ROUND("frozen_attest_base")::bigint;
