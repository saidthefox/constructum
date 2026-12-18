#!/usr/bin/env bash
# Independent semantic liveness checks. Each failed component is named in JSON, Prometheus text,
# stderr, and the exit status so one broken job cannot hide behind another job's recent success.
set -Eeuo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
# shellcheck source=tools/ops/lib/release-gate.sh
. "$ROOT/tools/ops/lib/release-gate.sh"
# shellcheck source=tools/ops/lib/status.sh
. "$ROOT/tools/ops/lib/status.sh"
TIER=production
if [ "$#" -gt 0 ]; then
  [ "$#" -eq 2 ] && [ "$1" = --tier ] \
    || { echo "BLOCKED: usage: systema-ops-watchdog.sh [--tier production|staging|both]" >&2; exit 64; }
  TIER=$2
fi
case "$TIER" in
  production) CHECK_NAME=watchdog-prod; KINGDOMS=(prod) ;;
  staging) CHECK_NAME=watchdog-staging; KINGDOMS=(staging) ;;
  both) CHECK_NAME=watchdog-both; KINGDOMS=(prod staging) ;;
  *) echo "BLOCKED: watchdog tier must be production, staging, or both" >&2; exit 64 ;;
esac
systema_require_immutable_release "$ROOT"

STATUS_DIR=${SYSTEMA_OPS_STATUS_DIR:-/var/backups/systema/status}
STATUS_ROOT=${SYSTEMA_WATCHDOG_STATUS_ROOT:-$STATUS_DIR}
STATUS_LAYOUT=${SYSTEMA_WATCHDOG_STATUS_LAYOUT:-nested}
METRICS_FILE=${SYSTEMA_OPS_METRICS_FILE:-$STATUS_DIR/systema-ops.prom}
CURL_BIN=${SYSTEMA_CURL_BIN:-curl}
RETRY_DELAY=${SYSTEMA_WATCHDOG_RETRY_DELAY:-2}
REPLAY_ROOT=${SYSTEMA_REPLAY_STATUS_ROOT:?SYSTEMA_REPLAY_STATUS_ROOT is required}
bounded_age() {
  local name=$1 ceiling=$2 value=${!1:-$2}
  [[ "$value" =~ ^[1-9][0-9]*$ ]] && [ "$value" -le "$ceiling" ] \
    || { echo "BLOCKED: $name must be a positive integer no greater than $ceiling" >&2; return 64; }
  printf '%s\n' "$value"
}
PUBLIC_MAX_AGE=$(bounded_age SYSTEMA_PUBLIC_MAX_AGE 7200) || exit 64
REPLAY_MAX_AGE=$(bounded_age SYSTEMA_REPLAY_MAX_AGE 108000) || exit 64
WITNESS_MAX_AGE=$(bounded_age SYSTEMA_WITNESS_MAX_AGE 3600) || exit 64
FORGE_ROLE_MAX_AGE=$(bounded_age SYSTEMA_FORGE_ROLE_MAX_AGE 900) || exit 64
if [ "$TIER" = production ] || [ "$TIER" = both ]; then
  PROD_HEALTH_URL=${SYSTEMA_PROD_HEALTH_URL:?SYSTEMA_PROD_HEALTH_URL is required}
  PROD_PUBLIC_ROOT=${SYSTEMA_PUBLIC_RECORD_ROOT:?SYSTEMA_PUBLIC_RECORD_ROOT is required}
  PROD_RECORD_ROOT=${SYSTEMA_PROD_RECORD_ROOT:?SYSTEMA_PROD_RECORD_ROOT is required}
  PROD_WITNESS_ROOT=${PROD_WITNESS_DIR:?PROD_WITNESS_DIR is required}
fi
if [ "$TIER" = staging ] || [ "$TIER" = both ]; then
  STAGING_HEALTH_URL=${SYSTEMA_STAGING_HEALTH_URL:?SYSTEMA_STAGING_HEALTH_URL is required}
  STAGING_PUBLIC_ROOT=${SYSTEMA_PUBLIC_STAGING_RECORD_ROOT:?SYSTEMA_PUBLIC_STAGING_RECORD_ROOT is required}
  STAGING_RECORD_ROOT=${SYSTEMA_STAGING_RECORD_ROOT:?SYSTEMA_STAGING_RECORD_ROOT is required}
  STAGING_WITNESS_ROOT=${STAGING_WITNESS_DIR:?STAGING_WITNESS_DIR is required}
fi
NOW=${SYSTEMA_WATCHDOG_NOW:-$(date +%s)}
# Evidence written while this run is in flight is fresh, not broken. The Forge roles rewrite their
# status every two minutes and the hourly jobs land whenever they land, while a run takes about ten
# seconds, so judging a stamp against the clock read at startup failed healthy roles at random and
# paged for them (2026-09-17). Re-read the clock before calling a stamp impossible, and still refuse
# one further ahead than this skew, which is a real clock fault.
FUTURE_SKEW=${SYSTEMA_WATCHDOG_FUTURE_SKEW:-300}

