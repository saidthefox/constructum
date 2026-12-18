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
# Restore one realm from its independently promoted checksum-bound recovery generation into isolated throwaway
# stores and prove exact record/projection parity. Full mode exercises only that realm's database
# envelope capability; the global production office bundle is deliberately production-only.
set -Eeuo pipefail
umask 077

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
# shellcheck source=tools/ops/lib/release-gate.sh
. "$ROOT/tools/ops/lib/release-gate.sh"
# shellcheck source=tools/ops/lib/status.sh
. "$ROOT/tools/ops/lib/status.sh"
systema_require_immutable_release "$ROOT"
# tsx resolves the application's "@/" import alias from the working directory's tsconfig.json, and
# systemd starts every unit in /. Run from the sealed release root.
cd "$ROOT"

[ "${1:-}" = --environment ] && [ -n "${2:-}" ] \
  || { echo "usage: $0 --environment production|staging [--data-only]" >&2; exit 64; }
ENVIRONMENT=$2
shift 2
case "$ENVIRONMENT" in
  production)
    KINGDOM=prod
    BEDROCK_MANIFEST="$ROOT/records/systema-bedrock-provenance-v1.json"
    CHAIN_GENESIS_HASH=${SYSTEMA_PROD_CHAIN_GENESIS_HASH:?SYSTEMA_PROD_CHAIN_GENESIS_HASH is required}
    CHAIN_AMENDMENT_5_HEIGHT=${SYSTEMA_PROD_CHAIN_AMENDMENT_5_HEIGHT:?SYSTEMA_PROD_CHAIN_AMENDMENT_5_HEIGHT is required}
    CHAIN_AMENDMENT_2_HEIGHT=${SYSTEMA_PROD_CHAIN_AMENDMENT_2_HEIGHT:?SYSTEMA_PROD_CHAIN_AMENDMENT_2_HEIGHT is required}
    ;;
  staging)
    KINGDOM=staging
    BEDROCK_MANIFEST="$ROOT/records/systema-staging-bedrock-provenance-v1.json"
    CHAIN_GENESIS_HASH=${SYSTEMA_STAGING_CHAIN_GENESIS_HASH:?SYSTEMA_STAGING_CHAIN_GENESIS_HASH is required}
    CHAIN_AMENDMENT_5_HEIGHT=${SYSTEMA_STAGING_CHAIN_AMENDMENT_5_HEIGHT:?SYSTEMA_STAGING_CHAIN_AMENDMENT_5_HEIGHT is required}
    CHAIN_AMENDMENT_2_HEIGHT=${SYSTEMA_STAGING_CHAIN_AMENDMENT_2_HEIGHT:?SYSTEMA_STAGING_CHAIN_AMENDMENT_2_HEIGHT is required}
    ;;
  *) echo "usage: $0 --environment production|staging [--data-only]" >&2; exit 64 ;;
esac
for height in "$CHAIN_AMENDMENT_5_HEIGHT" "$CHAIN_AMENDMENT_2_HEIGHT"; do
  [[ "$height" =~ ^(0|[1-9][0-9]*)$ ]] \
    || { echo "BLOCKED: $ENVIRONMENT Chain amendment heights must be canonical integers" >&2; exit 64; }
done
[[ "$CHAIN_GENESIS_HASH" =~ ^[0-9a-f]{64}$ ]] \
  || { echo "BLOCKED: $ENVIRONMENT Chain genesis identity must be one lowercase SHA-256" >&2; exit 64; }
MODE=full
case "${1:-}" in
  "") ;;
  --data-only) MODE=data; shift ;;
  *) echo "usage: $0 --environment production|staging [--data-only]" >&2; exit 64 ;;
esac
[ "$#" -eq 0 ] || { echo "usage: $0 --environment production|staging [--data-only]" >&2; exit 64; }

RECOVERY_ROOT=${SYSTEMA_RECOVERY_SET_ROOT:?SYSTEMA_RECOVERY_SET_ROOT is required}
REPLICA_ROOT=${SYSTEMA_REPLICA_ROOT:?SYSTEMA_REPLICA_ROOT is required}
SCRATCH_PARENT=${SYSTEMA_RESTORE_SCRATCH_ROOT:?SYSTEMA_RESTORE_SCRATCH_ROOT is required}
CONTAINER_BIN=${SYSTEMA_ROOTLESS_CONTAINER_BIN:?SYSTEMA_ROOTLESS_CONTAINER_BIN is required}
PYTHON_BIN=${SYSTEMA_PYTHON3_BIN:?SYSTEMA_PYTHON3_BIN is required}
OPENSSL_BIN=${SYSTEMA_OPENSSL_BIN:-}
STACK_MANIFEST=${SYSTEMA_STACK_RELEASE_MANIFEST:?SYSTEMA_STACK_RELEASE_MANIFEST is required}
POSTGRES_UID=${SYSTEMA_POSTGRES_DRILL_UID:-}
POSTGRES_GID=${SYSTEMA_POSTGRES_DRILL_GID:-}
CREDENTIAL_ROOT=${CREDENTIALS_DIRECTORY:-}
CHAINKEY_FILE=${SYSTEMA_CHAINKEY_MASTER_KEY_FILE:-${CREDENTIAL_ROOT:+$CREDENTIAL_ROOT/chainkey-master-$KINGDOM}}
KEY_PASSWORD_FILE=${SYSTEMA_OFFICE_KEY_PASSWORD_FILE:-${CREDENTIAL_ROOT:+$CREDENTIAL_ROOT/office-key-password-prod}}
EXPECTED_OFFICES=${SYSTEMA_OFFICE_KEY_FINGERPRINTS:-}
KEYITER=${SYSTEMA_OFFICE_KEY_ITERATIONS:-600000}
[[ "$KEYITER" =~ ^[1-9][0-9]*$ ]] || { echo "BLOCKED: invalid office-key iteration count" >&2; exit 64; }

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

RECOVERY_ROOT=$(canonical_directory_path "$RECOVERY_ROOT" "recovery root") || exit 64
REPLICA_ROOT=$(canonical_directory_path "$REPLICA_ROOT" "replica root") || exit 64
SCRATCH_PARENT=$(canonical_directory_path "$SCRATCH_PARENT" "restore scratch parent") || exit 64
systema_require_pinned_executable "$CONTAINER_BIN" "${SYSTEMA_ROOTLESS_CONTAINER_SHA256:-}"
systema_require_pinned_executable "$PYTHON_BIN" "${SYSTEMA_PYTHON3_SHA256:-}"
if [ "$MODE" = full ] && [ "$ENVIRONMENT" = production ]; then
  [ -n "$OPENSSL_BIN" ] || { echo "BLOCKED: SYSTEMA_OPENSSL_BIN is required for a full restore drill" >&2; exit 1; }
  systema_require_pinned_executable "$OPENSSL_BIN" "${SYSTEMA_OPENSSL_SHA256:-}"
fi
unset CONTAINER_HOST DOCKER_HOST PODMAN_HOST
rootless=$("$CONTAINER_BIN" info --format json 2>/dev/null | jq -er \
  '.host.security.rootless | select(. == true)' 2>/dev/null || true)
[ "$rootless" = true ] \
  || { echo "BLOCKED: restore drills require a local rootless container engine" >&2; exit 1; }
STACK_MANIFEST=$(realpath -e -- "$STACK_MANIFEST" 2>/dev/null || true)
[ -n "$STACK_MANIFEST" ] && [ -f "$STACK_MANIFEST" ] && [ ! -L "$STACK_MANIFEST" ] \
  || { echo "BLOCKED: selected immutable stack manifest is unavailable" >&2; exit 1; }
