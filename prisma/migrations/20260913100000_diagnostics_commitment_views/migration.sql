-- Fixed, owner-executed diagnostics views are the only database boundary available to the
-- parity role. Arbitrary prose/JSON and reusable credential/visitor commitments are converted
-- to model/key/field/type/nullness-bound SHA-256 values before leaving PostgreSQL.

-- Helpers live behind a locked namespace. The diagnostics role receives function EXECUTE solely
-- so stored, OID-bound owner views can evaluate them; without schema USAGE it cannot resolve or
-- directly invoke them as a commitment oracle.
CREATE SCHEMA systema_projection_private;
REVOKE ALL PRIVILEGES ON SCHEMA systema_projection_private FROM PUBLIC;

CREATE FUNCTION systema_projection_private.systema_projection_frame(value text)
RETURNS text
LANGUAGE sql
IMMUTABLE
STRICT
PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT pg_catalog.octet_length(pg_catalog.convert_to(value, 'UTF8'))::text || ':' || value
$$;

CREATE FUNCTION systema_projection_private.systema_projection_float(value double precision)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
STRICT
PARALLEL SAFE
SET search_path = pg_catalog
SET extra_float_digits = 3
AS $$
DECLARE
  raw text;
  parts text[];
  negative boolean;
  whole_part text;
  fraction_part text;
  exponent_value integer;
  digits text;
  decimal_point integer;
  normalized text;
BEGIN
  raw := value::text;
  IF raw IN ('NaN', 'Infinity', '-Infinity') THEN
    RAISE EXCEPTION 'diagnostics float is not finite';
  END IF;
  IF value = 0 AND pg_catalog.encode(pg_catalog.float8send(value), 'hex') = '8000000000000000' THEN
    RAISE EXCEPTION 'diagnostics float is negative zero';
  END IF;
  parts := pg_catalog.regexp_match(raw, '^(-?)(0|[1-9][0-9]*)(?:[.]([0-9]+))?(?:[eE]([+-]?[0-9]+))?$');
  IF parts IS NULL THEN
    RAISE EXCEPTION 'diagnostics float has an unsupported exact representation';
  END IF;
  negative := parts[1] = '-';
  whole_part := parts[2];
  fraction_part := COALESCE(parts[3], '');
  exponent_value := COALESCE(parts[4], '0')::integer;
  IF pg_catalog.abs(exponent_value) > 10000 THEN
    RAISE EXCEPTION 'diagnostics float exponent is outside the bounded canonical range';
  END IF;
  digits := whole_part || fraction_part;
  decimal_point := pg_catalog.length(whole_part) + exponent_value;
  WHILE pg_catalog.length(digits) > 1 AND pg_catalog.substr(digits, 1, 1) = '0' LOOP
    digits := pg_catalog.substr(digits, 2);
    decimal_point := decimal_point - 1;
  END LOOP;
  IF decimal_point <= 0 THEN
    normalized := '0.' || pg_catalog.repeat('0', -decimal_point) || digits;
  ELSIF decimal_point >= pg_catalog.length(digits) THEN
    normalized := digits || pg_catalog.repeat('0', decimal_point - pg_catalog.length(digits));
  ELSE
    normalized := pg_catalog.substr(digits, 1, decimal_point) || '.' ||
      pg_catalog.substr(digits, decimal_point + 1);
  END IF;
  IF pg_catalog.strpos(normalized, '.') > 0 THEN
    normalized := pg_catalog.regexp_replace(normalized, '0+$', '');
    normalized := pg_catalog.regexp_replace(normalized, '[.]$', '');
  END IF;
  IF normalized = '0' THEN
    RETURN '0';
  END IF;
  RETURN CASE WHEN negative THEN '-' || normalized ELSE normalized END;
END
$$;

