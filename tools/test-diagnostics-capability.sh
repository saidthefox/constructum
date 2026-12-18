#!/usr/bin/env bash
set -Eeuo pipefail

# Apply the complete migration history to a disposable database, then prove the parity credential's
# effective privileges. This is intentionally an explicit integration suite: absence of Docker is
# a failure, never a hidden skip.
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
POSTGRES_IMAGE=${SYSTEMA_MIGRATION_TEST_POSTGRES_IMAGE:-postgres@sha256:16bc17c64a573ef34162af9298258d1aec548232985b33ed7b1eac33ba35c229}
[[ "$POSTGRES_IMAGE" =~ @sha256:[0-9a-f]{64}$ ]] \
  || { echo "diagnostics test PostgreSQL image must be digest-pinned" >&2; exit 64; }
CONTAINER="systema-diagnostics-capability-test-$$"
ADMIN_PASSWORD=systema-diagnostics-admin-test-only
DIAGNOSTICS_PASSWORD=systema-diagnostics-read-test-only

cleanup() { docker rm -f "$CONTAINER" >/dev/null 2>&1 || true; }
trap cleanup EXIT INT TERM
command -v docker >/dev/null

docker run --detach --rm --name "$CONTAINER" --publish 127.0.0.1::5432 \
  --env POSTGRES_DB=systema \
  --env POSTGRES_PASSWORD="$ADMIN_PASSWORD" \
  "$POSTGRES_IMAGE" >/dev/null

ready=false
for _ in $(seq 1 120); do
  if docker logs "$CONTAINER" 2>&1 | grep -Fq "PostgreSQL init process complete; ready for start up." && \
     docker exec "$CONTAINER" psql -X -v ON_ERROR_STOP=1 -U postgres -d systema -Atqc "SELECT 1" >/dev/null 2>&1; then
    ready=true
    break
  fi
  sleep 0.25
done
test "$ready" = true

docker exec -i "$CONTAINER" psql -X -v ON_ERROR_STOP=1 -U postgres -d systema >/dev/null <<SQL
CREATE ROLE systema_diagnostics LOGIN PASSWORD '$DIAGNOSTICS_PASSWORD'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 1;
ALTER ROLE systema_diagnostics SET default_transaction_read_only = on;
SQL

port=$(docker port "$CONTAINER" 5432/tcp | sed -n 's/.*://p' | tail -n 1)
[[ "$port" =~ ^[0-9]+$ ]]
DATABASE_URL="postgresql://postgres:${ADMIN_PASSWORD}@127.0.0.1:${port}/systema?schema=public" \
  "$ROOT/node_modules/.bin/prisma" migrate deploy --schema "$ROOT/prisma/schema.prisma" >/dev/null
export SYSTEMA_DIAGNOSTICS_TEST_URL="postgresql://systema_diagnostics:${DIAGNOSTICS_PASSWORD}@127.0.0.1:${port}/systema?schema=public&connection_limit=1"
"$ROOT/node_modules/.bin/tsx" "$ROOT/tools/assert-diagnostics-capability.ts"

expect_audit_failure() {
  local message=$1
  if "$ROOT/node_modules/.bin/tsx" "$ROOT/tools/assert-diagnostics-capability.ts" >/dev/null 2>&1; then
    echo "$message" >&2
    exit 1
  fi
}

# A safe view must remain usable even though its digest helper and backing relation are not. Seed
# prose as the migration owner, then assert that only the id and 64-byte commitment cross the role
# boundary. This exercises owner semantics instead of merely selecting an empty/simple view.
docker exec "$CONTAINER" psql -X -v ON_ERROR_STOP=1 -U postgres -d systema -Atqc '
  INSERT INTO "Entry" (id, canonical_name, scope_justification)
  VALUES ('"'"'safe-entry'"'"', '"'"'raw name must not cross'"'"', '"'"'raw justification must not cross'"'"')