# effective_now STAMP — the reference time to measure STAMP against, or nonzero when it is absurd.
effective_now() {
  local stamp=$1 reference=$NOW
  if [ "$stamp" -gt "$reference" ]; then
    reference=${SYSTEMA_WATCHDOG_NOW:-$(date +%s)}
    [ "$stamp" -le "$((reference + FUTURE_SKEW))" ] || return 1
    [ "$stamp" -le "$reference" ] || reference=$stamp
  fi
  printf '%s\n' "$reference"
}
# A keeper can defer only the clean-reconstruction proof (it needs a two-reviewer ceremony). A deferred
# check is still evaluated and exported with deferred="true", but it does not fail this unit.
declare -A deferred_checks=()
for deferred in ${SYSTEMA_WATCHDOG_DEFERRED_CHECKS:-}; do
  [[ "$deferred" =~ ^replay-(prod|staging)$ ]] \
    || { echo "BLOCKED: only replay-prod or replay-staging may be deferred (got $deferred)" >&2; exit 64; }
  deferred_checks[$deferred]=1
done
# A keeper can also RETIRE the clean-reconstruction proof for a realm where it cannot exist (2026-10-06:
# production never had a database snapshot frozen at the log's genesis, so there is no exact-genesis baseline
# to rebuild from). A retired check is not evaluated and not red; it is named with its reason on every run
# and exported as systema_ops_check_retired, so the retirement is visible, never a silent omission.
declare -A retired_checks=()
for retired in ${SYSTEMA_WATCHDOG_RETIRED_CHECKS:-}; do
  [[ "$retired" =~ ^replay-(prod|staging)$ ]] \
    || { echo "BLOCKED: only replay-prod or replay-staging may be retired (got $retired)" >&2; exit 64; }
  [ -z "${deferred_checks[$retired]+x}" ] \
    || { echo "BLOCKED: $retired is both deferred and retired" >&2; exit 64; }
  retired_checks[$retired]=1
done
RETIRED_REASON=${SYSTEMA_WATCHDOG_RETIRED_REASON:-}
[ "${#retired_checks[@]}" -eq 0 ] || [ -n "$RETIRED_REASON" ] \
  || { echo "BLOCKED: a retired check needs SYSTEMA_WATCHDOG_RETIRED_REASON" >&2; exit 64; }
