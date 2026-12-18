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
# Compare a canonical fold with the current PostgreSQL projection at one cursor cut. The selected
# release and record are read-only; only a separate diagnostics tree and status receipt are writable.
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

tier=${1:-}
[ "$#" -eq 1 ] || { echo "BLOCKED: shadow diff accepts exactly one tier" >&2; exit 64; }
case "$tier" in prod|staging) ;; *) echo "BLOCKED: shadow diff tier must be prod or staging" >&2; exit 64 ;; esac

outcome=failed
detail="shadow diff exited before producing a validated parity verdict"
facts=$(jq -n --arg tier "$tier" '{tier:$tier}')
OUTPUT=
REPORT_PRODUCED=0
report_resolved=
KEEP=
prune_reports() {
  [ "$REPORT_PRODUCED" -eq 1 ] || return 0
  local name i
  local -a candidates=() reports=()
  mapfile -d '' -t candidates < <(
    find "$report_resolved" -mindepth 1 -maxdepth 1 -type f -name 'diff-*.json' \
      ! -name 'diff-latest.json' ! -name 'diff-last-clean.json' -printf '%f\0' | sort -zr
  )
  for name in "${candidates[@]}"; do
    if [[ "$name" =~ ^diff-[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}-[0-9]{2}-[0-9]{2}-[0-9]{3}Z\.json$ ]]; then
      reports+=("$name")
    fi
  done
  for ((i=KEEP; i<${#reports[@]}; i++)); do
    rm -f -- "$report_resolved/${reports[$i]}" || return 1
  done
}
cleanup() {
  local original_rc=$? final_rc
  final_rc=$original_rc
  # EXIT traps do not adopt a function's return status. Disable recursion and exit explicitly after
  # cleanup so a successful proof cannot hide failed retention or a missing current status receipt.
  trap - EXIT
  if [ -n "$OUTPUT" ] && ! rm -f -- "$OUTPUT"; then
    [ "$final_rc" -ne 0 ] || final_rc=1
    outcome=failed
    detail="shadow diff produced evidence but temporary output cleanup failed"
  fi
  if ! prune_reports; then
    [ "$final_rc" -ne 0 ] || final_rc=1
    outcome=failed
    detail="shadow diff produced evidence but bounded retention failed"
  fi
  if ! systema_status_write "shadow-diff-$tier" "$outcome" "$detail" "$facts"; then
    printf 'BLOCKED: shadow diff could not persist its current status receipt\n' >&2
    [ "$final_rc" -ne 0 ] || final_rc=1
  fi
  exit "$final_rc"
}
trap cleanup EXIT

case "$tier" in
  prod)
    RECORD_ROOT=${SYSTEMA_PROD_RECORD_ROOT:?SYSTEMA_PROD_RECORD_ROOT is required}
    HEALTH_URL=${SYSTEMA_PROD_HEALTH_URL:?SYSTEMA_PROD_HEALTH_URL is required}
    DB_ROLE=${SYSTEMA_DIAGNOSTICS_PROD_DB_ROLE:?SYSTEMA_DIAGNOSTICS_PROD_DB_ROLE is required}
    DB_NAME=${SYSTEMA_DIAGNOSTICS_PROD_DB_NAME:?SYSTEMA_DIAGNOSTICS_PROD_DB_NAME is required}
    BEDROCK_MANIFEST="$ROOT/records/systema-bedrock-provenance-v1.json"
    APP_ENVIRONMENT=production
    ;;
  staging)
    RECORD_ROOT=${SYSTEMA_STAGING_RECORD_ROOT:?SYSTEMA_STAGING_RECORD_ROOT is required}
    HEALTH_URL=${SYSTEMA_STAGING_HEALTH_URL:?SYSTEMA_STAGING_HEALTH_URL is required}
    DB_ROLE=${SYSTEMA_DIAGNOSTICS_STAGING_DB_ROLE:?SYSTEMA_DIAGNOSTICS_STAGING_DB_ROLE is required}
    DB_NAME=${SYSTEMA_DIAGNOSTICS_STAGING_DB_NAME:?SYSTEMA_DIAGNOSTICS_STAGING_DB_NAME is required}
    BEDROCK_MANIFEST="$ROOT/records/systema-staging-bedrock-provenance-v1.json"
    APP_ENVIRONMENT=staging
    ;;
esac

REPORT_ROOT=${SYSTEMA_SHADOW_DIFF_REPORT_ROOT:?SYSTEMA_SHADOW_DIFF_REPORT_ROOT is required}
case "$REPORT_ROOT" in /|/var|/var/backups|/var/backups/systema|/tmp) echo "BLOCKED: unsafe shadow-diff report root" >&2; exit 64 ;; esac
[[ "$REPORT_ROOT" == /* ]] || { echo "BLOCKED: shadow-diff report root must be absolute" >&2; exit 64; }
[ -d "$REPORT_ROOT" ] && [ ! -L "$REPORT_ROOT" ] \
  || { echo "BLOCKED: shadow-diff report root is absent or a symlink" >&2; exit 1; }
REPORT_DIR="$REPORT_ROOT/$tier"
[ -d "$REPORT_DIR" ] && [ ! -L "$REPORT_DIR" ] \
  || { echo "BLOCKED: tier shadow-diff report directory is absent or a symlink" >&2; exit 1; }

record_resolved=$(realpath -e -- "$RECORD_ROOT")
report_resolved=$(realpath -e -- "$REPORT_DIR")
[[ "$report_resolved/" != "$record_resolved/"* && "$record_resolved/" != "$report_resolved/"* ]] \
  || { echo "BLOCKED: shadow-diff reports and canonical record must be disjoint trees" >&2; exit 1; }
[ -f "$RECORD_ROOT/events.jsonl" ] && [ ! -L "$RECORD_ROOT/events.jsonl" ] && [ -s "$RECORD_ROOT/events.jsonl" ] && \
  [ -f "$RECORD_ROOT/genesis-state.json" ] && [ ! -L "$RECORD_ROOT/genesis-state.json" ] && [ -s "$RECORD_ROOT/genesis-state.json" ] \
  || { echo "BLOCKED: complete canonical record input is absent" >&2; exit 1; }

KEEP=${SYSTEMA_SHADOW_DIFF_KEEP:-30}
[[ "$KEEP" =~ ^[1-9][0-9]{0,3}$ ]] \
  || { echo "BLOCKED: SYSTEMA_SHADOW_DIFF_KEEP must be an integer from 1 through 9999" >&2; exit 64; }
# Crash debris is not evidence. Remove only exact, old temporary names; current work remains
# untouched, and detailed evidence is pruned only after this attempt produces a validated report.
find "$report_resolved" -mindepth 1 -maxdepth 1 -type f -mmin +1440 \
  \( -name '.runner-output.*' -o -name 'diff-*.json.*.tmp' \) -delete

CREDENTIAL_ROOT=${CREDENTIALS_DIRECTORY:-}
DATABASE_URL_FILE=${SYSTEMA_SHADOW_DIFF_DATABASE_URL_FILE:-${CREDENTIAL_ROOT:+$CREDENTIAL_ROOT/database-url}}
[ -f "$DATABASE_URL_FILE" ] && [ ! -L "$DATABASE_URL_FILE" ] && [ -r "$DATABASE_URL_FILE" ] \
  || { echo "BLOCKED: isolated diagnostics database credential is absent, unreadable, or a symlink" >&2; exit 1; }
case "$(credential_effective_mode "$DATABASE_URL_FILE")" in
  400|600) ;;
  *) echo "BLOCKED: diagnostics database credential must have mode 0400 or 0600" >&2; exit 1 ;;
esac
[ "$DB_ROLE" = systema_diagnostics ] \
  || { echo "BLOCKED: shadow diff requires the dedicated systema_diagnostics database role" >&2; exit 1; }
[[ "$DB_NAME" =~ ^[a-z_][a-z0-9_]{0,62}$ ]] \
  || { echo "BLOCKED: diagnostics database name is invalid" >&2; exit 64; }

OUTPUT=$(mktemp "$REPORT_DIR/.runner-output.XXXXXX")

runner_rc=0
if SYSTEMA_SHADOW_DIFF_EXPECTED_ENVIRONMENT="$APP_ENVIRONMENT" \
   SYSTEMA_SHADOW_DIFF_DATABASE_URL_FILE="$DATABASE_URL_FILE" \
   SYSTEMA_SHADOW_DIFF_DB_ROLE="$DB_ROLE" \
   SYSTEMA_SHADOW_DIFF_DB_NAME="$DB_NAME" \
   SYSTEMA_SHADOW_DIFF_HEALTH_URL="$HEALTH_URL" \
   BEDROCK_MANIFEST_PATH="$BEDROCK_MANIFEST" \
   SHADOW_LOG_DIR="$RECORD_ROOT" \
   SHADOW_DIFF_REPORT_DIR="$REPORT_DIR" \
   "$ROOT/node_modules/.bin/tsx" "$ROOT/tools/shadow-diff-cli.ts" >"$OUTPUT"; then
  :
else
  runner_rc=$?
fi

result_valid=0
if jq -s -e --arg root "$report_resolved" --arg release "$SYSTEMA_RELEASE_ID" '
    length == 1 and (.[0] | . as $result |
      (.clean | type == "boolean") and
      .releaseId == $release and
      (.atSeq | type == "number" and . >= 0 and floor == .) and
      (.atHash | type == "string" and test("^[0-9a-f]{64}$")) and
      (.databaseInstance | type == "string" and test("^[0-9a-f]{64}$")) and
      (.events == (.atSeq + 1)) and
      (.summary | type == "object") and
      (all(.summary[]; type == "number" and . >= 0 and floor == .)) and
      (.summary.total | type == "number" and . >= 0 and floor == .) and
      ((.dialDrift // []) | type == "array") and
      (.rulesetAuthorization | type == "object" and
        (keys == ["active","firstPolicySeq","legacyFallback","legacyUnboundDecisions","profile"]) and
        .profile == "systema.protocol-v2-ruleset-authorization.v1" and
        .legacyFallback == "63f749598c2b074b7987bf1e3a510ee8af1346b5e4f2bca6430f2213c6c01c26" and
        (.legacyUnboundDecisions | type == "number" and . >= 0 and floor == .) and
        ((.firstPolicySeq == null and .active.source == "legacy-fallback" and
          .active.rulesetHash == .legacyFallback) or
         ((.firstPolicySeq | type == "number" and . >= 0 and floor == .) and
          .active.source == "recorded-dial")) and
        (.active | type == "object" and (keys == ["rulesetHash","source"]) and
          (.rulesetHash | type == "string" and test("^[0-9a-f]{64}$")))) and
      (.transitionCompatibilities | type == "array") and
      (.coinEffectCompatibilities | type == "array") and
      (.ingotManifestProfiles | type == "array" and
        (all(.[]; type == "string" and test("^systema\\.ingot-manifest-profile\\.[a-z0-9.-]+$"))) and
        ((unique | length) == length)) and
      (.bedrockCommitment | type == "object" and
        (keys == ["attestationHash","attestationSeq","governanceAtCommit","manifestHash"]) and
        (.attestationSeq | type == "number" and . >= 1 and floor == .) and
        (.attestationHash | type == "string" and test("^[0-9a-f]{64}$")) and
        (.manifestHash | type == "string" and test("^[0-9a-f]{64}$")) and
        (.governanceAtCommit | type == "string" and test("^[0-9a-f]{64}$"))) and
      (.authoritativeRemainders | type == "array" and length == 19 and
        ([.[].category] | sort == ["agent","challenge","coherenceFlag","contribution","correction","definition","edge","entry","galleryVote","holdback","house","judgeVote","judgeVoteRevision","label","lineage","nudge","raid","stake","user"]) and
        (all(.[];
          (keys == ["baseline","category","digest","retained","rows"]) and
          (.rows | type == "number" and . >= 0 and floor == .) and
          (.digest | type == "string" and test("^[0-9a-f]{64}$")) and
          (.retained | type == "boolean") and
          (.baseline | type == "object" and keys == ["digest","rows"] and
            (.rows | type == "number" and . >= 0 and floor == .) and
            (.digest | type == "string" and test("^[0-9a-f]{64}$"))) and
          ((.retained == false) or
           (.rows == .baseline.rows and .digest == .baseline.digest))))) and
      ((.clean == true and .summary.total == 0 and ((.dialDrift // []) | length) == 0) or
       (.clean == false and (.summary.total > 0 or ((.dialDrift // []) | length) > 0))) and
      ((.clean == false) or (all(.authoritativeRemainders[]; .retained == true))) and
      (.keylessVotersExcluded | type == "number" and . >= 0 and floor == .) and
      (.report | startswith($root + "/diff-")) and
      (.observedRuntimeHead.seq | type == "number" and . == $result.atSeq and floor == .) and
      (.observedRuntimeHead.hash | type == "string" and . == $result.atHash and test("^[0-9a-f]{64}$")) and
      (.observedRuntimeHead.databaseInstance == $result.databaseInstance) and
      (.observedRuntimeHead.applicationReleaseId == $release) and
      .observedRuntimeHead.halted == null)
  ' "$OUTPUT" >/dev/null; then
  report=$(jq -r '.[0].report' < <(jq -s . "$OUTPUT"))
  report_name=${report##*/}
  if [[ "$report_name" =~ ^diff-[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}-[0-9]{2}-[0-9]{2}-[0-9]{3}Z\.json$ ]] && \
     [ "${report%/*}" = "$report_resolved" ] && [ -f "$report" ] && [ ! -L "$report" ] && \
     jq -e --slurpfile result "$OUTPUT" '
       ($result | length == 1) and .releaseId == $result[0].releaseId and
       .clean == $result[0].clean and .atSeq == $result[0].atSeq and
       .atHash == $result[0].atHash and .databaseInstance == $result[0].databaseInstance and
       .events == $result[0].events and .summary == $result[0].summary and
       .rulesetAuthorization == $result[0].rulesetAuthorization and
       .transitionCompatibilities == $result[0].transitionCompatibilities and
       .coinEffectCompatibilities == $result[0].coinEffectCompatibilities and
       .ingotManifestProfiles == $result[0].ingotManifestProfiles and
       .bedrockCommitment == $result[0].bedrockCommitment and
       .authoritativeRemainders == $result[0].authoritativeRemainders
     ' "$report" >/dev/null; then
    result_valid=1
    REPORT_PRODUCED=1
  fi
fi

if [ "$runner_rc" -ne 0 ]; then
  if [ "$runner_rc" -eq 2 ] && [ "$result_valid" -eq 1 ] && [ "$(jq -r '.clean' "$OUTPUT")" = false ]; then
    at_seq=$(jq -r '.atSeq' "$OUTPUT")
    at_hash=$(jq -r '.atHash' "$OUTPUT")
    facts=$(jq --arg tier "$tier" --arg reportSha256 "$(sha256sum "$report" | awk '{print $1}')" \
      --argjson retained "$KEEP" '{tier:$tier,clean:false,cut:{seq:.atSeq,hash:.atHash},
        databaseInstance:.databaseInstance,summary:.summary,
        dialDriftCount:((.dialDrift // []) | length),keylessVotersExcluded:.keylessVotersExcluded,
        reportSha256:$reportSha256,retentionLimit:$retained}' "$OUTPUT")
    detail="$tier fold and live projection disagree at canonical cursor $at_seq"
  else
    detail="shadow diff runner failed or emitted invalid evidence (exit $runner_rc)"
  fi
  exit "$runner_rc"
fi

if [ "$result_valid" -ne 1 ] || [ "$(jq -r '.clean' "$OUTPUT")" != true ] || \
   [ "$(jq -r '.summary.total' "$OUTPUT")" -ne 0 ]; then
  detail="shadow diff emitted a malformed, incomplete, or red verdict"
  exit 1
fi

at_seq=$(jq -r '.atSeq' "$OUTPUT")
at_hash=$(jq -r '.atHash' "$OUTPUT")
[ -f "$report" ] && [ ! -L "$report" ] \
  || { detail="shadow diff named an absent or unsafe report"; exit 1; }
[ -f "$REPORT_DIR/diff-last-clean.json" ] && [ ! -L "$REPORT_DIR/diff-last-clean.json" ] && \
  cmp -s -- "$report" "$REPORT_DIR/diff-last-clean.json" \
  || { detail="shadow diff did not atomically preserve the latest clean proof"; exit 1; }
facts=$(jq -n --arg tier "$tier" --argjson seq "$at_seq" --arg hash "$at_hash" \
  --arg databaseInstance "$(jq -r '.databaseInstance' "$OUTPUT")" \
  --argjson retained "$KEEP" \
  --arg reportSha256 "$(sha256sum "$report" | awk '{print $1}')" \
  '{tier:$tier,clean:true,cut:{seq:$seq,hash:$hash},databaseInstance:$databaseInstance,
    reportSha256:$reportSha256,total:0,retentionLimit:$retained}')
outcome=ok
detail="$tier fold and live projection agree at canonical cursor $at_seq"
printf '%s\n' "$detail"