' >/dev/null
safe_row=$(docker exec "$CONTAINER" psql -X -v ON_ERROR_STOP=1 -U systema_diagnostics -d systema \
  -AtF '|' -c 'SELECT id, "canonicalNameCommitment", "scopeJustificationCommitment" FROM systema_diagnostics_entry')
# These are the TypeScript commitment implementation's exact known answers. A framing, Unicode,
# nullness, key, model, field, or type drift between PostgreSQL and Node changes them.
test "$safe_row" = 'safe-entry|449617a5883d7167869cacf06aed2ffa3576c93ab6e2a476971dfa7cc7c38507|0933ff472cbb0c253b6c8974600c2e966abd98fe677c63fe9dd651eee162f40f'

# Amendment 17 Part O item 2.5: a correction's two texts (the value proposed and the shown text) cross only as
# commitments; its target, part, hashes, status, seq and instants cross as they are. One row upheld, one pending (its
# shown text, replaced hash, seq and ruling time null). The commitments are the TypeScript implementation's answers.
docker exec "$CONTAINER" psql -X -v ON_ERROR_STOP=1 -U postgres -d systema -Atqc '
  INSERT INTO correction (id,target_type,target_id,part,proposed,value_hash,replaced_hash,status,shown,upheld_seq,created_at,upheld_at)
  VALUES
    ('"'"'safe-correction-upheld'"'"','"'"'DEFINITION'"'"','"'"'safe-definition'"'"','"'"'horizon'"'"','"'"'raw proposed horizon must not cross'"'"',
     '"'"'1111111111111111111111111111111111111111111111111111111111111111'"'"','"'"'2222222222222222222222222222222222222222222222222222222222222222'"'"',
     '"'"'ACCEPTED'"'"','"'"'raw shown body must not cross'"'"',42,'"'"'2026-10-16 14:00:00.123'"'"','"'"'2026-10-16 15:30:00.456'"'"'),
    ('"'"'safe-correction-pending'"'"','"'"'ENTRY'"'"','"'"'safe-entry'"'"','"'"'scope'"'"','"'"'raw pending scope must not cross'"'"',
     '"'"'3333333333333333333333333333333333333333333333333333333333333333'"'"',NULL,'"'"'PENDING'"'"',NULL,NULL,'"'"'2026-10-16 14:05:00.000'"'"',NULL)
' >/dev/null
correction_rows=$(docker exec "$CONTAINER" psql -X -v ON_ERROR_STOP=1 -U systema_diagnostics -d systema \
  -AtF '|' -c 'SELECT * FROM systema_diagnostics_correction ORDER BY id')
test "$correction_rows" = $'safe-correction-pending|ENTRY|safe-entry|scope|10184bc08c412c7efc0741f287c69930e02559dae41c94a2c9ae81ccf86bda86|3333333333333333333333333333333333333333333333333333333333333333||PENDING|bf1526f1718a3d10203d0a3dbce618100b444879b975af59573d46c642bfb007||2026-10-16T14:05:00.000Z|\nsafe-correction-upheld|DEFINITION|safe-definition|horizon|3c2ce2bf0e7dcddcbe48a4e145bdc3a874698aec4c8ca905381a429e90ca8627|1111111111111111111111111111111111111111111111111111111111111111|2222222222222222222222222222222222222222222222222222222222222222|ACCEPTED|beaf332f7ea9d77f1f266dca69d416407cc4a7b0deea3035e64c9ff75c5f5727|42|2026-10-16T14:00:00.123Z|2026-10-16T15:30:00.456Z'