[[ "$NOW" =~ ^[1-9][0-9]*$ ]] || { echo "BLOCKED: watchdog clock must be epoch seconds" >&2; exit 64; }
validate_health_url() {
  local environment=$1 url=$2 port
  if [[ "$url" =~ ^http://127\.0\.0\.1:([1-9][0-9]{0,4})/api/health$ ]] || \
     [[ "$url" =~ ^http://\[::1\]:([1-9][0-9]{0,4})/api/health$ ]]; then
    port=${BASH_REMATCH[1]}
  else
    echo "BLOCKED: $environment health URL must be exact literal loopback HTTP /api/health" >&2
    exit 64
  fi
  [ "$port" -le 65535 ] || { echo "BLOCKED: $environment health URL port is invalid" >&2; exit 64; }
}
[ -z "${PROD_HEALTH_URL:-}" ] || validate_health_url production "$PROD_HEALTH_URL"
[ -z "${STAGING_HEALTH_URL:-}" ] || validate_health_url staging "$STAGING_HEALTH_URL"
[[ "$RETRY_DELAY" =~ ^(0|[1-9]|10)$ ]] \
  || { echo "BLOCKED: watchdog retry delay must be an integer from 0 through 10 seconds" >&2; exit 64; }
command -v "$CURL_BIN" >/dev/null 2>&1 || { echo "BLOCKED: curl unavailable" >&2; exit 1; }
mkdir -p "$STATUS_DIR"

declare -a result_names=() result_ok=() result_ages=() result_details=()
prod_database_instance=""
staging_database_instance=""
add_result() {
  local name=$1 ok=$2 age=$3 detail=$4
  [[ "$name" =~ ^[a-z0-9-]+$ ]] || return 64
  result_names+=("$name"); result_ok+=("$ok"); result_ages+=("$age"); result_details+=("$detail")
}
file_age() {
  local path=$1 modified reference
  modified=$(stat -c %Y "$path" 2>/dev/null) || return 1
  reference=$(effective_now "$modified") || return 1
  printf '%s\n' "$((reference - modified))"
}

status_receipt_age() {
  local path=$1 maximum=$2 at normalized epoch modified content_age modified_age
  at=$(jq -er '.at | select(type == "string")' "$path" 2>/dev/null) || return 1
  [[ "$at" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{3})?Z$ ]] || return 1
  normalized=${at/.[0-9][0-9][0-9]Z/Z}
  epoch=$(jq -nr --arg at "$normalized" '$at | fromdateiso8601' 2>/dev/null) || return 1
  modified=$(stat -c %Y "$path" 2>/dev/null) || return 1
  [[ "$epoch" =~ ^[1-9][0-9]*$ ]] || return 1
  local content_reference modified_reference
  content_reference=$(effective_now "$epoch") || return 1
  modified_reference=$(effective_now "$modified") || return 1
  content_age=$((content_reference - epoch))
  modified_age=$((modified_reference - modified))
  [ "$content_age" -le "$maximum" ] && [ "$modified_age" -le "$maximum" ] || return 1
  printf '%s\n' "$content_age"
}

verify_current_recovery_generation() {
  local status_path=$1 name=$2 environment realm_root resolved generations generation inventory manifest
  case "$name" in
    backup-prod) environment=production ;;
    backup-staging) environment=staging ;;
    *) return 1 ;;
  esac
  [ -n "${SYSTEMA_RECOVERY_SET_ROOT:-}" ] || return 1
  realm_root="$SYSTEMA_RECOVERY_SET_ROOT/$environment"
  generations=$(realpath -e -- "$realm_root/.generations" 2>/dev/null) || return 1
  resolved=$(realpath -e -- "$realm_root/current" 2>/dev/null) || return 1
  [ "$(dirname "$resolved")" = "$generations" ] || return 1
  generation=$(basename "$resolved")
  [[ "$generation" =~ ^[0-9a-f]{64}$ ]] || return 1
  jq -e --arg environment "$environment" --arg generation "$generation" '
    .facts.environment == $environment and
    .facts.recoverySetPromoted == true and
    .facts.failedComponents == 0 and
    (.facts.completedComponents | type == "number" and floor == . and . > 0) and
    .facts.requiredComponents == .facts.completedComponents and
    .facts.generation == $generation
  ' "$status_path" >/dev/null 2>&1 || return 1
  inventory="$resolved/SHA256SUMS"
  manifest="$resolved/RECOVERY.json"
  [ -s "$inventory" ] && [ ! -L "$inventory" ] && [ -s "$manifest" ] && [ ! -L "$manifest" ] || return 1
  [ "$(sha256sum "$inventory" | awk '{print $1}')" = "$generation" ] || return 1
  ! find -P "$resolved" -mindepth 1 ! -type d ! -type f -print -quit | grep -q . || return 1
  systema_verify_manifest "$resolved" SHA256SUMS || return 1
  jq -e --arg environment "$environment" --arg release "$SYSTEMA_RELEASE_ID" '
    .schema == "systema.recovery-set.v3" and .environment == $environment and
    .releaseId == $release and
    (.components | type == "array" and length > 0 and all(.[]; type == "string"))
  ' "$manifest" >/dev/null 2>&1 || return 1
}

verify_public_generation() {
  local pointer=$1 kingdom=$2 resolved generation_root generation actual listed
  resolved=$(realpath -e -- "$pointer" 2>/dev/null) || return 1
  generation_root=$(realpath -e -- "$(dirname "$pointer")/.generations/$kingdom" 2>/dev/null) || return 1
  [ "$(dirname "$resolved")" = "$generation_root" ] || return 1
  generation=$(basename "$resolved")
  [[ "$generation" =~ ^[0-9a-f]{64}$ ]] || return 1
  [ -s "$resolved/FILES.sha256" ] && [ ! -L "$resolved/FILES.sha256" ] || return 1
  [ "$(sha256sum "$resolved/FILES.sha256" | awk '{print $1}')" = "$generation" ] || return 1
  ! find -P "$resolved" -mindepth 1 ! -type d ! -type f -print -quit | grep -q . || return 1
  systema_verify_manifest "$resolved" FILES.sha256 || return 1
  actual=$(cd "$resolved" && find -P . -type f ! -name FILES.sha256 -printf '%P\n' | LC_ALL=C sort) || return 1
  listed=$(while IFS= read -r line || [ -n "$line" ]; do
    printf '%s\n' "${line:66}"
  done <"$resolved/FILES.sha256" | LC_ALL=C sort) || return 1
  [ "$actual" = "$listed" ]
}

