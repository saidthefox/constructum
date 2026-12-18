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
# Build one realm-scoped, all-or-nothing recovery generation. Production and staging use separate
# invocations, credentials, Chain archives, locks, generation roots, pointers, and status receipts,
# so failure of the disposable staging realm can never age production's recovery point.
set -Eeuo pipefail
umask 077

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
# shellcheck source=tools/ops/lib/release-gate.sh
. "$ROOT/tools/ops/lib/release-gate.sh"
# shellcheck source=tools/ops/lib/status.sh
. "$ROOT/tools/ops/lib/status.sh"
systema_require_immutable_release "$ROOT"

# Copy a record subtree without asking the kernel for set-group-ID or other special mode bits: the
# record's directories are 2750 and the destination may itself be set-group-ID, and sandboxed units
# may not set those bits. Links and special files are refused before anything is copied.
copy_plain_tree() {
  local src=$1 dst=$2 rel
  [ -z "$(find -P "$src" -mindepth 1 ! -type d ! -type f -print -quit)" ] || return 1
  mkdir -m 0750 -- "$dst" || return 1
  while IFS= read -r -d '' rel; do
    mkdir -m 0750 -- "$dst/$rel" || return 1
  done < <(find -P "$src" -mindepth 1 -type d -printf '%P\0' | LC_ALL=C sort -z)
  while IFS= read -r -d '' rel; do
    cp --reflink=auto --preserve=timestamps -- "$src/$rel" "$dst/$rel" || return 1
  done < <(find -P "$src" -type f -printf '%P\0')
}

[ "${1:-}" = --environment ] && [ -n "${2:-}" ] && [ "$#" -eq 2 ] \
  || { echo "usage: $0 --environment production|staging" >&2; exit 64; }
ENVIRONMENT=$2
case "$ENVIRONMENT" in
  production) KINGDOM=prod ;;
  staging) KINGDOM=staging ;;
  *) echo "usage: $0 --environment production|staging" >&2; exit 64 ;;
esac

