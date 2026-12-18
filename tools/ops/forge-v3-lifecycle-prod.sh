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
# Reconcile the production Forge lifecycle under an explicit, monotonic authority policy.
# Owner actions are never executed here: SMELT is a canonical Systema act and MELT is signed by
# the current ERC-721 owner in their wallet.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
# shellcheck source=tools/ops/lib/release-gate.sh
. "$ROOT/tools/ops/lib/release-gate.sh"
systema_require_immutable_release "$ROOT"
OUTPUT=${PROD_WITNESS_DIR:?PROD_WITNESS_DIR is required}
RPC_URL=${SYSTEMA_PROD_FORGE_RPC_URL:?SYSTEMA_PROD_FORGE_RPC_URL is required}
APP_URL=${SYSTEMA_PROD_APP_URL:?SYSTEMA_PROD_APP_URL is required}
[[ "$RPC_URL" =~ ^https://[^@[:space:]]+$ ]] \
  || { printf 'BLOCKED: production Forge RPC must be an explicit HTTPS URL\n' >&2; exit 1; }
[[ "$APP_URL" =~ ^http://(127\.0\.0\.1|localhost):[1-9][0-9]*$ ]] \
  || { printf 'BLOCKED: production receipt bridge must be an explicit loopback HTTP URL\n' >&2; exit 1; }
CREDENTIAL_ROOT=${CREDENTIALS_DIRECTORY:-}
TOKEN_FILE=${PROD_LIFECYCLE_TOKEN_FILE:-${CREDENTIAL_ROOT:+$CREDENTIAL_ROOT/lifecycle-token}}
VERIFIER_PASSWORD_FILE=${PROD_VERIFIER_PASSWORD_FILE:-${CREDENTIAL_ROOT:+$CREDENTIAL_ROOT/verifier-password}}
RELAYER_PASSWORD_FILE=${PROD_RELAYER_PASSWORD_FILE:-${CREDENTIAL_ROOT:+$CREDENTIAL_ROOT/relayer-password}}
role=${SYSTEMA_PROD_LIFECYCLE_ROLE:-}
case "$role" in
  observe|bridge|attest|relay) ;;
  *) printf 'BLOCKED: SYSTEMA_PROD_LIFECYCLE_ROLE must be observe, bridge, attest, or relay\n' >&2; exit 1 ;;
esac
STATE_ROOT=${PROD_FORGE_ROLE_STATE_ROOT:-$OUTPUT/roles}
ROLE_STATE="$STATE_ROOT/$role"
STATUS="$ROLE_STATE/status.json"
PUBLIC_STATUS="$OUTPUT/lifecycle.json"
# Law 35g. Keep identical to FORGE_SIGNER_DISCLOSURE in src/lib/forgeDisclosure.ts (a test checks).
SIGNER_DISCLOSURE="Every key on the Forge checkpoint's signer roster is held by one operator, the keeper who runs this kingdom. The threshold stops fewer keys than it names from publishing a checkpoint; it does not make the signers independent of each other (Law 35g)."
CURSOR="$STATE_ROOT/bridge/receipt-cursor.json"
# Transactions the app refused as permanently inadmissible (a malformed receipt, a fact the
# reducer refuses). They are set aside so one cannot hold every later receipt behind it, offered
# again on every run so a later app fix admits them, and keep the bridge's status in error (the
# watchdog alerts) until none is left.
REFUSED="$STATE_ROOT/bridge/refused-receipts.json"
LOG="$ROLE_STATE/lifecycle.log"
RECORD_ROOT=${SYSTEMA_PROD_RECORD_ROOT:?SYSTEMA_PROD_RECORD_ROOT is required}
RECORD=${PROD_RECORD_FILE:-$RECORD_ROOT/events.jsonl}

credential_file_is_safe() {
  local path=${1:-}
  [ -n "$path" ] && [ -f "$path" ] && [ ! -L "$path" ] && [ -r "$path" ] || return 1
  case "$(credential_effective_mode "$path")" in 400|600) return 0 ;; *) return 1 ;; esac
}