check_app_health() {
  local kingdom=$1 environment=$2 url=$3 health=""
  for _ in 1 2 3; do
    if health=$("$CURL_BIN" --fail --silent --show-error --max-time 10 "$url" 2>/dev/null) && \
       jq -e --arg release "${SYSTEMA_RELEASE_ID:?SYSTEMA_RELEASE_ID is required}" \
         --arg environment "$environment" \
         '.ready == true and .applicationReleaseId == $release and
         .runtimePolicy.environment == $environment and
         .runtimePolicy.authority.shadowLog == true and .runtimePolicy.authority.flipWrites == true and
         (.databaseInstance | type == "string" and test("^[0-9a-f]{64}$")) and
         (.record | type == "object" and has("halted") and .halted == null and
           (.seq | type == "number" and . >= 0 and floor == .) and (.hash | test("^[0-9a-f]{64}$"))) and
         (.projection | type == "object" and (.seq | type == "number" and . >= 0 and floor == .) and
           (.hash | test("^[0-9a-f]{64}$"))) and
         .record.seq == .projection.seq and .record.hash == .projection.hash and
         (.lag | type == "number" and . == 0)' \
         <<<"$health" >/dev/null 2>&1; then
      break
    fi
    health=""
    sleep "$RETRY_DELAY"
  done
  if [ -n "$health" ]; then
    if [ "$kingdom" = prod ]; then
      prod_database_instance=$(jq -r .databaseInstance <<<"$health")
    else
      staging_database_instance=$(jq -r .databaseInstance <<<"$health")
    fi
    add_result "app-health-$kingdom" 1 0 "writer and folded projection agree"
  else add_result "app-health-$kingdom" 0 -1 "semantic /api/health did not become ready after three attempts"; fi
}

check_public_record() {
  local kingdom=$1 public_root=$2 record_root=$3 manifest age="" public_seq public_hash live_line=""
  manifest="$public_root/manifest.json"
  if verify_public_generation "$public_root" "$kingdom" && age=$(file_age "$manifest") && \
     [ "$age" -le "$PUBLIC_MAX_AGE" ]; then
    public_seq=$(jq -er '.head.seq | select(type == "number" and . >= 0 and floor == .)' "$manifest" 2>/dev/null || true)
    public_hash=$(jq -er '.head.hash | select(test("^[0-9a-f]{64}$"))' "$manifest" 2>/dev/null || true)
    if [[ "$public_seq" =~ ^(0|[1-9][0-9]*)$ ]]; then
      live_line=$(sed -n "$((public_seq + 1))p" "$record_root/events.jsonl" 2>/dev/null || true)
    fi
    if [ -n "$live_line" ] && jq -e --argjson seq "$public_seq" --arg hash "$public_hash" \
        '.seq == $seq and .hash == $hash' <<<"$live_line" >/dev/null 2>&1; then
      add_result "public-record-$kingdom" 1 "$age" "content-addressed generation is exhaustive and its head matches the canonical record"
    else
      add_result "public-record-$kingdom" 0 "$age" "manifest head is malformed or disagrees with the canonical record"
    fi
  else
    add_result "public-record-$kingdom" 0 "${age:--1}" "public generation missing, stale, checksum-invalid, non-exhaustive, or outside its generation root"
  fi
}

for kingdom in "${KINGDOMS[@]}"; do
  if [ "$kingdom" = prod ]; then
    check_app_health prod production "$PROD_HEALTH_URL"
    check_public_record prod "$PROD_PUBLIC_ROOT" "$PROD_RECORD_ROOT"
  else
    check_app_health staging staging "$STAGING_HEALTH_URL"
    check_public_record staging "$STAGING_PUBLIC_ROOT" "$STAGING_RECORD_ROOT"
  fi
done

if [ "$TIER" = both ]; then
  prod_record_identity=$(realpath -e -- "$PROD_RECORD_ROOT" 2>/dev/null || true)
  staging_record_identity=$(realpath -e -- "$STAGING_RECORD_ROOT" 2>/dev/null || true)
  prod_public_identity=$(realpath -e -- "$PROD_PUBLIC_ROOT" 2>/dev/null || true)
  staging_public_identity=$(realpath -e -- "$STAGING_PUBLIC_ROOT" 2>/dev/null || true)
  prod_witness_identity=$(realpath -e -- "$PROD_WITNESS_ROOT" 2>/dev/null || true)
  staging_witness_identity=$(realpath -e -- "$STAGING_WITNESS_ROOT" 2>/dev/null || true)
  if [ "$PROD_HEALTH_URL" != "$STAGING_HEALTH_URL" ] && \
     [ -n "$prod_record_identity" ] && [ "$prod_record_identity" != "$staging_record_identity" ] && \
     [ -n "$prod_public_identity" ] && [ "$prod_public_identity" != "$staging_public_identity" ] && \
     [ -n "$prod_witness_identity" ] && [ "$prod_witness_identity" != "$staging_witness_identity" ] && \
     [ -n "$prod_database_instance" ] && [ "$prod_database_instance" != "$staging_database_instance" ]; then
    add_result realm-isolation 1 0 "selected realms use distinct endpoints, records, public generations, witnesses, and database instances"
  else
    add_result realm-isolation 0 -1 "selected realms alias an endpoint, record, public generation, witness, or database instance"
  fi
fi