DATE=${SYSTEMA_BACKUP_DATE:-$(date -u +%F)}
[[ "$DATE" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] \
  || { echo "BLOCKED: SYSTEMA_BACKUP_DATE must be YYYY-MM-DD" >&2; exit 64; }
RECOVERY_ROOT=${SYSTEMA_RECOVERY_SET_ROOT:?SYSTEMA_RECOVERY_SET_ROOT is required}
LEDGER=${SYSTEMA_BACKUP_LEDGER:-/var/backups/systema/status/backup/$KINGDOM.log}
CREDENTIAL_ROOT=${CREDENTIALS_DIRECTORY:-}
PG_BIN_DIR=${SYSTEMA_POSTGRES_CLIENT_BIN_DIR:?SYSTEMA_POSTGRES_CLIENT_BIN_DIR is required}
PG_DUMP_BIN="$PG_BIN_DIR/pg_dump"
PSQL_BIN="$PG_BIN_DIR/psql"
PYTHON_BIN=${SYSTEMA_PYTHON3_BIN:?SYSTEMA_PYTHON3_BIN is required}
KEEP=${SYSTEMA_BACKUP_KEEP:-30}
[[ "$KEEP" =~ ^[1-9][0-9]*$ ]] || { echo "BLOCKED: SYSTEMA_BACKUP_KEEP must be positive" >&2; exit 64; }

canonical_directory_path() {
  local input=$1 label=$2 normalized current="" component
  local -a components=()
  [[ "$input" =~ ^/[A-Za-z0-9._/-]+$ ]] \
    || { echo "BLOCKED: $label must use a portable absolute path" >&2; return 1; }
  normalized=$(realpath -m -- "$input") \
    || { echo "BLOCKED: cannot normalize $label" >&2; return 1; }
  [ "$normalized" = "$input" ] \
    || { echo "BLOCKED: $label must be one canonical absolute path without aliases" >&2; return 1; }
  IFS=/ read -r -a components <<<"${normalized#/}"
  for component in "${components[@]}"; do
    [ -n "$component" ] || continue
    current="$current/$component"
    [ ! -L "$current" ] \
      || { echo "BLOCKED: $label contains a symbolic-link component" >&2; return 1; }
    if [ -e "$current" ] && [ ! -d "$current" ]; then
      echo "BLOCKED: $label contains a non-directory component" >&2
      return 1
    fi
  done
  printf '%s\n' "$normalized"
}

canonical_regular_file() {
  local input=$1 label=$2 resolved
  [[ "$input" =~ ^/[A-Za-z0-9._/-]+$ ]] \
    || { echo "BLOCKED: $label must use a portable absolute path" >&2; return 1; }
  resolved=$(realpath -e -- "$input" 2>/dev/null) \
    || { echo "BLOCKED: $label is unreadable" >&2; return 1; }
  [ "$resolved" = "$input" ] && [ -f "$input" ] && [ ! -L "$input" ] \
    || { echo "BLOCKED: $label must be one exact regular file without linked components" >&2; return 1; }
  printf '%s\n' "$resolved"
}

validate_package_tree() (
  local directory=$1 item relative component
  local -a components=()
  [ -d "$directory" ] && [ ! -L "$directory" ] || return 1
  cd "$directory" || return 1
  while IFS= read -r -d '' item; do
    relative=${item#./}
    if [ -L "$item" ] || { [ ! -d "$item" ] && [ ! -f "$item" ]; } ||
       ! [[ "$relative" =~ ^[A-Za-z0-9._/-]+$ ]]; then
      return 1
    fi
    IFS=/ read -r -a components <<<"$relative"
    for component in "${components[@]}"; do
      [ -n "$component" ] && [ "$component" != . ] && [ "$component" != .. ] || return 1
    done
  done < <(find -P . -mindepth 1 -print0)
)

fsync_tree() {
  SYSTEMA_FSYNC_ROOT=$1 "$PYTHON_BIN" - <<'PY'
import os
import pathlib

root = pathlib.Path(os.environ["SYSTEMA_FSYNC_ROOT"])
if root.is_symlink() or not root.is_dir():
    raise SystemExit("fsync root is not a real directory")
directories = [root]
for path in root.rglob("*"):
    if path.is_symlink() or not (path.is_file() or path.is_dir()):
        raise SystemExit("fsync tree contains a link or special file")
    if path.is_dir():
        directories.append(path)
    else:
        descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
        try:
            os.fsync(descriptor)
        finally:
            os.close(descriptor)
for path in sorted(directories, key=lambda value: len(value.parts), reverse=True):
    descriptor = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)
PY
}

fsync_file_and_parent() {
  SYSTEMA_FSYNC_FILE=$1 "$PYTHON_BIN" - <<'PY'
import os
import pathlib

path = pathlib.Path(os.environ["SYSTEMA_FSYNC_FILE"])
if path.is_symlink() or not path.is_file():
    raise SystemExit("fsync target is not a regular file")
descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
try:
    os.fsync(descriptor)
finally:
    os.close(descriptor)
descriptor = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
try:
    os.fsync(descriptor)
finally:
    os.close(descriptor)
PY
}

fsync_directory() {
  SYSTEMA_FSYNC_DIRECTORY=$1 "$PYTHON_BIN" - <<'PY'
import os

descriptor = os.open(
    os.environ["SYSTEMA_FSYNC_DIRECTORY"], os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW,
)
try:
    os.fsync(descriptor)
finally:
    os.close(descriptor)
PY
}

RECOVERY_ROOT=$(canonical_directory_path "$RECOVERY_ROOT" "recovery root") || exit 64
systema_require_pinned_executable "$PG_DUMP_BIN" "${SYSTEMA_PG_DUMP_SHA256:-}"
systema_require_pinned_executable "$PSQL_BIN" "${SYSTEMA_PSQL_SHA256:-}"
systema_require_pinned_executable "$PYTHON_BIN" "${SYSTEMA_PYTHON3_SHA256:-}"

case "$ENVIRONMENT" in
  production)
    RECORD_ROOT=${SYSTEMA_PROD_RECORD_ROOT:?SYSTEMA_PROD_RECORD_ROOT is required}
    PG_HOST=${SYSTEMA_BACKUP_PROD_DB_HOST:?SYSTEMA_BACKUP_PROD_DB_HOST is required}
    PG_PORT=${SYSTEMA_BACKUP_PROD_DB_PORT:?SYSTEMA_BACKUP_PROD_DB_PORT is required}
    PG_USER=${SYSTEMA_BACKUP_PROD_DB_ROLE:?SYSTEMA_BACKUP_PROD_DB_ROLE is required}
    PG_DATABASE=${SYSTEMA_BACKUP_PROD_DB_NAME:?SYSTEMA_BACKUP_PROD_DB_NAME is required}
    DB_PASSWORD_FILE=${SYSTEMA_BACKUP_PROD_DB_PASSWORD_FILE:-${CREDENTIAL_ROOT:+$CREDENTIAL_ROOT/backup-db-password-prod}}
    CHAIN_ARCHIVE_DIR=${SYSTEMA_PROD_CHAIN_ARCHIVE_DIR:?SYSTEMA_PROD_CHAIN_ARCHIVE_DIR is required}
    CHAIN_GENESIS_HASH=${SYSTEMA_PROD_CHAIN_GENESIS_HASH:?SYSTEMA_PROD_CHAIN_GENESIS_HASH is required}
    OFFICE_BUNDLE=${SYSTEMA_OFFICE_KEY_BUNDLE:-${CREDENTIAL_ROOT:+$CREDENTIAL_ROOT/office-key-bundle-prod}}
    required_components=4
    ;;
  staging)
    RECORD_ROOT=${SYSTEMA_STAGING_RECORD_ROOT:?SYSTEMA_STAGING_RECORD_ROOT is required}
    PG_HOST=${SYSTEMA_BACKUP_STAGING_DB_HOST:?SYSTEMA_BACKUP_STAGING_DB_HOST is required}
    PG_PORT=${SYSTEMA_BACKUP_STAGING_DB_PORT:?SYSTEMA_BACKUP_STAGING_DB_PORT is required}
    PG_USER=${SYSTEMA_BACKUP_STAGING_DB_ROLE:?SYSTEMA_BACKUP_STAGING_DB_ROLE is required}
    PG_DATABASE=${SYSTEMA_BACKUP_STAGING_DB_NAME:?SYSTEMA_BACKUP_STAGING_DB_NAME is required}
    DB_PASSWORD_FILE=${SYSTEMA_BACKUP_STAGING_DB_PASSWORD_FILE:-${CREDENTIAL_ROOT:+$CREDENTIAL_ROOT/backup-db-password-staging}}
    CHAIN_ARCHIVE_DIR=${SYSTEMA_STAGING_CHAIN_ARCHIVE_DIR:?SYSTEMA_STAGING_CHAIN_ARCHIVE_DIR is required}
    CHAIN_GENESIS_HASH=${SYSTEMA_STAGING_CHAIN_GENESIS_HASH:?SYSTEMA_STAGING_CHAIN_GENESIS_HASH is required}
    OFFICE_BUNDLE=
    required_components=3
    ;;