CREATE FUNCTION systema_projection_private.systema_projection_instant(value timestamp without time zone)
RETURNS text
LANGUAGE sql
IMMUTABLE
STRICT
PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT pg_catalog.to_char(value, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
$$;

CREATE FUNCTION systema_projection_private.systema_projection_json_wire(value jsonb)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
STRICT
PARALLEL SAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  kind text := pg_catalog.jsonb_typeof(value);
  raw text;
  normalized text;
  payload text;
  item_count bigint;
BEGIN
  IF kind = 'null' THEN
    RETURN systema_projection_private.systema_projection_frame('null');
  ELSIF kind = 'string' THEN
    raw := value #>> '{}';
    RETURN systema_projection_private.systema_projection_frame('string') || systema_projection_private.systema_projection_frame(raw);
  ELSIF kind = 'boolean' THEN
    raw := value #>> '{}';
    RETURN systema_projection_private.systema_projection_frame('boolean') || systema_projection_private.systema_projection_frame(raw);
  ELSIF kind = 'number' THEN
    raw := value #>> '{}';
    normalized := pg_catalog.trim_scale(raw::numeric)::text;
    IF normalized !~ '[.]' AND pg_catalog.abs(normalized::numeric) > 9007199254740991::numeric THEN
      RAISE EXCEPTION 'diagnostics JSON contains an unsafe integer';
    END IF;
    RETURN systema_projection_private.systema_projection_frame('number') || systema_projection_private.systema_projection_frame(normalized);
  ELSIF kind = 'array' THEN
    SELECT pg_catalog.count(*), COALESCE(
             pg_catalog.string_agg(systema_projection_private.systema_projection_json_wire(item.value), '' ORDER BY item.ordinality),
             '')
      INTO item_count, payload
      FROM pg_catalog.jsonb_array_elements(value) WITH ORDINALITY AS item(value, ordinality);
    RETURN systema_projection_private.systema_projection_frame('array') ||
      systema_projection_private.systema_projection_frame(item_count::text) || payload;
  ELSIF kind = 'object' THEN
    SELECT pg_catalog.count(*), COALESCE(
             pg_catalog.string_agg(
               systema_projection_private.systema_projection_frame(item.key) ||
                 systema_projection_private.systema_projection_json_wire(item.value),
               '' ORDER BY pg_catalog.convert_to(item.key, 'UTF8')),
             '')
      INTO item_count, payload
      FROM pg_catalog.jsonb_each(value) AS item(key, value);
    RETURN systema_projection_private.systema_projection_frame('object') ||
      systema_projection_private.systema_projection_frame(item_count::text) || payload;
  END IF;
  RAISE EXCEPTION 'diagnostics JSON has unsupported type %', kind;
END
$$;

CREATE FUNCTION systema_projection_private.systema_projection_field_commitment(
  model_name text,
  key_names text[],
  key_values text[],
  field_name text,
  value_type text,
  value_text text
)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  preimage text;
  key_index integer;
BEGIN
  IF model_name IS NULL OR model_name = '' OR field_name IS NULL OR field_name = '' OR
     key_names IS NULL OR key_values IS NULL OR pg_catalog.cardinality(key_names) = 0 OR
     pg_catalog.cardinality(key_names) <> pg_catalog.cardinality(key_values) OR
     value_type NOT IN ('text', 'json') THEN
    RAISE EXCEPTION 'invalid diagnostics commitment arguments';
  END IF;
  preimage := systema_projection_private.systema_projection_frame('systema.projection-field-commitment.v1') ||
    systema_projection_private.systema_projection_frame(model_name) ||
    systema_projection_private.systema_projection_frame(pg_catalog.cardinality(key_names)::text);
  FOR key_index IN 1..pg_catalog.cardinality(key_names) LOOP
    IF key_names[key_index] IS NULL OR key_names[key_index] = '' THEN
      RAISE EXCEPTION 'invalid diagnostics natural-key name';
    END IF;
    preimage := preimage ||
      systema_projection_private.systema_projection_frame(key_names[key_index]) ||
      systema_projection_private.systema_projection_frame('text') ||
      systema_projection_private.systema_projection_frame(CASE WHEN key_values[key_index] IS NULL THEN 'null' ELSE 'value' END) ||
      systema_projection_private.systema_projection_frame(COALESCE(key_values[key_index], ''));
  END LOOP;
  preimage := preimage ||
    systema_projection_private.systema_projection_frame(field_name) ||
    systema_projection_private.systema_projection_frame(value_type) ||
    systema_projection_private.systema_projection_frame(CASE WHEN value_text IS NULL THEN 'null' ELSE 'value' END) ||
    systema_projection_private.systema_projection_frame(COALESCE(value_text, ''));
  RETURN pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(preimage, 'UTF8')),
    'hex'
  );
END
$$;

REVOKE ALL PRIVILEGES ON FUNCTION systema_projection_private.systema_projection_frame(text) FROM PUBLIC;
REVOKE ALL PRIVILEGES ON FUNCTION systema_projection_private.systema_projection_float(double precision) FROM PUBLIC;
REVOKE ALL PRIVILEGES ON FUNCTION systema_projection_private.systema_projection_instant(timestamp without time zone) FROM PUBLIC;
REVOKE ALL PRIVILEGES ON FUNCTION systema_projection_private.systema_projection_json_wire(jsonb) FROM PUBLIC;
REVOKE ALL PRIVILEGES ON FUNCTION systema_projection_private.systema_projection_field_commitment(text, text[], text[], text, text, text) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'systema_diagnostics') THEN
    REVOKE ALL PRIVILEGES ON SCHEMA systema_projection_private FROM systema_diagnostics;
    REVOKE ALL PRIVILEGES ON ALL FUNCTIONS IN SCHEMA systema_projection_private FROM systema_diagnostics;
    GRANT EXECUTE ON FUNCTION systema_projection_private.systema_projection_frame(text) TO systema_diagnostics;
    GRANT EXECUTE ON FUNCTION systema_projection_private.systema_projection_float(double precision) TO systema_diagnostics;
    GRANT EXECUTE ON FUNCTION systema_projection_private.systema_projection_instant(timestamp without time zone) TO systema_diagnostics;
    GRANT EXECUTE ON FUNCTION systema_projection_private.systema_projection_json_wire(jsonb) TO systema_diagnostics;
    GRANT EXECUTE ON FUNCTION systema_projection_private.systema_projection_field_commitment(text, text[], text[], text, text, text) TO systema_diagnostics;
  END IF;