if [ -n "${SYSTEMA_STACK_RELEASE_ID:-}" ]; then
  [ "$(sha256sum "$STACK_MANIFEST" | awk '{print $1}')" = "$SYSTEMA_STACK_RELEASE_ID" ] \
    || { echo "BLOCKED: selected stack manifest bytes do not match their activated identity" >&2; exit 1; }
fi
image_ref() {
  jq -er --arg environment "$ENVIRONMENT" --arg component "$1" '
    if .schema == "systema.stack-release.v2" and (.scope == "both" or
       (.scope == "production" and $environment == "production"))
    then .components[$component].images[$environment] |
      select((keys | sort) == ["digest","repository"]) |
      select(.repository | type == "string" and length > 0) |
      select(.digest | test("^sha256:[0-9a-f]{64}$")) |
      "\(.repository)@\(.digest)"
    else error("wrong stack scope") end
  ' "$STACK_MANIFEST" 2>/dev/null
}
CONSTRUCTUM_IMAGE=$(image_ref constructum) \
  || { echo "BLOCKED: stack manifest has no exact $ENVIRONMENT Constructum image" >&2; exit 1; }
CHAIN_IMAGE=$(image_ref chain) \
  || { echo "BLOCKED: stack manifest has no exact $ENVIRONMENT Chain image" >&2; exit 1; }
POSTGRES_IMAGE=$(image_ref postgres) \
  || { echo "BLOCKED: stack manifest has no exact $ENVIRONMENT Postgres image" >&2; exit 1; }
[[ "$CONSTRUCTUM_IMAGE" =~ @sha256:[0-9a-f]{64}$ ]] \
  || { echo "BLOCKED: stack-selected Constructum drill image is not immutable" >&2; exit 1; }
[[ "$CHAIN_IMAGE" =~ @sha256:[0-9a-f]{64}$ ]] \
  || { echo "BLOCKED: stack-selected Chain drill image is not immutable" >&2; exit 1; }
[[ "$POSTGRES_IMAGE" =~ @sha256:[0-9a-f]{64}$ ]] \
  || { echo "BLOCKED: stack-selected Postgres drill image is not immutable" >&2; exit 1; }
[[ "$POSTGRES_UID" =~ ^[1-9][0-9]*$ ]] && [[ "$POSTGRES_GID" =~ ^[1-9][0-9]*$ ]] \
  || { echo "BLOCKED: pinned Postgres drill image UID/GID must be configured" >&2; exit 1; }
case "$SCRATCH_PARENT" in /|/var|/var/lib|/var/lib/systema|/var/lib/systema/scratch|/tmp) echo "BLOCKED: restore scratch parent is too broad" >&2; exit 64 ;; esac
mkdir -p "$SCRATCH_PARENT"
[ "$(realpath -e -- "$SCRATCH_PARENT")" = "$SCRATCH_PARENT" ] \
  || { echo "BLOCKED: restore scratch parent changed identity during setup" >&2; exit 1; }
SCRATCH_ROOT=$(mktemp -d "$SCRATCH_PARENT/drill.XXXXXX")
SCRATCH="$SCRATCH_ROOT/live-stores"
mkdir -p "$SCRATCH"

suffix="$$-$(date +%s)"
CHAIN_CONTAINER="systema-drill-chain-$suffix"
PG_CONTAINER="systema-drill-pg-$suffix"
CATCHUP_CONTAINER="systema-drill-catchup-$suffix"
CHECK_NAME=restore-$MODE-$KINGDOM
outcome=failed
detail="restore drill exited before every required check completed"
facts='{}'
projection_facts='null'
projection_receipt_sha256=''
PG_PARITY_RESULT=''
recovered_projection_facts='null'
recovered_projection_receipt_sha256=''
PG_RECOVERED_PARITY_RESULT=''
recovery_generation=''
recovery_manifest_sha256=''
FAIL=0
checks=0
say() { printf '%s %s\n' "$(date -Is)" "$*"; }
safe_credential() {
  local path=$1 mode resolved
  [[ "$path" =~ ^/[A-Za-z0-9._/-]+$ ]] || return 1
  resolved=$(realpath -e -- "$path" 2>/dev/null) || return 1
  [ "$resolved" = "$path" ] && [ -f "$path" ] && [ ! -L "$path" ] && [ -r "$path" ] || return 1
  mode=$(credential_effective_mode "$path") || return 1
  case "$mode" in 400|600) return 0 ;; *) return 1 ;; esac
}
cleanup() {
  local rc=$?
  "$CONTAINER_BIN" rm -f "$CHAIN_CONTAINER" "$PG_CONTAINER" "$CATCHUP_CONTAINER" >/dev/null 2>&1 || true
  rm -rf -- "$SCRATCH_ROOT"
  if ! systema_status_write "$CHECK_NAME" "$outcome" "$detail" "$facts"; then
    echo "BLOCKED: restore drill could not persist its final status receipt" >&2
    [ "$rc" -ne 0 ] || rc=1
  fi
  trap - EXIT
  exit "$rc"
}
trap cleanup EXIT

extract_package() {
  local archive=$1 target=$2 schema=$3
  local actual listed
  [ -s "$archive" ] || return 1
  tar -tzf "$archive" >/dev/null || return 1
  # Reject traversal, links, devices, duplicate names, and checksum-hostile filenames before tar
  # writes anything. Post-extraction link checks alone are too late: a crafted archive can place a
  # link first and then write through it.
  "$PYTHON_BIN" - "$archive" <<'PY' || return 1
import pathlib, re, sys, tarfile
seen = set()
with tarfile.open(sys.argv[1], "r:gz") as archive:
    for item in archive.getmembers():
        name = item.name
        path = pathlib.PurePosixPath(name)
        if (not name or path.is_absolute() or ".." in path.parts or "\\" in name or
                "\n" in name or "\r" in name or name in seen or
                re.fullmatch(r"[A-Za-z0-9._/-]+", name) is None or
                not (item.isfile() or item.isdir())):
            raise SystemExit(1)
        seen.add(name)
PY
  mkdir -p "$target"
  tar --no-same-owner --no-same-permissions --no-overwrite-dir -xzf "$archive" -C "$target" || return 1
  if find -P "$target" ! -type d ! -type f -print -quit | grep -q .; then return 1; fi
  [ -s "$target/BACKUP.json" ] && [ -s "$target/SHA256SUMS" ] || return 1
  systema_verify_manifest "$(realpath -e -- "$target")" SHA256SUMS || return 1
  actual=$(cd "$target" && find -P . -type f ! -path './SHA256SUMS' -printf '%P\n' | LC_ALL=C sort) || return 1
  listed=$(while IFS= read -r line || [ -n "$line" ]; do printf '%s\n' "${line:66}"; done <"$target/SHA256SUMS" | LC_ALL=C sort) || return 1
  [ "$actual" = "$listed" ] || return 1
  jq -e --arg schema "$schema" '.schema == $schema' "$target/BACKUP.json" >/dev/null
}