esac
RECORD_ROOT=$(canonical_directory_path "$RECORD_ROOT" "$ENVIRONMENT record root") || exit 64
CHAIN_ARCHIVE_DIR=$(canonical_directory_path "$CHAIN_ARCHIVE_DIR" "$ENVIRONMENT Chain archive") || exit 64
DB_PASSWORD_FILE=$(canonical_regular_file "$DB_PASSWORD_FILE" "$ENVIRONMENT database credential") || exit 64
if [ "$ENVIRONMENT" = production ]; then
  OFFICE_BUNDLE=$(canonical_regular_file "$OFFICE_BUNDLE" "global-production office-key bundle") || exit 64
fi
[ "$PG_HOST" = 127.0.0.1 ] \
  || { echo "BLOCKED: $ENVIRONMENT backup database must use the explicit 127.0.0.1 listener" >&2; exit 64; }
[[ "$PG_PORT" =~ ^[1-9][0-9]{0,4}$ ]] && [ "$PG_PORT" -le 65535 ] \
  || { echo "BLOCKED: $ENVIRONMENT backup database port is invalid" >&2; exit 64; }
[[ "$PG_USER" =~ ^[a-z_][a-z0-9_]{0,62}$ ]] && [[ "$PG_DATABASE" =~ ^[a-z_][a-z0-9_]{0,62}$ ]] \
  || { echo "BLOCKED: $ENVIRONMENT backup database role or name is invalid" >&2; exit 64; }
[ "$PG_USER" = systema_backup ] \
  || { echo "BLOCKED: $ENVIRONMENT requires its isolated local systema_backup role" >&2; exit 64; }
[[ "$CHAIN_GENESIS_HASH" =~ ^[0-9a-f]{64}$ ]] \
  || { echo "BLOCKED: $ENVIRONMENT Chain genesis identity must be one lowercase SHA-256" >&2; exit 64; }
CHAIN_DATABASE="$CHAIN_ARCHIVE_DIR/chain.db"
credentials=("$DB_PASSWORD_FILE")
[ "$ENVIRONMENT" != production ] || credentials+=("$OFFICE_BUNDLE")
for credential in "${credentials[@]}"; do
  [ -f "$credential" ] && [ ! -L "$credential" ] && [ -r "$credential" ] \
    || { echo "BLOCKED: a required backup credential is absent, unreadable, or a symlink" >&2; exit 1; }
  case "$(credential_effective_mode "$credential")" in 400|600) ;; *) echo "BLOCKED: backup credentials must have mode 0400 or 0600" >&2; exit 1 ;; esac
done
[ -d "$CHAIN_ARCHIVE_DIR" ] && [ ! -L "$CHAIN_ARCHIVE_DIR" ] && \
  [ -f "$CHAIN_DATABASE" ] && [ ! -L "$CHAIN_DATABASE" ] && [ -r "$CHAIN_DATABASE" ] \
  || { echo "BLOCKED: the read-only Chain archive is absent or unsafe" >&2; exit 1; }
case "$RECOVERY_ROOT" in /|/var|/var/backups|/var/backups/systema|/tmp) echo "BLOCKED: recovery root is too broad" >&2; exit 64 ;; esac

REALM_RECOVERY_ROOT="$RECOVERY_ROOT/$ENVIRONMENT"
mkdir -p "$REALM_RECOVERY_ROOT/.generations" "$(dirname "$LEDGER")"
# Group systema-backup exists only as the watchdog unit's supplementary group: it re-hashes the current
# generation read-only. The payload is the encrypted office-key bundle and a database dump, so no other
# identity receives that group.
chmod 00750 "$REALM_RECOVERY_ROOT" "$REALM_RECOVERY_ROOT/.generations"
[ "$(realpath -e -- "$RECOVERY_ROOT")" = "$RECOVERY_ROOT" ] && \
  [ "$(realpath -e -- "$REALM_RECOVERY_ROOT")" = "$REALM_RECOVERY_ROOT" ] && \
  [ "$(realpath -e -- "$REALM_RECOVERY_ROOT/.generations")" = "$REALM_RECOVERY_ROOT/.generations" ] \
  || { echo "BLOCKED: recovery generation root changed identity during setup" >&2; exit 1; }