mkdir -p "$ROLE_STATE"
exec 9>>"$ROLE_STATE/.lock"
if ! flock -n 9; then
  printf '%s skip: %s lifecycle role is already running\n' "$(date -Is)" "$role" >>"$LOG"
  exit 0
fi
exec >>"$LOG" 2>&1

policy=${SYSTEMA_PROD_LIFECYCLE_MODE:-}
# Authority is activation configuration, not witness output. A missing root-owned setting falls
# back to observation; the legacy writable lifecycle-mode file is deliberately not consulted.
policy=${policy:-observe}
case "$policy" in
  observe) policy_rank=0 ;;
  receipts) policy_rank=1 ;;
  relay) policy_rank=2 ;;
  full) policy_rank=3 ;;
  *) printf 'BLOCKED: production lifecycle mode must be observe, receipts, relay, or full\n' >&2; exit 1 ;;
esac

last_admitted=0
if [ -e "$CURSOR" ]; then
  [ -f "$CURSOR" ] && [ ! -L "$CURSOR" ] && [ -r "$CURSOR" ] \
    || { printf 'BLOCKED: production receipt cursor is not a readable regular file\n' >&2; exit 1; }
  last_admitted=$(jq -er '
    select(.schema == "systema.forge-v3-receipt-cursor.v1" and .environment == "prod") |
    .lastAdmittedFinalizedBlock | select(test("^(0|[1-9][0-9]*)$"))
  ' "$CURSOR" 2>/dev/null) \
    || { printf 'BLOCKED: production receipt cursor is malformed\n' >&2; exit 1; }
fi

started_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
observed_through="$last_admitted"
admitted=0
replayed=0
processed=0
relayed=0
checkpoint_seq=""
pending_receipts='[]'
refused='[]'
standing_error=""
phase=observing
detail="reading finalized production Forge state"

if [ "$role" = bridge ] && [ -e "$REFUSED" ]; then
  [ -f "$REFUSED" ] && [ ! -L "$REFUSED" ] && [ -r "$REFUSED" ] \
    || { printf 'BLOCKED: production refused-receipt list is not a readable regular file\n' >&2; exit 1; }
  refused=$(jq -ce '
    select(.schema == "systema.forge-v3-refused-receipts.v1" and .environment == "prod") |
    .transactions | select(type == "array" and
      all(.[]; (.txHash | type == "string" and test("^0x[0-9a-f]{64}$")) and (.error | type == "string")))
  ' "$REFUSED" 2>/dev/null) \
    || { printf 'BLOCKED: production refused-receipt list is malformed\n' >&2; exit 1; }
fi

write_status() {
  local error=${1:-$standing_error}
  local completed_at=""
  case "$phase" in
    idle|observing|awaiting_finality|awaiting_checkpoint|awaiting_cosignature|awaiting_relay) completed_at=$(date -u +%Y-%m-%dT%H:%M:%SZ) ;;
  esac
  local temp="$STATUS.tmp.$$" inspected=${inspection:-} stranded='[]' signers=null
  if [ -n "$inspected" ]; then
    stranded=$(jq -c '.checkpoint.strandedClaims // []' <<<"$inspected" 2>/dev/null) || stranded='[]'
    # Law 35g: the public status names the live roster and threshold, and who holds the keys.
    signers=$(jq -c --arg disclosure "$SIGNER_DISCLOSURE" '
      if (.contracts.checkpoint | type) == "string" and (.checkpoint.verifierRoster | type) == "array" and
         (.checkpoint.verifierThreshold | type) == "number"
      then {contract:.contracts.checkpoint, roster:.checkpoint.verifierRoster,
            threshold:.checkpoint.verifierThreshold, control:"one-operator", disclosure:$disclosure}
      else null end' <<<"$inspected" 2>/dev/null) || signers=null
  fi
  jq -n \
    --arg phase "$phase" --arg detail "$detail" --arg policy "$policy" --arg role "$role" \
    --arg release "$SYSTEMA_RELEASE_ID" \
    --arg started "$started_at" --arg updated "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    --arg completed "$completed_at" --arg error "$error" --arg admittedThrough "$last_admitted" \
    --arg observedThrough "$observed_through" --arg checkpoint "$checkpoint_seq" \
    --argjson admitted "$admitted" --argjson replayed "$replayed" --argjson processed "$processed" \
    --argjson relayed "$relayed" --argjson pending "$pending_receipts" \
    --argjson refused "$(jq -c 'map(.txHash)' <<<"$refused")" --argjson stranded "$stranded" \
    --argjson signers "$signers" --arg disclosure "$SIGNER_DISCLOSURE" '
      {
        schema:"systema.forge-v3-lifecycle.v1", environment:"prod", releaseId:$release,
        policy:$policy, role:$role,
        phase:$phase, detail:$detail, startedAt:$started, updatedAt:$updated,
        completedAt:(if $completed == "" then null else $completed end),
        checkpointSeq:(if $checkpoint == "" then null else $checkpoint end),
        receipts:{
          lastAdmittedFinalizedBlock:$admittedThrough,
          lastObservedFinalizedBlock:$observedThrough,
          pendingTransactionHashes:$pending,
          refusedTransactionHashes:$refused,
          processedThisRun:$processed,
          newlyAdmittedThisRun:$admitted,
          replayedThisRun:$replayed
        },
        relayedThisRun:$relayed,
        strandedClaims:$stranded,
        checkpointSigners:(if $signers == null then {contract:null, roster:null, threshold:null,
          control:"one-operator", disclosure:$disclosure} else $signers end),
        authority:{
          receiptAdmission:($role == "bridge" and ($policy == "receipts" or $policy == "relay" or $policy == "full")),
          proofRelay:($role == "relay" and ($policy == "relay" or $policy == "full")),
          checkpointPublication:($role == "attest" and $policy == "full"),
          ownerActions:false
        },
        error:(if $error == "" then null else $error end),
        boundary:"SMELT remains a canonical player action; MELT remains signed by the current ERC-721 owner. The lifecycle may only admit finalized fixed-ABI receipts, relay checkpoint-proven claims, and—only in full mode—publish an independently replayed checkpoint."
      }' >"$temp"
  chmod 0644 "$temp"
  mv -f "$temp" "$STATUS"
  if [ "$role" = observe ]; then
    local public_temp="$PUBLIC_STATUS.tmp.$$"
    cp -- "$STATUS" "$public_temp"
    chmod 0644 "$public_temp"
    mv -f "$public_temp" "$PUBLIC_STATUS"
  fi
}

write_receipt_cursor() {
  local temp="$CURSOR.tmp.$$"
  jq -n --arg block "$last_admitted" --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" '{
    schema:"systema.forge-v3-receipt-cursor.v1", environment:"prod",
    lastAdmittedFinalizedBlock:$block, updatedAt:$at
  }' >"$temp"
  chmod 0640 "$temp"
  mv -f "$temp" "$CURSOR"
}

write_refused_receipts() {
  local temp="$REFUSED.tmp.$$"
  jq -n --argjson transactions "$refused" --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" '{
    schema:"systema.forge-v3-refused-receipts.v1", environment:"prod",
    transactions:$transactions, updatedAt:$at
  }' >"$temp"
  chmod 0640 "$temp"
  mv -f "$temp" "$REFUSED"
}

