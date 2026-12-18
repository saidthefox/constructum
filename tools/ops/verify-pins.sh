#!/usr/bin/env bash
# Re-derive every modern checkpoint from a fully verified record and compare it with World Chain.
set -Eeuo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
# shellcheck source=tools/ops/lib/release-gate.sh
. "$ROOT/tools/ops/lib/release-gate.sh"
# shellcheck source=tools/ops/lib/status.sh
. "$ROOT/tools/ops/lib/status.sh"
systema_require_immutable_release "$ROOT"

SRC=${1:-${SYSTEMA_PROD_RECORD_ROOT:?SYSTEMA_PROD_RECORD_ROOT is required}}
CKPT=${SYSTEMA_CHECKPOINT_CONTRACT:-0x0EFa83693F6c64683B6E4a601BfB6dcfb6BCc720}
RPC=${SYSTEMA_PROD_FORGE_RPC_URL:?SYSTEMA_PROD_FORGE_RPC_URL is required}
CAST_BIN=${SYSTEMA_CAST_BIN:-/usr/local/bin/cast}
systema_require_pinned_executable "$CAST_BIN" "${SYSTEMA_CAST_SHA256:-}"
[[ "$CKPT" =~ ^0x[0-9a-fA-F]{40}$ ]] || { echo "BLOCKED: invalid checkpoint contract" >&2; exit 64; }
[[ "$RPC" =~ ^https://[^@[:space:]]+$ ]] \
  || { echo "BLOCKED: checkpoint RPC must be an explicit HTTPS URL without userinfo" >&2; exit 64; }
chain_id=$("$CAST_BIN" chain-id --rpc-url "$RPC" | awk 'NR == 1 {print $1}')
[ "$chain_id" = 480 ] \
  || { echo "BLOCKED: checkpoint RPC is not World Chain mainnet (expected chain id 480)" >&2; exit 1; }
LEDGER=${SYSTEMA_PIN_LEDGER:-/var/backups/systema/status/verify-pins/pin-verify.log}
STATUS_NAME=${SYSTEMA_PIN_STATUS_NAME:-verify-pins-prod}
say() { printf '%s %s\n' "$(date -Is)" "$*" | tee -a "$LEDGER"; }

outcome=failed
detail="pin verification exited without checking a modern pin"
facts='{}'
finish() {
  local rc=$?
  systema_status_write "$STATUS_NAME" "$outcome" "$detail" "$facts" || true
  rm -f -- "${digests_file:-}" "${digest_error:-}"
  return "$rc"
}
trap finish EXIT

RECEIPTS="$SRC/checkpoints"
[ -d "$RECEIPTS" ] || { detail="no checkpoint receipts under $RECEIPTS"; say "$detail"; exit 1; }
if ! (cd "$ROOT" && "$ROOT/node_modules/.bin/tsx" tools/systema-verify.ts "$SRC" --no-chain >/dev/null 2>&1); then
  detail="the complete record does not verify; no pin comparison is trustworthy"
  say "$detail"
  exit 1
fi

failures=0
total=0
legacy=0
modern=0
mapfile -t receipt_files < <(find "$RECEIPTS" -maxdepth 1 -type f -name '*.json' -printf '%p\n' | LC_ALL=C sort)

# Re-derive every modern pin in ONE fold of the record. A fold per pin cost 41 minutes on
# 2026-09-19 and 51 on 2026-09-22, growing as pins and record both accumulate, until the run
# passed its 45-minute budget and died having proved nothing (2026-09-22).
modern_seqs=$(for receipt in "${receipt_files[@]}"; do
  jq -r 'select((.v // 1) == 2) | .seq | select(type == "number")' "$receipt" 2>/dev/null
done | sort -n -u | paste -sd,)
digests_file=$(mktemp)
digest_error=$(mktemp)
if [ -n "$modern_seqs" ]; then
  if ! (cd "$ROOT" && "$ROOT/node_modules/.bin/tsx" tools/checkpoint-digest.ts "$SRC" \
        --at-seqs "$modern_seqs" >"$digests_file" 2>"$digest_error"); then
    say "  re-derivation of the modern pins failed: $(tail -n 5 "$digest_error" | tr '\n' ' ')"
    echo '{}' >"$digests_file"
  fi
else
  echo '{}' >"$digests_file"
fi

for receipt in "${receipt_files[@]}"; do
  height=$(basename "$receipt" .json)
  if ! [[ "$height" =~ ^(0|[1-9][0-9]*)$ ]] || ! jq -e --arg contract "${CKPT,,}" --argjson height "$height" '
      (.seq | type == "number" and . >= 0 and floor == .) and
      (.digest | type == "string" and test("^[0-9a-f]{64}$")) and
      ((.v // 1) | type == "number" and floor == .) and
      (if (.v // 1) == 2 then
        .height == $height and .height == (1000000 + .seq) and
        (.status == "confirmed" or (has("status") | not)) and
        (.txHash | test("^0x[0-9a-fA-F]{64}$")) and .anchor.chainId == 480 and
        (.anchor.contract | ascii_downcase) == $contract and .anchor.method == "headAt(uint256)"
       else true end)
    ' "$receipt" >/dev/null; then
    say "  $(basename "$receipt"): malformed receipt"
    failures=$((failures + 1))
    continue
  fi
  seq=$(jq -r '.seq' "$receipt")
  claimed=$(jq -r '.digest' "$receipt")
  version=$(jq -r '.v // 1' "$receipt")
  total=$((total + 1))

  # One flaky public-RPC read is not a pin failure: try a few times before saying so (2026-09-16).
  # The retries span about a minute: on 2026-09-17 the public RPC refused reads for ~60 s and
  # four consecutive pins failed a 6 s retry window while every pin around them verified.
  onchain=""
  for attempt in 1 2 3 4 5; do
    if onchain_raw=$("$CAST_BIN" call "$CKPT" 'headAt(uint256)(bytes32)' "$height" --rpc-url "$RPC" 2>/dev/null); then
      onchain=$(awk 'NR == 1 {print $1}' <<<"$onchain_raw")
      [[ "$onchain" =~ ^0x[0-9a-fA-F]{64}$ ]] && break
    fi
    onchain=""
    case "$attempt" in 1) sleep 5 ;; 2) sleep 10 ;; 3) sleep 20 ;; 4) sleep 30 ;; esac
  done
  [[ "$onchain" =~ ^0x[0-9a-fA-F]{64}$ ]] || {
    say "  pin $height (seq $seq): CHAIN READ FAILED"
    failures=$((failures + 1))
    continue
  }
  onchain=${onchain#0x}
  onchain=${onchain,,}

  if [ "$version" = 1 ]; then
    legacy=$((legacy + 1))
    if [ "$onchain" = "$claimed" ]; then
      say "  pin $height (seq $seq): LEGACY v1 — receipt matches chain; recipe is not re-derivable"
    else
      say "  pin $height (seq $seq): LEGACY v1 RECEIPT DISAGREES WITH CHAIN"
      failures=$((failures + 1))
    fi
    continue
  fi
  if [ "$version" != 2 ]; then
    say "  pin $height (seq $seq): unsupported receipt version $version"
    failures=$((failures + 1))
    continue
  fi
  modern=$((modern + 1))

  recomputed=$(jq -er --arg seq "$seq" '.pins[$seq].digest | select(test("^[0-9a-f]{64}$"))' \
    "$digests_file" 2>/dev/null || true)
  if [ -z "$recomputed" ]; then
    error_tail=$(tail -n 20 "$digest_error" | tr '\n' ' ')
    say "  pin $height (seq $seq): VERIFIER ERROR — ${error_tail:-the record did not yield this sequence}"
    failures=$((failures + 1))
  elif [ "$recomputed" = "$claimed" ] && [ "$onchain" = "$claimed" ]; then
    say "  pin $height (seq $seq): MATCHES record and chain"
  else
    say "  pin $height (seq $seq): MISMATCH — receipt=$claimed recomputed=${recomputed:-?} chain=$onchain"
    failures=$((failures + 1))
  fi
done

if [ "$modern" -eq 0 ]; then
  say "no modern, re-derivable v2 checkpoint receipt was checked"
  failures=$((failures + 1))
fi
facts=$(jq -n --argjson total "$total" --argjson modern "$modern" --argjson legacy "$legacy" \
  --argjson failures "$failures" '{receipts:$total,modernReceipts:$modern,legacyReceipts:$legacy,failures:$failures}')
if [ "$failures" -ne 0 ]; then
  detail="$failures pin verification failure(s); modern checked=$modern legacy=$legacy"
  logger -p daemon.err -t systema-pin-verify "$detail"
  exit 1
fi
outcome=ok
detail="$modern modern checkpoint pin(s) re-derived and matched the chain; $legacy legacy receipt(s) chain-matched"
say "$detail"