# Legacy Gallery rows predate identity_hash. Their raw identities must remain private, but two
# people voting on the same target must retain two distinct natural keys instead of collapsing to
# the same NULL-derived key. These are the exact TypeScript galleryIdentityProjection + framed
# commitment answers for the two test identities.
docker exec "$CONTAINER" psql -X -v ON_ERROR_STOP=1 -U postgres -d systema -Atqc '
  INSERT INTO gallery_vote (id,target_type,target_id,verdict,reasoning,identity,identity_hash)
  VALUES
    ('"'"'legacy-gallery-a'"'"','"'"'ENTRY'"'"','"'"'same-target'"'"','"'"'ADVANCE'"'"',NULL,'"'"'legacy alpha|nul:type'"'"',NULL),
    ('"'"'legacy-gallery-b'"'"','"'"'ENTRY'"'"','"'"'same-target'"'"','"'"'STRIKE'"'"',NULL,'"'"'legacy beta|nul:type'"'"',NULL)
' >/dev/null
gallery_rows=$(docker exec "$CONTAINER" psql -X -v ON_ERROR_STOP=1 -U systema_diagnostics -d systema \
  -AtF '|' -c 'SELECT id, "identityKey", "reasoningCommitment" FROM systema_diagnostics_gallery_vote ORDER BY id')
test "$gallery_rows" = $'legacy-gallery-a|77578b90b9a709c9e2211c89d498373d4fbdee333e0a5fc8f6c3969fdf89f828|d3b5eaf04e879e8941a8c2a947a4cffdfb91a2e2fefb5c967444177fad0e299c\nlegacy-gallery-b|42583049177e85263b3766031333e37cf851215da3012c218676ac6267d3cb2c|0fcef515a3a1b9e3e9f8501a5ce96fec392bdbc95da84e5baa04edeecf4a562f'

