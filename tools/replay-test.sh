#!/usr/bin/env bash
# systemd >= 254 hands LoadCredential= files to a unit as root-owned 0440 files (the unit's user
# reads them through an ACL) inside a root-owned, non-world-accessible per-unit credentials
# directory. Treat exactly that shape as private (0400); report every other file's literal mode.
credential_effective_mode() {
  local path=$1 mode dir
  mode=$(stat -c '%a' -- "$path" 2>/dev/null) || return 1
  if [ "$mode" = 440 ] && [ -n "${CREDENTIALS_DIRECTORY:-}" ] &&
     [ "$(stat -c '%u' -- "$path")" = 0 ] &&
     dir=$(realpath -e -- "$CREDENTIALS_DIRECTORY" 2>/dev/null) &&
     [ "$(dirname -- "$(realpath -e -- "$path")")" = "$dir" ] &&
     [ "$(stat -c '%u' -- "$dir")" = 0 ] &&
     [ $((8#$(stat -c '%a' -- "$dir") & 07)) -eq 0 ]; then
    printf '400\n'
  else
    printf '%s\n' "$mode"
  fi
}
# Prove one finite record cut from a reviewed exact-genesis baseline. The projection target is
# never cloned from the final reference: doing that can preserve incorrect rows and report green.
set -Eeuo pipefail
umask 077

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
# shellcheck source=tools/ops/lib/release-gate.sh
. "$ROOT/tools/ops/lib/release-gate.sh"
systema_require_immutable_release "$ROOT"

K=${1:?usage: replay-test.sh prod|staging}
shift
[ "$#" -eq 0 ] || { echo "BLOCKED: replay wrapper accepts no compatibility flags" >&2; exit 64; }
case "$K" in
  prod)
    SHADOW=${SYSTEMA_PROD_RECORD_ROOT:?SYSTEMA_PROD_RECORD_ROOT is required}
    BEDROCK_MANIFEST="$ROOT/records/systema-bedrock-provenance-v1.json"
    BASELINE_DUMP=${SYSTEMA_RECONSTRUCTION_PROD_BASELINE_DUMP:-}
    BASELINE_MANIFEST=${SYSTEMA_RECONSTRUCTION_PROD_BASELINE_MANIFEST:-}
    REFERENCE_DUMP=${SYSTEMA_RECONSTRUCTION_PROD_REFERENCE_DUMP:-}
    REFERENCE_MANIFEST=${SYSTEMA_RECONSTRUCTION_PROD_REFERENCE_MANIFEST:-}
    TARGET_URL=${SYSTEMA_RECONSTRUCTION_PROD_TARGET_URL:-}
    REFERENCE_URL=${SYSTEMA_RECONSTRUCTION_PROD_REFERENCE_URL:-}
    expected_target=systema_reconstruction_prod_target
    expected_reference=systema_reconstruction_prod_reference
    ;;
  staging)
    SHADOW=${SYSTEMA_STAGING_RECORD_ROOT:?SYSTEMA_STAGING_RECORD_ROOT is required}
    BEDROCK_MANIFEST="$ROOT/records/systema-staging-bedrock-provenance-v1.json"
    BASELINE_DUMP=${SYSTEMA_RECONSTRUCTION_STAGING_BASELINE_DUMP:-}
    BASELINE_MANIFEST=${SYSTEMA_RECONSTRUCTION_STAGING_BASELINE_MANIFEST:-}
    REFERENCE_DUMP=${SYSTEMA_RECONSTRUCTION_STAGING_REFERENCE_DUMP:-}
    REFERENCE_MANIFEST=${SYSTEMA_RECONSTRUCTION_STAGING_REFERENCE_MANIFEST:-}
    TARGET_URL=${SYSTEMA_RECONSTRUCTION_STAGING_TARGET_URL:-}
    REFERENCE_URL=${SYSTEMA_RECONSTRUCTION_STAGING_REFERENCE_URL:-}
    expected_target=systema_reconstruction_staging_target
    expected_reference=systema_reconstruction_staging_reference
    ;;
  *) echo "BLOCKED: kingdom must be prod or staging" >&2; exit 64 ;;
esac

fail() { printf 'BLOCKED: %s\n' "$*" >&2; exit 1; }
[ -f "$BEDROCK_MANIFEST" ] && [ ! -L "$BEDROCK_MANIFEST" ] && [ -r "$BEDROCK_MANIFEST" ] \
  || fail "the exact $K bedrock manifest is absent, unreadable, or a symlink"
resolved_bedrock=$(realpath -e -- "$BEDROCK_MANIFEST") \
  || fail "cannot resolve the exact $K bedrock manifest"
[ "$resolved_bedrock" = "$BEDROCK_MANIFEST" ] \
  || fail "the exact $K bedrock manifest traverses a symlink"