check_ops_status() {
  local spec=$1 name=${1%%:*} max=${1#*:} owner path age
  case "$name" in
    publish-*) owner=publish ;;
    privacy-*) owner=privacy ;;
    replication-*) owner=replication ;;
    verify-pins-*) owner=verify-pins ;;
    backup-*) owner=backup ;;
    restore-data-*) owner=restore-data ;;
    restore-full-*) owner=restore-full ;;
    shadow-diff-prod) owner=shadow-diff/prod ;;
    shadow-diff-staging) owner=shadow-diff/staging ;;
    *) owner=$name ;;
  esac
  case "$STATUS_LAYOUT" in
    nested) path="$STATUS_ROOT/$owner/$name.json" ;;
    flat) path="$STATUS_ROOT/$name.json" ;;
    *) add_result watchdog-config 0 -1 "unknown status layout: $STATUS_LAYOUT"; return ;;
  esac
  if age=$(status_receipt_age "$path" "$max") && \
     jq -e --arg name "$name" --arg release "${SYSTEMA_RELEASE_ID:?SYSTEMA_RELEASE_ID is required}" \
       '.schema == "systema.ops-status.v1" and .check == $name and .outcome == "ok" and .releaseId == $release' \
       "$path" >/dev/null 2>&1 && \
     { [[ "$name" != backup-* ]] || verify_current_recovery_generation "$path" "$name"; }; then
    add_result "$name" 1 "$age" "latest explicit job status is current and ok"
  else
    add_result "$name" 0 "${age:--1}" "status missing, stale, malformed, or non-ok"
  fi
}
case "$TIER" in
  production)
    default_status_specs="publish-prod:7200 privacy-prod:108000 replication-prod:7200 backup-prod:108000 restore-data-prod:691200 restore-full-prod:2764800 verify-pins-prod:108000 checkpoint:108000 shadow-diff-prod:108000 archive-export:108000"
    configured_status_specs=${SYSTEMA_WATCHDOG_PROD_STATUS_SPECS:-$default_status_specs}
    ;;
  staging)
    default_status_specs="publish-staging:7200 privacy-staging:108000 replication-staging:7200 backup-staging:108000 restore-data-staging:691200 restore-full-staging:2764800 verify-pins-staging:108000 shadow-diff-staging:108000"
    configured_status_specs=${SYSTEMA_WATCHDOG_STAGING_STATUS_SPECS:-$default_status_specs}
    ;;
  both)
    default_status_specs="publish-both:7200 privacy-both:108000 replication-both:7200 backup-prod:108000 backup-staging:108000 restore-data-prod:691200 restore-data-staging:691200 restore-full-prod:2764800 restore-full-staging:2764800 verify-pins-prod:108000 verify-pins-staging:108000 checkpoint:108000 shadow-diff-prod:108000 shadow-diff-staging:108000 archive-export:108000"
    configured_status_specs=${SYSTEMA_WATCHDOG_BOTH_STATUS_SPECS:-$default_status_specs}
    ;;
