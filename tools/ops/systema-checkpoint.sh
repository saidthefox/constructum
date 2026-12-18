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
# Pin the kingdom's LOG to the public checkpoint contract on World Chain mainnet.
#
# THE CUTOVER (2026-08-18). This used to pin systema-chain's head. The chain froze at the prod
# flip — coins and rulings are fold state now — so from that morning the daily run was pinning a
# number that could never move again, and the project's strongest claim to a stranger was
# quietly asleep. The log is the record; the log is what gets witnessed.
#
# The SAME contract carries both eras: `checkpoint(height, hash)` only requires the height to
# advance, so nothing needed redeploying. Heights below LOG_ERA_BASE are archived-chain blocks;
# heights above it are 1_000_000 + log seq. Subtract a million and you have the sequence.
#
# The value is sha256(stateHash|logHash|seq) — v2 since 2026-08-19. v1 mixed codeHash in, which
# made a pin un-reproducible the moment any file under src/core changed (a comment was enough),
# so the anchor could never be re-derived by the verifier it exists for. codeHash still rides in
# the receipt as metadata: which rulebook computed this. The components are written beside the
# log so anyone can recompute the digest and
# compare it to the chain without trusting this script.
#
# Idempotent: skips when the log has not advanced past the last pin.
# NOTE: the host's legacy scripts directory is not a git repo — the canonical tool is in the repo, this is the caller.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
# shellcheck source=tools/ops/lib/release-gate.sh
. "$ROOT/tools/ops/lib/release-gate.sh"
# shellcheck source=tools/ops/lib/status.sh
. "$ROOT/tools/ops/lib/status.sh"
systema_require_immutable_release "$ROOT"
REPO=$ROOT
LOG_DIR=${1:-${SYSTEMA_PROD_RECORD_ROOT:?SYSTEMA_PROD_RECORD_ROOT is required}}
CANONICAL_LOG_DIR=${SYSTEMA_PROD_RECORD_ROOT:?SYSTEMA_PROD_RECORD_ROOT is required}
CAST_BIN=${SYSTEMA_CAST_BIN:-/usr/local/bin/cast}
systema_require_pinned_executable "$CAST_BIN" "${SYSTEMA_CAST_SHA256:-}"
CREDENTIAL_ROOT=${CREDENTIALS_DIRECTORY:-}
KEYSTORE_DIR=${SYSTEMA_CHECKPOINT_KEYSTORE_DIR:-}
KEYSTORE_FILE=${SYSTEMA_CHECKPOINT_KEYSTORE_FILE:-${CREDENTIAL_ROOT:+$CREDENTIAL_ROOT/checkpoint-keystore}}
PASSWORD_FILE=${SYSTEMA_CHECKPOINT_PASSWORD_FILE:-${CREDENTIAL_ROOT:+$CREDENTIAL_ROOT/checkpoint-password}}
CKPT=${SYSTEMA_CHECKPOINT_CONTRACT:-0x0EFa83693F6c64683B6E4a601BfB6dcfb6BCc720}
RPC_URL=${SYSTEMA_PROD_FORGE_RPC_URL:?SYSTEMA_PROD_FORGE_RPC_URL is required}
LOG=${SYSTEMA_CHECKPOINT_LEDGER:-/var/backups/systema/status/checkpoint/checkpoint.log}
PUBLIC_MARKER=${SYSTEMA_CHECKPOINT_PUBLIC_MARKER:-/var/lib/systema/containers/status/production/checkpoint/last-success.json}
RECEIPTS=$LOG_DIR/checkpoints
umask 077
[[ "$CKPT" =~ ^0x[0-9a-fA-F]{40}$ ]] \
  || { echo "BLOCKED: checkpoint contract is not a canonical EVM address" >&2; exit 64; }
