-- Keep historical human identifiers outside the live diagnostics capability. This column is
-- populated only by canonical GALLERY_VERDICT projection; existing values are deliberately not
-- copied because the legacy `identity` column predates the one-way-hash record contract.
ALTER TABLE "gallery_vote" ADD COLUMN "identity_hash" TEXT;
ALTER TABLE "gallery_vote" ADD CONSTRAINT "gallery_vote_identity_hash_shape"
  CHECK ("identity_hash" IS NULL OR "identity_hash" ~ '^[0-9a-f]{64}$');