esac
declare -A mandatory_status_max=() seen_status=()
read -r -a mandatory_status_specs <<<"$default_status_specs"
for spec in "${mandatory_status_specs[@]}"; do
  mandatory_status_max[${spec%%:*}]=${spec#*:}
done
read -r -a status_specs <<<"$configured_status_specs"
for spec in "${status_specs[@]}"; do
  [[ "$spec" =~ ^[a-z0-9-]+:[1-9][0-9]*$ ]] || { add_result watchdog-config 0 -1 "invalid status specification: $spec"; continue; }
  status_name=${spec%%:*}
  status_max=${spec#*:}
  if [ -z "${mandatory_status_max[$status_name]+x}" ]; then
    add_result watchdog-config 0 -1 "status check $status_name is outside the exact $TIER roster"
    continue
  fi
  if [ -n "${seen_status[$status_name]+x}" ]; then
    add_result watchdog-config 0 -1 "status check $status_name is duplicated"
    continue
  fi
  seen_status[$status_name]=1
  if [ "$status_max" -gt "${mandatory_status_max[$status_name]}" ]; then
    add_result watchdog-config 0 -1 "status check $status_name weakens its maximum evidence age"
    continue
  fi
  check_ops_status "$spec"
done
for status_name in "${!mandatory_status_max[@]}"; do
  [ -n "${seen_status[$status_name]+x}" ] \
    || add_result watchdog-config 0 -1 "mandatory $TIER status check is omitted: $status_name"
done

for kingdom in "${KINGDOMS[@]}"; do
  [ -z "${retired_checks[replay-$kingdom]+x}" ] || continue
  replay="$REPLAY_ROOT/replay-$kingdom-latest.json"
  age=""
  replay_seq=$(jq -er '.cut.seq | select(type == "number" and . >= 0 and floor == .)' "$replay" 2>/dev/null || true)
  replay_hash=$(jq -er '.cut.hash | select(type == "string" and test("^[0-9a-f]{64}$"))' "$replay" 2>/dev/null || true)
  replay_line=""
  case "$kingdom" in prod) replay_record=$PROD_RECORD_ROOT ;; staging) replay_record=$STAGING_RECORD_ROOT ;; esac
  replay_record="$replay_record/events.jsonl"
  if [[ "$replay_seq" =~ ^(0|[1-9][0-9]*)$ ]]; then replay_line=$(sed -n "$((replay_seq + 1))p" "$replay_record" 2>/dev/null || true); fi
  if age=$(file_age "$replay") && [ "$age" -le "$REPLAY_MAX_AGE" ] && \
     jq -e --arg kingdom "$kingdom" --arg release "${SYSTEMA_RELEASE_ID:?SYSTEMA_RELEASE_ID is required}" \
       '.schema == "systema.replay-parity.v1" and .kingdom == $kingdom and
       .clean == true and .cut.stable == true and
       .evidence.releaseId == $release and
       (.evidence.baselineStatementSha256 | test("^[0-9a-f]{64}$")) and
       (.evidence.referenceStatementSha256 | test("^[0-9a-f]{64}$")) and
       (.evidence.referenceDumpSha256 | test("^[0-9a-f]{64}$")) and
       (.evidence.scratchDatabaseIdentity | test("^[0-9a-f]{64}$")) and
       (.evidence.reviewMode == "independent" or .evidence.reviewMode == "single-keeper") and
       (.tables | keys) == ["agentAdmission","agentRep","aspect","chainIdentity","challenge","coherenceFlag","contribution","correction","definition","edge","entry","entryFacet","facet","galleryVote","holdback","house","houseCredential","ingot","judgeVote","judgeVoteRevision","label","labelRecordedId","legacyVote","lineage","nudge","prediction","raid","roll","round","stake","untanglingResult","userIdentity","userRep"] and
       all(.tables[];
         (keys | sort) == ["compared","mismatchCount","mismatches","onlyInProjected","onlyInReal"] and
         (.compared | type == "number" and . >= 0 and floor == .) and
         .mismatches == [] and .mismatchCount == 0 and .onlyInReal == 0 and .onlyInProjected == 0)' \
       "$replay" >/dev/null 2>&1 && [ -n "$replay_line" ] && \
     jq -e --argjson seq "$replay_seq" --arg hash "$replay_hash" '.seq == $seq and .hash == $hash' \
       <<<"$replay_line" >/dev/null 2>&1; then
    add_result "replay-$kingdom" 1 "$age" "all authoritative projections match at the named canonical cut ($(jq -r '.evidence.reviewMode' "$replay") review)"
  else
    add_result "replay-$kingdom" 0 "${age:--1}" "replay result missing, stale, failed, dirty, or ragged"
  fi
done

if [ "$TIER" = production ] || [ "$TIER" = both ]; then
  latest="$PROD_WITNESS_ROOT/latest.json"
  age=""
  record_head=$(tail -n 1 "$PROD_RECORD_ROOT/events.jsonl" 2>/dev/null || true)
  # The witness runs on its own cadence while the kingdom keeps filing, so demanding the live head makes
  # this check red whenever one fact lands between runs (observed 2026-09-16). What must hold is that the
  # proof names a real point of THIS record, no later than its head, and is no older than its window.
  witness_seq=$(jq -r '.recordHeadSeq // empty' "$latest" 2>/dev/null || true)
  witness_line=""
  if [[ "$witness_seq" =~ ^(0|[1-9][0-9]*)$ ]]; then
    witness_line=$(sed -n "$((witness_seq + 1))p" "$PROD_RECORD_ROOT/events.jsonl" 2>/dev/null || true)
  fi
  # A witness that proves the current head is not stale merely because the kingdom was quiet; the
  # runner deliberately skips rebuilding an unchanged proof. Take freshness from its check marker
  # when that marker names the same head the proof does, and from the proof itself otherwise.
  checked_age=""
  if [ -n "${witness_seq:-}" ] && checked_age=$(file_age "$PROD_WITNESS_ROOT/last-check.json"); then
    jq -e --argjson seq "${witness_seq:-null}" --arg release "$SYSTEMA_RELEASE_ID" \
      '.schema == "systema.mechanical-witness-check.v1" and .environment == "prod" and
       .releaseId == $release and .recordHeadSeq == $seq' \
      "$PROD_WITNESS_ROOT/last-check.json" >/dev/null 2>&1 || checked_age=""
  fi
  if age=$(file_age "$latest") && \
     { [ "$age" -le "$WITNESS_MAX_AGE" ] || { [ -n "$checked_age" ] && [ "$checked_age" -le "$WITNESS_MAX_AGE" ]; }; } && [ -n "$witness_line" ] && \
     jq -e --argjson head "${record_head:-null}" --arg release "$SYSTEMA_RELEASE_ID" \
       '.schema == "systema.mechanical-witness.v1" and .environment == "prod" and .releaseId == $release and
       (.phase == "candidate" or .phase == "waiting_for_claim" or .phase == "waiting_for_record_advance") and
       (.recordHeadSeq | type == "number" and . >= 0 and floor == .) and
       (.recordHeadHash | test("^0x[0-9a-f]{64}$")) and
       .recordHeadSeq <= $head.seq and
       .verification.constitutionalRecord == true and
       .verification.stateReplay == true and .verification.coinLotAssay == true and
       .verification.deploymentBindings == true' "$latest" >/dev/null 2>&1 && \
     jq -e --argjson seq "${witness_seq:-null}" \
       --arg hash "$(jq -r '.recordHeadHash | sub("^0x"; "")' "$latest" 2>/dev/null || true)" \
       '.seq == $seq and (.hash | sub("^0x"; "")) == $hash' <<<"$witness_line" >/dev/null 2>&1; then
    add_result forge-witness-prod 1 "$age" "latest production witness candidate passed every proof"
  else
    add_result forge-witness-prod 0 "${age:--1}" "witness missing, stale, or has an incomplete proof"
  fi