exec 9>"$REALM_RECOVERY_ROOT/.backup.lock"
flock -w 60 9 || { echo "BLOCKED: another $ENVIRONMENT recovery-set build holds the lock" >&2; exit 75; }
WORK=$(mktemp -d "$REALM_RECOVERY_ROOT/.incoming.XXXXXX")
SET_STAGE="$WORK/set"
mkdir -p "$SET_STAGE"
PGPASSFILE="$WORK/pgpass-$KINGDOM"
say() { printf '%s %s\n' "$(date -Is)" "$*" | tee -a "$LEDGER"; }

outcome=failed
detail="backup exited before one complete recovery set was verified"
facts='{}'
cleanup() {
  local rc=$?
  if [ -e "$PGPASSFILE" ]; then : >"$PGPASSFILE"; rm -f -- "$PGPASSFILE"; fi
  rm -rf -- "$WORK"
  if ! systema_status_write "backup-$KINGDOM" "$outcome" "$detail" "$facts"; then
    echo "BLOCKED: could not persist the $ENVIRONMENT backup status receipt" >&2
    rc=1
  elif ! fsync_file_and_parent \
      "${SYSTEMA_OPS_STATUS_DIR:-/var/backups/systema/status}/backup-$KINGDOM.json"; then
    echo "BLOCKED: could not durably synchronize the $ENVIRONMENT backup status receipt" >&2
    rc=1
  fi
  trap - EXIT
  exit "$rc"
}
trap cleanup EXIT

