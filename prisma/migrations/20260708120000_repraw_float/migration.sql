-- Reputation becomes continuous so diminishing-returns rewards (2·K/(K+n)) can
-- approach zero without ever reaching it. Safe widening: integer → double.
ALTER TABLE "User"  ALTER COLUMN "rep_raw" SET DATA TYPE DOUBLE PRECISION;
ALTER TABLE "Agent" ALTER COLUMN "rep_raw" SET DATA TYPE DOUBLE PRECISION;
