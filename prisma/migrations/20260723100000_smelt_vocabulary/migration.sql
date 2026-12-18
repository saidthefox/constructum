ALTER TABLE "ingot" ALTER COLUMN "status" SET DEFAULT 'SMELTED';
UPDATE "ingot" SET "status"='SMELTED' WHERE "status"='CAST';