[ -s "$SHADOW/events.jsonl" ] && [ -s "$SHADOW/genesis-state.json" ] \
  || fail "complete record input is absent"
for named in BASELINE_DUMP BASELINE_MANIFEST REFERENCE_DUMP REFERENCE_MANIFEST; do
  path=${!named:-}
  [ -f "$path" ] && [ ! -L "$path" ] && [ -r "$path" ] || fail "$named is absent, unreadable, or a symlink"
done
[ "${SYSTEMA_RECONSTRUCTION_CUSTODIAL_BASELINE_ACK:-}" = acknowledged ] \
  || fail "the reviewed custodial baseline acknowledgement is absent"

PG_BIN_DIR=${SYSTEMA_POSTGRES_CLIENT_BIN_DIR:?SYSTEMA_POSTGRES_CLIENT_BIN_DIR is required}
PSQL_BIN="$PG_BIN_DIR/psql"
PG_RESTORE_BIN="$PG_BIN_DIR/pg_restore"
systema_require_pinned_executable "$PSQL_BIN" "${SYSTEMA_PSQL_SHA256:-}"
systema_require_pinned_executable "$PG_RESTORE_BIN" "${SYSTEMA_PG_RESTORE_SHA256:-}"

CREDENTIAL_ROOT=${CREDENTIALS_DIRECTORY:-}
PASSWORD_FILE=${SYSTEMA_REPLAY_DB_PASSWORD_FILE:-${CREDENTIAL_ROOT:+$CREDENTIAL_ROOT/replay-db-password}}
[ -f "$PASSWORD_FILE" ] && [ ! -L "$PASSWORD_FILE" ] && [ -r "$PASSWORD_FILE" ] \
  || fail "isolated replay database credential is absent or is a symlink"
case "$(credential_effective_mode "$PASSWORD_FILE")" in 400|600) ;; *) fail "replay database credential must have mode 0400 or 0600" ;; esac

parse_url() {
  local url=$1 expected=$2
  SYSTEMA_DB_URL="$url" SYSTEMA_DB_NAME="$expected" node -e '
    const value = process.env.SYSTEMA_DB_URL || "";
    const expected = process.env.SYSTEMA_DB_NAME;
    try {
      const url = new URL(value);
      const name = decodeURIComponent(url.pathname.replace(/^\//, ""));
      if (url.protocol !== "postgresql:" || url.password || url.search || url.hash ||
          !/^[a-z_][a-z0-9_]{0,62}$/.test(url.username) ||
          !["127.0.0.1", "localhost"].includes(url.hostname) ||
          !/^[1-9][0-9]{0,4}$/.test(url.port) || Number(url.port) > 65535 || name !== expected) throw new Error();
      process.stdout.write([url.username, url.hostname, url.port].join("\t"));
    } catch { process.exit(1); }
  ' || fail "reconstruction URL must be credential-free loopback PostgreSQL and name $expected"
}
target_connection=$(parse_url "$TARGET_URL" "$expected_target")
reference_connection=$(parse_url "$REFERENCE_URL" "$expected_reference")
[ "$TARGET_URL" != "$REFERENCE_URL" ] || fail "target and reference URLs must differ"
[ "$target_connection" = "$reference_connection" ] \
  || fail "target and reference must use the same isolated role and PostgreSQL listener"
IFS=$'\t' read -r PG_USER PG_HOST PG_PORT <<<"$target_connection"

REVIEWER_KEY_DIR=${SYSTEMA_RECONSTRUCTION_REVIEWER_KEY_DIR:?SYSTEMA_RECONSTRUCTION_REVIEWER_KEY_DIR is required}
read -r -a reviewer_names <<<"${SYSTEMA_RECONSTRUCTION_REVIEWER_KEYS:-}"
REVIEW_THRESHOLD=${SYSTEMA_RECONSTRUCTION_REVIEW_THRESHOLD:-}
# The realm's one keeper may review alone, and only by saying so here as well as in the signed manifests
# (keeper's decision 2026-10-06); the receipt then names reviewMode "single-keeper".
single_keeper_args=()
case "${SYSTEMA_RECONSTRUCTION_SINGLE_KEEPER_REVIEW:-}" in
  "") [[ "$REVIEW_THRESHOLD" =~ ^([2-9]|[1-9][0-9]+)$ ]] || fail "review threshold must be at least two" ;;
  acknowledged)
    [ "$REVIEW_THRESHOLD" = 1 ] || fail "a single-keeper review requires SYSTEMA_RECONSTRUCTION_REVIEW_THRESHOLD=1"
    single_keeper_args=(--acknowledge-single-keeper-review) ;;
  *) fail "SYSTEMA_RECONSTRUCTION_SINGLE_KEEPER_REVIEW must be empty or acknowledged" ;;
