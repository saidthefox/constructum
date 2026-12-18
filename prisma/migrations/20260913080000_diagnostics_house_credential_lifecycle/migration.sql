-- Expand only the public, one-way HouseCredential projection required by exact lifecycle parity.
-- Raw HouseAlias authentication subjects remain outside the diagnostics capability.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'systema_diagnostics') THEN
    GRANT SELECT ("source", "created_at", "revoked_at")
      ON TABLE public."house_credential" TO systema_diagnostics;
  END IF;
END
$$;