END
$$;

CREATE VIEW public.systema_diagnostics_entry WITH (security_barrier=true, security_invoker=false) AS
SELECT e.id,
  systema_projection_private.systema_projection_field_commitment('Entry', ARRAY['id'], ARRAY[e.id], 'canonicalName', 'text', e.canonical_name) AS "canonicalNameCommitment",
  e.status::text AS status, e.referent::text AS referent,
  systema_projection_private.systema_projection_field_commitment('Entry', ARRAY['id'], ARRAY[e.id], 'scopeJustification', 'text', e.scope_justification) AS "scopeJustificationCommitment",
  e.content_hash AS "contentHash", systema_projection_private.systema_projection_instant(e.created_at) AS "createdAt"
FROM public."Entry" e;

CREATE VIEW public.systema_diagnostics_definition WITH (security_barrier=true, security_invoker=false) AS
SELECT d.id, d.entry_id AS "entryId", d.version,
  systema_projection_private.systema_projection_field_commitment('Definition', ARRAY['id'], ARRAY[d.id], 'body', 'text', d.body) AS "bodyCommitment",
  systema_projection_private.systema_projection_field_commitment('Definition', ARRAY['id'], ARRAY[d.id], 'provenance', 'json', systema_projection_private.systema_projection_json_wire(d.provenance)) AS "provenanceCommitment",
  d.status::text AS status, d.content_hash AS "contentHash", systema_projection_private.systema_projection_instant(d.created_at) AS "createdAt"
FROM public."Definition" d;

CREATE VIEW public.systema_diagnostics_edge WITH (security_barrier=true, security_invoker=false) AS
SELECT e.id, e.from_entry_id AS "fromEntryId", e.to_entry_id AS "toEntryId", e.edge_type::text AS "edgeType",
  systema_projection_private.systema_projection_field_commitment('Edge', ARRAY['id'], ARRAY[e.id], 'note', 'text', e.note) AS "noteCommitment",
  systema_projection_private.systema_projection_field_commitment('Edge', ARRAY['id'], ARRAY[e.id], 'provenance', 'json', systema_projection_private.systema_projection_json_wire(e.provenance)) AS "provenanceCommitment",
  e.status::text AS status, e.content_hash AS "contentHash", systema_projection_private.systema_projection_instant(e.created_at) AS "createdAt"
FROM public."Edge" e;

CREATE VIEW public.systema_diagnostics_label WITH (security_barrier=true, security_invoker=false) AS
SELECT l.id, l.entry_id AS "entryId",
  systema_projection_private.systema_projection_field_commitment('Label', ARRAY['entryId','textNorm','kind'], ARRAY[l.entry_id,l.text_norm,l.kind], 'textNorm', 'text', l.text_norm) AS "textNormCommitment",
  l.kind,
  systema_projection_private.systema_projection_field_commitment('Label', ARRAY['entryId','textNorm','kind'], ARRAY[l.entry_id,l.text_norm,l.kind], 'text', 'text', l.text) AS "textCommitment",
  l.status, l.lang,
  systema_projection_private.systema_projection_field_commitment('Label', ARRAY['entryId','textNorm','kind'], ARRAY[l.entry_id,l.text_norm,l.kind], 'sense', 'text', l.sense) AS "senseCommitment",
  l.content_hash AS "contentHash", systema_projection_private.systema_projection_instant(l.created_at) AS "createdAt"
FROM public.label l;

CREATE VIEW public.systema_diagnostics_chain_key WITH (security_barrier=true, security_invoker=false) AS
SELECT k.owner_type AS "ownerType", k.owner_id AS "ownerId", k.fingerprint, k.public_key AS "publicKey"
FROM public.chain_key k;

CREATE VIEW public.systema_diagnostics_agent WITH (security_barrier=true, security_invoker=false) AS
SELECT a.id,
  systema_projection_private.systema_projection_field_commitment('Agent', ARRAY['id'], ARRAY[a.id], 'label', 'text', a.label) AS "labelCommitment",
  systema_projection_private.systema_projection_field_commitment('Agent', ARRAY['id'], ARRAY[a.id], 'modelFamily', 'text', a.model_family) AS "modelFamilyCommitment",
  systema_projection_private.systema_projection_field_commitment('Agent', ARRAY['id'], ARRAY[a.id], 'modelVersion', 'text', a.model_version) AS "modelVersionCommitment",
  systema_projection_private.systema_projection_field_commitment('Agent', ARRAY['id'], ARRAY[a.id], 'admissionBasis', 'text', a.admission_basis) AS "admissionBasisCommitment",
  a.house_id AS "houseId", a.lineage_id AS "lineageId", systema_projection_private.systema_projection_float(a.rep_raw) AS "repRaw",
  systema_projection_private.systema_projection_instant(a.created_at) AS "createdAt"