[[ "$RPC_URL" =~ ^https://[^@[:space:]]+$ ]] \
  || { echo "BLOCKED: checkpoint RPC must be an explicit HTTPS URL without userinfo" >&2; exit 64; }
[ "$(realpath -e -- "$LOG_DIR" 2>/dev/null || true)" = "$(realpath -e -- "$CANONICAL_LOG_DIR" 2>/dev/null || true)" ] && \
  [ -n "$(realpath -e -- "$CANONICAL_LOG_DIR" 2>/dev/null || true)" ] \
  || { echo "BLOCKED: checkpoint input must be the configured canonical production record" >&2; exit 64; }
[ "$PUBLIC_MARKER" = /var/lib/systema/containers/status/production/checkpoint/last-success.json ] && \
  [ -d "${PUBLIC_MARKER%/*}" ] && [ ! -L "${PUBLIC_MARKER%/*}" ] && \
  { [ ! -e "$PUBLIC_MARKER" ] || { [ -f "$PUBLIC_MARKER" ] && [ ! -L "$PUBLIC_MARKER" ]; }; } \
  || { echo "BLOCKED: checkpoint success marker must be the fixed regular container-status leaf" >&2; exit 64; }
mkdir -p "$RECEIPTS"
exec 9>"$RECEIPTS/.checkpoint.lock"
flock -w 60 9 \
  || { echo "BLOCKED: another checkpoint publisher retained the lock for more than 60 seconds" >&2; exit 75; }

outcome=failed
detail="checkpoint publisher exited before a confirmed pin or idempotent skip"
facts='{}'
finish() {
  local rc=$?
  systema_status_write checkpoint "$outcome" "$detail" "$facts" || true
  return "$rc"
}
trap finish EXIT

publish_success_marker() {
  local published=$1 marker_temp
  marker_temp=$(mktemp "${PUBLIC_MARKER%/*}/.last-success.XXXXXX")
  if ! jq -n --argjson seq "$seq" --argjson height "$height" --argjson published "$published" \
    --arg release "$SYSTEMA_RELEASE_ID" --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" '{
      schema:"systema.checkpoint-success.v1",outcome:"ok",completedAt:$at,releaseId:$release,
      recordSeq:$seq,height:$height,published:$published
    }' >"$marker_temp"; then
    rm -f -- "$marker_temp"
    return 1
  fi
  chmod 0644 "$marker_temp" && mv -f -- "$marker_temp" "$PUBLIC_MARKER" \
    || { rm -f -- "$marker_temp"; return 1; }
}

[ -n "$PASSWORD_FILE" ] && [ -f "$PASSWORD_FILE" ] && [ ! -L "$PASSWORD_FILE" ] && [ -r "$PASSWORD_FILE" ] \
  || { echo "BLOCKED: restricted checkpoint password file is required and must not be a symlink" >&2; exit 1; }
case "$(credential_effective_mode "$PASSWORD_FILE")" in 400|600) ;; *) echo "BLOCKED: checkpoint password file must have mode 400 or 600" >&2; exit 1 ;; esac
if [ -n "$KEYSTORE_FILE" ]; then
  [ -f "$KEYSTORE_FILE" ] && [ ! -L "$KEYSTORE_FILE" ] && [ -r "$KEYSTORE_FILE" ] \
    || { echo "BLOCKED: checkpoint keystore file is unreadable or is a symlink" >&2; exit 1; }
  case "$(credential_effective_mode "$KEYSTORE_FILE")" in 400|600) ;; *) echo "BLOCKED: checkpoint keystore file must have mode 400 or 600" >&2; exit 1 ;; esac
  KEYSTORE_DIR=$(dirname "$KEYSTORE_FILE")
  keystores=("$(basename "$KEYSTORE_FILE")")
else
  [ -d "$KEYSTORE_DIR" ] || { echo "BLOCKED: checkpoint keystore directory is absent" >&2; exit 1; }
  mapfile -t keystores < <(find "$KEYSTORE_DIR" -maxdepth 1 -type f -printf '%f\n' | sort)
  [ "${#keystores[@]}" = 1 ] || { echo "BLOCKED: checkpoint signer directory must contain exactly one keystore" >&2; exit 1; }
fi
jq -e '.version == 3 and ((.crypto // .Crypto) | type == "object")' \
  "$KEYSTORE_DIR/${keystores[0]}" >/dev/null \
  || { echo "BLOCKED: checkpoint keystore is malformed" >&2; exit 1; }

cast() { "$CAST_BIN" "$@"; }

chain_id=$(cast chain-id --rpc-url "$RPC_URL" | awk 'NR == 1 {print $1}')
[ "$chain_id" = 480 ] \
  || { echo "BLOCKED: checkpoint RPC is not World Chain mainnet (expected chain id 480)" >&2; exit 1; }

cd "$REPO"
digest_json=$("$ROOT/node_modules/.bin/tsx" tools/checkpoint-digest.ts "$LOG_DIR")
jq -e --arg contract "${CKPT,,}" '(.height | type == "number" and floor == .) and
  (.seq | type == "number" and floor == .) and .height == (1000000 + .seq) and
  (.digest | test("^[0-9a-f]{64}$")) and .anchor.chainId == 480 and
  (.anchor.contract | ascii_downcase) == $contract and .anchor.method == "headAt(uint256)"' \
  <<<"$digest_json" >/dev/null
height=$(jq -r '.height' <<<"$digest_json")
digest=$(jq -r '.digest' <<<"$digest_json")
seq=$(jq -r '.seq' <<<"$digest_json")

