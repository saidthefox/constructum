-- Amendment 17 Part O item 2.5 (keeper's decision 56): the daily shadow diff takes the corrections' table among its
-- families before activation. The parity role reads every family through a fixed, owner-executed view
-- (20260913100000_diagnostics_commitment_views), never the table: public scalars as they are, prose only as a
-- model/key/field-bound commitment. This is that view for the corrections' table: its id, target, part, hashes, status
-- and seq as they are; the value proposed and the shown text as commitments; its two instants canonical.
-- Additive: one new view, granted to the parity role alone. Nothing else is granted or revoked here: the column grants
-- of 20260913070000 were revoked by 20260913100000, whose capability is views only, and a blanket revoke here would
-- drop the thirty views' grants, which this migration does not re-issue.
CREATE VIEW public.systema_diagnostics_correction WITH (security_barrier=true, security_invoker=false) AS
SELECT c.id, c.target_type AS "targetType", c.target_id AS "targetId", c.part,
  systema_projection_private.systema_projection_field_commitment('Correction', ARRAY['id'], ARRAY[c.id], 'proposed', 'text', c.proposed) AS "proposedCommitment",
  c.value_hash AS "valueHash", c.replaced_hash AS "replacedHash", c.status,
  systema_projection_private.systema_projection_field_commitment('Correction', ARRAY['id'], ARRAY[c.id], 'shown', 'text', c.shown) AS "shownCommitment",
  c.upheld_seq AS "upheldSeq", systema_projection_private.systema_projection_instant(c.created_at) AS "createdAt",
  CASE WHEN c.upheld_at IS NULL THEN NULL ELSE systema_projection_private.systema_projection_instant(c.upheld_at) END AS "upheldAt"
FROM public.correction c;

REVOKE ALL PRIVILEGES ON TABLE public.systema_diagnostics_correction FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'systema_diagnostics') THEN
    GRANT SELECT ON TABLE public.systema_diagnostics_correction TO systema_diagnostics;
  END IF;
END
$$;