make_pgpass() {
  local credential=$1 target=$2 host=$3 port=$4 database=$5 user=$6 password
  password=$(awk '
    NR == 1 {
      if (length($0) == 0 || index($0, "\r") != 0) exit 1
      password = $0
      next
    }
    { exit 1 }
    END { if (NR != 1) exit 1; printf "%s", password }
  ' "$credential") || return 1
  password=${password//\\/\\\\}
  password=${password//:/\\:}
  printf '%s:%s:%s:%s:%s\n' "$host" "$port" "$database" "$user" "$password" >"$target"
  password=""; unset password
  chmod 0600 "$target"
}
make_pgpass "$DB_PASSWORD_FILE" "$PGPASSFILE" "$PG_HOST" "$PG_PORT" "$PG_DATABASE" "$PG_USER" \
  || { echo "BLOCKED: $ENVIRONMENT backup credential must be exactly one non-empty line" >&2; exit 1; }

record_contains_cursor() {
  local record=$1 cursor=$2 seq hash line
  seq=$(jq -er '.seq | select(type == "number" and . >= 0 and floor == .)' <<<"$cursor") || return 1
  hash=$(jq -er '.eventHash | select(test("^[0-9a-f]{64}$"))' <<<"$cursor") || return 1
  line=$(sed -n "$((seq + 1))p" "$record") || return 1
  jq -e --argjson seq "$seq" --arg hash "$hash" '.seq == $seq and .hash == $hash' \
    <<<"$line" >/dev/null
}

make_package_manifest() {
  local directory=$1
  validate_package_tree "$directory" \
    || { echo "BLOCKED: package tree contains a special file or unsafe filename" >&2; return 1; }
  (
    cd "$directory"
    find -P . -type f ! -name SHA256SUMS -printf '%P\n' | LC_ALL=C sort |
      while IFS= read -r item; do sha256sum -- "$item"; done
  ) >"$directory/SHA256SUMS"
  verify_package_manifest "$directory"
}

verify_package_manifest() {
  local directory=$1 actual listed
  [ -d "$directory" ] && [ ! -L "$directory" ] && [ -s "$directory/SHA256SUMS" ] || return 1
  validate_package_tree "$directory" || return 1
  systema_verify_manifest "$(realpath -e -- "$directory")" SHA256SUMS || return 1
  actual=$(cd "$directory" && find -P . -type f ! -name SHA256SUMS -printf '%P\n' | LC_ALL=C sort) || return 1
  listed=$(while IFS= read -r line || [ -n "$line" ]; do printf '%s\n' "${line:66}"; done \
    <"$directory/SHA256SUMS" | LC_ALL=C sort) || return 1
  [ "$actual" = "$listed" ]
}

snapshot_record() {
  local kingdom=$1 src=$2 staged="$WORK/record-$1"
  validate_package_tree "$src" || {
    say "record($kingdom) FAILED — source contains a link, special file, or unsafe filename"
    return 1
  }
  [ -s "$src/events.jsonl" ] && [ -s "$src/genesis-state.json" ] || {
    say "record($kingdom) FAILED — events.jsonl or genesis-state.json is absent"
    return 1
  }
  if grep -qm1 '"protocol"[[:space:]]*:[[:space:]]*2' "$src/events.jsonl" && [ ! -s "$src/v2-decisions.jsonl" ]; then
    say "record($kingdom) FAILED — v2 facts exist without the recovery journal"
    return 1
  fi

  local attempt before after before_seq before_hash after_seq after_hash before_decisions after_decisions
  for attempt in 1 2 3; do
    rm -rf -- "$staged"
    mkdir -p "$staged"
    before=$(tail -n 1 "$src/events.jsonl" 2>/dev/null || true)
    before_seq=$(jq -Rer 'fromjson | .seq | select(type == "number" and . >= 0 and floor == .)' <<<"$before" 2>/dev/null || true)
    before_hash=$(jq -Rer 'fromjson | .hash | select(type == "string")' <<<"$before" 2>/dev/null || true)
    [ -n "$before_seq" ] && [ -n "$before_hash" ] || continue
    before_decisions=$(if [ -f "$src/v2-decisions.jsonl" ]; then sha256sum "$src/v2-decisions.jsonl" | awk '{print $1}'; else printf absent; fi)

    cp --reflink=auto "$src/events.jsonl" "$src/genesis-state.json" "$staged/" || continue
    local file
    for file in v2-decisions.jsonl v1-handoff-checkpoint.json v2-recovery-checkpoint.json coin-assay-checkpoint.json; do
      [ ! -f "$src/$file" ] || cp --reflink=auto "$src/$file" "$staged/$file" || continue 2
    done
    [ ! -d "$src/checkpoints" ] || copy_plain_tree "$src/checkpoints" "$staged/checkpoints" || continue
    if ! validate_package_tree "$staged"; then
      say "record($kingdom) FAILED — snapshot contains a special file or unsafe filename"
      return 1
    fi

    after=$(tail -n 1 "$src/events.jsonl" 2>/dev/null || true)
    after_seq=$(jq -Rer 'fromjson | .seq | select(type == "number" and . >= 0 and floor == .)' <<<"$after" 2>/dev/null || true)
    after_hash=$(jq -Rer 'fromjson | .hash | select(type == "string")' <<<"$after" 2>/dev/null || true)
    after_decisions=$(if [ -f "$src/v2-decisions.jsonl" ]; then sha256sum "$src/v2-decisions.jsonl" | awk '{print $1}'; else printf absent; fi)
    if [ "$before_seq" != "$after_seq" ] || [ "$before_hash" != "$after_hash" ] || [ "$before_decisions" != "$after_decisions" ]; then
      say "record($kingdom) source advanced during snapshot attempt $attempt"
      continue
    fi
    (cd "$ROOT" && "$ROOT/node_modules/.bin/tsx" tools/systema-verify.ts "$staged" --no-chain >/dev/null 2>&1) || {
      say "record($kingdom) snapshot attempt $attempt did not fold cleanly"
      continue
    }

    events_sha=$(sha256sum "$staged/events.jsonl" | awk '{print $1}')
    decisions_sha=$(if [ -f "$staged/v2-decisions.jsonl" ]; then sha256sum "$staged/v2-decisions.jsonl" | awk '{print $1}'; else printf absent; fi)
    jq -n --arg kingdom "$kingdom" --argjson seq "$after_seq" --arg hash "$after_hash" \
      --arg events "$events_sha" --arg decisions "$decisions_sha" --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" '{
        schema:"systema.record-backup.v1", kingdom:$kingdom, takenAt:$at,
        head:{seq:$seq,hash:$hash}, eventsSha256:$events,
        v2DecisionsSha256:(if $decisions == "absent" then null else $decisions end)
      }' >"$staged/BACKUP.json"
    make_package_manifest "$staged"
    archive="$SET_STAGE/record-$kingdom.tar.gz"
    tar -C "$staged" -czf "$archive" .
    tar -tzf "$archive" >/dev/null
    gzip -t "$archive"
    say "record($kingdom) OK seq=$after_seq"
    return 0
  done
  say "record($kingdom) FAILED — no stable verified cut after three attempts"
  return 1
}

failed=0
completed=0

snapshot_postgres_and_record() {
  local environment=$1 kingdom=$2 record_root=$3 host=$4 port=$5 user=$6 database=$7 pgpass=$8
  local pg_stage="$WORK/postgres-$kingdom" pg_dump url row marker snapshot_id seq event_hash
  local observed_database postmaster_epoch extra database_instance cursor pg_sha archive
  local snapshot_read_fd snapshot_write_fd snapshot_pid dump_ok=0 session_ok=0
  mkdir -p "$pg_stage"
  pg_dump="$pg_stage/database.sql.gz"
  url="postgresql://$user@$host:$port/$database"

  # Export one MVCC snapshot and keep its read-only transaction open while pg_dump imports it.
  # The cursor queried in that same snapshot is therefore the exact cursor contained by the dump,
  # rather than an unsafe before/after guess around a moving database.
  coproc SYSTEMA_DB_SNAPSHOT {
    PGPASSFILE="$pgpass" "$PSQL_BIN" -X -q -A -t -F $'\t' -v ON_ERROR_STOP=1 \
      --dbname "$url"
  }
  snapshot_read_fd=${SYSTEMA_DB_SNAPSHOT[0]}
  snapshot_write_fd=${SYSTEMA_DB_SNAPSHOT[1]}
  snapshot_pid=$SYSTEMA_DB_SNAPSHOT_PID
  printf '%s\n' \
    'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;' \
    "SELECT 'SYSTEMA_SNAPSHOT', pg_export_snapshot(), seq::text, event_hash, current_database(), extract(epoch FROM pg_postmaster_start_time())::text FROM public.projection_cursor WHERE name = 'canonical';" \
    >&"$snapshot_write_fd"
  row=""
  IFS= read -r row <&"$snapshot_read_fd" || true
  IFS=$'\t' read -r marker snapshot_id seq event_hash observed_database postmaster_epoch extra <<<"$row"
  if [ "$marker" = SYSTEMA_SNAPSHOT ] && \
     [[ "$snapshot_id" =~ ^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{8}-[1-9][0-9]*$ ]] && \
     [[ "$seq" =~ ^(0|[1-9][0-9]*)$ ]] && [[ "$event_hash" =~ ^[0-9a-f]{64}$ ]] && \
     [ "$observed_database" = "$database" ] && [[ "$postmaster_epoch" =~ ^[0-9]+([.][0-9]+)?$ ]] && \
     [ -z "$extra" ]; then
    if PGPASSFILE="$pgpass" "$PG_DUMP_BIN" --no-owner --no-privileges --format=plain \
         --snapshot="$snapshot_id" --dbname "$url" | gzip -9 >"$pg_dump" && \
       gzip -t "$pg_dump" && [ "$(gzip -cd "$pg_dump" | wc -c)" -gt 1024 ]; then
      dump_ok=1
    fi
  fi
  if [ "$dump_ok" = 1 ]; then
    printf 'COMMIT;\n\\q\n' >&"$snapshot_write_fd" || true
  else
    printf 'ROLLBACK;\n\\q\n' >&"$snapshot_write_fd" || true
  fi
  exec {snapshot_write_fd}>&-
  exec {snapshot_read_fd}<&-
  if wait "$snapshot_pid"; then session_ok=1; fi
  if [ "$dump_ok" != 1 ] || [ "$session_ok" != 1 ]; then
    say "postgres($kingdom) FAILED — exported-snapshot pg_dump pipeline or gzip validation failed"
    return 1
  fi

  database_instance=$(printf 'systema.database-instance.v1\0%s\0%s' \
    "$observed_database" "$postmaster_epoch" | sha256sum | awk '{print $1}')
  [[ "$database_instance" =~ ^[0-9a-f]{64}$ ]] || return 1
  cursor=$(jq -cn --argjson seq "$seq" --arg hash "$event_hash" \
    '{seq:$seq,eventHash:$hash}')

  # A realm's record may legitimately advance after pg_dump. Its immutable archive must contain
  # and authenticate the dump's exact prefix cursor; equality with the later archive head is not
  # required and would turn healthy moving systems red.
  snapshot_record "$kingdom" "$record_root" || return 1
  if ! record_contains_cursor "$WORK/record-$kingdom/events.jsonl" "$cursor"; then
    say "postgres($kingdom) FAILED — exact dump cursor is absent from its matching record archive"
    return 1
  fi
  pg_sha=$(sha256sum "$pg_dump" | awk '{print $1}')
  jq -n --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --arg sha "$pg_sha" \
    --arg environment "$environment" --arg database "$database" \
    --arg databaseInstance "$database_instance" --argjson cursor "$cursor" '{
      schema:"systema.postgres-backup.v2",takenAt:$at,environment:$environment,
      database:$database,databaseInstance:$databaseInstance,dumpSha256:$sha,cursor:$cursor
    }' >"$pg_stage/BACKUP.json"
  make_package_manifest "$pg_stage"
  archive="$SET_STAGE/postgres-$kingdom.tar.gz"
  tar -C "$pg_stage" -czf "$archive" .
  tar -tzf "$archive" >/dev/null
  gzip -t "$archive"
  say "postgres($kingdom) OK — exact snapshot cursor seq=$seq is contained by its realm record"
}

if snapshot_postgres_and_record "$ENVIRONMENT" "$KINGDOM" "$RECORD_ROOT" \
  "$PG_HOST" "$PG_PORT" "$PG_USER" "$PG_DATABASE" "$PGPASSFILE"; then
  completed=$((completed + 2))
else
  failed=$((failed + 2))
fi

chain_stage="$WORK/chain"
mkdir -p "$chain_stage"
chain_result=""
if chain_result=$(SYSTEMA_CHAIN_SOURCE="$CHAIN_DATABASE" SYSTEMA_CHAIN_TARGET="$chain_stage/chain.db" \
  SYSTEMA_CHAIN_EXPECTED_GENESIS="$CHAIN_GENESIS_HASH" \
  "$PYTHON_BIN" - <<'PY'
import json
import os
import pathlib
import sqlite3
import urllib.parse

source = pathlib.Path(os.environ["SYSTEMA_CHAIN_SOURCE"])
target = pathlib.Path(os.environ["SYSTEMA_CHAIN_TARGET"])
uri = "file:" + urllib.parse.quote(str(source), safe="/") + "?mode=ro"
with sqlite3.connect(uri, uri=True) as live, sqlite3.connect(target) as snapshot:
    live.backup(snapshot)
with sqlite3.connect("file:" + urllib.parse.quote(str(target), safe="/") + "?mode=ro", uri=True) as snapshot:
    integrity = snapshot.execute("PRAGMA integrity_check").fetchone()[0]
    tables = snapshot.execute("SELECT count(*) FROM sqlite_master WHERE type='table'").fetchone()[0]
    genesis = snapshot.execute("SELECT idx, hash FROM blocks ORDER BY idx LIMIT 1").fetchone()
    head = snapshot.execute("SELECT idx, hash FROM blocks ORDER BY idx DESC LIMIT 1").fetchone()
size = target.stat().st_size
expected_genesis = os.environ["SYSTEMA_CHAIN_EXPECTED_GENESIS"]
if (integrity != "ok" or tables < 1 or not genesis or not head or genesis[0] != 0 or
        genesis[1] != expected_genesis or head[0] < genesis[0] or size < 1):
    raise SystemExit("snapshot validation failed")
print(json.dumps({
    "integrity": integrity, "tables": tables, "height": head[0], "bytes": size,
    "genesis": {"idx": genesis[0], "hash": genesis[1]},
    "head": {"idx": head[0], "hash": head[1]},
}, separators=(",", ":")))
PY
) && jq -e --arg genesis "$CHAIN_GENESIS_HASH" '
  .integrity == "ok" and .tables >= 1 and .height >= 0 and .bytes > 0 and
  .genesis == {idx:0,hash:$genesis} and .head.idx == .height and
  (.head.hash | test("^[0-9a-f]{64}$"))
' <<<"$chain_result" >/dev/null && \
   [ -s "$chain_stage/chain.db" ]; then
  chain_sha=$(sha256sum "$chain_stage/chain.db" | awk '{print $1}')
  jq -n --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --arg sha "$chain_sha" \
    --arg environment "$ENVIRONMENT" --arg kingdom "$KINGDOM" --argjson validation "$chain_result" \
    '{schema:"systema.chain-backup.v3",takenAt:$at,environment:$environment,kingdom:$kingdom,
      databaseSha256:$sha,validation:$validation}' >"$chain_stage/BACKUP.json"
  make_package_manifest "$chain_stage"
  tar -C "$chain_stage" -czf "$SET_STAGE/chain-$KINGDOM.tar.gz" .
  tar -tzf "$SET_STAGE/chain-$KINGDOM.tar.gz" >/dev/null
  gzip -t "$SET_STAGE/chain-$KINGDOM.tar.gz"
  say "chain($KINGDOM) OK height=$(jq -r .height <<<"$chain_result")"
  completed=$((completed + 1))