FROM public."Agent" a;

CREATE VIEW public.systema_diagnostics_user WITH (security_barrier=true, security_invoker=false) AS
SELECT u.id,
  systema_projection_private.systema_projection_field_commitment('User', ARRAY['id'], ARRAY[u.id], 'displayName', 'text', u.display_name) AS "displayNameCommitment",
  u.house_id AS "houseId", u.role::text AS role, systema_projection_private.systema_projection_float(u.rep_raw) AS "repRaw",
  systema_projection_private.systema_projection_instant(u.created_at) AS "createdAt"
FROM public."User" u;

CREATE VIEW public.systema_diagnostics_house WITH (security_barrier=true, security_invoker=false) AS
SELECT h.id,
  systema_projection_private.systema_projection_field_commitment('House', ARRAY['id'], ARRAY[h.id], 'label', 'text', h.label) AS "labelCommitment",
  systema_projection_private.systema_projection_instant(h.created_at) AS "createdAt"
FROM public.house h;

CREATE VIEW public.systema_diagnostics_lineage WITH (security_barrier=true, security_invoker=false) AS
SELECT l.id,
  systema_projection_private.systema_projection_field_commitment('Lineage', ARRAY['id'], ARRAY[l.id], 'slug', 'text', l.slug) AS "slugCommitment",
  systema_projection_private.systema_projection_field_commitment('Lineage', ARRAY['id'], ARRAY[l.id], 'label', 'text', l.label) AS "labelCommitment",
  systema_projection_private.systema_projection_field_commitment('Lineage', ARRAY['id'], ARRAY[l.id], 'providerClaim', 'text', l.provider_claim) AS "providerClaimCommitment",
  systema_projection_private.systema_projection_field_commitment('Lineage', ARRAY['id'], ARRAY[l.id], 'description', 'text', l.description) AS "descriptionCommitment",
  l.assurance,
  systema_projection_private.systema_projection_field_commitment('Lineage', ARRAY['id'], ARRAY[l.id], 'createdByUserId', 'text', l.created_by_user_id) AS "createdByUserIdCommitment",
  systema_projection_private.systema_projection_instant(l.created_at) AS "createdAt"
FROM public.lineage l;

CREATE VIEW public.systema_diagnostics_judge_vote WITH (security_barrier=true, security_invoker=false) AS
SELECT v.target_type AS "targetType", v.target_id AS "targetId", v.agent_id AS "agentId", v.user_id AS "userId",
  v.vote, systema_projection_private.systema_projection_float(v.stake) AS stake,
  systema_projection_private.systema_projection_field_commitment('JudgeVote', ARRAY['targetType','targetId','actor'], ARRAY[v.target_type,v.target_id,k.fingerprint], 'reasoning', 'text', v.reasoning) AS "reasoningCommitment",
  v.status, CASE WHEN v.payout IS NULL THEN NULL ELSE systema_projection_private.systema_projection_float(v.payout) END AS payout,
  systema_projection_private.systema_projection_instant(v.created_at) AS "createdAt",
  CASE WHEN v.settled_at IS NULL THEN NULL ELSE systema_projection_private.systema_projection_instant(v.settled_at) END AS "settledAt"
FROM public.judge_vote v
LEFT JOIN public.chain_key k ON
  (v.agent_id IS NOT NULL AND v.user_id IS NULL AND k.owner_type = 'agent' AND k.owner_id = v.agent_id) OR
  (v.user_id IS NOT NULL AND v.agent_id IS NULL AND k.owner_type = 'user' AND k.owner_id = v.user_id);

CREATE VIEW public.systema_diagnostics_stake WITH (security_barrier=true, security_invoker=false) AS
SELECT s.target_type AS "targetType", s.target_id AS "targetId", s.side, s.amount::text AS amount,
  s.fingerprint, s.status, CASE WHEN s.payout IS NULL THEN NULL ELSE s.payout::text END AS payout,
  s.agent_id AS "agentId", s.user_id AS "userId", systema_projection_private.systema_projection_instant(s.created_at) AS "createdAt",
  CASE WHEN s.settled_at IS NULL THEN NULL ELSE systema_projection_private.systema_projection_instant(s.settled_at) END AS "settledAt"
FROM public.stake s;

CREATE VIEW public.systema_diagnostics_gallery_vote WITH (security_barrier=true, security_invoker=false) AS
SELECT g.id, g.target_type AS "targetType", g.target_id AS "targetId",
  systema_projection_private.systema_projection_field_commitment('GalleryVote', ARRAY['identityHash','targetType','targetId'], ARRAY[safe.identity_projection,g.target_type,g.target_id], 'identityHash', 'text', safe.identity_projection) AS "identityKey",
  g.verdict,
  systema_projection_private.systema_projection_field_commitment('GalleryVote', ARRAY['identityHash','targetType','targetId'], ARRAY[safe.identity_projection,g.target_type,g.target_id], 'reasoning', 'text', g.reasoning) AS "reasoningCommitment",
  systema_projection_private.systema_projection_instant(g.created_at) AS "createdAt", systema_projection_private.systema_projection_instant(g.updated_at) AS "updatedAt"