validate_regular_tree() {
  local directory=$1 unsafe item relative component
  local -a components=()
  [ -d "$directory" ] && [ ! -L "$directory" ] || return 1
  unsafe=$(find -P "$directory" -mindepth 1 ! -type d ! -type f -print -quit) || return 1
  [ -z "$unsafe" ] || return 1
  while IFS= read -r -d '' item; do
    relative=${item#"$directory"/}
    [[ "$relative" =~ ^[A-Za-z0-9._/-]+$ ]] || return 1
    IFS=/ read -r -a components <<<"$relative"
    for component in "${components[@]}"; do
      [ -n "$component" ] && [ "$component" != . ] && [ "$component" != .. ] || return 1
    done
  done < <(find -P "$directory" -mindepth 1 -print0)
}

validate_record_package() {
  local directory=$1 kingdom=$2 expected_head=$3 events_sha decisions_json actual_head
  events_sha=$(sha256sum "$directory/events.jsonl" 2>/dev/null | awk '{print $1}') || return 1
  if [ -f "$directory/v2-decisions.jsonl" ]; then
    decisions_json=$(sha256sum "$directory/v2-decisions.jsonl" | awk '{print "\"" $1 "\""}') || return 1
  else
    decisions_json=null
  fi
  actual_head=$(tail -n 1 "$directory/events.jsonl" | jq -cer \
    '{seq:(.seq | select(type == "number" and . >= 0 and floor == .)),
      hash:(.hash | select(type == "string" and test("^[0-9a-f]{64}$")))}') || return 1
  jq -e --arg kingdom "$kingdom" --arg events "$events_sha" \
    --argjson decisions "$decisions_json" --argjson expectedHead "$expected_head" \
    --argjson actualHead "$actual_head" '
      (keys | sort) == (["eventsSha256","head","kingdom","schema","takenAt","v2DecisionsSha256"] | sort) and
      .schema == "systema.record-backup.v1" and .kingdom == $kingdom and
      (.takenAt | type == "string") and .eventsSha256 == $events and
      .v2DecisionsSha256 == $decisions and .head == $expectedHead and .head == $actualHead
    ' "$directory/BACKUP.json" >/dev/null
}

# Resolve every component through one atomic pointer. Independently choosing each newest archive
# can synthesize a recovery point that never existed and conceal a partial failed backup.
REALM_RECOVERY_ROOT="$RECOVERY_ROOT/$ENVIRONMENT"
generation_root=$(realpath -e -- "$REALM_RECOVERY_ROOT/.generations" 2>/dev/null || true)
RECOVERY_SET=$(realpath -e -- "$REALM_RECOVERY_ROOT/current" 2>/dev/null || true)
if [ "$ENVIRONMENT" = production ]; then
  expected_components='["chain-prod.tar.gz","office-keys-prod.enc","postgres-prod.tar.gz","record-prod.tar.gz"]'
  expected_capabilities='["chainkey-master-prod","office-key-password-prod"]'
  expected_office_scope='"global-production"'
else
  expected_components='["chain-staging.tar.gz","postgres-staging.tar.gz","record-staging.tar.gz"]'
  expected_capabilities='["chainkey-master-staging"]'
  expected_office_scope=null
fi
if [ -z "$generation_root" ] || [ "$generation_root" != "$REALM_RECOVERY_ROOT/.generations" ] || \
   [ -z "$RECOVERY_SET" ] || [[ "$RECOVERY_SET/" != "$generation_root/"* ]] || \
   [ ! -s "$RECOVERY_SET/RECOVERY.json" ] || [ ! -s "$RECOVERY_SET/SHA256SUMS" ] || \
   ! validate_regular_tree "$RECOVERY_SET" || \
   ! jq -e --arg release "$SYSTEMA_RELEASE_ID" --arg environment "$ENVIRONMENT" \
      --arg kingdom "$KINGDOM" --argjson components "$expected_components" \
      --argjson capabilities "$expected_capabilities" --argjson officeScope "$expected_office_scope" \
      --arg chainGenesis "$CHAIN_GENESIS_HASH" '
      .schema == "systema.recovery-set.v3" and .releaseId == $release and
      .environment == $environment and .kingdom == $kingdom and
      (keys | sort) == (["backupDate","components","environment","externalCapabilities","kingdom",
        "chainSnapshot","officeKeyScope","postgresSnapshot","recordHead","releaseId","schema","takenAt"] | sort) and
      (.components | sort) == ($components | sort) and
      (.externalCapabilities | sort) == ($capabilities | sort) and
      .officeKeyScope == $officeScope and
      (.recordHead | keys | sort) == ["hash","seq"] and
      (.recordHead.seq | type == "number" and . >= 0 and floor == .) and
      (.recordHead.hash | type == "string" and test("^[0-9a-f]{64}$")) and
      (.chainSnapshot | (keys | sort) == ["genesis","head"]) and
      (.chainSnapshot.genesis == {idx:0,hash:$chainGenesis}) and
      (.chainSnapshot.head.idx | type == "number" and . >= 0 and floor == .) and
      (.chainSnapshot.head.hash | type == "string" and test("^[0-9a-f]{64}$")) and
      (.postgresSnapshot | keys | sort) == ["cursor","databaseInstance"] and
      (.postgresSnapshot.databaseInstance | type == "string" and test("^[0-9a-f]{64}$")) and
      (.postgresSnapshot.cursor | keys | sort) == ["eventHash","seq"] and
      (.postgresSnapshot.cursor.seq | type == "number" and . >= 0 and floor == .) and
      (.postgresSnapshot.cursor.eventHash | type == "string" and test("^[0-9a-f]{64}$")) and
      .recordHead.seq >= .postgresSnapshot.cursor.seq' \
      "$RECOVERY_SET/RECOVERY.json" >/dev/null 2>&1 || \
   ! systema_verify_manifest "$RECOVERY_SET" SHA256SUMS; then
  echo "BLOCKED: current recovery generation is absent, escapes its root, or fails its complete-set manifest" >&2
  exit 1
fi
set_actual=$(cd "$RECOVERY_SET" && find -P . -type f ! -name SHA256SUMS -printf '%P\n' | LC_ALL=C sort)
set_listed=$(while IFS= read -r line || [ -n "$line" ]; do printf '%s\n' "${line:66}"; done <"$RECOVERY_SET/SHA256SUMS" | LC_ALL=C sort)
[ "$set_actual" = "$set_listed" ] || { echo "BLOCKED: recovery-set checksum inventory is not exhaustive" >&2; exit 1; }
recovery_generation=$(basename "$RECOVERY_SET")
recovery_inventory_sha256=$(sha256sum "$RECOVERY_SET/SHA256SUMS" | awk '{print $1}')
[[ "$recovery_generation" =~ ^[0-9a-f]{64}$ ]] && [ "$recovery_generation" = "$recovery_inventory_sha256" ] \
  || { echo "BLOCKED: recovery-set directory is not addressed by its exhaustive checksum inventory" >&2; exit 1; }
recovery_manifest_sha256=$(sha256sum "$RECOVERY_SET/RECOVERY.json" | awk '{print $1}')
SOURCE_DATABASE_INSTANCE=$(jq -er --arg environment "$ENVIRONMENT" \
  '.postgresSnapshot.databaseInstance' "$RECOVERY_SET/RECOVERY.json")
EXPECTED_CURSOR=$(jq -cer --arg environment "$ENVIRONMENT" \
  '.postgresSnapshot.cursor' "$RECOVERY_SET/RECOVERY.json")
EXPECTED_CHAIN_SNAPSHOT=$(jq -cer '.chainSnapshot' "$RECOVERY_SET/RECOVERY.json")

# 1. Restore and semantically verify the sealed chain archive.
CHAIN_SNAP="$RECOVERY_SET/chain-$KINGDOM.tar.gz"
CHAIN_EXTRACT="$SCRATCH_ROOT/chain-package"
if [ -z "$CHAIN_SNAP" ] || ! extract_package "$CHAIN_SNAP" "$CHAIN_EXTRACT" systema.chain-backup.v3 || \
   [ ! -s "$CHAIN_EXTRACT/chain.db" ] || \
   ! jq -e --arg environment "$ENVIRONMENT" --arg kingdom "$KINGDOM" \
      --arg genesis "$CHAIN_GENESIS_HASH" --argjson expected "$EXPECTED_CHAIN_SNAPSHOT" '
      (keys | sort) == (["databaseSha256","environment","kingdom","schema","takenAt","validation"] | sort) and
      .schema == "systema.chain-backup.v3" and .environment == $environment and .kingdom == $kingdom and
      (.databaseSha256 | type == "string" and test("^[0-9a-f]{64}$")) and
      (.validation.genesis == {idx:0,hash:$genesis}) and
      (.validation | {genesis,head}) == $expected and
      .validation.height == .validation.head.idx and
      (.validation.head.hash | test("^[0-9a-f]{64}$"))' \
      "$CHAIN_EXTRACT/BACKUP.json" >/dev/null 2>&1 || \
   [ "$(sha256sum "$CHAIN_EXTRACT/chain.db" 2>/dev/null | awk '{print $1}')" != \
     "$(jq -r '.databaseSha256 // ""' "$CHAIN_EXTRACT/BACKUP.json" 2>/dev/null)" ] || \
   ! SYSTEMA_CHAIN_SOURCE="$CHAIN_EXTRACT/chain.db" SYSTEMA_CHAIN_EXPECTED="$EXPECTED_CHAIN_SNAPSHOT" \
      "$PYTHON_BIN" - <<'PY' >/dev/null
import json
import os
import pathlib
import sqlite3
import urllib.parse

source = pathlib.Path(os.environ["SYSTEMA_CHAIN_SOURCE"])
expected = json.loads(os.environ["SYSTEMA_CHAIN_EXPECTED"])
uri = "file:" + urllib.parse.quote(str(source), safe="/") + "?mode=ro"
with sqlite3.connect(uri, uri=True) as database:
    genesis = database.execute("SELECT idx, hash FROM blocks ORDER BY idx LIMIT 1").fetchone()
    head = database.execute("SELECT idx, hash FROM blocks ORDER BY idx DESC LIMIT 1").fetchone()
actual = {
    "genesis": {"idx": genesis[0], "hash": genesis[1]} if genesis else None,
    "head": {"idx": head[0], "hash": head[1]} if head else None,
}
if actual != expected:
    raise SystemExit("Chain snapshot identity does not match its recovery commitment")
PY
then
  say "CHAIN: FAIL — newest self-contained snapshot package is absent/invalid"
  FAIL=1
else
  cp --reflink=auto "$CHAIN_EXTRACT/chain.db" "$SCRATCH/chain.db"
  chmod 0600 "$SCRATCH/chain.db"
  if "$CONTAINER_BIN" run --pull=never -d --name "$CHAIN_CONTAINER" --network none --read-only \
    --userns=keep-id --user "$(id -u):$(id -g)" \
    --cap-drop ALL --security-opt no-new-privileges --memory 512m --cpus 1 --pids-limit 128 \
    --tmpfs /tmp:rw,noexec,nosuid,size=64m \
    -e DB_PATH=/data/chain.db -e AMENDMENT_5_HEIGHT="$CHAIN_AMENDMENT_5_HEIGHT" \
    -e AMENDMENT_2_HEIGHT="$CHAIN_AMENDMENT_2_HEIGHT" \
    -e CHAIN_SEALED=1 -e CHAIN_ARCHIVE_MODE=1 -e CHAIN_WRITE_TOKENS= -e VERIFY_CACHE_MS=0 \
    -v "$SCRATCH:/data:rw" "$CHAIN_IMAGE" >/dev/null 2>&1; then
    OUT=""
    HEAD_OUT=""
    for _ in $(seq 1 30); do
      if OUT=$("$CONTAINER_BIN" exec "$CHAIN_CONTAINER" node -e \
        "fetch('http://127.0.0.1:4000/verify').then(async r=>{const t=await r.text();process.stdout.write(t);if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))" 2>/dev/null) && [ -n "$OUT" ]; then
        break
      fi
      sleep 2
    done
    expected_height=$(jq -er '.validation.height | select(type == "number" and . >= 0 and floor == .)' "$CHAIN_EXTRACT/BACKUP.json" 2>/dev/null || true)
    HEAD_OUT=$("$CONTAINER_BIN" exec "$CHAIN_CONTAINER" node -e \
      "fetch('http://127.0.0.1:4000/head').then(async r=>{const t=await r.text();process.stdout.write(t);if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))" 2>/dev/null || true)
    if [[ "$expected_height" =~ ^(0|[1-9][0-9]*)$ ]] && \
       jq -e --argjson height "$expected_height" '.valid == true and .height == $height' <<<"$OUT" >/dev/null 2>&1 && \
       jq -e --argjson expected "$EXPECTED_CHAIN_SNAPSHOT" \
         '.idx == $expected.head.idx and .hash == $expected.head.hash' <<<"$HEAD_OUT" >/dev/null 2>&1; then
      say "CHAIN: OK — $(basename "$CHAIN_SNAP") restored and semantically re-verified"
      checks=$((checks + 1))
    else
      say "CHAIN: FAIL — restored snapshot did not verify at its checksum-bound expected height"
      FAIL=1
    fi
  else
    say "CHAIN: FAIL — isolated immutable drill image did not start"
    FAIL=1
  fi
  "$CONTAINER_BIN" rm -f "$CHAIN_CONTAINER" >/dev/null 2>&1 || true
fi

# 2. Restore this realm's PostgreSQL snapshot, read every table, and retain an encrypted-key sample.
PG_PACKAGE="$RECOVERY_SET/postgres-$KINGDOM.tar.gz"
PG_EXTRACT="$SCRATCH_ROOT/postgres-$KINGDOM-package"
PG_DUMP="$PG_EXTRACT/database.sql.gz"
PG_KEY_SAMPLE=""
PG_CURSOR_JSON=""
PG_PROJECTION_SNAPSHOT=""
PG_RESTORE_READY=0
PG_CURSOR_BOUND=0
if [ -z "$PG_PACKAGE" ] || ! extract_package "$PG_PACKAGE" "$PG_EXTRACT" systema.postgres-backup.v2 || \
   [ ! -s "$PG_DUMP" ] || ! gzip -t "$PG_DUMP" || \
   ! jq -e --arg environment "$ENVIRONMENT" --arg instance "$SOURCE_DATABASE_INSTANCE" \
      --argjson cursor "$EXPECTED_CURSOR" '
        (keys | sort) == (["cursor","database","databaseInstance","dumpSha256","environment","schema","takenAt"] | sort) and
        .schema == "systema.postgres-backup.v2" and .environment == $environment and
        .databaseInstance == $instance and .cursor == $cursor and
        (.database | type == "string" and test("^[a-z_][a-z0-9_]{0,62}$")) and
        (.dumpSha256 | type == "string" and test("^[0-9a-f]{64}$")) and
        (.takenAt | type == "string")' "$PG_EXTRACT/BACKUP.json" >/dev/null 2>&1 || \
   [ "$(sha256sum "$PG_DUMP" | awk '{print $1}')" != "$(jq -r .dumpSha256 "$PG_EXTRACT/BACKUP.json" 2>/dev/null)" ]; then
  say "POSTGRES($KINGDOM): FAIL — realm-labelled self-contained dump package is absent, invalid, or cross-bound"
  FAIL=1
elif ! "$CONTAINER_BIN" run --pull=never -d --name "$PG_CONTAINER" --network none --read-only \
  --user "$POSTGRES_UID:$POSTGRES_GID" \
  --cap-drop ALL --security-opt no-new-privileges --memory 2g --cpus 2 --pids-limit 256 \
  --tmpfs "/var/lib/postgresql/data:rw,nosuid,nodev,size=1536m,mode=1777" \
  --tmpfs "/var/run/postgresql:rw,nosuid,nodev,size=16m,mode=1777" \
  --tmpfs "/tmp:rw,noexec,nosuid,nodev,size=128m,mode=1777" \
  -e HOME=/tmp -e PGDATA=/var/lib/postgresql/data/pgdata \
  -e POSTGRES_PASSWORD=systema-restore-drill -e POSTGRES_USER=systema_admin -e POSTGRES_DB=drill \
  -e SYSTEMA_DB_MIGRATOR_PASSWORD=systema-restore-drill-migrator \
  -e SYSTEMA_DB_RUNTIME_PASSWORD=systema-restore-drill-runtime \
  -e SYSTEMA_DB_BACKUP_PASSWORD=systema-restore-drill-backup \
  -e SYSTEMA_DB_DIAGNOSTICS_PASSWORD=systema-restore-drill-diagnostics \
  "$POSTGRES_IMAGE" >/dev/null 2>&1; then
  say "POSTGRES($KINGDOM): FAIL — isolated immutable drill image did not start"
  FAIL=1
else
  ready=0
  # Probe over TCP, never the Unix socket. The image's entrypoint first runs a TEMPORARY server with
  # listen_addresses='' (socket only) for its init scripts, stops it, and only then starts the real
  # server on 0.0.0.0:5432. A socket probe can land in that ~170 ms window and report ready just
  # before the temporary server shuts down, and the dump restore below then hits a vanished socket
  # (2026-10-09 03:46 production data drill). Loopback TCP answers only once the real server is up;
  # 127.0.0.1:5432 is the same address the catch-up below reaches through this container's netns.
  for _ in $(seq 1 30); do
    if "$CONTAINER_BIN" exec "$PG_CONTAINER" pg_isready -h 127.0.0.1 -p 5432 -U systema_admin -d drill -q; then
      ready=1; break
    fi
    sleep 2
  done
  # The packaged image grants the runtime role its DML before the dump exists, and the restored tables
  # are created by the admin role, so the release's own grants are re-applied to the restored objects.
  # The catch-up below must reach this database as the runtime role, exactly as production does.
  if [ "$ready" != 1 ] || ! gzip -cd "$PG_DUMP" | \
    "$CONTAINER_BIN" exec -i "$PG_CONTAINER" psql -v ON_ERROR_STOP=1 -U systema_admin -d drill -q >/dev/null || \
    ! "$CONTAINER_BIN" exec -i "$PG_CONTAINER" psql -v ON_ERROR_STOP=1 -U systema_admin -d drill -q >/dev/null <<'GRANTS'
GRANT USAGE ON SCHEMA public TO systema;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO systema;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO systema;
GRANTS
  then
    say "POSTGRES($KINGDOM): FAIL — dump would not restore with ON_ERROR_STOP"
    FAIL=1
  elif ! "$CONTAINER_BIN" exec -i "$PG_CONTAINER" psql -v ON_ERROR_STOP=1 -U systema_admin -d drill -q >/dev/null <<'SQL'
DO $verify$
DECLARE relation record; ignored bigint;
BEGIN
  FOR relation IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
    EXECUTE format('SELECT count(*) FROM %I', relation.tablename) INTO ignored;
  END LOOP;
END $verify$;
SQL
  then
    say "POSTGRES($KINGDOM): FAIL — at least one restored table is unreadable"
    FAIL=1
  else
    PG_COUNTS=$("$CONTAINER_BIN" exec "$PG_CONTAINER" psql -v ON_ERROR_STOP=1 -U systema_admin -d drill -t -A -c \
      "SELECT json_build_object('tables',(SELECT count(*) FROM pg_tables WHERE schemaname='public'),'chainKeys',(SELECT count(*) FROM chain_key),'wallets',(SELECT count(*) FROM agent_wallet),'houseAliases',(SELECT count(*) FROM house_alias));" 2>/dev/null || true)
    if ! jq -e '.tables >= 20 and .chainKeys >= 1' <<<"$PG_COUNTS" >/dev/null 2>&1; then
      say "POSTGRES($KINGDOM): FAIL — restored schema omits required/custodial projections"
      FAIL=1
    else
      PG_KEY_SAMPLE=$("$CONTAINER_BIN" exec "$PG_CONTAINER" psql -v ON_ERROR_STOP=1 -U systema_admin -d drill -t -A -c \
        "SELECT json_build_object('chainKeys',COALESCE((SELECT json_agg(x ORDER BY fingerprint) FROM (SELECT private_key AS ciphertext, public_key AS \"publicKey\", fingerprint FROM chain_key) x),'[]'::json),'wallets',COALESCE((SELECT json_agg(x ORDER BY address) FROM (SELECT private_key AS ciphertext,address FROM agent_wallet) x),'[]'::json));" 2>/dev/null || true)
      # Export the exact comparison capability through container-exec, never through a socket or
      # published port. The SQL is an exhaustive column allowlist and one read-only MVCC snapshot;
      # its parser also rejects missing or additional fields before parity can run.
      PG_PROJECTION_SNAPSHOT="$SCRATCH_ROOT/restored-projections.json"
      : >"$PG_PROJECTION_SNAPSHOT"
      chmod 0600 "$PG_PROJECTION_SNAPSHOT"
      # Never stream this result through container-exec: measured on 2026-09-16, podman 3.4 truncates a
      # large exec stream at about 230 kB and still exits 0, so a complete restored projection came back
      # as a fragment and its cursor read as unbound. Write it inside the container, then copy the file.
      if "$CONTAINER_BIN" cp "$ROOT/tools/ops/restored-projection-snapshot.sql" \
          "$PG_CONTAINER:/tmp/restored-projection-snapshot.sql" >/dev/null 2>&1 && \
         "$CONTAINER_BIN" exec "$PG_CONTAINER" sh -ec \
           'psql -X -v ON_ERROR_STOP=1 -U systema_admin -d drill -q -t -A \
              -f /tmp/restored-projection-snapshot.sql > /tmp/restored-projections.json' >/dev/null 2>&1 && \
         "$CONTAINER_BIN" cp "$PG_CONTAINER:/tmp/restored-projections.json" "$PG_PROJECTION_SNAPSHOT" >/dev/null 2>&1 && \
         chmod 0600 "$PG_PROJECTION_SNAPSHOT" && \
         jq -e '.schema == "systema.restored-projection-snapshot.v4" and
           (.cursor.seq | type == "number" and . >= 0 and floor == .) and
           (.cursor.eventHash | test("^[0-9a-f]{64}$"))' \
           "$PG_PROJECTION_SNAPSHOT" >/dev/null 2>&1; then
        PG_CURSOR_JSON=$(jq -c '{name:"canonical",seq:.cursor.seq,eventHash:.cursor.eventHash}' \
          "$PG_PROJECTION_SNAPSHOT")
      fi
      if jq -e '.chainKeys | length >= 1' <<<"$PG_KEY_SAMPLE" >/dev/null 2>&1 && \
         jq -e '.name == "canonical" and (.seq | type == "number" and . >= 0 and floor == .) and
           (.eventHash | test("^[0-9a-f]{64}$"))' <<<"$PG_CURSOR_JSON" >/dev/null 2>&1; then
        say "POSTGRES($KINGDOM): restored every table; awaiting canonical record/cursor binding"
        PG_RESTORE_READY=1
      else
        say "POSTGRES($KINGDOM): FAIL — could not obtain the separate key sample and sanitized canonical projection snapshot"
        FAIL=1
      fi
    fi
  fi
fi

# 3. Verify this realm's atomically promoted replica generation, including every file checksum.
for kingdom in "$KINGDOM"; do
  replica="$REPLICA_ROOT/$kingdom"
  resolved=$(realpath -e -- "$replica" 2>/dev/null || true)
  expected_prefix=$(realpath -m -- "$REPLICA_ROOT/.generations/$kingdom")/
  generation=""
  [ -z "$resolved" ] || generation=$(basename "$resolved")
  if [ -z "$resolved" ] || [[ "$resolved/" != "$expected_prefix"* ]] || \
     ! [[ "$generation" =~ ^[0-9a-f]{64}$ ]] || [ ! -s "$resolved/MANIFEST.json" ] || \
     [ ! -s "$resolved/FILES.sha256" ] || [ ! -s "$resolved/SHA256SUMS" ]; then
    say "REPLICA($kingdom): FAIL — current does not resolve to a manifested immutable generation"
    FAIL=1
    continue
  fi
  replica_actual=$(cd "$resolved" && find -P . -type f ! -name SHA256SUMS -printf '%P\n' | LC_ALL=C sort)
  replica_listed=$(while IFS= read -r line || [ -n "$line" ]; do printf '%s\n' "${line:66}"; done <"$resolved/SHA256SUMS" | LC_ALL=C sort)
  if find -P "$resolved" -type l -print -quit | grep -q . || \
     [ "$(sha256sum "$resolved/FILES.sha256" | awk '{print $1}')" != "$generation" ] || \
     ! systema_verify_manifest "$resolved" FILES.sha256 || ! systema_verify_manifest "$resolved" SHA256SUMS || \
     [ "$replica_actual" != "$replica_listed" ] || \
     ! jq -e --arg kingdom "$kingdom" --arg generation "$generation" '.schema == "systema.replica-generation.v1" and .kingdom == $kingdom and .generation == $generation' "$resolved/MANIFEST.json" >/dev/null || \
     ! (cd "$ROOT" && "$ROOT/node_modules/.bin/tsx" tools/systema-verify.ts "$resolved" --no-chain >/dev/null 2>&1); then
    say "REPLICA($kingdom): FAIL — checksum, identity, or full fold failed"
    FAIL=1
  else
    say "REPLICA($kingdom): OK — manifested generation checksums and folds whole"
    checks=$((checks + 1))
  fi
done

# 4. Extract and verify this realm's dated record backup (the rollback depth).
RECORD_RESTORED=""
EXPECTED_RECORD_HEAD=$(jq -cer '.recordHead' "$RECOVERY_SET/RECOVERY.json")
for kingdom in "$KINGDOM"; do
  archive="$RECOVERY_SET/record-$kingdom.tar.gz"
  target="$SCRATCH_ROOT/log-$kingdom"
  mkdir -p "$target"
  if [ -z "$archive" ] || ! extract_package "$archive" "$target" systema.record-backup.v1 || \
     ! validate_record_package "$target" "$kingdom" "$EXPECTED_RECORD_HEAD" || \
     ! (cd "$ROOT" && "$ROOT/node_modules/.bin/tsx" tools/systema-verify.ts "$target" --no-chain >/dev/null 2>&1); then
    say "LOGBACKUP($kingdom): FAIL — extraction, checksums, identity, or full fold failed"
    FAIL=1
  else
    say "LOGBACKUP($kingdom): OK — archive restores, checksums, and folds whole"
    checks=$((checks + 1))
    RECORD_RESTORED="$target"
  fi
done

# A readable SQL dump is not enough: its actual restored projection cursor must equal the cursor
# captured inside pg_dump's exported MVCC snapshot and name the exact fact in this realm's record.
# The record archive head may be later; valid prefix recovery does not require artificial equality.
if [ "$PG_RESTORE_READY" = 1 ] && [ -n "$RECORD_RESTORED" ]; then
  pg_seq=$(jq -r '.seq // -1' <<<"$PG_CURSOR_JSON" 2>/dev/null || printf '%s' -1)
  expected_seq=$(jq -r '.seq // -1' <<<"$EXPECTED_CURSOR" 2>/dev/null || printf '%s' -1)
  expected_hash=$(jq -r '.eventHash // ""' <<<"$EXPECTED_CURSOR" 2>/dev/null || true)
  pg_event=""
  if [[ "$pg_seq" =~ ^(0|[1-9][0-9]*)$ ]]; then
    pg_event=$(sed -n "$((pg_seq + 1))p" "$RECORD_RESTORED/events.jsonl" 2>/dev/null || true)
  fi
  if [ "$(sha256sum "$PG_DUMP" | awk '{print $1}')" = "$(jq -r '.dumpSha256 // ""' "$PG_EXTRACT/BACKUP.json")" ] && \
     [[ "$expected_seq" =~ ^(0|[1-9][0-9]*)$ ]] && [ "$pg_seq" = "$expected_seq" ] && \
     [ "$(jq -r .eventHash <<<"$PG_CURSOR_JSON")" = "$expected_hash" ] && \
     jq -e --argjson seq "$pg_seq" --arg hash "$expected_hash" \
       '.seq == $seq and .hash == $hash' <<<"$pg_event" >/dev/null 2>&1; then
    say "POSTGRES($KINGDOM): OK — restored cursor equals its captured snapshot and matches the realm record prefix"
    checks=$((checks + 1))
    PG_CURSOR_BOUND=1
  else
    say "POSTGRES($KINGDOM): FAIL — restored projection cursor is not bound to its captured realm snapshot and record"
    FAIL=1
  fi
elif [ "$PG_RESTORE_READY" = 1 ]; then
  say "POSTGRES($KINGDOM): FAIL — matching record restore was unavailable for projection binding"
  FAIL=1
fi

# A cursor match proves only that PostgreSQL names a real cut. Now replay that exact prefix under
# every retained ruleset, reconstruct every record-owned read-model family and complete Ingot,
# and compare the isolated restored rows exactly. Any absent family, unsafe export field, invalid
# genesis remainder, row mutation, duplicate, or skipped comparator makes this named check red.
if [ "$PG_CURSOR_BOUND" = 1 ]; then
  PG_PARITY_RESULT="$SCRATCH_ROOT/restored-projection-parity.json"
  : >"$PG_PARITY_RESULT"
  chmod 0600 "$PG_PARITY_RESULT"
  parity_rc=0
  "$ROOT/node_modules/.bin/tsx" "$ROOT/tools/verify-restored-projection-parity.ts" \
    --environment "$ENVIRONMENT" \
    --source-database-instance "$SOURCE_DATABASE_INSTANCE" \
    --snapshot "$PG_PROJECTION_SNAPSHOT" \
    --record-dir "$RECORD_RESTORED" \
    --ruleset-root "$ROOT/rulesets" \
    --bedrock-manifest "$BEDROCK_MANIFEST" \
    >"$PG_PARITY_RESULT" || parity_rc=$?
  if jq -e '.schema == "systema.restored-projection-parity.v1"' "$PG_PARITY_RESULT" >/dev/null 2>&1; then
    projection_receipt_sha256=$(sha256sum "$PG_PARITY_RESULT" | awk '{print $1}')
    projection_facts=$(jq -c '{clean,cursor,stateHash:.replay.stateHash,
      authoritativeFamilies:.authoritative.families,restoredIngotRows:.ingots.restoredRows,
      recordDerivedIngotRows:.ingots.recordDerivedRows,
      retainedIngotRows:.ingots.retainedRemainder.rows,summary}' "$PG_PARITY_RESULT")
  fi
  if [ "$parity_rc" -eq 0 ] && jq -e --arg environment "$ENVIRONMENT" \
      --arg instance "$SOURCE_DATABASE_INSTANCE" --argjson seq "$pg_seq" \
      --arg hash "$(jq -r .eventHash <<<"$PG_CURSOR_JSON")" '
      .schema == "systema.restored-projection-parity.v1" and .clean == true and
      .environment == $environment and .sourceDatabaseInstance == $instance and
      .cursor.seq == $seq and .cursor.eventHash == $hash and .record.events == ($seq + 1) and
      .summary.total == 0 and .authoritative.everyFamilyCompared == true and
      (.authoritative.families | sort) ==
        (["agent","challenge","coherenceFlag","contribution","correction","definition","edge",
          "entry","galleryVote","holdback","house","judgeVote","judgeVoteRevision","label",
          "lineage","nudge","raid","stake","user"] | sort) and
      (.authoritative.retainedRemainders | map(.category) | sort) ==
        (["agent","challenge","coherenceFlag","contribution","correction","definition","edge",
          "entry","galleryVote","holdback","house","judgeVote","judgeVoteRevision","label",
          "lineage","nudge","raid","stake","user"] | sort) and
      (.authoritative.retainedRemainders | all(.retained == true)) and
      .ingots.retainedRemainder.retained == true
    ' "$PG_PARITY_RESULT" >/dev/null 2>&1; then
    say "POSTGRES PARITY($KINGDOM): OK — realm bedrock replay exactly matches complete restored authoritative projections and ingots"
    checks=$((checks + 1))
  else
    say "POSTGRES PARITY($KINGDOM): FAIL — realm bedrock/projection/retained-remainder parity is not exact"
    FAIL=1
  fi
fi

# A prefix-valid snapshot is recoverable only if this exact release can project the packaged tail.
# Run that path in the stack-selected immutable Constructum image against the isolated restored DB,
# then export and compare a second complete snapshot at the recovery record head. The first parity
# receipt remains preserved separately: head parity must never erase exact dump-cursor evidence.
projection_catchup='null'
if [ "$PG_CURSOR_BOUND" = 1 ] && [ -n "$RECORD_RESTORED" ]; then
  recovered_seq=$(jq -r '.seq' <<<"$EXPECTED_RECORD_HEAD")
  recovered_hash=$(jq -r '.hash' <<<"$EXPECTED_RECORD_HEAD")
  catchup_result="$SCRATCH_ROOT/restored-projection-catchup.json"
  : >"$catchup_result"
  chmod 0600 "$catchup_result"
  catchup_rc=0
  "$CONTAINER_BIN" run --pull=never --rm --name "$CATCHUP_CONTAINER" \
    --network "container:$PG_CONTAINER" --read-only --userns=keep-id \
    --user "$(id -u):$(id -g)" --cap-drop ALL --security-opt no-new-privileges \
    --memory 1g --cpus 2 --pids-limit 256 --tmpfs /tmp:rw,noexec,nosuid,nodev,size=128m \
    -e HOME=/tmp \
    -e SYSTEMA_RELEASE_ID="$SYSTEMA_RELEASE_ID" \
    -e DATABASE_URL='postgresql://systema:systema-restore-drill-runtime@127.0.0.1:5432/drill?schema=public&connection_limit=1' \
    -e "BEDROCK_MANIFEST_PATH=/app/records/$(basename "$BEDROCK_MANIFEST")" \
    -v "$RECORD_RESTORED:/recovery-record:ro" \
    "$CONSTRUCTUM_IMAGE" ./node_modules/.bin/tsx tools/catch-up-restored-projection.ts \
      --environment "$ENVIRONMENT" --record-dir /recovery-record \
      --from-seq "$pg_seq" --from-hash "$(jq -r .eventHash <<<"$PG_CURSOR_JSON")" \
      --to-seq "$recovered_seq" --to-hash "$recovered_hash" \
      >"$catchup_result" || catchup_rc=$?
  if [ "$catchup_rc" -eq 0 ] && jq -e --arg release "$SYSTEMA_RELEASE_ID" \
      --arg environment "$ENVIRONMENT" --argjson from "$EXPECTED_CURSOR" \
      --argjson to "$EXPECTED_RECORD_HEAD" '
        (keys | sort) == (["applied","environment","from","releaseId","schema","to"] | sort) and
        .schema == "systema.restored-projection-catchup.v1" and .releaseId == $release and
        .environment == $environment and .from == $from and
        .to == {seq:$to.seq,eventHash:$to.hash} and .applied == ($to.seq - $from.seq)
      ' "$catchup_result" >/dev/null 2>&1; then
    projection_catchup=$(jq -c . "$catchup_result")
    PG_RECOVERED_SNAPSHOT="$SCRATCH_ROOT/recovered-projections.json"
    : >"$PG_RECOVERED_SNAPSHOT"
    chmod 0600 "$PG_RECOVERED_SNAPSHOT"
    # Same transport rule as the first snapshot: write it inside the container, then copy the file out.
    if "$CONTAINER_BIN" exec "$PG_CONTAINER" sh -ec \
         'psql -X -v ON_ERROR_STOP=1 -U systema_admin -d drill -q -t -A \
            -f /tmp/restored-projection-snapshot.sql > /tmp/recovered-projections.json' >/dev/null 2>&1 && \
       "$CONTAINER_BIN" cp "$PG_CONTAINER:/tmp/recovered-projections.json" "$PG_RECOVERED_SNAPSHOT" >/dev/null 2>&1 && \
       chmod 0600 "$PG_RECOVERED_SNAPSHOT" && \
       jq -e --argjson seq "$recovered_seq" --arg hash "$recovered_hash" \
         '.schema == "systema.restored-projection-snapshot.v4" and
          .cursor == {seq:$seq,eventHash:$hash}' "$PG_RECOVERED_SNAPSHOT" >/dev/null 2>&1; then
      PG_RECOVERED_PARITY_RESULT="$SCRATCH_ROOT/restored-projection-recovered-parity.json"
      : >"$PG_RECOVERED_PARITY_RESULT"
      chmod 0600 "$PG_RECOVERED_PARITY_RESULT"
      recovered_parity_rc=0
      "$ROOT/node_modules/.bin/tsx" "$ROOT/tools/verify-restored-projection-parity.ts" \
        --environment "$ENVIRONMENT" \
        --source-database-instance "$SOURCE_DATABASE_INSTANCE" \
        --snapshot "$PG_RECOVERED_SNAPSHOT" \
        --record-dir "$RECORD_RESTORED" \
        --ruleset-root "$ROOT/rulesets" \
        --bedrock-manifest "$BEDROCK_MANIFEST" \
        >"$PG_RECOVERED_PARITY_RESULT" || recovered_parity_rc=$?
      if [ "$recovered_parity_rc" -eq 0 ] && jq -e --arg environment "$ENVIRONMENT" \
          --arg instance "$SOURCE_DATABASE_INSTANCE" --argjson seq "$recovered_seq" \
          --arg hash "$recovered_hash" '
            .schema == "systema.restored-projection-parity.v1" and .clean == true and
            .environment == $environment and .sourceDatabaseInstance == $instance and
            .cursor == {seq:$seq,eventHash:$hash} and .record.events == ($seq + 1) and
            .summary.total == 0 and .authoritative.everyFamilyCompared == true and
            (.authoritative.families | sort) ==
              (["agent","challenge","coherenceFlag","contribution","correction","definition","edge",
                "entry","galleryVote","holdback","house","judgeVote","judgeVoteRevision","label",
                "lineage","nudge","raid","stake","user"] | sort) and
            (.authoritative.retainedRemainders | map(.category) | sort) ==
              (["agent","challenge","coherenceFlag","contribution","correction","definition","edge",
                "entry","galleryVote","holdback","house","judgeVote","judgeVoteRevision","label",
                "lineage","nudge","raid","stake","user"] | sort) and
            (.authoritative.retainedRemainders | all(.retained == true)) and
            .ingots.retainedRemainder.retained == true
          ' "$PG_RECOVERED_PARITY_RESULT" >/dev/null 2>&1; then
        recovered_projection_receipt_sha256=$(sha256sum "$PG_RECOVERED_PARITY_RESULT" | awk '{print $1}')
        recovered_projection_facts=$(jq -c '{clean,cursor,stateHash:.replay.stateHash,
          authoritativeFamilies:.authoritative.families,restoredIngotRows:.ingots.restoredRows,
          recordDerivedIngotRows:.ingots.recordDerivedRows,
          retainedIngotRows:.ingots.retainedRemainder.rows,summary}' "$PG_RECOVERED_PARITY_RESULT")
        say "POSTGRES RECOVERY($KINGDOM): OK — sealed projector caught the restored DB up and exact full parity holds at the recovery head"
        checks=$((checks + 1))
      else
        say "POSTGRES RECOVERY($KINGDOM): FAIL — caught-up restored DB does not have exact authoritative head parity"
        FAIL=1
      fi
    else
      say "POSTGRES RECOVERY($KINGDOM): FAIL — caught-up database did not expose the exact recovery-head cursor"
      FAIL=1
    fi
  else
    say "POSTGRES RECOVERY($KINGDOM): FAIL — stack-selected sealed projector could not apply the packaged record tail"
    FAIL=1
  fi
fi

# 6. Full mode proves this realm's database envelope key. Only production receives and proves the
# separately encrypted global office bundle; staging must never receive that production capability.
if [ "$MODE" = full ]; then
  if ! safe_credential "$CHAINKEY_FILE" || [ -z "$PG_KEY_SAMPLE" ] || ! printf '%s' "$PG_KEY_SAMPLE" | \
    SYSTEMA_CHAINKEY_MASTER_KEY_FILE="$CHAINKEY_FILE" "$ROOT/node_modules/.bin/tsx" \
      "$ROOT/tools/ops/verify-restored-key-material.ts" >/dev/null 2>&1; then
    say "CUSTODIAL KEYS($KINGDOM): FAIL — the restored realm database keys were not decryptable and identity-bound"
    FAIL=1
  else
    say "CUSTODIAL KEYS($KINGDOM): OK — restored ChainKey and AgentWallet samples match their public identities"
    checks=$((checks + 1))
  fi

  if [ "$ENVIRONMENT" = production ]; then
    expected_sorted=$(tr ' ' '\n' <<<"$EXPECTED_OFFICES" | sed '/^$/d' | LC_ALL=C sort | paste -sd' ' -)
    KEYBUNDLE="$RECOVERY_SET/office-keys-prod.enc"
    if [ ! -r "$KEYBUNDLE" ] || ! safe_credential "$KEY_PASSWORD_FILE" || \
       [ -z "$expected_sorted" ] || ! grep -Eq '^([0-9a-f]{64})( [0-9a-f]{64})*$' <<<"$expected_sorted"; then
      say "OFFICE KEYS(PROD): FAIL — global production bundle, password, or expected fingerprints are not configured"
      FAIL=1
    else
      if "$OPENSSL_BIN" enc -d -aes-256-cbc -pbkdf2 -iter "$KEYITER" \
        -pass "file:$KEY_PASSWORD_FILE" -in "$KEYBUNDLE" 2>/dev/null |
        SYSTEMA_EXPECTED_OFFICE_FINGERPRINTS="$expected_sorted" "$ROOT/node_modules/.bin/tsx" \
          "$ROOT/tools/ops/verify-office-key-bundle.ts" >/dev/null 2>&1; then
        say "OFFICE KEYS(PROD): OK — global production bundle opens and every private key matches its office identity"
        checks=$((checks + 1))
      else
        say "OFFICE KEYS(PROD): FAIL — global production bundle did not decrypt to the configured offices"
        FAIL=1
      fi
    fi
  fi
fi

"$CONTAINER_BIN" rm -f "$PG_CONTAINER" >/dev/null 2>&1 || true
required=6
if [ "$MODE" = full ]; then
  required=7
  [ "$ENVIRONMENT" = staging ] || required=8
fi
# Preserve any complete parity receipt, including a clean:false comparator result. A preflight
# failure such as a missing realm bedrock commitment emits no parity receipt and stays red in the
# separately written ops status; an older receipt can never make that run green.
if [ -n "$PG_PARITY_RESULT" ] && \
   jq -e '.schema == "systema.restored-projection-parity.v1"' "$PG_PARITY_RESULT" >/dev/null 2>&1; then
  status_dir=${SYSTEMA_OPS_STATUS_DIR:-/var/backups/systema/status}
  parity_target="$status_dir/$CHECK_NAME-parity.json"
  mkdir -p "$status_dir"
  parity_temp=$(mktemp "$status_dir/.${CHECK_NAME}-parity.XXXXXX")
  if cp -- "$PG_PARITY_RESULT" "$parity_temp" && chmod 0644 "$parity_temp" &&
     mv -f -- "$parity_temp" "$parity_target"; then
    projection_receipt_sha256=$(sha256sum "$parity_target" | awk '{print $1}')
  else
    rm -f -- "$parity_temp"
    detail="$MODE restore drill could not preserve its complete projection-parity receipt"
    FAIL=1
  fi
fi
if [ -n "$PG_RECOVERED_PARITY_RESULT" ] && \
   jq -e '.schema == "systema.restored-projection-parity.v1"' "$PG_RECOVERED_PARITY_RESULT" >/dev/null 2>&1; then
  status_dir=${SYSTEMA_OPS_STATUS_DIR:-/var/backups/systema/status}
  recovered_parity_target="$status_dir/$CHECK_NAME-recovered-parity.json"
  mkdir -p "$status_dir"
  recovered_parity_temp=$(mktemp "$status_dir/.${CHECK_NAME}-recovered-parity.XXXXXX")
  if cp -- "$PG_RECOVERED_PARITY_RESULT" "$recovered_parity_temp" && chmod 0644 "$recovered_parity_temp" &&
     mv -f -- "$recovered_parity_temp" "$recovered_parity_target"; then
    recovered_projection_receipt_sha256=$(sha256sum "$recovered_parity_target" | awk '{print $1}')
  else
    rm -f -- "$recovered_parity_temp"
    detail="$MODE restore drill could not preserve its complete recovered-head projection-parity receipt"
    FAIL=1
  fi
fi
facts=$(jq -n --arg mode "$MODE" --arg environment "$ENVIRONMENT" \
  --arg sourceDatabaseInstance "$SOURCE_DATABASE_INSTANCE" \
  --argjson checks "$checks" --argjson required "$required" \
  --arg generation "$recovery_generation" --arg recoveryManifestSha256 "$recovery_manifest_sha256" \
  --arg projectionReceiptSha256 "$projection_receipt_sha256" --argjson projection "$projection_facts" \
  --arg recoveredProjectionReceiptSha256 "$recovered_projection_receipt_sha256" \
  --argjson recoveredProjection "$recovered_projection_facts" --argjson projectionCatchup "$projection_catchup" \
  --arg constructumImage "$CONSTRUCTUM_IMAGE" --arg chainImage "$CHAIN_IMAGE" \
  --arg postgresImage "$POSTGRES_IMAGE" \
  '{environment:$environment,sourceDatabaseInstance:$sourceDatabaseInstance,
    mode:$mode,passedChecks:$checks,requiredChecks:$required,
    recoveryGeneration:$generation,recoveryManifestSha256:$recoveryManifestSha256,
    projectionReceiptSha256:$projectionReceiptSha256,projectionParity:$projection,
    recoveredProjectionReceiptSha256:$recoveredProjectionReceiptSha256,
    recoveredProjectionParity:$recoveredProjection,projectionCatchup:$projectionCatchup,
    drillImages:{constructum:$constructumImage,chain:$chainImage,postgres:$postgresImage}}')
if [ "$FAIL" -ne 0 ] || [ "$checks" -ne "$required" ]; then
  detail="$MODE restore drill failed or did not execute every named check ($checks/$required)"
  logger -p daemon.err -t systema-restore-drill "$detail"
  exit 1
fi
outcome=ok
detail="$ENVIRONMENT $MODE restore drill passed every named chain, database projection, replica, record, and scoped key check"
say "DRILL PASSED — $checks/$required named checks succeeded ($ENVIRONMENT $MODE mode)"