esac
[ "${#reviewer_names[@]}" -ge "$REVIEW_THRESHOLD" ] || fail "fewer reviewer keys were configured than the threshold"
reviewer_args=()
declare -A reviewer_seen=()
for name in "${reviewer_names[@]}"; do
  [[ "$name" =~ ^[A-Za-z0-9._-]+\.pem$ ]] || fail "reviewer key names must be simple PEM basenames"
  [ -z "${reviewer_seen[$name]+x}" ] || fail "reviewer key is configured more than once: $name"
  reviewer_seen[$name]=1
  key=$(realpath -e -- "$REVIEWER_KEY_DIR/$name" 2>/dev/null || true)
  [[ "$key" == "$(realpath -e -- "$REVIEWER_KEY_DIR")/"* ]] && [ -f "$key" ] && [ ! -L "$REVIEWER_KEY_DIR/$name" ] \
    || fail "reviewer key is absent, unsafe, or a symlink: $name"
  reviewer_args+=(--trusted-reviewer-key "$key")
done

CUT=$(jq -er --arg environment "$K" '
  select(.schema == "systema.reconstruction-reference.v2" and .environment == $environment) |
  .record.cut.seq | select(type == "number" and . >= 0 and floor == .)
' "$REFERENCE_MANIFEST") || fail "reference manifest does not name a canonical $K cut"

LOCK_ROOT=${SYSTEMA_REPLAY_LOCK_ROOT:-/var/lib/systema/scratch/replay}
case "$LOCK_ROOT" in /|/srv|/var|/var/lib|/var/tmp|/tmp) echo "BLOCKED: unsafe replay lock root" >&2; exit 64 ;; esac
mkdir -p "$LOCK_ROOT"
exec 9>"$LOCK_ROOT/$K.lock"
flock -w 60 9 || { echo "BLOCKED: another $K reconstruction holds the lock" >&2; exit 75; }

secret_dir=$(mktemp -d /tmp/systema-reconstruction-db.XXXXXX)
pgpass="$secret_dir/pgpass"
cleanup() {
  local rc=$? cleanup_rc=0
  set +e
  for url in "$TARGET_URL" "$REFERENCE_URL"; do
    "$PSQL_BIN" -X -v ON_ERROR_STOP=1 --dbname "$url" \
      -c 'DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;' >/dev/null 2>&1 || cleanup_rc=1
  done
  if [ -e "$pgpass" ]; then : >"$pgpass"; rm -f -- "$pgpass"; fi
  rmdir -- "$secret_dir" 2>/dev/null || true
  if [ "$rc" -eq 0 ] && [ "$cleanup_rc" -ne 0 ]; then rc=$cleanup_rc; fi
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' HUP TERM
password=$(tr -d '\r\n' <"$PASSWORD_FILE")
[ -n "$password" ] || fail "replay database credential is empty"
password=${password//\\/\\\\}
password=${password//:/\\:}
printf '%s:%s:*:%s:%s\n' "$PG_HOST" "$PG_PORT" "$PG_USER" "$password" >"$pgpass"
password=""; unset password
chmod 0600 "$pgpass"
export PGPASSFILE="$pgpass"

# These databases are pre-provisioned to an unprivileged owner. Wiping only their public schemas
# avoids granting the unattended proof service CREATEDB, superuser, or Docker-socket authority.
for url in "$TARGET_URL" "$REFERENCE_URL"; do
  "$PSQL_BIN" -X -v ON_ERROR_STOP=1 --dbname "$url" \
    -c 'DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;' >/dev/null
done

export SYSTEMA_RECONSTRUCTION_TARGET_URL="$TARGET_URL"
export SYSTEMA_RECONSTRUCTION_REFERENCE_URL="$REFERENCE_URL"
export PATH="$PG_BIN_DIR:/usr/local/bin:/usr/bin:/bin"
BEDROCK_MANIFEST_PATH="$BEDROCK_MANIFEST" SYSTEMA_ENVIRONMENT="$K" \
  "$ROOT/tools/clean-reconstruction-test.sh" \
  --baseline-dump "$BASELINE_DUMP" \
  --baseline-manifest "$BASELINE_MANIFEST" \
  --reference-dump "$REFERENCE_DUMP" \
  --reference-manifest "$REFERENCE_MANIFEST" \
  --shadow-dir "$SHADOW" \
  --release-root "$ROOT" \
  --environment "$K" \
  --target-url-env SYSTEMA_RECONSTRUCTION_TARGET_URL \
  --reference-url-env SYSTEMA_RECONSTRUCTION_REFERENCE_URL \
  --review-threshold "$REVIEW_THRESHOLD" \
  "${reviewer_args[@]}" \
  "${single_keeper_args[@]}" \
  --max-seq "$CUT" \
  --acknowledge-custodial-baseline