FROM public.gallery_vote g
CROSS JOIN LATERAL (SELECT COALESCE(g.identity_hash, pg_catalog.encode(pg_catalog.sha256(
  pg_catalog.byteacat(
    pg_catalog.byteacat(
      pg_catalog.convert_to('systema.gallery.identity-projection.v1', 'UTF8'),
      pg_catalog.decode('00', 'hex')
    ),
    pg_catalog.convert_to(g.identity, 'UTF8')
  )
), 'hex')) AS identity_projection) safe;

CREATE VIEW public.systema_diagnostics_challenge WITH (security_barrier=true, security_invoker=false) AS
SELECT c.id, c.target_type::text AS "targetType", c.target_id AS "targetId", c.challenge_type::text AS "challengeType",
  systema_projection_private.systema_projection_field_commitment('Challenge', ARRAY['id'], ARRAY[c.id], 'reasoning', 'text', c.reasoning) AS "reasoningCommitment",
  systema_projection_private.systema_projection_field_commitment('Challenge', ARRAY['id'], ARRAY[c.id], 'proposedReplacement', 'text', c.proposed_replacement) AS "proposedReplacementCommitment",
  c.mode::text AS mode,
  systema_projection_private.systema_projection_field_commitment('Challenge', ARRAY['id'], ARRAY[c.id], 'replacementSpec', 'json', CASE WHEN c.replacement_spec IS NULL THEN NULL ELSE systema_projection_private.systema_projection_json_wire(c.replacement_spec) END) AS "replacementSpecCommitment",
  c.successor_id AS "successorId",
  systema_projection_private.systema_projection_field_commitment('Challenge', ARRAY['id'], ARRAY[c.id], 'provenance', 'json', systema_projection_private.systema_projection_json_wire(c.provenance)) AS "provenanceCommitment",
  c.status::text AS status,
  systema_projection_private.systema_projection_field_commitment('Challenge', ARRAY['id'], ARRAY[c.id], 'resolution', 'text', c.resolution) AS "resolutionCommitment",
  c.content_hash AS "contentHash", systema_projection_private.systema_projection_instant(c.created_at) AS "createdAt",
  CASE WHEN c.resolved_at IS NULL THEN NULL ELSE systema_projection_private.systema_projection_instant(c.resolved_at) END AS "resolvedAt",
  c.human_resets AS "humanResets",
  CASE WHEN c.parked_at IS NULL THEN NULL ELSE systema_projection_private.systema_projection_instant(c.parked_at) END AS "parkedAt",
  c.author_agent_id AS "authorAgentId", c.author_user_id AS "authorUserId", c.author_fingerprint AS "authorFingerprint"
FROM public."Challenge" c;

CREATE VIEW public.systema_diagnostics_raid WITH (security_barrier=true, security_invoker=false) AS
SELECT r.id, r.target_type AS "targetType", r.target_id AS "targetId", r.status, r.opened_by_fp AS "openedByFp",
  CASE WHEN r.frozen_attest_base IS NULL THEN NULL ELSE r.frozen_attest_base::text END AS "frozenAttestBase",
  CASE WHEN r.advanced_at IS NULL THEN NULL ELSE systema_projection_private.systema_projection_instant(r.advanced_at) END AS "advancedAt",
  CASE WHEN r.ruled_at IS NULL THEN NULL ELSE systema_projection_private.systema_projection_instant(r.ruled_at) END AS "ruledAt",
  systema_projection_private.systema_projection_instant(r.created_at) AS "createdAt", r.human_resets AS "humanResets",
  CASE WHEN r.parked_at IS NULL THEN NULL ELSE systema_projection_private.systema_projection_instant(r.parked_at) END AS "parkedAt"
FROM public.raid r;

CREATE VIEW public.systema_diagnostics_holdback WITH (security_barrier=true, security_invoker=false) AS
SELECT h.target_type AS "targetType", h.target_id AS "targetId", h.held_base::text AS "heldBase",
  h.author_fp AS "authorFp", h.released, systema_projection_private.systema_projection_instant(h.created_at) AS "createdAt",
  CASE WHEN h.released_at IS NULL THEN NULL ELSE systema_projection_private.systema_projection_instant(h.released_at) END AS "releasedAt"
FROM public.holdback h;