latest=$(cast call "$CKPT" 'latestHeight()(uint256)' --rpc-url "$RPC_URL" | awk '{print $1}')
[[ "$latest" =~ ^(0|[1-9][0-9]*)$ ]] || { echo "checkpoint contract returned an invalid latest height" >&2; exit 1; }
receipt_path="$RECEIPTS/$height.json"
if [ "$height" -lt "$latest" ]; then
  detail="record height $height is behind the onchain checkpoint height $latest"
  echo "$(date -Is) REFUSED: $detail" >>"$LOG"
  exit 1
fi
if [ "$height" -eq "$latest" ]; then
  pinned=$(cast call "$CKPT" 'headAt(uint256)(bytes32)' "$height" --rpc-url "$RPC_URL" | awk 'NR == 1 {print $1}')
  pinned=${pinned#0x}
  pinned=${pinned,,}
  [[ "$pinned" =~ ^[0-9a-f]{64}$ ]] && [ "$pinned" = "$digest" ] \
    || { detail="existing checkpoint at height $height does not match the current verified record"; echo "$(date -Is) REFUSED: $detail" >>"$LOG"; exit 1; }
  [ -s "$receipt_path" ] && [ ! -L "$receipt_path" ] && jq -e \
    --arg digest "$digest" --arg contract "${CKPT,,}" --argjson height "$height" --argjson seq "$seq" '
      (.v // 1) == 2 and .status == "confirmed" and .height == $height and .seq == $seq and
      .digest == $digest and (.txHash | test("^0x[0-9a-fA-F]{64}$")) and
      .anchor.chainId == 480 and (.anchor.contract | ascii_downcase) == $contract and
      .anchor.method == "headAt(uint256)"
    ' "$receipt_path" >/dev/null \
    || { detail="onchain checkpoint matches but its local confirmed receipt is absent or invalid"; echo "$(date -Is) REFUSED: $detail" >>"$LOG"; exit 1; }
  echo "$(date -Is) skip: log height $height already matches checkpoint $latest" >> "$LOG"
  outcome=ok
  detail="record has not advanced and its derived digest matches checkpoint height $latest"
  facts=$(jq -n --argjson seq "$seq" --argjson height "$height" --argjson latest "$latest" \
    '{recordSeq:$seq,derivedHeight:$height,latestOnchainHeight:$latest,published:false}')
  publish_success_marker false
  exit 0
fi

# Preserve pre-broadcast intent separately. A canonical receipt means the transaction was
# confirmed; an attempted send must never masquerade as an anchor merely because it was written
# before cast failed.
# The pre-broadcast intent is a private diagnostic ledger, so it lives under this job's status
# directory and never inside the canonical record: an owner-only directory there makes the record
# untraversable for the replicator and backup readers (production replication broke on 2026-09-16).
attempts="${SYSTEMA_OPS_STATUS_DIR:-/var/backups/systema/status/checkpoint}/attempts"
mkdir -p "$attempts"
attempt_path="$attempts/$height-$(date -u +%Y%m%dT%H%M%SZ)-$$.json"
jq '. + {status:"prepared",preparedAt:(now | todateiso8601)}' <<<"$digest_json" >"$attempt_path"
chmod 0600 "$attempt_path"

receipt=$(cast send "$CKPT" 'checkpoint(uint256,bytes32)' "$height" "0x$digest" \
  --rpc-url "$RPC_URL" --keystore "$KEYSTORE_DIR/${keystores[0]}" \
  --password-file "$PASSWORD_FILE" --confirmations 2 --json)
tx=$(jq -er 'select((.status == "0x1") or (.status == 1) or (.status == "1")) |
  .transactionHash | select(test("^0x[0-9a-fA-F]{64}$"))' <<<"$receipt")
echo "$(date -Is) checkpointed LOG seq=$seq height=$height digest=$digest tx=$tx" >> "$LOG"

receipt_temp="$RECEIPTS/.$height.confirmed.$$"
jq --arg tx "$tx" '. + {status:"confirmed",confirmedAt:(now | todateiso8601),txHash:$tx}' \
  <<<"$digest_json" >"$receipt_temp"
  chmod 0640 "$receipt_temp"
if [ -e "$receipt_path" ] && ! cmp -s "$receipt_temp" "$receipt_path"; then
  rm -f -- "$receipt_temp"
  echo "BLOCKED: confirmed checkpoint receipt path already contains different bytes" >&2
  exit 1
fi
[ -e "$receipt_path" ] || mv -- "$receipt_temp" "$receipt_path"
rm -f -- "$receipt_temp" "$attempt_path"
outcome=ok
detail="record checkpoint transaction confirmed"
facts=$(jq -n --argjson seq "$seq" --argjson height "$height" --arg digest "$digest" --arg tx "$tx" \
  '{recordSeq:$seq,height:$height,digest:$digest,transactionHash:$tx,published:true}')
publish_success_marker true
echo "pinned log seq $seq (height $height) digest $digest"
