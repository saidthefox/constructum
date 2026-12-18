#!/usr/bin/env bash
# Clean reconstruction proof over caller-created disposable databases.
#
# A green result requires an independently reviewed exact-genesis baseline, a frozen reference at
# one event cut, and an installed content-addressed release. The script never creates or drops a
# database. Authentication must use peer auth, a protected pgpass file, or another PostgreSQL
# facility: connection URLs containing passwords are deliberately rejected so secrets never enter
# child-process argument lists.
set -euo pipefail
umask 077

BASELINE_DUMP=""
BASELINE_MANIFEST=""
REFERENCE_DUMP=""
REFERENCE_MANIFEST=""
SHADOW_DIR=""
RELEASE_ROOT=""
ENVIRONMENT=""
TARGET_URL_ENV=""
REFERENCE_URL_ENV=""
MAX_SEQ=""
REVIEW_THRESHOLD=""
ACK=""
SINGLE_KEEPER=""
TRUSTED_REVIEWER_KEYS=()

while [ "$#" -gt 0 ]; do
  case "$1" in
    --baseline-dump) BASELINE_DUMP=${2:?}; shift 2 ;;
    --baseline-manifest) BASELINE_MANIFEST=${2:?}; shift 2 ;;
    --reference-dump) REFERENCE_DUMP=${2:?}; shift 2 ;;
    --reference-manifest) REFERENCE_MANIFEST=${2:?}; shift 2 ;;
    --shadow-dir) SHADOW_DIR=${2:?}; shift 2 ;;
    --release-root) RELEASE_ROOT=${2:?}; shift 2 ;;
    --environment) ENVIRONMENT=${2:?}; shift 2 ;;
    --target-url-env) TARGET_URL_ENV=${2:?}; shift 2 ;;
    --reference-url-env) REFERENCE_URL_ENV=${2:?}; shift 2 ;;
    --trusted-reviewer-key) TRUSTED_REVIEWER_KEYS+=("${2:?}"); shift 2 ;;
    --review-threshold) REVIEW_THRESHOLD=${2:?}; shift 2 ;;
    --max-seq) MAX_SEQ=${2:?}; shift 2 ;;
    --acknowledge-custodial-baseline) ACK=1; shift ;;
    --acknowledge-single-keeper-review) SINGLE_KEEPER=1; shift ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

if [ -z "$BASELINE_DUMP" ] || [ -z "$BASELINE_MANIFEST" ] ||
   [ -z "$REFERENCE_DUMP" ] || [ -z "$REFERENCE_MANIFEST" ] ||
   [ -z "$SHADOW_DIR" ] || [ -z "$RELEASE_ROOT" ] || [ -z "$ENVIRONMENT" ] ||
   [ -z "$TARGET_URL_ENV" ] || [ -z "$REFERENCE_URL_ENV" ] ||
   [ -z "$MAX_SEQ" ] || [ -z "$REVIEW_THRESHOLD" ] || [ -z "$ACK" ] || [ "${#TRUSTED_REVIEWER_KEYS[@]}" -lt "$([ -n "$SINGLE_KEEPER" ] && echo 1 || echo 2)" ]; then
  echo "usage: clean-reconstruction-test.sh --baseline-dump FILE --baseline-manifest FILE --reference-dump FILE --reference-manifest FILE --shadow-dir DIR --release-root DIR --environment NAME --target-url-env VAR --reference-url-env VAR --review-threshold N --trusted-reviewer-key PUBLIC.pem --trusted-reviewer-key PUBLIC.pem [more keys...] --max-seq N --acknowledge-custodial-baseline [--acknowledge-single-keeper-review with --review-threshold 1 and one key]" >&2
  exit 2
fi

[ -z "${NODE_OPTIONS:-}" ] || { echo "NODE_OPTIONS must be unset for reconstruction" >&2; exit 2; }
[ -z "${NODE_PATH:-}" ] || { echo "NODE_PATH must be unset for reconstruction" >&2; exit 2; }
[ -z "${PGPASSWORD:-}" ] || { echo "PGPASSWORD is not accepted; use a protected PostgreSQL password file" >&2; exit 2; }
unset PGOPTIONS PGSERVICE PGSERVICEFILE PGHOST PGHOSTADDR PGPORT PGUSER PGDATABASE

