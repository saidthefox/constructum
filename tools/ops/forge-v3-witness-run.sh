#!/usr/bin/env bash
# Low-priority, single-flight mechanical replay. This process has no signer and cannot broadcast.
set -euo pipefail

TIER=${1:-staging}
case "$TIER" in staging|prod) ;; *) echo "witness: tier must be staging or prod" >&2; exit 64 ;; esac
RUN_MODE=${2:-always}
case "$RUN_MODE" in always|--if-changed) ;; *) echo "witness: mode must be --if-changed when supplied" >&2; exit 64 ;; esac

case "$TIER" in
  prod)
    OUTPUT=${PROD_WITNESS_DIR:?PROD_WITNESS_DIR is required}
    RECORD_ROOT=${SYSTEMA_PROD_RECORD_ROOT:?SYSTEMA_PROD_RECORD_ROOT is required}
    ;;
  staging)
    OUTPUT=${STAGING_WITNESS_DIR:?STAGING_WITNESS_DIR is required}
    RECORD_ROOT=${SYSTEMA_STAGING_RECORD_ROOT:?SYSTEMA_STAGING_RECORD_ROOT is required}
    ;;
esac

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
# The witness is keyless, but its verdict can unlock a signer. It therefore has the same immutable
# release boundary as the signer rather than inheriting trust from a development checkout.
# shellcheck source=tools/ops/lib/release-gate.sh
. "$ROOT/tools/ops/lib/release-gate.sh"
systema_require_immutable_release "$ROOT"
mkdir -p "$OUTPUT"
exec 9>"$OUTPUT/.runner.lock"
if ! flock -n 9; then
  printf '%s skip: witness already running\n' "$(date -Is)" >>"$OUTPUT/runner.log"
  exit 0
fi

exec >>"$OUTPUT/runner.log" 2>&1
if [ "$RUN_MODE" = "--if-changed" ] && [ -r "$OUTPUT/latest.json" ]; then
  record="$RECORD_ROOT/events.jsonl"
  if [ -r "$record" ]; then
    current=$(tail -n 1 "$record")
    current_seq=$(jq -Rr 'fromjson | .seq // empty' <<<"$current" 2>/dev/null || true)
    current_hash=$(jq -Rr 'fromjson | .hash // empty' <<<"$current" 2>/dev/null || true)
    if jq -e --argjson seq "${current_seq:-null}" --arg hash "${current_hash:-}" \
      --arg release "$SYSTEMA_RELEASE_ID" '
      (.phase == "waiting_for_deployment" or .phase == "waiting_for_claim" or
       .phase == "waiting_for_record_advance" or .phase == "candidate" or .phase == "published") and
      .releaseId == $release and
      .recordHeadSeq == $seq and ((.recordHeadHash | sub("^0x"; "")) == ($hash | sub("^0x"; "")))
    ' "$OUTPUT/latest.json" >/dev/null 2>&1; then
      printf '%s skip: %s record head has not changed\n' "$(date -Is)" "$TIER"
      # The proof still covers the whole record, so it is not stale — but a silent skip left the
      # watchdog judging liveness by the proof's mtime alone, and it paged through every quiet
      # night (2026-09-18). Record that this run checked, naming the head it found unchanged, so
      # freshness can be read without pretending the proof itself was rebuilt.
      checked="$OUTPUT/last-check.json"
      printf '{"schema":"systema.mechanical-witness-check.v1","environment":"%s","releaseId":"%s","recordHeadSeq":%s,"at":"%s","action":"unchanged"}\n' \
        "$TIER" "$SYSTEMA_RELEASE_ID" "${current_seq:-null}" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$checked.tmp.$$"
      chmod 0644 "$checked.tmp.$$"
      mv -f "$checked.tmp.$$" "$checked"
      exit 0
    fi
  fi
fi
printf '%s start: %s mechanical witness\n' "$(date -Is)" "$TIER"
cd "$ROOT"
args=(--environment "$TIER" --record-dir "$RECORD_ROOT" --output-dir "$OUTPUT" --release-id "$SYSTEMA_RELEASE_ID")
deployment_receipt="$OUTPUT/deployment-v3.json"
if [ -r "$deployment_receipt" ]; then
  case "$TIER" in
    staging)
      expected_chain=4801
      rpc_url=${SYSTEMA_STAGING_FORGE_RPC_URL:?SYSTEMA_STAGING_FORGE_RPC_URL is required}
      ;;
    prod)
      expected_chain=480
      rpc_url=${SYSTEMA_PROD_FORGE_RPC_URL:?SYSTEMA_PROD_FORGE_RPC_URL is required}
      ;;
  esac
  jq -e --arg tier "$TIER" --arg chain "$expected_chain" '
    .schema == "systema.forge-v3-deployment-readback.v1" and
    .environment == $tier and
    .chainId == $chain and
    (.contracts.checkpoint | test("^0x[0-9a-f]{40}$")) and
    (.contracts.ingot | test("^0x[0-9a-f]{40}$"))
  ' "$deployment_receipt" >/dev/null
  checkpoint=$(jq -er '.contracts.checkpoint' "$deployment_receipt")
  ingot=$(jq -er '.contracts.ingot' "$deployment_receipt")
  args+=(--rpc "$rpc_url" --chain-id "$expected_chain" --checkpoint "$checkpoint" --ingot "$ingot")
fi
if ionice -c 3 nice -n 15 "$ROOT/node_modules/.bin/tsx" tools/forge-v3-witness.ts "${args[@]}"; then
  # These are public evidence, consumed by an unprivileged Window container. Do not let a
  # service umask accidentally turn a successful witness pass into an unreadable publication.
  find "$OUTPUT" -maxdepth 1 -type f \( -name 'latest.json' -o -name '[0-9]*.json' \) -exec chmod 0644 {} +
  printf '%s complete: %s mechanical witness\n' "$(date -Is)" "$TIER"
else
  status=$?
  printf '%s refused: %s mechanical witness exited %s\n' "$(date -Is)" "$TIER" "$status"
  exit "$status"
fi