else
  say "chain FAILED — consistent snapshot, copy, or integrity validation failed"
  failed=$((failed + 1))
fi

if [ "$ENVIRONMENT" = production ]; then
  if [ -s "$OFFICE_BUNDLE" ] && [ "$(stat -c %s "$OFFICE_BUNDLE")" -gt 32 ] && \
     [ "$(od -An -tx1 -N8 "$OFFICE_BUNDLE" | tr -d ' \n')" = 53616c7465645f5f ]; then
    cp --reflink=auto "$OFFICE_BUNDLE" "$SET_STAGE/office-keys-prod.enc"
    cmp -s "$OFFICE_BUNDLE" "$SET_STAGE/office-keys-prod.enc"
    say "encrypted global-production office-key recovery bundle OK"
    completed=$((completed + 1))
  else
    say "encrypted office-key recovery bundle FAILED — missing or not an OpenSSL salted envelope"
    failed=$((failed + 1))
  fi
fi

facts=$(jq -n --arg environment "$ENVIRONMENT" --argjson completed "$completed" \
  --argjson failed "$failed" --argjson required "$required_components" \
  '{environment:$environment,completedComponents:$completed,failedComponents:$failed,
    requiredComponents:$required,recoverySetPromoted:false}')
if [ "$failed" -ne 0 ] || [ "$completed" -ne "$required_components" ]; then
  detail="$ENVIRONMENT recovery set failed ($completed/$required_components components); no set was promoted or pruned"
  logger -p daemon.err -t systema-backup "$detail"
  exit 1