[[ "$ENVIRONMENT" =~ ^[a-z][a-z0-9-]{0,62}$ ]] || { echo "--environment is invalid" >&2; exit 2; }
[[ "$TARGET_URL_ENV" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || { echo "--target-url-env is not an environment-variable name" >&2; exit 2; }
[[ "$REFERENCE_URL_ENV" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || { echo "--reference-url-env is not an environment-variable name" >&2; exit 2; }
[ "$TARGET_URL_ENV" != "$REFERENCE_URL_ENV" ] || { echo "target and reference must use different environment variables" >&2; exit 2; }
[[ "$MAX_SEQ" =~ ^(0|[1-9][0-9]*)$ ]] || { echo "--max-seq must be a canonical non-negative integer" >&2; exit 2; }
node -e 'const n=Number(process.argv[1]); if (!Number.isSafeInteger(n) || n < 0 || String(n) !== process.argv[1]) process.exit(2)' "$MAX_SEQ" \
  || { echo "--max-seq must be a safe integer" >&2; exit 2; }
# Two independent reviewers, unless the realm's one keeper reviewed alone (keeper's decision 2026-10-06). That
# mode is explicit here, declared in both signed manifests, and named in the receipt; it is never inferred.
if [ -n "$SINGLE_KEEPER" ]; then
  [ "$REVIEW_THRESHOLD" = 1 ] || { echo "--acknowledge-single-keeper-review requires --review-threshold 1" >&2; exit 2; }
  [ "${#TRUSTED_REVIEWER_KEYS[@]}" = 1 ] || { echo "a single-keeper review takes exactly one --trusted-reviewer-key" >&2; exit 2; }
else
  [[ "$REVIEW_THRESHOLD" =~ ^([2-9]|[1-9][0-9]+)$ ]] || { echo "--review-threshold must be a canonical integer of at least two" >&2; exit 2; }
  node -e 'const n=Number(process.argv[1]); if (!Number.isSafeInteger(n) || n < 2 || String(n) !== process.argv[1]) process.exit(2)' "$REVIEW_THRESHOLD" \
    || { echo "--review-threshold must be a safe integer of at least two" >&2; exit 2; }
fi
[ "${#TRUSTED_REVIEWER_KEYS[@]}" -ge "$REVIEW_THRESHOLD" ] || { echo "fewer trusted keys were supplied than --review-threshold" >&2; exit 2; }
if [ -n "${SYSTEMA_ENVIRONMENT:-}" ] && [ "$SYSTEMA_ENVIRONMENT" != "$ENVIRONMENT" ]; then
  echo "SYSTEMA_ENVIRONMENT does not match --environment" >&2
  exit 2
fi

TARGET_URL=${!TARGET_URL_ENV-}
REFERENCE_URL=${!REFERENCE_URL_ENV-}
[ -n "$TARGET_URL" ] || { echo "$TARGET_URL_ENV is empty" >&2; exit 2; }
[ -n "$REFERENCE_URL" ] || { echo "$REFERENCE_URL_ENV is empty" >&2; exit 2; }

for path in "$BASELINE_DUMP" "$BASELINE_MANIFEST" "$REFERENCE_DUMP" "$REFERENCE_MANIFEST"; do
  [ -f "$path" ] && [ ! -L "$path" ] || { echo "required evidence is absent or is a symlink: $path" >&2; exit 2; }
done
for key in "${TRUSTED_REVIEWER_KEYS[@]}"; do
  [ -f "$key" ] && [ ! -L "$key" ] || { echo "trusted reviewer key is absent or is a symlink: $key" >&2; exit 2; }
done
[ -d "$SHADOW_DIR" ] && [ ! -L "$SHADOW_DIR" ] || { echo "shadow directory is absent or is a symlink" >&2; exit 2; }
[ -f "$SHADOW_DIR/events.jsonl" ] && [ ! -L "$SHADOW_DIR/events.jsonl" ] || { echo "record is absent or is a symlink" >&2; exit 2; }
[ -f "$SHADOW_DIR/genesis-state.json" ] && [ ! -L "$SHADOW_DIR/genesis-state.json" ] || { echo "genesis sidecar is absent or is a symlink" >&2; exit 2; }

SCRIPT_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
RELEASE_ROOT=$(realpath -e -- "$RELEASE_ROOT")
[ "$SCRIPT_ROOT" = "$RELEASE_ROOT" ] || {
  echo "reconstruction must execute from the same installed release it verifies" >&2
  exit 2
}
for evidence in .release-id RELEASE.json RELEASE.runtime.sha256 RELEASE.image-source.sha256 RELEASE.sha256; do
  [ -f "$RELEASE_ROOT/$evidence" ] && [ ! -L "$RELEASE_ROOT/$evidence" ] \
    || { echo "installed release evidence is missing: $evidence" >&2; exit 2; }
done
if [ "$(stat -c '%u' "$RELEASE_ROOT")" != "0" ]; then
  echo "installed release root must be owned by root" >&2
  exit 2
fi
unsafe_release_entry=$(find -P "$RELEASE_ROOT" -xdev \
  \( \( \( -type f -o -type d \) \( ! -uid 0 -o -perm /022 \) \) -o \( -type l ! -uid 0 \) \) \
  -print -quit)
[ -z "$unsafe_release_entry" ] || {
  echo "installed release is mutable or not root-owned: $unsafe_release_entry" >&2
  exit 2
}

# Freezing paths below must not erase the out-of-band provenance requirement. Check the original
# statement and reviewer-key locations before replacing their names with private-copy paths.
require_outside_release() {
  local path=$1
  local label=$2
  local resolved
  resolved=$(realpath -e -- "$path") \
    || { echo "cannot resolve $label: $path" >&2; exit 2; }
  case "$resolved" in
    "$RELEASE_ROOT"|"$RELEASE_ROOT"/*)
      echo "$label must be configured out of band, not inside the installed release: $path" >&2
      exit 2
      ;;
  esac
}
require_outside_release "$BASELINE_MANIFEST" "baseline manifest"
require_outside_release "$REFERENCE_MANIFEST" "reference manifest"
for key in "${TRUSTED_REVIEWER_KEYS[@]}"; do
  require_outside_release "$key" "trusted reviewer key"
done

for command in cat chmod mkdir mktemp node realpath rm stat; do
  command -v "$command" >/dev/null 2>&1 || { echo "required command is unavailable: $command" >&2; exit 2; }
done
TSX="$RELEASE_ROOT/node_modules/.bin/tsx"
PRISMA="$RELEASE_ROOT/node_modules/.bin/prisma"
for runtime in "$TSX" "$PRISMA"; do
  [ -x "$runtime" ] || { echo "sealed release runtime is unavailable: $runtime" >&2; exit 2; }
done

# Caller-controlled evidence is copied exactly once before its first semantic verification. Every
# later verifier, restore, audit, and replay receives only these private copies. Opening each source
# once and copying through the pinned descriptor prevents a rename/swap (including a swap-back)
# from changing the bytes selected for the run. Hashes and reviewer signatures still fail closed on
# an in-place mutation while a large file is being copied.
TMP_ROOT=$(mktemp -d "${TMPDIR:-/tmp}/systema-reconstruction.XXXXXX")
chmod 0700 "$TMP_ROOT"
EVIDENCE_ROOT="$TMP_ROOT/evidence"
FROZEN_SHADOW_DIR="$EVIDENCE_ROOT/shadow"
mkdir -m 0700 -- "$EVIDENCE_ROOT" "$FROZEN_SHADOW_DIR"
BASELINE_TOC="$TMP_ROOT/baseline.toc"
REFERENCE_TOC="$TMP_ROOT/reference.toc"
cleanup() {
  chmod -R u+w -- "$TMP_ROOT" 2>/dev/null || true
  rm -rf -- "$TMP_ROOT"
}
trap cleanup EXIT INT TERM

freeze_evidence() {
  local source=$1
  local destination=$2
  local label=$3
  local source_fd
  local path_identity
  local descriptor_identity
  local descriptor_identity_before
  local descriptor_identity_after

  [ -f "$source" ] && [ ! -L "$source" ] \
    || { echo "$label is absent, not a regular file, or is a symlink: $source" >&2; exit 2; }
  exec {source_fd}<"$source" \
    || { echo "cannot open $label for freezing: $source" >&2; exit 2; }
  [ -f "/proc/self/fd/$source_fd" ] && [ -f "$source" ] && [ ! -L "$source" ] \
    || { exec {source_fd}<&-; echo "$label changed type while it was opened: $source" >&2; exit 2; }
  path_identity=$(stat -Lc '%d:%i' -- "$source")
  descriptor_identity=$(stat -Lc '%d:%i' -- "/proc/self/fd/$source_fd")
  descriptor_identity_before=$(stat -Lc '%d:%i:%s:%y:%z' -- "/proc/self/fd/$source_fd")
  [ "$descriptor_identity" = "$path_identity" ] \
    || { exec {source_fd}<&-; echo "$label was replaced while it was opened: $source" >&2; exit 2; }
  if ! (set -o noclobber; umask 077; cat <&"$source_fd" >"$destination"); then
    exec {source_fd}<&-
    echo "cannot freeze $label: $source" >&2
    exit 2
  fi
  descriptor_identity_after=$(stat -Lc '%d:%i:%s:%y:%z' -- "/proc/self/fd/$source_fd")
  exec {source_fd}<&-
  [ "$descriptor_identity_before" = "$descriptor_identity_after" ] \
    || { echo "$label changed while it was copied: $source" >&2; exit 2; }
  [ -f "$destination" ] && [ ! -L "$destination" ] \
    || { echo "private copy of $label is not a regular file" >&2; exit 2; }
  chmod 0400 -- "$destination"
}

freeze_evidence "$BASELINE_DUMP" "$EVIDENCE_ROOT/baseline.dump" "baseline dump"
freeze_evidence "$BASELINE_MANIFEST" "$EVIDENCE_ROOT/baseline.json" "baseline manifest"
freeze_evidence "$REFERENCE_DUMP" "$EVIDENCE_ROOT/reference.dump" "reference dump"
freeze_evidence "$REFERENCE_MANIFEST" "$EVIDENCE_ROOT/reference.json" "reference manifest"
freeze_evidence "$SHADOW_DIR/events.jsonl" "$FROZEN_SHADOW_DIR/events.jsonl" "canonical record"
freeze_evidence "$SHADOW_DIR/genesis-state.json" "$FROZEN_SHADOW_DIR/genesis-state.json" "genesis sidecar"
FROZEN_REVIEWER_KEYS=()
for index in "${!TRUSTED_REVIEWER_KEYS[@]}"; do
  frozen_key="$EVIDENCE_ROOT/reviewer-$index.pem"
  freeze_evidence "${TRUSTED_REVIEWER_KEYS[$index]}" "$frozen_key" "trusted reviewer key $index"
  FROZEN_REVIEWER_KEYS+=("$frozen_key")
done

# Discard every caller-controlled pathname. From here to the final verdict these names refer only
# to files beneath the private evidence root created by this process.
BASELINE_DUMP="$EVIDENCE_ROOT/baseline.dump"
BASELINE_MANIFEST="$EVIDENCE_ROOT/baseline.json"
REFERENCE_DUMP="$EVIDENCE_ROOT/reference.dump"
REFERENCE_MANIFEST="$EVIDENCE_ROOT/reference.json"
SHADOW_DIR="$FROZEN_SHADOW_DIR"
TRUSTED_REVIEWER_KEYS=("${FROZEN_REVIEWER_KEYS[@]}")
unset FROZEN_REVIEWER_KEYS frozen_key

cd "$RELEASE_ROOT"
export NPM_CONFIG_OFFLINE=true
export NPM_CONFIG_UPDATE_NOTIFIER=false

baseline_args=(
  --manifest "$BASELINE_MANIFEST"
  --dump "$BASELINE_DUMP"
  --shadow-dir "$SHADOW_DIR"
  --release-root "$RELEASE_ROOT"
  --environment "$ENVIRONMENT"
  --review-threshold "$REVIEW_THRESHOLD"
)
reviewer_args=()
for key in "${TRUSTED_REVIEWER_KEYS[@]}"; do
  reviewer_args+=(--trusted-reviewer-key "$key")
done
[ -z "$SINGLE_KEEPER" ] || reviewer_args+=(--acknowledge-single-keeper-review)
baseline_args+=("${reviewer_args[@]}")
reference_args=(
  --manifest "$REFERENCE_MANIFEST"
  --dump "$REFERENCE_DUMP"
  --shadow-dir "$SHADOW_DIR"
  --max-seq "$MAX_SEQ"
  --environment "$ENVIRONMENT"
  --release-root "$RELEASE_ROOT"
  --review-threshold "$REVIEW_THRESHOLD"
  "${reviewer_args[@]}"
)

# This must precede archive tooling and every database connection. In particular, the retained v1
# production gap reports BASELINE_GAP rather than being misreported as merely an old dump format.
"$TSX" tools/verify-reconstruction-baseline.ts "${baseline_args[@]}" 1>&2

for command in pg_restore psql; do
  command -v "$command" >/dev/null 2>&1 || { echo "required command is unavailable: $command" >&2; exit 2; }
done

database_name() {
  SYSTEMA_CHECK_DATABASE_URL=$1 node -e '
    try {
      const u = new URL(process.env.SYSTEMA_CHECK_DATABASE_URL);
      if (u.protocol !== "postgresql:" && u.protocol !== "postgres:") throw new Error();
      if (u.password || [...u.searchParams.keys()].some(k => /^(?:password|sslpassword)$/i.test(k))) throw new Error("secret");
      const name = decodeURIComponent(u.pathname.replace(/^\//, ""));
      if (!/^systema_reconstruction_[a-z0-9_]{1,40}$/.test(name)) throw new Error();
      process.stdout.write(name);
    } catch (error) {
      process.exit(error instanceof Error && error.message === "secret" ? 3 : 2);
    }
  '
}

set +e
target_name=$(database_name "$TARGET_URL")
target_parse=$?
reference_name=$(database_name "$REFERENCE_URL")
reference_parse=$?
set -e
[ "$target_parse" -ne 3 ] && [ "$reference_parse" -ne 3 ] || {
  echo "database URLs must not contain passwords; use peer auth or a protected PostgreSQL password file" >&2
  exit 2
}
[ "$target_parse" -eq 0 ] || { echo "target URL must name a disposable systema_reconstruction_* database" >&2; exit 2; }
[ "$reference_parse" -eq 0 ] || { echo "reference URL must name a disposable systema_reconstruction_* database" >&2; exit 2; }
[ "$TARGET_URL" != "$REFERENCE_URL" ] || { echo "target and reference URLs must differ" >&2; exit 2; }

validate_archive() {
  local archive=$1
  local toc=$2
  local label=$3
  [ "$(LC_ALL=C head -c 5 -- "$archive")" = "PGDMP" ] \
    || { echo "$label is not a PostgreSQL custom archive" >&2; exit 2; }
  pg_restore --list "$archive" >"$toc" \
    || { echo "$label is not a readable PostgreSQL custom archive" >&2; exit 2; }
  if grep -Eiq ';.* (DATABASE|TABLESPACE|EVENT TRIGGER|EXTENSION|PUBLICATION|SUBSCRIPTION|FOREIGN DATA WRAPPER|SERVER|USER MAPPING|PROCEDURAL LANGUAGE)( |$)' "$toc"; then
    echo "$label contains cluster-level, executable-extension, or replication objects" >&2
    exit 2
  fi
}

validate_archive "$BASELINE_DUMP" "$BASELINE_TOC" "baseline dump"
validate_archive "$REFERENCE_DUMP" "$REFERENCE_TOC" "reference dump"

"$TSX" tools/verify-reconstruction-reference.ts "${reference_args[@]}" 1>&2

SYSTEMA_REFERENCE_MANIFEST=$REFERENCE_MANIFEST SYSTEMA_EXPECTED_ENVIRONMENT=$ENVIRONMENT node -e '
  const fs = require("node:fs");
  const manifest = JSON.parse(fs.readFileSync(process.env.SYSTEMA_REFERENCE_MANIFEST, "utf8"));
  if (manifest.environment !== process.env.SYSTEMA_EXPECTED_ENVIRONMENT) {
    console.error(`reference environment ${manifest.environment} does not match expected environment ${process.env.SYSTEMA_EXPECTED_ENVIRONMENT}`);
    process.exit(2);
  }
'

database_identity() {
  PGDATABASE=$1 psql -X -v ON_ERROR_STOP=1 -Atqc "
    SELECT json_build_object(
      'systemIdentifier', control.system_identifier::text,
      'databaseOid', database.oid::text,
      'databaseName', current_database(),
      'serverAddress', coalesce(inet_server_addr()::text, 'unix'),
      'serverPort', current_setting('port'),
      'serverVersion', current_setting('server_version_num'),
      'postmasterStartedEpoch', extract(epoch FROM pg_postmaster_start_time())::text,
      'socketDirectories', current_setting('unix_socket_directories', true),
      'role', current_user,
      'superuser', role.rolsuper,
      'createDatabase', role.rolcreatedb,
      'createRole', role.rolcreaterole,
      'replication', role.rolreplication,
      'bypassRls', role.rolbypassrls,
      'unsafeMembership', EXISTS (
        WITH RECURSIVE inherited(oid) AS (
          SELECT role.oid
          UNION
          SELECT membership.roleid
          FROM pg_catalog.pg_auth_members AS membership
          JOIN inherited ON inherited.oid = membership.member
        )
        SELECT 1
        FROM inherited
        JOIN pg_catalog.pg_roles AS inherited_role ON inherited_role.oid = inherited.oid
        WHERE inherited_role.rolsuper OR inherited_role.rolcreatedb OR inherited_role.rolcreaterole
          OR inherited_role.rolreplication OR inherited_role.rolbypassrls
      ),
      'otherSessions', (
        SELECT count(*) FROM pg_catalog.pg_stat_activity
        WHERE datname = current_database() AND pid <> pg_backend_pid()
          AND backend_type = 'client backend'
      )
    )::text
    FROM pg_catalog.pg_control_system() AS control
    JOIN pg_catalog.pg_database AS database ON database.datname = current_database()
    JOIN pg_catalog.pg_roles AS role ON role.rolname = current_user
  "
}

target_identity=$(database_identity "$TARGET_URL")
reference_identity=$(database_identity "$REFERENCE_URL")
SYSTEMA_TARGET_IDENTITY=$target_identity \
SYSTEMA_REFERENCE_IDENTITY=$reference_identity \
SYSTEMA_TARGET_NAME=$target_name \
SYSTEMA_REFERENCE_NAME=$reference_name \
node -e '
  const crypto = require("node:crypto");
  const t = JSON.parse(process.env.SYSTEMA_TARGET_IDENTITY);
  const r = JSON.parse(process.env.SYSTEMA_REFERENCE_IDENTITY);
  for (const [label, identity, expected] of [["target", t, process.env.SYSTEMA_TARGET_NAME], ["reference", r, process.env.SYSTEMA_REFERENCE_NAME]]) {
    if (!/^\d+$/.test(identity.systemIdentifier || "") || !/^\d+$/.test(identity.databaseOid || "")) throw new Error(`${label} database identity is incomplete`);
    if (identity.databaseName !== expected) throw new Error(`${label} connected to ${identity.databaseName}, expected ${expected}`);
    if (identity.superuser || identity.createDatabase || identity.createRole || identity.replication || identity.bypassRls || identity.unsafeMembership) throw new Error(`${label} role has unsafe cluster capabilities`);
    if (Number(identity.otherSessions) !== 0) throw new Error(`${label} database has another active session`);
  }
  if (t.serverVersion !== r.serverVersion) throw new Error("target and reference PostgreSQL versions differ");
  const sameInstance = t.systemIdentifier === r.systemIdentifier && t.postmasterStartedEpoch === r.postmasterStartedEpoch;
  if (sameInstance && t.databaseOid === r.databaseOid) throw new Error("target and reference URLs resolve to the same PostgreSQL database");
  const digest = value => crypto.createHash("sha256").update(`${value.systemIdentifier}\0${value.databaseOid}\0${value.databaseName}\0${value.serverAddress}\0${value.serverPort}\0${value.socketDirectories}\0${value.postmasterStartedEpoch}`).digest("hex");
  console.log(JSON.stringify({ code: "DISPOSABLE_DATABASES_IDENTIFIED", target: { name: t.databaseName, identitySha256: digest(t) }, reference: { name: r.databaseName, identitySha256: digest(r) } }));
' 1>&2

assert_empty() {
  local url=$1
  local name=$2
  local count
  count=$(PGDATABASE=$url psql -X -v ON_ERROR_STOP=1 -Atqc "
    WITH user_ns AS (
      SELECT oid FROM pg_catalog.pg_namespace
      WHERE nspname <> 'pg_catalog'
        AND nspname <> 'information_schema'
        AND nspname NOT LIKE 'pg_toast%'
        AND nspname NOT LIKE 'pg_temp_%'
    ), counts AS (
      SELECT count(*)::bigint AS n FROM pg_catalog.pg_namespace
        WHERE oid IN (SELECT oid FROM user_ns) AND nspname <> 'public'
      UNION ALL SELECT count(*) FROM pg_catalog.pg_class WHERE relnamespace IN (SELECT oid FROM user_ns)
      UNION ALL SELECT count(*) FROM pg_catalog.pg_proc WHERE pronamespace IN (SELECT oid FROM user_ns)
      UNION ALL SELECT count(*) FROM pg_catalog.pg_type WHERE typnamespace IN (SELECT oid FROM user_ns)
      UNION ALL SELECT count(*) FROM pg_catalog.pg_collation WHERE collnamespace IN (SELECT oid FROM user_ns)
      UNION ALL SELECT count(*) FROM pg_catalog.pg_conversion WHERE connamespace IN (SELECT oid FROM user_ns)
      UNION ALL SELECT count(*) FROM pg_catalog.pg_operator WHERE oprnamespace IN (SELECT oid FROM user_ns)
      UNION ALL SELECT count(*) FROM pg_catalog.pg_opclass WHERE opcnamespace IN (SELECT oid FROM user_ns)
      UNION ALL SELECT count(*) FROM pg_catalog.pg_opfamily WHERE opfnamespace IN (SELECT oid FROM user_ns)
      UNION ALL SELECT count(*) FROM pg_catalog.pg_ts_config WHERE cfgnamespace IN (SELECT oid FROM user_ns)
      UNION ALL SELECT count(*) FROM pg_catalog.pg_ts_dict WHERE dictnamespace IN (SELECT oid FROM user_ns)
      UNION ALL SELECT count(*) FROM pg_catalog.pg_ts_parser WHERE prsnamespace IN (SELECT oid FROM user_ns)
      UNION ALL SELECT count(*) FROM pg_catalog.pg_ts_template WHERE tmplnamespace IN (SELECT oid FROM user_ns)
      UNION ALL SELECT count(*) FROM pg_catalog.pg_statistic_ext WHERE stxnamespace IN (SELECT oid FROM user_ns)
      UNION ALL SELECT count(*) FROM pg_catalog.pg_extension WHERE extnamespace IN (SELECT oid FROM user_ns)
    )
    SELECT coalesce(sum(n), 0) FROM counts
  ")
  [ "$count" = "0" ] || { echo "refusing non-empty disposable database $name ($count non-system schema objects)" >&2; exit 2; }
}

assert_empty "$TARGET_URL" "$target_name"
assert_empty "$REFERENCE_URL" "$reference_name"

restore_dump() {
  local dump=$1
  local url=$2
  pg_restore --exit-on-error --single-transaction --no-owner --no-privileges --dbname "$url" "$dump"
}

restore_dump "$BASELINE_DUMP" "$TARGET_URL"
restore_dump "$REFERENCE_DUMP" "$REFERENCE_URL"

# The signed baseline binds an exhaustive selector and digest of every pre-migration application
# row and sequence. Prove the restored bytes first, then prove the release migrations preserved
# every selected value. Comparing two databases after applying the same migrations cannot detect a
# migration that corrupts both in the same way.
"$TSX" tools/audit-retained-state.ts \
  --database-url-env "$TARGET_URL_ENV" \
  --baseline-manifest "$BASELINE_MANIFEST" \
  --phase before-migrations 1>&2

# Both inputs may predate the selected release schema. Migration is confined to the two explicitly
# identified disposable databases, and the migration bytes were verified as release inputs above.
(
  unset DIRECT_URL SHADOW_DATABASE_URL
  DATABASE_URL=$TARGET_URL "$PRISMA" migrate deploy
)
(
  unset DIRECT_URL SHADOW_DATABASE_URL
  DATABASE_URL=$REFERENCE_URL "$PRISMA" migrate deploy
)

"$TSX" tools/audit-retained-state.ts \
  --database-url-env "$TARGET_URL_ENV" \
  --baseline-manifest "$BASELINE_MANIFEST" \
  --phase after-migrations 1>&2

# Re-verify the private evidence set after migration to detect any unexpected mutation of the
# process-owned copies before the final audits and replay.
"$TSX" tools/verify-reconstruction-baseline.ts "${baseline_args[@]}" 1>&2
"$TSX" tools/verify-reconstruction-reference.ts "${reference_args[@]}" 1>&2

# This row-level audit remains defense in depth. The independent v2 reviewer attestations are what
# prevent pre-existing-row mutations from being blessed by a self-authored timestamp/hash claim.
"$TSX" tools/audit-reconstruction-database.ts \
  --database-url "$TARGET_URL" \
  --shadow-dir "$SHADOW_DIR" 1>&2

# `house_credential` was introduced after historical reference dumps were sealed. Rebuild only
# that new table from the already-preflighted record cut; never hash raw authentication aliases
# and never run the general projector over the independent reference.
"$TSX" tools/reconcile-house-credentials.ts \
  --database-url "$REFERENCE_URL" \
  --expect-database-name "$reference_name" \
  --shadow-dir "$SHADOW_DIR" \
  --max-seq "$MAX_SEQ" \
  --apply \
  --acknowledge-stopped-writes 1>&2

"$TSX" tools/audit-reconstruction-reference-database.ts \
  --database-url "$REFERENCE_URL" \
  --manifest "$REFERENCE_MANIFEST" 1>&2

SYSTEMA_RECORD=$SHADOW_DIR/events.jsonl SYSTEMA_MAX_SEQ=$MAX_SEQ node -e '
  const fs = require("node:fs");
  const lines = fs.readFileSync(process.env.SYSTEMA_RECORD, "utf8").split("\n").filter(line => line.trim());
  if (!lines.length) throw new Error("record is empty");
  const head = JSON.parse(lines.at(-1));
  if (!Number.isSafeInteger(head.seq) || head.seq < 0) throw new Error("record head sequence is invalid");
  const cut = Number(process.env.SYSTEMA_MAX_SEQ);
  if (cut > head.seq) throw new Error(`named cut ${cut} is beyond record head ${head.seq}`);
'

"$TSX" src/projector/replay-cli.ts \
  --shadow-dir "$SHADOW_DIR" \
  --scratch-url "$TARGET_URL" \
  --live-url "$REFERENCE_URL" \
  --max-seq "$MAX_SEQ" \
  --baseline-manifest "$BASELINE_MANIFEST" \
  --baseline-dump "$BASELINE_DUMP" \
  --reference-manifest "$REFERENCE_MANIFEST" \
  --reference-dump "$REFERENCE_DUMP" \
  --release-root "$RELEASE_ROOT" \
  --environment "$ENVIRONMENT" \
  --review-threshold "$REVIEW_THRESHOLD" \
  "${reviewer_args[@]}"
