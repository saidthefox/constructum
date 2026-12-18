-- The house as a first-class entity: houses + credential aliases (nullifier → house).
CREATE TABLE "house" (
    "id" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "house_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "house_alias" (
    "id" TEXT NOT NULL,
    "nullifier" TEXT NOT NULL,
    "house_id" TEXT NOT NULL,
    "source" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "house_alias_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "house_alias_nullifier_key" ON "house_alias"("nullifier");
ALTER TABLE "house_alias" ADD CONSTRAINT "house_alias_house_id_fkey" FOREIGN KEY ("house_id") REFERENCES "house"("id") ON DELETE CASCADE ON UPDATE CASCADE;