CREATE VIEW public.systema_diagnostics_nudge WITH (security_barrier=true, security_invoker=false) AS
SELECT n.id, n.target_type AS "targetType", n.target_id AS "targetId",
  systema_projection_private.systema_projection_field_commitment('Nudge', ARRAY['id'], ARRAY[n.id], 'identity', 'text', n.identity) AS "identityCommitment",
  systema_projection_private.systema_projection_field_commitment('Nudge', ARRAY['id'], ARRAY[n.id], 'placedState', 'text', n.placed_state) AS "placedStateCommitment",
  n.status, systema_projection_private.systema_projection_instant(n.created_at) AS "createdAt",
  CASE WHEN n.resolved_at IS NULL THEN NULL ELSE systema_projection_private.systema_projection_instant(n.resolved_at) END AS "resolvedAt"
FROM public.nudge n;

CREATE VIEW public.systema_diagnostics_coherence_flag WITH (security_barrier=true, security_invoker=false) AS
SELECT f.target_type AS "targetType", f.target_id AS "targetId",
  systema_projection_private.systema_projection_field_commitment('CoherenceFlag', ARRAY['targetType','targetId','actor'], ARRAY[f.target_type,f.target_id,k.fingerprint], 'reasoning', 'text', f.reasoning) AS "reasoningCommitment",
  systema_projection_private.systema_projection_float(f.weight) AS weight, f.status, f.agent_id AS "agentId", f.user_id AS "userId",
  systema_projection_private.systema_projection_instant(f.created_at) AS "createdAt"
FROM public.coherence_flag f
LEFT JOIN public.chain_key k ON
  (f.agent_id IS NOT NULL AND f.user_id IS NULL AND k.owner_type = 'agent' AND k.owner_id = f.agent_id) OR
  (f.user_id IS NOT NULL AND f.agent_id IS NULL AND k.owner_type = 'user' AND k.owner_id = f.user_id);

CREATE VIEW public.systema_diagnostics_judge_vote_revision WITH (security_barrier=true, security_invoker=false) AS
SELECT r.event_seq AS "eventSeq", r.target_type AS "targetType", r.target_id AS "targetId",
  r.agent_id AS "agentId", r.user_id AS "userId", r.from_vote AS "fromVote",
  systema_projection_private.systema_projection_float(r.from_stake) AS "fromStake",
  systema_projection_private.systema_projection_field_commitment('JudgeVoteRevision', ARRAY['eventSeq'], ARRAY[r.event_seq::text], 'fromReason', 'text', r.from_reason) AS "fromReasonCommitment",
  r.to_vote AS "toVote", systema_projection_private.systema_projection_float(r.to_stake) AS "toStake",
  systema_projection_private.systema_projection_field_commitment('JudgeVoteRevision', ARRAY['eventSeq'], ARRAY[r.event_seq::text], 'toReason', 'text', r.to_reason) AS "toReasonCommitment",
  r.flipped, systema_projection_private.systema_projection_instant(r.created_at) AS "createdAt"
FROM public.judge_vote_revision r;

CREATE VIEW public.systema_diagnostics_contribution WITH (security_barrier=true, security_invoker=false) AS
SELECT c.act_type::text AS "actType", c.act_id AS "actId",
  systema_projection_private.systema_projection_field_commitment('Contribution', ARRAY['actType','actId','authorFingerprint'], ARRAY[c.act_type::text,c.act_id,c.author_fingerprint], 'provenance', 'json', systema_projection_private.systema_projection_json_wire(c.provenance)) AS "provenanceCommitment",
  c.content_hash AS "contentHash", systema_projection_private.systema_projection_instant(c.created_at) AS "createdAt",
  c.author_agent_id AS "authorAgentId", c.author_user_id AS "authorUserId", c.author_fingerprint AS "authorFingerprint"
FROM public."Contribution" c;

CREATE VIEW public.systema_diagnostics_ingot WITH (security_barrier=true, security_invoker=false) AS
SELECT i.id, i.house_id AS "houseId", i.entity_fp AS "entityFp",
  systema_projection_private.systema_projection_field_commitment('Ingot', ARRAY['id'], ARRAY[i.id], 'entityLabel', 'text', i.entity_label) AS "entityLabelCommitment",
  i.coins::text AS coins, i.amount_base AS "amountBase",
  systema_projection_private.systema_projection_field_commitment('Ingot', ARRAY['id'], ARRAY[i.id], 'manifest', 'text', i.manifest) AS "manifestCommitment",
  i.manifest_hash AS "manifestHash",
  systema_projection_private.systema_projection_field_commitment('Ingot', ARRAY['id'], ARRAY[i.id], 'claimTo', 'text', i.claim_to) AS "claimToCommitment",
  i.status, systema_projection_private.systema_projection_instant(i.created_at) AS "createdAt"
FROM public.ingot i;

CREATE VIEW public.systema_diagnostics_house_credential WITH (security_barrier=true, security_invoker=false) AS
SELECT systema_projection_private.systema_projection_field_commitment('HouseCredential', ARRAY['credentialHash'], ARRAY[c.credential_hash], 'credentialHash', 'text', c.credential_hash) AS "credentialKey",
  c.house_id AS "houseId",
  systema_projection_private.systema_projection_field_commitment('HouseCredential', ARRAY['credentialHash'], ARRAY[c.credential_hash], 'source', 'text', c.source) AS "sourceCommitment",
  c.status, systema_projection_private.systema_projection_instant(c.created_at) AS "createdAt",
  CASE WHEN c.revoked_at IS NULL THEN NULL ELSE systema_projection_private.systema_projection_instant(c.revoked_at) END AS "revokedAt"
