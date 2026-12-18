#!/usr/bin/env bash
set -euo pipefail

# Execute the public-actor attribution migration against the exact table-name
# shape that precedes it. This catches PostgreSQL's quoted-identifier casing,
# backfill, and index behavior rather than merely parsing the SQL as text.

RELEASE_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
MIGRATION="$RELEASE_ROOT/prisma/migrations/20260913040000_public_actor_attribution/migration.sql"
POSTGRES_IMAGE=${SYSTEMA_MIGRATION_TEST_POSTGRES_IMAGE:-postgres@sha256:16bc17c64a573ef34162af9298258d1aec548232985b33ed7b1eac33ba35c229}
CONTAINER="systema-public-actor-migration-test-$$"
PASSWORD="systema-migration-test-only"
BINDING_FILE=$(mktemp "${TMPDIR:-/tmp}/systema-retained-state-test.XXXXXX")
BASELINE_FILE=$(mktemp "${TMPDIR:-/tmp}/systema-retained-baseline-test.XXXXXX")

cleanup() {
  docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
  rm -f -- "$BINDING_FILE" "$BASELINE_FILE"
}
trap cleanup EXIT INT TERM

test -r "$MIGRATION"
command -v docker >/dev/null

docker run --detach --rm --name "$CONTAINER" --publish 127.0.0.1::5432 \
  --env POSTGRES_DB=systema_migration_test \
  --env POSTGRES_USER=systema_migration_test \
  --env POSTGRES_PASSWORD="$PASSWORD" \
  "$POSTGRES_IMAGE" >/dev/null

ready=false
for _ in $(seq 1 30); do
  if docker exec "$CONTAINER" pg_isready -U systema_migration_test -d systema_migration_test >/dev/null 2>&1; then
    ready=true
    break
  fi
  sleep 1
done
test "$ready" = true

docker exec -i "$CONTAINER" psql -X -v ON_ERROR_STOP=1 \
  -U systema_migration_test -d systema_migration_test >/dev/null <<'SQL'
CREATE TABLE "chain_key" (
  "id" TEXT PRIMARY KEY,
  "owner_type" TEXT NOT NULL,
  "owner_id" TEXT NOT NULL,
  "fingerprint" TEXT NOT NULL
);
CREATE TABLE "Challenge" (
  "id" TEXT PRIMARY KEY,
  "author_user_id" TEXT,
  "author_agent_id" TEXT
);
CREATE TABLE "Contribution" (
  "id" TEXT PRIMARY KEY,
  "author_user_id" TEXT,
  "author_agent_id" TEXT
);

INSERT INTO "chain_key" VALUES
  ('ka', 'agent', 'agent-1', 'fp-agent-1'),
  ('ku', 'user', 'user-1', 'fp-user-1');
INSERT INTO "Challenge" VALUES
  ('ca', NULL, 'agent-1'),
  ('cu', 'user-1', NULL),
  ('cs', NULL, NULL);
INSERT INTO "Contribution" VALUES
  ('na', NULL, 'agent-1'),
  ('nu', 'user-1', NULL),
  ('ns', NULL, NULL);
SQL

# Capture and prove every original field before migrating. The manifest wrapper is a local test
# fixture; release reconstruction additionally requires its digest to be threshold-signed.
mapped_port=$(docker port "$CONTAINER" 5432/tcp | sed -n 's/.*://p' | tail -n 1)
[[ "$mapped_port" =~ ^[0-9]+$ ]]
export SYSTEMA_MIGRATION_TEST_DATABASE_URL="postgresql://systema_migration_test:${PASSWORD}@127.0.0.1:${mapped_port}/systema_migration_test"
"$RELEASE_ROOT/node_modules/.bin/tsx" tools/capture-retained-state.ts \
  --database-url-env SYSTEMA_MIGRATION_TEST_DATABASE_URL > "$BINDING_FILE"
node -e '
  const fs = require("node:fs");
  const binding = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  if (binding.format !== "systema.retained-state.v1" || !/^[0-9a-f]{64}$/.test(binding.sha256)) process.exit(1);
  const names = binding.tables.map(table => table.name);
  for (const required of ["Challenge", "Contribution", "chain_key"]) if (!names.includes(required)) process.exit(1);
  fs.writeFileSync(process.argv[2], JSON.stringify({ schema: "systema.reconstruction-baseline.v2", retainedState: binding }));
' "$BINDING_FILE" "$BASELINE_FILE"
"$RELEASE_ROOT/node_modules/.bin/tsx" tools/audit-retained-state.ts \
  --database-url-env SYSTEMA_MIGRATION_TEST_DATABASE_URL \
  --baseline-manifest "$BASELINE_FILE" \
  --phase before-migrations >/dev/null

docker exec -i "$CONTAINER" psql -X -v ON_ERROR_STOP=1 \
  -U systema_migration_test -d systema_migration_test < "$MIGRATION" >/dev/null

actual=$(docker exec -i "$CONTAINER" psql -X -v ON_ERROR_STOP=1 -At \
  -U systema_migration_test -d systema_migration_test <<'SQL'
SELECT string_agg(v, ',' ORDER BY v)
FROM (
  SELECT id || '=' || COALESCE(author_fingerprint, 'NULL') AS v FROM "Challenge"
  UNION ALL
  SELECT id || '=' || COALESCE(author_fingerprint, 'NULL') AS v FROM "Contribution"
) rows;
SELECT string_agg(indexname, ',' ORDER BY indexname)
FROM pg_indexes
WHERE schemaname = 'public'
  AND indexname IN ('challenge_author_fingerprint_idx', 'contribution_author_fingerprint_idx');
SQL
)

expected=$'ca=fp-agent-1,cs=NULL,cu=fp-user-1,na=fp-agent-1,ns=NULL,nu=fp-user-1\nchallenge_author_fingerprint_idx,contribution_author_fingerprint_idx'
if [[ "$actual" != "$expected" ]]; then
  printf 'public actor migration verification failed\nexpected:\n%s\nactual:\n%s\n' "$expected" "$actual" >&2
  exit 1
fi

# A migration may add tables/columns, but every signed preexisting field and sequence must remain
# byte-for-byte canonical. This catches symmetric corruption before DB-vs-DB parity can hide it.
"$RELEASE_ROOT/node_modules/.bin/tsx" tools/audit-retained-state.ts \
  --database-url-env SYSTEMA_MIGRATION_TEST_DATABASE_URL \
  --baseline-manifest "$BASELINE_FILE" \
  --phase after-migrations >/dev/null

printf 'public actor migration: PASS\n'
