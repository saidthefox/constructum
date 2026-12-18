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
# Reconcile the complete staging Forge lifecycle: proof, mint, owner-authorized melt, receipts.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
# shellcheck source=tools/ops/lib/release-gate.sh
. "$ROOT/tools/ops/lib/release-gate.sh"
systema_require_immutable_release "$ROOT"
OUTPUT=${STAGING_WITNESS_DIR:?STAGING_WITNESS_DIR is required}
RPC_URL=${SYSTEMA_STAGING_FORGE_RPC_URL:?SYSTEMA_STAGING_FORGE_RPC_URL is required}
APP_URL=${SYSTEMA_STAGING_APP_URL:?SYSTEMA_STAGING_APP_URL is required}
[[ "$RPC_URL" =~ ^https://[^@[:space:]]+$ ]] \
  || { printf 'BLOCKED: staging Forge RPC must be an explicit HTTPS URL\n' >&2; exit 1; }
[[ "$APP_URL" =~ ^http://(127\.0\.0\.1|localhost):[1-9][0-9]*$ ]] \
  || { printf 'BLOCKED: staging receipt bridge must be an explicit loopback HTTP URL\n' >&2; exit 1; }
CREDENTIAL_ROOT=${CREDENTIALS_DIRECTORY:-}
TOKEN_FILE=${STAGING_LIFECYCLE_TOKEN_FILE:-${CREDENTIAL_ROOT:+$CREDENTIAL_ROOT/lifecycle-token}}
VERIFIER_PASSWORD_FILE=${STAGING_VERIFIER_PASSWORD_FILE:-${CREDENTIAL_ROOT:+$CREDENTIAL_ROOT/verifier-password}}
RELAYER_PASSWORD_FILE=${STAGING_RELAYER_PASSWORD_FILE:-${CREDENTIAL_ROOT:+$CREDENTIAL_ROOT/relayer-password}}
RECIPIENT_PASSWORD_FILE=${STAGING_RECIPIENT_PASSWORD_FILE:-${CREDENTIAL_ROOT:+$CREDENTIAL_ROOT/recipient-password}}
MELT_REQUEST_DIR=${STAGING_MELT_REQUEST_DIR:-/var/lib/systema/containers/data/staging/melt-requests}
MELT_READY_FILE=${STAGING_MELT_READY_FILE:-/var/lib/systema/containers/status/staging/melt/enabled}
ADDRESSES=${STAGING_PUBLIC_ADDRESSES:-${CREDENTIAL_ROOT:+$CREDENTIAL_ROOT/public-addresses}}
STATUS="$OUTPUT/lifecycle.json"
LOG="$OUTPUT/lifecycle.log"
RECORD_ROOT=${SYSTEMA_STAGING_RECORD_ROOT:?SYSTEMA_STAGING_RECORD_ROOT is required}
RECORD=${STAGING_RECORD_FILE:-$RECORD_ROOT/events.jsonl}

credential_file_is_safe() {
  local path=${1:-}
  [ -n "$path" ] && [ -f "$path" ] && [ ! -L "$path" ] && [ -r "$path" ] || return 1
  case "$(credential_effective_mode "$path")" in 400|600) return 0 ;; *) return 1 ;; esac
}

mkdir -p "$OUTPUT"
exec 9>"$OUTPUT/.lifecycle.lock"
if ! flock -n 9; then exit 0; fi
exec >>"$LOG" 2>&1

# Readiness is a revocable fact, not a one-time decoration. If the isolated owner credential is
# removed, withdraw the public sentinel before another House can queue an action that cannot run.
if [ -e "$MELT_READY_FILE" ] && ! credential_file_is_safe "$RECIPIENT_PASSWORD_FILE"; then
  rm -f -- "$MELT_READY_FILE"
fi

last_scanned=0
if [ -e "$STATUS" ]; then
  [ -f "$STATUS" ] && [ ! -L "$STATUS" ] && [ -r "$STATUS" ] \
    || { printf 'BLOCKED: staging lifecycle status is not a readable regular file\n' >&2; exit 1; }
  last_scanned=$(jq -er 'select(.schema == "systema.forge-v3-lifecycle.v1" and .environment == "staging") |
    .receipts.lastScannedFinalizedBlock | select(test("^(0|[1-9][0-9]*)$"))' "$STATUS" 2>/dev/null) \
    || { printf 'BLOCKED: staging lifecycle status is malformed\n' >&2; exit 1; }
fi
started_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
admitted=0
replayed=0
processed=0
relayed=0
melted=0
melt_setup_pending=0
checkpoint_seq=""
phase=observing
detail="reading finalized Forge state"

write_status() {
  local error=${1:-}
  local completed_at=""
  local queued_melts=0
  if [ -d "$MELT_REQUEST_DIR" ]; then
    queued_melts=$(find "$MELT_REQUEST_DIR" -maxdepth 1 -type f -name '[1-9]*.json' -printf '.' 2>/dev/null | wc -c)
  fi
  if [ "$phase" = "idle" ] || [ "$phase" = "awaiting_finality" ] || [ "$phase" = "awaiting_owner_setup" ]; then completed_at=$(date -u +%Y-%m-%dT%H:%M:%SZ); fi
  local temp="$STATUS.tmp.$$"
  jq -n \
    --arg phase "$phase" --arg detail "$detail" --arg started "$started_at" --arg updated "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    --arg release "$SYSTEMA_RELEASE_ID" \
    --arg completed "$completed_at" --arg error "$error" --arg last "$last_scanned" --arg checkpoint "$checkpoint_seq" \
    --argjson admitted "$admitted" --argjson replayed "$replayed" --argjson processed "$processed" --argjson relayed "$relayed" \
    --argjson melted "$melted" --argjson queuedMelts "$queued_melts" '
      {
        schema:"systema.forge-v3-lifecycle.v1", environment:"staging", releaseId:$release,
        phase:$phase, detail:$detail, startedAt:$started, updatedAt:$updated,
        completedAt:(if $completed == "" then null else $completed end),
        checkpointSeq:(if $checkpoint == "" then null else $checkpoint end),
        receipts:{lastScannedFinalizedBlock:$last, processedThisRun:$processed, newlyAdmittedThisRun:$admitted, replayedThisRun:$replayed},
        relayedThisRun:$relayed,
        melts:{queued:$queuedMelts,executedThisRun:$melted},
        error:(if $error == "" then null else $error end),
        boundary:"every melt begins with an explicit House request; staging alone executes it with the isolated disposable Sepolia owner, while production requires the owner wallet signature"
      }' >"$temp"
  chmod 0644 "$temp"
  mv -f "$temp" "$STATUS"
}

on_error() {
  local status=$? line=${1:-unknown}
  phase=blocked
  detail="staging lifecycle stopped safely"
  write_status "command failed at line $line (exit $status); see lifecycle.log"
  printf '%s blocked at line %s (exit %s)\n' "$(date -Is)" "$line" "$status"
  exit "$status"
}
trap 'on_error $LINENO' ERR

inspect() {
  cd "$ROOT"
  "$ROOT/node_modules/.bin/tsx" tools/forge-v3-lifecycle-inspect.ts \
    --environment staging --output-dir "$OUTPUT" --rpc "$RPC_URL" \
    --last-scanned-block "$last_scanned"
}

admit_receipts() {
  local inspection=$1
  local through transactions_json transaction_lines
  local -a transaction_hashes=()
  through=$(jq -er '.receiptScan.throughBlock | select(test("^(0|[1-9][0-9]*)$"))' <<<"$inspection")
  [ "$through" -ge "$last_scanned" ] || { printf 'non-monotonic finalized receipt scan\n' >&2; return 1; }
  transactions_json=$(jq -cer '.receiptScan.transactionHashes |
    if type == "array" and all(.[]; type == "string" and test("^0x[0-9a-f]{64}$")) and
       length == (unique | length) then . else error("malformed transaction list") end' <<<"$inspection")
  transaction_lines=$(jq -r '.[]' <<<"$transactions_json")
  if [ -n "$transaction_lines" ]; then mapfile -t transaction_hashes <<<"$transaction_lines"; fi
  credential_file_is_safe "$TOKEN_FILE" || { phase=blocked; detail="receipt bridge is not provisioned"; write_status "missing or unsafe lifecycle token"; return 1; }
  local token
  token=$(tr -d '\r\n' <"$TOKEN_FILE")
  [[ "$token" =~ ^[0-9a-fA-F]{64}$ ]] || { phase=blocked; detail="receipt bridge token is malformed"; write_status "invalid lifecycle token"; return 1; }
  for tx_hash in "${transaction_hashes[@]}"; do
    local body response_file http_status
    body=$(jq -cn --arg txHash "$tx_hash" '{txHash:$txHash}')
    response_file=$(mktemp /tmp/systema-forge-admission.XXXXXX)
    # Feeding curl configuration through stdin keeps the bearer token out of the process list.
    http_status=$(printf 'url = "%s/api/internal/forge-receipt"\nrequest = "POST"\nheader = "content-type: application/json"\nheader = "Authorization: Bearer %s"\ndata = "%s"\n' \
      "$APP_URL" "$token" "${body//\"/\\\"}" | curl --silent --show-error --config - --output "$response_file" --write-out '%{http_code}')
    if [ "$http_status" != 200 ] && [ "$http_status" != 201 ]; then
      printf 'receipt admission %s returned HTTP %s: ' "$tx_hash" "$http_status" >&2
      jq -c . "$response_file" >&2 2>/dev/null || sed -n '1p' "$response_file" >&2
      rm -f "$response_file"
      token=""
      return 1
    fi
    jq -e --arg tx "$tx_hash" '(.admitted == "INGOT_FORGED" or .admitted == "INGOT_MELTED") and .txHash == $tx' "$response_file" >/dev/null
    printf '%s admitted finalized receipt %s: ' "$(date -Is)" "$tx_hash"
    jq -c '{admitted,ingotId,seq,replayed}' "$response_file"
    processed=$((processed + 1))
    if jq -e '.replayed == true' "$response_file" >/dev/null; then
      replayed=$((replayed + 1))
    else
      admitted=$((admitted + 1))
    fi
    rm -f "$response_file"
  done
  token=""
  last_scanned=$through
}

perform_chain_action() {
  local inspection=$1
  local action
  action=$(jq -er '.checkpoint.action' <<<"$inspection")
  checkpoint_seq=$(jq -r '.checkpoint.candidateSeq // ""' <<<"$inspection")
  mapfile -t events < <(jq -r '.checkpoint.unrelayedEventSeqs[]' <<<"$inspection")
  if [ "$action" = "attest" ]; then
    credential_file_is_safe "$VERIFIER_PASSWORD_FILE" || { phase=blocked; detail="checkpoint signer is not provisioned"; write_status "missing or unsafe verifier password file"; return 1; }
    phase=attesting; detail="publishing independently replayed checkpoint"; write_status
    STAGING_VERIFIER_PASSWORD_FILE="$VERIFIER_PASSWORD_FILE" SYSTEMA_STAGING_FORGE_RPC_URL="$RPC_URL" \
      "$ROOT/tools/ops/forge-v3-attest-staging.sh" "$checkpoint_seq"
    inspection=$(inspect)
    action=$(jq -er '.checkpoint.action' <<<"$inspection")
    mapfile -t events < <(jq -r '.checkpoint.unrelayedEventSeqs[]' <<<"$inspection")
    [ "$action" = "relay" ] || { printf 'checkpoint published but lifecycle did not become relay-ready\n' >&2; return 1; }
  fi
  if [ "$action" = "relay" ]; then
    [ "${#events[@]}" -gt 0 ] || { printf 'relay action named no claims\n' >&2; return 1; }
    credential_file_is_safe "$RELAYER_PASSWORD_FILE" || { phase=blocked; detail="permissionless relayer is not provisioned"; write_status "missing or unsafe relayer password file"; return 1; }
    phase=relaying; detail="relaying checkpoint-proven claims"; write_status
    STAGING_RELAYER_PASSWORD_FILE="$RELAYER_PASSWORD_FILE" SYSTEMA_STAGING_FORGE_RPC_URL="$RPC_URL" \
      "$ROOT/tools/ops/forge-v3-relay-staging.sh" --pin-seq "$checkpoint_seq" "${events[@]}"
    relayed=$((relayed + ${#events[@]}))
  fi
}

process_melt_requests() {
  mkdir -p "$MELT_REQUEST_DIR"
  mapfile -t requests < <(find "$MELT_REQUEST_DIR" -maxdepth 1 -type f -name '[1-9]*.json' -printf '%f\n' | sort -n)
  [ "${#requests[@]}" -gt 0 ] || return 0
  if ! credential_file_is_safe "$RECIPIENT_PASSWORD_FILE"; then
    melt_setup_pending=1
    phase=awaiting_owner_setup
    detail="a House melt is queued; the disposable Sepolia owner needs one-time provisioning"
    write_status
    return 0
  fi
  credential_file_is_safe "$ADDRESSES" || { printf 'staging public-address registry is absent or unsafe\n' >&2; return 1; }
  local recipient
  recipient=$(jq -er 'select(.chainId == 4801) | .recipient | ascii_downcase | select(test("^0x[0-9a-f]{40}$"))' "$ADDRESSES") \
    || { printf 'staging public-address registry has no canonical recipient\n' >&2; return 1; }
  for name in "${requests[@]}"; do
    local path="$MELT_REQUEST_DIR/$name" token
    token=${name%.json}
    jq -e --arg token "$token" --arg recipient "$recipient" '
      .schema == "systema.forge-v3-staging-melt-request.v1" and
      .environment == "staging" and .tokenId == $token and .owner == $recipient and
      (.ingotId | type == "string" and length > 0) and
      (.house | type == "string" and length > 0) and
      ((.yieldCoins | type) == "number") and (.yieldCoins > 0)
    ' "$path" >/dev/null || { printf 'melt request %s is malformed or not bound to the staging recipient\n' "$name" >&2; return 1; }
    phase=melting
    detail="executing an explicit House melt with the isolated disposable Sepolia owner"
    write_status
    STAGING_RECIPIENT_PASSWORD_FILE="$RECIPIENT_PASSWORD_FILE" \
      STAGING_RELAYER_PASSWORD_FILE="$RELAYER_PASSWORD_FILE" \
      SYSTEMA_STAGING_FORGE_RPC_URL="$RPC_URL" \
      "$ROOT/tools/ops/forge-v3-melt-staging.sh" "$token"
    rm -f -- "$path"
    melted=$((melted + 1))
  done
}

printf '%s start staging Forge lifecycle\n' "$(date -Is)"
write_status

# Reconcile finalized contract facts and recover any checkpoint that was published before a prior
# process stopped. Only after recovery is clear do we derive a newer record checkpoint.
inspection=$(inspect)
phase=reconciling; detail="admitting finalized onchain receipts"; write_status
admit_receipts "$inspection"
perform_chain_action "$inspection"
process_melt_requests

latest_checkpoint=$(jq -er '.checkpoint.latestSeq | select(test("^(0|[1-9][0-9]*)$"))' <<<"$inspection")
# system services deliberately have a minimal PATH; use the base-system scanner here rather than
# depending on the interactive Codex-bundled ripgrep binary.
last_smelt=$(awk '/"kind":"SMELT"/ { latest=$0 } END { if (latest) print latest }' "$RECORD" |
  jq -Rr 'fromjson | select(.kind == "SMELT") | .seq')
if [ -z "$last_smelt" ]; then
  needs_replay=0
elif ! [[ "$last_smelt" =~ ^[1-9][0-9]*$ ]]; then
  printf 'latest SMELT has a malformed sequence\n' >&2
  exit 1
elif [ "$last_smelt" -gt "$latest_checkpoint" ]; then
  needs_replay=1
else
  needs_replay=0
fi

if [ "$relayed" -eq 0 ] && [ "$needs_replay" -eq 1 ]; then
  phase=replaying; detail="verifying record and deriving Forge claims"; write_status
  "$ROOT/tools/ops/forge-v3-witness-run.sh" staging
  inspection=$(inspect)
  perform_chain_action "$inspection"
  detail=$(jq -r '.checkpoint.reason' <<<"$inspection")
elif [ "$relayed" -eq 0 ]; then
  detail="no uncheckpointed SMELT exists"
fi

if [ "$melted" -gt 0 ]; then
  phase=awaiting_finality
  detail="owner melt submitted; its finalized receipt will be admitted automatically"
elif [ "$relayed" -gt 0 ]; then
  phase=awaiting_finality
  detail="claims relayed; finalized receipts will be admitted automatically"
elif [ "$melt_setup_pending" -eq 1 ]; then
  phase=awaiting_owner_setup
  detail="a House melt is queued; the disposable Sepolia owner needs one-time provisioning"
elif witness_phase=$(jq -r '.witness.phase // ""' <<<"$inspection") &&
  [[ "$witness_phase" =~ ^(observing|verifying|replaying|deriving)$ ]]; then
  phase=replaying
  detail="another keyless witness pass is still running"
else
  phase=idle
fi
write_status
printf '%s complete staging Forge lifecycle: processed=%s new=%s replayed=%s relayed=%s melted=%s scanned-through=%s\n' \
  "$(date -Is)" "$processed" "$admitted" "$replayed" "$relayed" "$melted" "$last_scanned"