FROM public.house_credential c;

CREATE VIEW public.systema_diagnostics_facet WITH (security_barrier=true, security_invoker=false) AS
SELECT f.id,
  systema_projection_private.systema_projection_field_commitment('Facet', ARRAY['id'], ARRAY[f.id], 'name', 'text', f.name) AS "nameCommitment",
  systema_projection_private.systema_projection_field_commitment('Facet', ARRAY['id'], ARRAY[f.id], 'description', 'text', f.description) AS "descriptionCommitment",
  f.status::text AS status, f.content_hash AS "contentHash", systema_projection_private.systema_projection_instant(f.created_at) AS "createdAt"
FROM public."Facet" f;

CREATE VIEW public.systema_diagnostics_entry_facet WITH (security_barrier=true, security_invoker=false) AS
SELECT e.entry_id AS "entryId", e.facet_id AS "facetId" FROM public.entry_facet e;

CREATE VIEW public.systema_diagnostics_vote WITH (security_barrier=true, security_invoker=false) AS
SELECT v.id, v.target_type::text AS "targetType", v.target_id AS "targetId", v.vote::text AS vote,
  systema_projection_private.systema_projection_field_commitment('Vote', ARRAY['id'], ARRAY[v.id], 'reasoning', 'text', v.reasoning) AS "reasoningCommitment",
  systema_projection_private.systema_projection_float(v.weight) AS weight,
  systema_projection_private.systema_projection_field_commitment('Vote', ARRAY['id'], ARRAY[v.id], 'provenance', 'json', systema_projection_private.systema_projection_json_wire(v.provenance)) AS "provenanceCommitment",
  systema_projection_private.systema_projection_instant(v.created_at) AS "createdAt", v.user_id AS "userId", v.agent_id AS "agentId"
FROM public."Vote" v;

CREATE VIEW public.systema_diagnostics_round WITH (security_barrier=true, security_invoker=false) AS
SELECT r.id, r.entry_id AS "entryId", r.phase::text AS phase,
  systema_projection_private.systema_projection_field_commitment('Round', ARRAY['id'], ARRAY[r.id], 'prompt', 'text', r.prompt) AS "promptCommitment",
  systema_projection_private.systema_projection_instant(r.created_at) AS "createdAt",
  CASE WHEN r.closes_at IS NULL THEN NULL ELSE systema_projection_private.systema_projection_instant(r.closes_at) END AS "closesAt",
  CASE WHEN r.resolved_at IS NULL THEN NULL ELSE systema_projection_private.systema_projection_instant(r.resolved_at) END AS "resolvedAt"
FROM public."Round" r;

CREATE VIEW public.systema_diagnostics_roll WITH (security_barrier=true, security_invoker=false) AS
SELECT r.id, r.round_id AS "roundId", r.contributor_id AS "contributorId", r.contributor_type AS "contributorType",
  systema_projection_private.systema_projection_field_commitment('Roll', ARRAY['id'], ARRAY[r.id], 'provenance', 'json', systema_projection_private.systema_projection_json_wire(r.provenance)) AS "provenanceCommitment",
  systema_projection_private.systema_projection_field_commitment('Roll', ARRAY['id'], ARRAY[r.id], 'rawReading', 'text', r.raw_reading) AS "rawReadingCommitment",
  systema_projection_private.systema_projection_field_commitment('Roll', ARRAY['id'], ARRAY[r.id], 'lensReading', 'text', r.lens_reading) AS "lensReadingCommitment",
  systema_projection_private.systema_projection_instant(r.submitted_at) AS "submittedAt"
FROM public."Roll" r;

CREATE VIEW public.systema_diagnostics_prediction WITH (security_barrier=true, security_invoker=false) AS
SELECT p.id, p.round_id AS "roundId", p.contributor_id AS "contributorId", p.contributor_type AS "contributorType",
  systema_projection_private.systema_projection_field_commitment('Prediction', ARRAY['id'], ARRAY[p.id], 'expectedTypicalReading', 'text', p.expected_typical_reading) AS "expectedTypicalReadingCommitment",
  systema_projection_private.systema_projection_field_commitment('Prediction', ARRAY['id'], ARRAY[p.id], 'predictedSkew', 'text', p.predicted_skew) AS "predictedSkewCommitment",
  systema_projection_private.systema_projection_field_commitment('Prediction', ARRAY['id'], ARRAY[p.id], 'expectedMinorityReading', 'text', p.expected_minority_reading) AS "expectedMinorityReadingCommitment",
  systema_projection_private.systema_projection_field_commitment('Prediction', ARRAY['id'], ARRAY[p.id], 'predictedSplitFeature', 'json', systema_projection_private.systema_projection_json_wire(p.predicted_split_feature)) AS "predictedSplitFeatureCommitment",
  p.score, systema_projection_private.systema_projection_instant(p.locked_at) AS "lockedAt"