# A float must retain its exact shortest round-trip value. Casting through numeric silently turns
# 0.30000000000000004 into 0.3 and can make a mutated projection compare green.
float_rows=$(docker exec "$CONTAINER" psql -X -v ON_ERROR_STOP=1 -U postgres -d systema -AtF '|' -c '
  SELECT systema_projection_private.systema_projection_float(0.30000000000000004::float8),
         systema_projection_private.systema_projection_float(1e20::float8),
         systema_projection_private.systema_projection_float(1e-20::float8)
')
test "$float_rows" = '0.30000000000000004|100000000000000000000|0.00000000000000000001'

# The exact allowlist excludes base data, raw prose/reusable commitments, helper execution, and
# every mutating privilege.
if docker exec "$CONTAINER" psql -X -v ON_ERROR_STOP=1 -U systema_diagnostics -d systema \
    -Atqc 'SELECT "email" FROM "User"' >/dev/null 2>&1; then
  echo "diagnostics role unexpectedly read a secret account column" >&2
  exit 1
fi
if docker exec "$CONTAINER" psql -X -v ON_ERROR_STOP=1 -U systema_diagnostics -d systema \
    -Atqc 'INSERT INTO "projection_cursor" ("name", "seq", "event_hash", "updated_at") VALUES ('"'"'bad'"'"', 0, '"'"'bad'"'"', now())' >/dev/null 2>&1; then
  echo "diagnostics role unexpectedly mutated a projection table" >&2
  exit 1
fi
for forbidden_query in \
  'SELECT "canonical_name" FROM "Entry"' \
  'SELECT "body" FROM "Definition"' \
  'SELECT "identity_hash" FROM "gallery_vote"' \
  'SELECT "credential_hash" FROM "house_credential"' \
  'SELECT "proposed" FROM "correction"' \
  'SELECT "shown" FROM "correction"' \
  "SELECT systema_projection_private.systema_projection_frame('bad')"
do
  if docker exec "$CONTAINER" psql -X -v ON_ERROR_STOP=1 -U systema_diagnostics -d systema \
      -Atqc "$forbidden_query" >/dev/null 2>&1; then
    echo "diagnostics role unexpectedly crossed a raw/helper boundary" >&2
    exit 1
  fi
done

# Prove the runtime audit detects capability drift inherited after the migration.
docker exec "$CONTAINER" psql -X -v ON_ERROR_STOP=1 -U postgres -d systema \
  -Atqc 'GRANT SELECT ("email") ON TABLE "User" TO systema_diagnostics' >/dev/null
expect_audit_failure "diagnostics audit accepted a broadened SELECT capability"
docker exec "$CONTAINER" psql -X -v ON_ERROR_STOP=1 -U postgres -d systema \
  -Atqc 'REVOKE SELECT ("email") ON TABLE "User" FROM systema_diagnostics' >/dev/null
"$ROOT/node_modules/.bin/tsx" "$ROOT/tools/assert-diagnostics-capability.ts"

docker exec "$CONTAINER" psql -X -v ON_ERROR_STOP=1 -U postgres -d systema \
  -Atqc 'GRANT SELECT ("canonical_name") ON TABLE "Entry" TO systema_diagnostics' >/dev/null
expect_audit_failure "diagnostics audit accepted direct access to a replaced raw column"
docker exec "$CONTAINER" psql -X -v ON_ERROR_STOP=1 -U postgres -d systema \
  -Atqc 'REVOKE SELECT ("canonical_name") ON TABLE "Entry" FROM systema_diagnostics' >/dev/null
"$ROOT/node_modules/.bin/tsx" "$ROOT/tools/assert-diagnostics-capability.ts"

docker exec "$CONTAINER" psql -X -v ON_ERROR_STOP=1 -U postgres -d systema \
  -Atqc 'GRANT USAGE ON SCHEMA systema_projection_private TO systema_diagnostics' >/dev/null
expect_audit_failure "diagnostics audit accepted a directly callable helper namespace"
docker exec "$CONTAINER" psql -X -v ON_ERROR_STOP=1 -U postgres -d systema \
  -Atqc 'REVOKE USAGE ON SCHEMA systema_projection_private FROM systema_diagnostics' >/dev/null
"$ROOT/node_modules/.bin/tsx" "$ROOT/tools/assert-diagnostics-capability.ts"

docker exec "$CONTAINER" psql -X -v ON_ERROR_STOP=1 -U postgres -d systema \
  -Atqc 'GRANT EXECUTE ON FUNCTION systema_projection_private.systema_projection_frame(text) TO PUBLIC' >/dev/null
expect_audit_failure "diagnostics audit accepted a broadened helper ACL"
docker exec "$CONTAINER" psql -X -v ON_ERROR_STOP=1 -U postgres -d systema \
  -Atqc 'REVOKE EXECUTE ON FUNCTION systema_projection_private.systema_projection_frame(text) FROM PUBLIC' >/dev/null
"$ROOT/node_modules/.bin/tsx" "$ROOT/tools/assert-diagnostics-capability.ts"

# A row-security policy can hide an arbitrary subset while all column grants remain exact. The
# preflight must inspect the source relation itself, not infer completeness from a successful
# SELECT. This table has no rows; rejection therefore cannot accidentally depend on result count.
docker exec "$CONTAINER" psql -X -v ON_ERROR_STOP=1 -U postgres -d systema \
  -Atqc 'ALTER TABLE "Entry" ENABLE ROW LEVEL SECURITY' >/dev/null
expect_audit_failure "diagnostics audit accepted an RLS-filtered authoritative table"
docker exec "$CONTAINER" psql -X -v ON_ERROR_STOP=1 -U postgres -d systema \
  -Atqc 'ALTER TABLE "Entry" DISABLE ROW LEVEL SECURITY' >/dev/null
"$ROOT/node_modules/.bin/tsx" "$ROOT/tools/assert-diagnostics-capability.ts"

# Same roster and columns is insufficient: the fixed definition must reject a filtering view.
docker exec "$CONTAINER" psql -X -v ON_ERROR_STOP=1 -U postgres -d systema -Atqc '
  CREATE OR REPLACE VIEW systema_diagnostics_projection_cursor
    WITH (security_barrier=true, security_invoker=false) AS
    SELECT p.name, p.seq, p.event_hash AS "eventHash"
      FROM projection_cursor p WHERE false
' >/dev/null
expect_audit_failure "diagnostics audit accepted a filtering diagnostics view"
docker exec "$CONTAINER" psql -X -v ON_ERROR_STOP=1 -U postgres -d systema -Atqc '
  CREATE OR REPLACE VIEW systema_diagnostics_projection_cursor
    WITH (security_barrier=true, security_invoker=false) AS
    SELECT p.name, p.seq, p.event_hash AS "eventHash" FROM projection_cursor p
' >/dev/null
"$ROOT/node_modules/.bin/tsx" "$ROOT/tools/assert-diagnostics-capability.ts"

# View options, owner, and the exact 31-view roster are independently attested.
docker exec "$CONTAINER" psql -X -v ON_ERROR_STOP=1 -U postgres -d systema \
  -Atqc 'ALTER VIEW systema_diagnostics_entry SET (security_barrier=false)' >/dev/null
expect_audit_failure "diagnostics audit accepted unsafe view options"
docker exec "$CONTAINER" psql -X -v ON_ERROR_STOP=1 -U postgres -d systema \
  -Atqc 'ALTER VIEW systema_diagnostics_entry SET (security_barrier=true)' >/dev/null
"$ROOT/node_modules/.bin/tsx" "$ROOT/tools/assert-diagnostics-capability.ts"

docker exec "$CONTAINER" psql -X -v ON_ERROR_STOP=1 -U postgres -d systema -Atqc '
  CREATE ROLE diagnostics_wrong_owner NOLOGIN;
  ALTER VIEW systema_diagnostics_entry OWNER TO diagnostics_wrong_owner
' >/dev/null
expect_audit_failure "diagnostics audit accepted a view with an alternate owner"
docker exec "$CONTAINER" psql -X -v ON_ERROR_STOP=1 -U postgres -d systema \
  -Atqc 'ALTER VIEW systema_diagnostics_entry OWNER TO postgres; DROP ROLE diagnostics_wrong_owner' >/dev/null
"$ROOT/node_modules/.bin/tsx" "$ROOT/tools/assert-diagnostics-capability.ts"

docker exec "$CONTAINER" psql -X -v ON_ERROR_STOP=1 -U postgres -d systema -Atqc '
  CREATE VIEW systema_diagnostics_alternate WITH (security_barrier=true, security_invoker=false)
    AS SELECT 1 AS harmless
' >/dev/null
expect_audit_failure "diagnostics audit accepted an alternate diagnostics view"
docker exec "$CONTAINER" psql -X -v ON_ERROR_STOP=1 -U postgres -d systema \
  -Atqc 'DROP VIEW systema_diagnostics_alternate' >/dev/null
"$ROOT/node_modules/.bin/tsx" "$ROOT/tools/assert-diagnostics-capability.ts"

# An altered helper can create consistent-but-false commitments without changing any view SQL.
docker exec -i "$CONTAINER" psql -X -v ON_ERROR_STOP=1 -U postgres -d systema >/dev/null <<'SQL'
CREATE OR REPLACE FUNCTION systema_projection_private.systema_projection_frame(value text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SET search_path = pg_catalog
AS $$ SELECT 'bad'::text $$;
SQL
expect_audit_failure "diagnostics audit accepted an altered commitment helper"
docker exec -i "$CONTAINER" psql -X -v ON_ERROR_STOP=1 -U postgres -d systema >/dev/null <<'SQL'
CREATE OR REPLACE FUNCTION systema_projection_private.systema_projection_frame(value text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SET search_path = pg_catalog
AS $$
  SELECT pg_catalog.octet_length(pg_catalog.convert_to(value, 'UTF8'))::text || ':' || value
$$;
REVOKE ALL PRIVILEGES ON FUNCTION systema_projection_private.systema_projection_frame(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION systema_projection_private.systema_projection_frame(text) TO systema_diagnostics;
SQL
"$ROOT/node_modules/.bin/tsx" "$ROOT/tools/assert-diagnostics-capability.ts"

printf 'diagnostics capability integration: PASS\n'