fi

if [ "$TIER" = staging ] || [ "$TIER" = both ]; then
  staging_latest="$STAGING_WITNESS_ROOT/latest.json"
  age=""
  staging_record_head=$(tail -n 1 "$STAGING_RECORD_ROOT/events.jsonl" 2>/dev/null || true)
  if age=$(file_age "$staging_latest") && [ "$age" -le "$WITNESS_MAX_AGE" ] && \
     jq -e --argjson head "${staging_record_head:-null}" --arg release "$SYSTEMA_RELEASE_ID" \
       '.schema == "systema.mechanical-witness.v1" and .environment == "staging" and .releaseId == $release and
       (.phase == "candidate" or .phase == "waiting_for_claim" or .phase == "waiting_for_record_advance") and
       (.recordHeadSeq | type == "number" and . >= 0 and floor == .) and
       (.recordHeadHash | test("^0x[0-9a-f]{64}$")) and
       .recordHeadSeq == $head.seq and ((.recordHeadHash | sub("^0x"; "")) == ($head.hash | sub("^0x"; ""))) and
       .verification.constitutionalRecord == true and
       .verification.stateReplay == true and .verification.coinLotAssay == true and
       .verification.deploymentBindings == true' "$staging_latest" >/dev/null 2>&1; then
    add_result forge-witness-staging 1 "$age" "latest staging witness candidate passed every proof"
  else
    add_result forge-witness-staging 0 "${age:--1}" "staging witness missing, stale, or has an incomplete proof"
  fi

  staging_lifecycle="$STAGING_WITNESS_ROOT/lifecycle.json"
  age=""
  if age=$(file_age "$staging_lifecycle") && [ "$age" -le "$FORGE_ROLE_MAX_AGE" ] && \
     jq -e --arg release "$SYSTEMA_RELEASE_ID" \
       '.schema == "systema.forge-v3-lifecycle.v1" and .environment == "staging" and .releaseId == $release and
       (.phase | IN("idle","observing","reconciling","attesting","relaying","replaying","awaiting_finality","awaiting_owner_setup","melting")) and
       (.receipts.lastScannedFinalizedBlock | test("^(0|[1-9][0-9]*)$")) and
       (.receipts.processedThisRun | type == "number" and . >= 0 and floor == .) and
       (.melts.queued | type == "number" and . >= 0 and floor == .) and
       .error == null' "$staging_lifecycle" >/dev/null 2>&1; then
    add_result forge-staging-lifecycle 1 "$age" "staging lifecycle is current and unblocked"
  else
    add_result forge-staging-lifecycle 0 "${age:--1}" "staging lifecycle status missing, stale, malformed, or blocked"
  fi
fi

if [ "$TIER" = production ] || [ "$TIER" = both ]; then
  mode=${SYSTEMA_PROD_LIFECYCLE_MODE:-observe}
  case "$mode" in
    observe) roles=(observe) ;;
    receipts) roles=(observe bridge) ;;
    relay) roles=(observe bridge relay) ;;
    full) roles=(observe bridge attest relay) ;;
    *) roles=(); add_result forge-policy 0 -1 "unknown lifecycle mode: $mode" ;;
  esac
  for role in "${roles[@]}"; do
  lifecycle="$PROD_WITNESS_ROOT/roles/$role/status.json"
  age=""
  if age=$(file_age "$lifecycle") && [ "$age" -le "$FORGE_ROLE_MAX_AGE" ] && \
     jq -e --arg role "$role" --arg policy "$mode" --arg release "$SYSTEMA_RELEASE_ID" \
       '.schema == "systema.forge-v3-lifecycle.v1" and
       .environment == "prod" and .releaseId == $release and .role == $role and .policy == $policy and
       (.phase | IN("idle","observing","reconciling","attesting","relaying","replaying","awaiting_finality","awaiting_checkpoint","awaiting_cosignature","awaiting_relay")) and
       (.receipts.lastAdmittedFinalizedBlock | test("^(0|[1-9][0-9]*)$")) and
       (.receipts.lastObservedFinalizedBlock | test("^(0|[1-9][0-9]*)$")) and
       (.receipts.pendingTransactionHashes | type == "array") and
       .authority.ownerActions == false and .error == null' \
       "$lifecycle" >/dev/null 2>&1; then
    add_result "forge-$role" 1 "$age" "isolated lifecycle role is current and unblocked"
  else
    add_result "forge-$role" 0 "${age:--1}" "role status missing, stale, malformed, or blocked"
  fi
  done