fi

required_files=("record-$KINGDOM.tar.gz" "postgres-$KINGDOM.tar.gz" "chain-$KINGDOM.tar.gz")
[ "$ENVIRONMENT" != production ] || required_files+=(office-keys-prod.enc)
for required in "${required_files[@]}"; do
  [ -s "$SET_STAGE/$required" ] || { echo "BLOCKED: complete-set invariant lost: $required" >&2; exit 1; }
done
components=$(printf '%s\n' "${required_files[@]}" | jq -Rsc 'split("\n")[:-1]')
if [ "$ENVIRONMENT" = production ]; then
  external_capabilities='["chainkey-master-prod","office-key-password-prod"]'
  office_scope='"global-production"'
else
  external_capabilities='["chainkey-master-staging"]'
  office_scope=null
fi
jq -n --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --arg date "$DATE" \
  --arg release "${SYSTEMA_RELEASE_ID:?SYSTEMA_RELEASE_ID is required}" \
  --arg environment "$ENVIRONMENT" --arg kingdom "$KINGDOM" \
  --argjson components "$components" --argjson externalCapabilities "$external_capabilities" \
  --argjson officeKeyScope "$office_scope" \
  --argjson recordHead "$(jq -c .head "$WORK/record-$KINGDOM/BACKUP.json")" \
  --argjson postgresSnapshot "$(jq -c '{databaseInstance,cursor}' "$WORK/postgres-$KINGDOM/BACKUP.json")" \
  --argjson chainSnapshot "$(jq -c '.validation | {genesis,head}' "$WORK/chain/BACKUP.json")" '{
    schema:"systema.recovery-set.v3",environment:$environment,kingdom:$kingdom,
    takenAt:$at,backupDate:$date,releaseId:$release,components:$components,
    externalCapabilities:$externalCapabilities,officeKeyScope:$officeKeyScope,
    recordHead:$recordHead,postgresSnapshot:$postgresSnapshot,chainSnapshot:$chainSnapshot
  }' >"$SET_STAGE/RECOVERY.json"