on_error() {
  local status=$? line=${1:-unknown}
  phase=blocked
  detail="production lifecycle stopped safely"
  write_status "command failed at line $line (exit $status); see lifecycle.log"
  printf '%s blocked at line %s (exit %s)\n' "$(date -Is)" "$line" "$status"
  exit "$status"
}
trap 'on_error $LINENO' ERR

inspect() {
  cd "$ROOT"
  "$ROOT/node_modules/.bin/tsx" tools/forge-v3-lifecycle-inspect.ts \
    --environment prod --output-dir "$OUTPUT" --rpc "$RPC_URL" \
    --last-scanned-block "$last_admitted"
}

admit_receipts() {
  local through transactions_json transaction_lines
  local -a transaction_hashes=()
  through=$(jq -er '.receiptScan.throughBlock | select(test("^(0|[1-9][0-9]*)$"))' <<<"$inspection")
  [ "$through" -ge "$last_admitted" ] \
    || { phase=blocked; detail="receipt scan moved behind the admitted cursor"; write_status "non-monotonic finalized receipt scan"; return 1; }
  transactions_json=$(jq -cer '
    .receiptScan.transactionHashes |
    if type != "array" then error("transactionHashes is not an array")
    elif all(.[]; type == "string" and test("^0x[0-9a-f]{64}$")) and length == (unique | length)
    then . else error("transactionHashes is malformed or contains duplicates") end
  ' <<<"$inspection") \
    || { phase=blocked; detail="finalized receipt scan returned malformed transactions"; write_status "invalid receipt scan"; return 1; }
  transaction_lines=$(jq -r '.[]' <<<"$transactions_json") \
    || { phase=blocked; detail="finalized receipt scan could not be enumerated"; write_status "invalid receipt scan"; return 1; }
  # Set-aside transactions first, in the order they were refused, then the new scan, once each.
  transaction_lines=$(jq -r --argjson scan "$transactions_json" '
    (map(.txHash)) as $held | ($held + ($scan - $held)) | .[]
  ' <<<"$refused") \
    || { phase=blocked; detail="refused-receipt list could not be enumerated"; write_status "invalid refused-receipt list"; return 1; }
  if [ -n "$transaction_lines" ]; then mapfile -t transaction_hashes <<<"$transaction_lines"; fi
  credential_file_is_safe "$TOKEN_FILE" || { phase=blocked; detail="production receipt bridge is not provisioned"; write_status "missing or unsafe lifecycle token"; return 1; }
  local token
  token=$(tr -d '\r\n' <"$TOKEN_FILE")
  [[ "$token" =~ ^[0-9a-fA-F]{64}$ ]] || { phase=blocked; detail="production receipt bridge token is malformed"; write_status "invalid lifecycle token"; return 1; }
  for tx_hash in "${transaction_hashes[@]}"; do
    local body response_file http_status
    body=$(jq -cn --arg txHash "$tx_hash" '{txHash:$txHash}')
    response_file=$(mktemp /tmp/systema-forge-prod-admission.XXXXXX)
    # Feeding curl configuration through stdin keeps the bearer token out of the process list.
    http_status=$(printf 'url = "%s/api/internal/forge-receipt"\nrequest = "POST"\nheader = "content-type: application/json"\nheader = "Authorization: Bearer %s"\ndata = "%s"\n' \
      "$APP_URL" "$token" "${body//\"/\\\"}" | curl --silent --show-error --config - --output "$response_file" --write-out '%{http_code}')
    if [ "$http_status" = 422 ] && jq -e '.permanent == true and (.error | type == "string")' "$response_file" >/dev/null 2>&1; then
      # The app proved this transaction can never be admitted as it stands. Set it aside, keep
      # going, and keep saying so; logs it admitted before the refusal are already in the record.
      printf '%s set aside refused production receipt %s: ' "$(date -Is)" "$tx_hash"
      jq -c '{error,receipts}' "$response_file"
      refused=$(jq -c --arg tx "$tx_hash" --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
        --slurpfile response "$response_file" '
          ($response[0].error) as $error |
          (map(select(.txHash == $tx)) | first) as $old |
          map(select(.txHash != $tx)) + [{
            txHash:$tx, error:$error,
            firstRefusedAt:($old.firstRefusedAt // $at), lastRefusedAt:$at,
            admittedLogs:(($response[0].receipts // []) | map(.logIndex))
          }]' <<<"$refused")
      rm -f -- "$response_file"
      continue
    fi
    if [ "$http_status" != 200 ] && [ "$http_status" != 201 ]; then
      printf 'receipt admission %s returned HTTP %s: ' "$tx_hash" "$http_status" >&2
      jq -c . "$response_file" >&2 2>/dev/null || sed -n '1p' "$response_file" >&2
      rm -f "$response_file"
      token=""
      return 1
    fi
    if ! jq -e --arg tx "$tx_hash" '
      (.admitted == "INGOT_FORGED" or .admitted == "INGOT_MELTED") and
      .txHash == $tx
    ' "$response_file" >/dev/null; then
      rm -f -- "$response_file"
      token=""
      return 1
    fi
    printf '%s admitted finalized production receipt %s: ' "$(date -Is)" "$tx_hash"
    jq -c '{admitted,ingotId,seq,replayed,receipts:((.receipts // []) | map({admitted,logIndex,seq,replayed}))}' "$response_file"
    # Counts are per admitted log. An app from before per-log admission answers one log at the
    # top level and no `receipts` list.
    local logs log_replays
    logs=$(jq '(.receipts // [.]) | length' "$response_file")
    log_replays=$(jq '[(.receipts // [.])[] | select(.replayed == true)] | length' "$response_file")
    processed=$((processed + logs))
    replayed=$((replayed + log_replays))
    admitted=$((admitted + logs - log_replays))
    refused=$(jq -c --arg tx "$tx_hash" 'map(select(.txHash != $tx))' <<<"$refused")
    rm -f -- "$response_file"
  done
  token=""
  last_admitted=$through
  write_receipt_cursor
  write_refused_receipts
  pending_receipts='[]'
  if [ "$(jq 'length' <<<"$refused")" -gt 0 ]; then
    standing_error="$(jq 'length' <<<"$refused") refused receipt transaction(s) set aside and re-offered each run: $(jq -r 'map(.txHash) | join(", ")' <<<"$refused")"
  else
    standing_error=""
  fi
}

# Distinct verifiers whose signature receipts name this candidate's exact checkpoint digest.
valid_signers() {
  local seq=$1 digest signature_file
  digest=$(jq -r '.checkpointDigest' "$OUTPUT/$seq.json" 2>/dev/null) || { printf '0\n'; return 0; }
  for signature_file in "$OUTPUT/signatures/$seq"-0x*.json; do
    [ -f "$signature_file" ] || continue
    jq -r --arg digest "$digest" --argjson seq "$seq" '
      select(.schema == "systema.mechanical-witness-signature.v1" and
        .environment == "prod" and .recordHeadSeq == $seq and
        .checkpointDigest == $digest) | .signer
    ' "$signature_file" 2>/dev/null || true
  done | sort -u | awk 'NF { count += 1 } END { print count + 0 }'
}

perform_chain_action() {
  local action event_json event_lines
  local -a events=()
  action=$(jq -er '.checkpoint.action' <<<"$inspection")
  checkpoint_seq=$(jq -r '.checkpoint.candidateSeq // ""' <<<"$inspection")
  event_json=$(jq -cer '
    .checkpoint.unrelayedEventSeqs |
    if type == "array" and all(.[]; type == "string" and test("^[1-9][0-9]*$")) and
       length == (unique | length) then . else error("invalid event sequence list") end
  ' <<<"$inspection")
  event_lines=$(jq -r '.[]' <<<"$event_json")
  if [ -n "$event_lines" ]; then mapfile -t events <<<"$event_lines"; fi

  if [ "$action" = "attest" ]; then
    if [ "$policy_rank" -lt 3 ]; then
      phase=awaiting_checkpoint
      detail="a verified checkpoint candidate is ready; policy does not authorize signing"
      return 0
    fi
    if [ "$role" != "attest" ]; then
      phase=awaiting_checkpoint
      detail="a verified checkpoint candidate is ready for the isolated attestation service"
      return 0
    fi
    credential_file_is_safe "$VERIFIER_PASSWORD_FILE" || { phase=blocked; detail="checkpoint signer is not provisioned"; write_status "missing or unsafe verifier password file"; return 1; }
    phase=attesting
    detail="signing an independently replayed production checkpoint candidate"
    write_status
    CONFIRM_PROD_V3_CHECKPOINT=sign-derived-candidate \
      PROD_VERIFIER_PASSWORD_FILE="$VERIFIER_PASSWORD_FILE" SYSTEMA_PROD_FORGE_RPC_URL="$RPC_URL" \
      "$ROOT/tools/ops/forge-v3-attest-prod.sh" --signature-only "$checkpoint_seq"

    threshold=$(jq -er '.checkpoint.verifierThreshold | select(type == "number" and . >= 1)' <<<"$inspection")
    [ -d "$OUTPUT/signatures" ] || { printf 'cosignature drop directory is absent\n' >&2; return 1; }
    signer_count=$(valid_signers "$checkpoint_seq")
    if [ "$signer_count" -lt "$threshold" ]; then
      # The record moves while a candidate waits for its cosignature, so the witness may already
      # have moved on to a newer candidate. An earlier one that every verifier signed, and that
      # still extends the checkpoint on chain, is publishable: take the newest such.
      local latest_pin older
      latest_pin=$(jq -er '.checkpoint.latestSeq' <<<"$inspection")
      while IFS= read -r older; do
        [ "$older" -gt "$latest_pin" ] && [ "$older" -lt "$checkpoint_seq" ] || continue
        jq -e --arg previous "$latest_pin" '.phase == "candidate" and (.deployment.previousSeq | tostring) == $previous' \
          "$OUTPUT/$older.json" >/dev/null 2>&1 || continue
        if [ "$(valid_signers "$older")" -ge "$threshold" ]; then
          checkpoint_seq=$older
          signer_count=$threshold
          break
        fi
      done < <(find "$OUTPUT/signatures" -maxdepth 1 -type f -name '[1-9]*-0x*.json' -printf '%f\n' |
        sed -E 's/^([1-9][0-9]*)-0x.*$/\1/' | sort -un -r)
    fi
    if [ "$signer_count" -lt "$threshold" ]; then
      phase=awaiting_cosignature
      detail="local checkpoint signature is ready; waiting for independent verifier signature"
      return 0
    fi
    mapfile -t signature_files < <(find "$OUTPUT/signatures" -maxdepth 1 -type f \
      -name "$checkpoint_seq-0x*.json" -print | sort)

    phase=attesting
    detail="publishing a threshold-approved production checkpoint"
    write_status
    aggregate_args=()
    for signature_file in "${signature_files[@]}"; do aggregate_args+=(--signature-file "$signature_file"); done
    CONFIRM_PROD_V3_CHECKPOINT=publish-derived-candidate \
      PROD_VERIFIER_PASSWORD_FILE="$VERIFIER_PASSWORD_FILE" SYSTEMA_PROD_FORGE_RPC_URL="$RPC_URL" \
      "$ROOT/tools/ops/forge-v3-attest-prod.sh" "${aggregate_args[@]}" "$checkpoint_seq"
    inspection=$(inspect)
    action=$(jq -er '.checkpoint.action' <<<"$inspection")
    event_json=$(jq -cer '
      .checkpoint.unrelayedEventSeqs |
      if type == "array" and all(.[]; type == "string" and test("^[1-9][0-9]*$")) and
         length == (unique | length) then . else error("invalid event sequence list") end
    ' <<<"$inspection")
    event_lines=$(jq -r '.[]' <<<"$event_json")
    events=()
    if [ -n "$event_lines" ]; then mapfile -t events <<<"$event_lines"; fi
    if [ "$action" != "relay" ]; then
      # A checkpoint whose only new claims are stranded has nothing to relay, and that is final.
      jq -e '.checkpoint.action == "idle" and (.checkpoint.strandedClaims | length) > 0' <<<"$inspection" >/dev/null \
        || { printf 'checkpoint published but lifecycle did not become relay-ready\n' >&2; return 1; }
      phase=idle
      detail="checkpoint published; its new claims are stranded and cannot be relayed"
      return 0
    fi
    phase=awaiting_relay
    detail="checkpoint published; isolated relayer service has not run yet"
    return 0
  fi

  if [ "$action" = "relay" ]; then
    if [ "$policy_rank" -lt 2 ]; then
      phase=awaiting_relay
      detail="checkpointed claims are ready; policy does not authorize gas relay"
      return 0
    fi
    if [ "$role" != "relay" ]; then
      phase=awaiting_relay
      detail="checkpointed claims are ready for the isolated relayer service"
      return 0
    fi
    [ "${#events[@]}" -gt 0 ] || { printf 'relay action named no claims\n' >&2; return 1; }
    if [ ! -e "$OUTPUT/$checkpoint_seq-attestation.json" ]; then
      # The attest role rebuilds it; relaying without it would only fail.
      phase=awaiting_relay
      detail="waiting for the attestation record of checkpoint $checkpoint_seq"
      return 0
    fi
    credential_file_is_safe "$RELAYER_PASSWORD_FILE" || { phase=blocked; detail="permissionless relayer is not provisioned"; write_status "missing or unsafe relayer password file"; return 1; }
    phase=relaying
    detail="relaying checkpoint-proven production claims"
    write_status
    # One claim that will not relay must not keep the others waiting: try every claim, then fail
    # the run (and alert) naming the ones that did not go.
    local -a relay_failed=()
    for event_seq in "${events[@]}"; do
      if CONFIRM_PROD_V3_RELAY=relay-checkpointed-claim \
        PROD_RELAYER_PASSWORD_FILE="$RELAYER_PASSWORD_FILE" SYSTEMA_PROD_FORGE_RPC_URL="$RPC_URL" \
        "$ROOT/tools/ops/forge-v3-relay-prod.sh" --pin-seq "$checkpoint_seq" "$event_seq"; then
        relayed=$((relayed + 1))
      else
        relay_failed+=("$event_seq")
        printf '%s relay of production claim %s failed; continuing with the rest\n' "$(date -Is)" "$event_seq" >&2
      fi
    done
    if [ "${#relay_failed[@]}" -gt 0 ]; then
      phase=blocked
      detail="relayed $relayed claim(s); ${#relay_failed[@]} did not relay"
      write_status "relay failed for claim(s): ${relay_failed[*]}"
      return 1
    fi
  fi
}

printf '%s start production Forge lifecycle in %s mode\n' "$(date -Is)" "$policy"
write_status

# Always inspect finalized chain state first. Observe mode deliberately does not advance the
# admission cursor, so switching modes cannot skip receipts seen while the writer bridge was dark.
# One unreachable RPC (inspector exit 75) is weather: this run stops before any authority, says so
# in its status, and exits cleanly; the next run retries. A second miss in a row, or any other
# refusal, fails the unit as before and alerts. Only a successful inspection clears the marker.
RPC_MISS="$ROLE_STATE/rpc-unreachable"
if inspection=$(inspect); then
  rm -f -- "$RPC_MISS"
else
  inspect_status=$?
  if [ "$inspect_status" -eq 75 ] && [ ! -e "$RPC_MISS" ]; then
    date -u +%Y-%m-%dT%H:%M:%SZ >"$RPC_MISS"
    detail="production RPC unreachable on this run; the next run retries, a second miss alerts"
    write_status
    printf '%s deferred: production RPC unreachable (first miss in a row; a second alerts)\n' "$(date -Is)"
    exit 0
  fi
  (exit "$inspect_status")
fi
if [ "$policy_rank" -eq 3 ]; then
  jq -e '.checkpoint.verifierThreshold == 2 and (.checkpoint.verifierRoster | length) == 2' \
    <<<"$inspection" >/dev/null || {
      phase=blocked
      detail="full production lifecycle requires the live two-of-two verifier policy"
      write_status "checkpoint verifier policy is not two-of-two"
      exit 1
    }
fi
observed_through=$(jq -er '.receiptScan.throughBlock | select(test("^(0|[1-9][0-9]*)$"))' <<<"$inspection")
pending_receipts=$(jq -c '.receiptScan.transactionHashes' <<<"$inspection")
if [ "$role" = "bridge" ] && [ "$policy_rank" -ge 1 ]; then
  phase=reconciling
  detail="admitting finalized production receipts"
  write_status
  admit_receipts
fi
# A checkpoint can land while its publisher's confirmation wait fails, leaving no
# <seq>-attestation.json for the relay to read. The attest role (it publishes them, and holds the
# lock that keeps this from racing a publication) rebuilds it keylessly from the chain.
attested_pin=$(jq -er '.checkpoint.latestSeq | select(test("^(0|[1-9][0-9]*)$"))' <<<"$inspection")
if [ "$attested_pin" != 0 ] && [ ! -e "$OUTPUT/$attested_pin-attestation.json" ] &&
   [ "$role" = attest ] && [ "$policy_rank" -ge 3 ]; then
  phase=attesting
  detail="rebuilding the missing attestation record of published checkpoint $attested_pin"
  write_status
  (cd "$ROOT" && "$ROOT/node_modules/.bin/tsx" tools/forge-v3-recover-attestation.ts \
    --environment prod --output-dir "$OUTPUT" --rpc "$RPC_URL" --seq "$attested_pin")
fi
perform_chain_action

# A Forge claim must not wait for the periodic whole-record observer. If a new SMELT is beyond
# the latest checkpoint and no current candidate already captures it, trigger the keyless replay.
latest_checkpoint=$(jq -er '.checkpoint.latestSeq | select(test("^(0|[1-9][0-9]*)$"))' <<<"$inspection")
current_action=$(jq -er '.checkpoint.action' <<<"$inspection")
last_smelt=$(awk '/"kind":"SMELT"/ { latest=$0 } END { if (latest) print latest }' "$RECORD" |
  jq -Rr 'fromjson | select(.kind == "SMELT") | .seq')
if [ -z "$last_smelt" ]; then
  needs_replay=0
elif ! [[ "$last_smelt" =~ ^[1-9][0-9]*$ ]]; then
  printf 'latest production SMELT has a malformed sequence\n' >&2
  exit 1
elif [ "$last_smelt" -gt "$latest_checkpoint" ] && [ "$current_action" != "attest" ]; then
  needs_replay=1
else
  needs_replay=0
fi

if [ "$role" = "observe" ] && [ "$relayed" -eq 0 ] && [ "$needs_replay" -eq 1 ]; then
  phase=replaying
  detail="verifying the production record and deriving Forge claims"
  write_status
  "$ROOT/tools/ops/forge-v3-witness-run.sh" prod
  inspection=$(inspect)
fi

if [ "$relayed" -gt 0 ]; then
  phase=awaiting_finality
  detail="claims relayed; finalized receipts will be admitted when policy permits"
elif [ "$phase" = "awaiting_checkpoint" ] || [ "$phase" = "awaiting_cosignature" ] || [ "$phase" = "awaiting_relay" ]; then
  : # retain the explicit policy boundary
elif witness_phase=$(jq -r '.witness.phase // ""' <<<"$inspection") &&
  [[ "$witness_phase" =~ ^(observing|verifying|replaying|deriving)$ ]]; then
  phase=replaying
  detail="a keyless production witness pass is still running"
elif [ "$policy_rank" -eq 0 ] && [ "$(jq 'length' <<<"$pending_receipts")" -gt 0 ]; then
  phase=observing
  detail="finalized receipts observed; policy does not authorize record admission"
else
  phase=idle
  detail=$(jq -r '.checkpoint.reason' <<<"$inspection")
fi
write_status
printf '%s complete production Forge lifecycle: role=%s mode=%s processed=%s new=%s replayed=%s relayed=%s admitted-through=%s observed-through=%s\n' \
  "$(date -Is)" "$role" "$policy" "$processed" "$admitted" "$replayed" "$relayed" "$last_admitted" "$observed_through"