FROM public."Prediction" p;

CREATE VIEW public.systema_diagnostics_aspect WITH (security_barrier=true, security_invoker=false) AS
SELECT a.id, a.round_id AS "roundId",
  systema_projection_private.systema_projection_field_commitment('Aspect', ARRAY['id'], ARRAY[a.id], 'text', 'text', a.text) AS "textCommitment",
  a.recurrence_count AS "recurrenceCount", systema_projection_private.systema_projection_float(a.recurrence_ratio) AS "recurrenceRatio",
  a.classification::text AS classification, a.family_spread AS "familySpread"
FROM public."Aspect" a;

CREATE VIEW public.systema_diagnostics_untangling_result WITH (security_barrier=true, security_invoker=false) AS
SELECT u.id, u.entry_id AS "entryId", u.round_id AS "roundId",
  systema_projection_private.systema_projection_field_commitment('UntanglingResult', ARRAY['id'], ARRAY[u.id], 'corpusTypicalReading', 'text', u.corpus_typical_reading) AS "corpusTypicalReadingCommitment",
  systema_projection_private.systema_projection_field_commitment('UntanglingResult', ARRAY['id'], ARRAY[u.id], 'demonstratedSkew', 'text', u.demonstrated_skew) AS "demonstratedSkewCommitment",
  systema_projection_private.systema_projection_field_commitment('UntanglingResult', ARRAY['id'], ARRAY[u.id], 'correctedReading', 'text', u.corrected_reading) AS "correctedReadingCommitment",
  u.content_hash AS "contentHash", systema_projection_private.systema_projection_instant(u.created_at) AS "createdAt"
FROM public."UntanglingResult" u;

CREATE VIEW public.systema_diagnostics_projection_cursor WITH (security_barrier=true, security_invoker=false) AS
SELECT p.name, p.seq, p.event_hash AS "eventHash" FROM public.projection_cursor p;

DO $$
DECLARE
  view_name text;
BEGIN
  FOREACH view_name IN ARRAY ARRAY[
    'systema_diagnostics_entry','systema_diagnostics_definition','systema_diagnostics_edge',
    'systema_diagnostics_label','systema_diagnostics_chain_key','systema_diagnostics_agent',
    'systema_diagnostics_user','systema_diagnostics_house','systema_diagnostics_lineage',
    'systema_diagnostics_judge_vote','systema_diagnostics_stake','systema_diagnostics_gallery_vote',
    'systema_diagnostics_challenge','systema_diagnostics_raid','systema_diagnostics_holdback',
    'systema_diagnostics_nudge','systema_diagnostics_coherence_flag',
    'systema_diagnostics_judge_vote_revision','systema_diagnostics_contribution',
    'systema_diagnostics_ingot','systema_diagnostics_house_credential','systema_diagnostics_facet',
    'systema_diagnostics_entry_facet','systema_diagnostics_vote','systema_diagnostics_round',
    'systema_diagnostics_roll','systema_diagnostics_prediction','systema_diagnostics_aspect',
    'systema_diagnostics_untangling_result','systema_diagnostics_projection_cursor'
  ] LOOP
    EXECUTE pg_catalog.format('REVOKE ALL PRIVILEGES ON TABLE public.%I FROM PUBLIC', view_name);
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'systema_diagnostics') THEN
    REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM systema_diagnostics;
    REVOKE ALL PRIVILEGES ON ALL FUNCTIONS IN SCHEMA public FROM systema_diagnostics;
    FOREACH view_name IN ARRAY ARRAY[
      'systema_diagnostics_entry','systema_diagnostics_definition','systema_diagnostics_edge',
      'systema_diagnostics_label','systema_diagnostics_chain_key','systema_diagnostics_agent',
      'systema_diagnostics_user','systema_diagnostics_house','systema_diagnostics_lineage',
      'systema_diagnostics_judge_vote','systema_diagnostics_stake','systema_diagnostics_gallery_vote',
      'systema_diagnostics_challenge','systema_diagnostics_raid','systema_diagnostics_holdback',
      'systema_diagnostics_nudge','systema_diagnostics_coherence_flag',
      'systema_diagnostics_judge_vote_revision','systema_diagnostics_contribution',
      'systema_diagnostics_ingot','systema_diagnostics_house_credential','systema_diagnostics_facet',
      'systema_diagnostics_entry_facet','systema_diagnostics_vote','systema_diagnostics_round',
      'systema_diagnostics_roll','systema_diagnostics_prediction','systema_diagnostics_aspect',
      'systema_diagnostics_untangling_result','systema_diagnostics_projection_cursor'
    ] LOOP
      EXECUTE pg_catalog.format('GRANT SELECT ON TABLE public.%I TO systema_diagnostics', view_name);
    END LOOP;
  END IF;
END
$$;
