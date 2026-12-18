-- Ingot.coins is whole coins, integral by construction (floor of the smelt minus the
-- dross). Same exactness rationale as 20260724200000_coin_columns_bigint.
ALTER TABLE "ingot" ALTER COLUMN "coins" TYPE BIGINT USING ROUND("coins")::bigint;
