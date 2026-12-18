#!/usr/bin/env bash
# A privacy scanner that cannot run is a failed gate, never a clean result.
set -Eeuo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
# shellcheck source=tools/ops/lib/release-gate.sh
. "$ROOT/tools/ops/lib/release-gate.sh"
# shellcheck source=tools/ops/lib/status.sh
. "$ROOT/tools/ops/lib/status.sh"
TIER=production
if [ "$#" -gt 0 ]; then
  [ "$#" -eq 2 ] && [ "$1" = --tier ] \
    || { echo "BLOCKED: usage: privacy-gate.sh [--tier production|staging|both]" >&2; exit 64; }
  TIER=$2
fi
case "$TIER" in
  production) CHECK_NAME=privacy-prod ;;
  staging) CHECK_NAME=privacy-staging ;;
  both) CHECK_NAME=privacy-both ;;
  *) echo "BLOCKED: privacy tier must be production, staging, or both" >&2; exit 64 ;;
esac
outcome=failed
detail="privacy scanner exited before producing a clean verdict"
facts='{}'
finish() {
  local rc=$?
  systema_status_write "$CHECK_NAME" "$outcome" "$detail" "$facts" || true
  return "$rc"
}
trap finish EXIT

# Install the failure receipt before release/config validation. A missing variable or broken
# release is itself a failed privacy run; it must not disappear before the watchdog can see it.
systema_require_immutable_release "$ROOT"
LEDGER=${SYSTEMA_PRIVACY_LEDGER:-/var/backups/systema/status/privacy/privacy-gate.log}
declare -a records=() labels=()
if [ "$TIER" = production ] || [ "$TIER" = both ]; then
  records+=("${SYSTEMA_PROD_RECORD_ROOT:?SYSTEMA_PROD_RECORD_ROOT is required}")
  labels+=(production)
fi
if [ "$TIER" = staging ] || [ "$TIER" = both ]; then
  records+=("${SYSTEMA_STAGING_RECORD_ROOT:?SYSTEMA_STAGING_RECORD_ROOT is required}")
  labels+=(staging)
fi

canonical_roots='[]'
declare -A seen_roots=()
for record in "${records[@]}"; do
  [[ "$record" =~ ^/[A-Za-z0-9._/-]+$ ]] && [ "$(realpath -e -- "$record" 2>/dev/null || true)" = "$record" ] && \
    [ -d "$record" ] && [ ! -L "$record" ] \
    || { detail="record root is not one exact canonical directory: $record"; printf '%s\n' "$detail" >&2; exit 1; }
  [ -z "${seen_roots[$record]+x}" ] \
    || { detail="selected realms resolve to the same record root: $record"; printf '%s\n' "$detail" >&2; exit 1; }
  seen_roots[$record]=1
  canonical_roots=$(jq -c --arg root "$record" '. + [$root]' <<<"$canonical_roots")
  if [ ! -s "$record/events.jsonl" ] || [ ! -s "$record/genesis-state.json" ]; then
    detail="required record is absent or empty: $record"
    printf '%s\n' "$detail" >&2
    exit 1
  fi
done

if OUTPUT=$(cd "$ROOT" && "$ROOT/node_modules/.bin/tsx" tools/privacy-scan.ts --json "${records[@]}" 2>/dev/null); then
  rc=0
else
  rc=$?
fi
if ! jq -e --argjson roots "$canonical_roots" --argjson rc "$rc" '
    .schema == "systema.privacy-scan.v1" and
    (.clean | type == "boolean") and
    (.findings | type == "number") and .findings >= 0 and (.findings | floor == .) and
    (.targets | type == "array") and (.targets | length == ($roots | length)) and
    ([.targets[].root] | sort) == ($roots | sort) and
    (all(.targets[];
      (.shape == "raw" or .shape == "publication") and
      (.events | type == "number") and .events > 0 and (.events | floor == .) and
      .sidecar == true and (.artifacts | type == "array")
    )) and
    (.clean == (.findings == 0)) and
    (($rc == 0 and .clean) or ($rc == 1 and (.clean | not)))
  ' >/dev/null <<<"$OUTPUT"; then
  printf 'privacy scanner failed to emit a valid target-bound machine verdict (exit %s); output suppressed\n' "$rc" >&2
  OUTPUT=""
  detail="privacy scanner emitted no valid target-bound verdict"
  exit 2
fi
finding_count=$(jq -r '.findings' <<<"$OUTPUT")
receipt_sha256=$(printf '%s' "$OUTPUT" | sha256sum | awk '{print $1}')
record_labels=$(IFS=,; printf '%s' "${labels[*]}")
printf '=== %s rc=%s findings=%s records=%s receiptSha256=%s output=suppressed\n' \
  "$(date -Is)" "$rc" "$finding_count" "$record_labels" "$receipt_sha256" >>"$LEDGER"
facts=$(jq -n --argjson exitCode "$rc" --argjson findings "$finding_count" \
  --arg receiptSha256 "$receipt_sha256" --arg tier "$TIER" --argjson roots "$canonical_roots" \
  '{tier:$tier,exitCode:$exitCode,findings:$findings,recordsChecked:$roots,scannerOutputPersisted:false,receiptSha256:$receiptSha256}')
if [ "$rc" -ne 0 ]; then
  printf 'privacy scanner refused the records (exit %s; %s finding lines); output suppressed because it may contain secret fragments\n' \
    "$rc" "$finding_count" >&2
  OUTPUT=""
  detail="privacy scanner reported findings or failed (exit $rc)"
  logger -p daemon.err -t systema-privacy "$detail"
  exit "$rc"
fi
OUTPUT=""
outcome=ok
detail="$TIER privacy scan completed without findings"