make_package_manifest "$SET_STAGE"
actual=$(cd "$SET_STAGE" && find -P . -type f ! -name SHA256SUMS -printf '%P\n' | LC_ALL=C sort)
listed=$(while IFS= read -r line || [ -n "$line" ]; do printf '%s\n' "${line:66}"; done <"$SET_STAGE/SHA256SUMS" | LC_ALL=C sort)
[ "$actual" = "$listed" ] || { echo "BLOCKED: recovery-set manifest is not exhaustive" >&2; exit 1; }
generation=$(sha256sum "$SET_STAGE/SHA256SUMS" | awk '{print $1}')
final="$REALM_RECOVERY_ROOT/.generations/$generation"
if [ -e "$final" ]; then
  [ ! -L "$final" ] && verify_package_manifest "$final" && \
    cmp -s "$SET_STAGE/SHA256SUMS" "$final/SHA256SUMS" \
    || { echo "BLOCKED: existing recovery generation contains different or invalid bytes" >&2; exit 1; }
  rm -rf -- "$SET_STAGE"
else
  mv -- "$SET_STAGE" "$final"
fi
# Keep the incoming tree writable until its same-filesystem atomic rename has completed. This also
# lets the failure trap remove an unpromoted generation cleanly. The selected immutable generation
# is locked down before its final checksum verification and before the current pointer can move.
find "$final" -type f -exec chmod 00440 {} +
find "$final" -type d -exec chmod 00550 {} +
verify_package_manifest "$final" \
  || { echo "BLOCKED: promoted recovery generation is incomplete or checksum-invalid" >&2; exit 1; }
# Namespace-atomic rename is not a power-loss guarantee. Synchronize every immutable artifact and
# its generation directory before allowing the durable current pointer to name the generation.
fsync_tree "$final" \
  || { echo "BLOCKED: promoted recovery generation could not be durably synchronized" >&2; exit 1; }
fsync_directory "$REALM_RECOVERY_ROOT/.generations" \
  || { echo "BLOCKED: recovery generation namespace could not be durably synchronized" >&2; exit 1; }
next="$REALM_RECOVERY_ROOT/.current.next.$$"
ln -s ".generations/$generation" "$next"
mv -Tf -- "$next" "$REALM_RECOVERY_ROOT/current"
[ "$(realpath -e -- "$REALM_RECOVERY_ROOT/current")" = "$(realpath -e -- "$final")" ] \
  || { echo "BLOCKED: promoted recovery pointer does not resolve to selected generation" >&2; exit 1; }
fsync_directory "$REALM_RECOVERY_ROOT" \
  || { echo "BLOCKED: recovery current pointer could not be durably synchronized" >&2; exit 1; }

mapfile -t generations < <(find "$REALM_RECOVERY_ROOT/.generations" -mindepth 1 -maxdepth 1 -type d \
  -printf '%T@ %p\n' | LC_ALL=C sort -nr | sed 's/^[^ ]* //')
for ((i=KEEP; i<${#generations[@]}; i++)); do
  if [ "$(realpath -e -- "${generations[$i]}")" != "$(realpath -e -- "$REALM_RECOVERY_ROOT/current")" ]; then
    chmod -R u+w -- "${generations[$i]}"
    rm -rf -- "${generations[$i]}"
  fi
done
fsync_directory "$REALM_RECOVERY_ROOT/.generations" \
  || { echo "BLOCKED: pruned recovery generation namespace could not be durably synchronized" >&2; exit 1; }

facts=$(jq -n --arg environment "$ENVIRONMENT" --arg generation "$generation" \
  --argjson completed "$completed" --argjson required "$required_components" \
  '{environment:$environment,completedComponents:$completed,failedComponents:0,
    requiredComponents:$required,recoverySetPromoted:true,generation:$generation}')
outcome=ok
detail="one checksum-bound $ENVIRONMENT recovery set was atomically promoted"
say "$ENVIRONMENT recovery set $generation promoted; only prior $ENVIRONMENT generations were pruned"
