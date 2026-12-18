-- Law 39 / Amendment 10: LABEL becomes a first-class act type, and the label row gets its
-- chain seam (content_hash persisted at acceptance, like every act).
ALTER TYPE "ActType" ADD VALUE 'LABEL';
ALTER TABLE "label" ADD COLUMN "content_hash" TEXT;