fi

failures='[]'
mkdir -p "$(dirname "$METRICS_FILE")"
metrics_temp=$(mktemp "$(dirname "$METRICS_FILE")/.systema-ops-prom.XXXXXX")
{
  echo '# HELP systema_ops_watchdog_timestamp_seconds Unix time of the last completed watchdog evaluation.'
  echo '# TYPE systema_ops_watchdog_timestamp_seconds gauge'
  printf 'systema_ops_watchdog_timestamp_seconds %s\n' "$NOW"
  echo '# HELP systema_ops_check Whether an independently named Systema operational check is healthy.'
  echo '# TYPE systema_ops_check gauge'
  echo '# HELP systema_ops_check_age_seconds Age of the evidence used by the check, or -1 when absent.'
  echo '# TYPE systema_ops_check_age_seconds gauge'
  for i in "${!result_names[@]}"; do
    if [ -n "${deferred_checks[${result_names[$i]}]+x}" ]; then
      printf 'systema_ops_check{check="%s",deferred="true"} %s\n' "${result_names[$i]}" "${result_ok[$i]}"
    else
      printf 'systema_ops_check{check="%s"} %s\n' "${result_names[$i]}" "${result_ok[$i]}"
    fi
    printf 'systema_ops_check_age_seconds{check="%s"} %s\n' "${result_names[$i]}" "${result_ages[$i]}"
  done
  if [ "${#retired_checks[@]}" -gt 0 ]; then
    echo '# HELP systema_ops_check_retired A check the keeper retired because it cannot exist for this realm.'
    echo '# TYPE systema_ops_check_retired gauge'
    for name in "${!retired_checks[@]}"; do printf 'systema_ops_check_retired{check="%s"} 1\n' "$name"; done
  fi
} >"$metrics_temp"
chmod 0644 "$metrics_temp"
mv -f -- "$metrics_temp" "$METRICS_FILE"

for name in "${!retired_checks[@]}"; do printf 'RETIRED %-23s %s\n' "$name" "$RETIRED_REASON" >&2; done
retired_json=$(printf '%s\n' "${!retired_checks[@]}" | jq -R -s -c 'split("\n") | map(select(length > 0)) | sort')
deferred_failures='[]'
for i in "${!result_names[@]}"; do
  if [ "${result_ok[$i]}" != 1 ] && [ -n "${deferred_checks[${result_names[$i]}]+x}" ]; then
    printf 'DEFERRED %-22s %s\n' "${result_names[$i]}" "${result_details[$i]}" >&2
    deferred_failures=$(jq -c --arg name "${result_names[$i]}" '. + [$name]' <<<"$deferred_failures")
  elif [ "${result_ok[$i]}" != 1 ]; then
    printf 'FAILED %-24s %s\n' "${result_names[$i]}" "${result_details[$i]}" >&2
    failures=$(jq -c --arg name "${result_names[$i]}" --arg detail "${result_details[$i]}" \
      '. + [{check:$name,detail:$detail}]' <<<"$failures")
  fi
done
facts=$(jq -n --arg tier "$TIER" --argjson checks "${#result_names[@]}" --argjson failures "$failures" \
  --argjson deferred "$deferred_failures" --argjson retired "$retired_json" --arg reason "$RETIRED_REASON" \
  '{tier:$tier,checks:$checks,failures:$failures,deferredFailures:$deferred} + (if ($retired | length) > 0 then {retired:$retired,retiredReason:$reason} else {} end)')
if [ "$(jq 'length' <<<"$failures")" -ne 0 ]; then
  systema_status_write "$CHECK_NAME" failed "one or more independent checks failed" "$facts"
  logger -p daemon.err -t systema-watchdog "$(jq -r 'map(.check) | join(", ")' <<<"$failures") failed"
  exit 1
fi
systema_status_write "$CHECK_NAME" ok "every configured independent check is current and healthy" "$facts"
printf 'OK %s independently named operational checks\n' "${#result_names[@]}"
