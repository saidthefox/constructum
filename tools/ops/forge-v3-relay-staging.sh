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
# Relay one or more already-checkpointed staging claims with the disposable deployer account.
# The relayer has no mint authority; the contract accepts only the witness Merkle proof.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
# shellcheck source=tools/ops/lib/release-gate.sh
. "$ROOT/tools/ops/lib/release-gate.sh"
systema_require_immutable_release "$ROOT"
CAST_BIN=${SYSTEMA_CAST_BIN:-/usr/local/bin/cast}
systema_require_pinned_executable "$CAST_BIN" "${SYSTEMA_CAST_SHA256:-}"
CREDENTIAL_ROOT=${CREDENTIALS_DIRECTORY:-}
KEYSTORE_DIR=${STAGING_RELAYER_KEYSTORE_DIR:-}
KEYSTORE_FILE=${STAGING_RELAYER_KEYSTORE_FILE:-${CREDENTIAL_ROOT:+$CREDENTIAL_ROOT/relayer-keystore}}
RPC_URL=${SYSTEMA_STAGING_FORGE_RPC_URL:?SYSTEMA_STAGING_FORGE_RPC_URL is required}
[[ "$RPC_URL" =~ ^https://[^@[:space:]]+$ ]] \
  || { printf 'BLOCKED: staging Forge RPC must be an explicit credential-free HTTPS URL\n' >&2; exit 1; }
OUTPUT=${STAGING_WITNESS_DIR:?STAGING_WITNESS_DIR is required}
DEPLOYMENT=${STAGING_FORGE_DEPLOYMENT_RECEIPT:-$OUTPUT/deployment-v3.json}
pin_seq=""
if [ "${1:-}" = "--pin-seq" ]; then
  [ "$#" -ge 3 ] || { printf 'BLOCKED: usage: %s [--pin-seq checkpoint] <canonical-smelt-sequence> [more-sequences...]\n' "$0" >&2; exit 1; }
  pin_seq=$2
  shift 2
fi
event_seqs=("$@")

fail() { printf 'BLOCKED: %s\n' "$*" >&2; exit 1; }
password_source=${STAGING_RELAYER_PASSWORD_FILE:-${CREDENTIAL_ROOT:+$CREDENTIAL_ROOT/relayer-password}}
if [ -z "$password_source" ]; then
  [ -t 0 ] || fail "run interactively or provide the restricted STAGING_RELAYER_PASSWORD_FILE"
else
  [ -f "$password_source" ] && [ ! -L "$password_source" ] && [ -r "$password_source" ] || fail "staging relayer password file is unreadable or is a symlink"
  case "$(credential_effective_mode "$password_source")" in 400|600) ;; *) fail "staging relayer password file must have mode 400 or 600" ;; esac
fi
[ "${#event_seqs[@]}" -gt 0 ] || fail "usage: $0 [--pin-seq checkpoint] <canonical-smelt-sequence> [more-sequences...]"
if [ -n "$pin_seq" ]; then
  [[ "$pin_seq" =~ ^[1-9][0-9]*$ ]] || fail "checkpoint sequence must be a positive canonical integer"
fi
for event_seq in "${event_seqs[@]}"; do
  [[ "$event_seq" =~ ^[1-9][0-9]*$ ]] || fail "every SMELT sequence must be a positive canonical integer"
done
if [ -n "$KEYSTORE_FILE" ]; then
  [ -f "$KEYSTORE_FILE" ] && [ ! -L "$KEYSTORE_FILE" ] && [ -r "$KEYSTORE_FILE" ] \
    || fail "staging relayer keystore file is unreadable or is a symlink"
  case "$(credential_effective_mode "$KEYSTORE_FILE")" in 400|600) ;; *) fail "staging relayer keystore file must have mode 400 or 600" ;; esac
  KEYSTORE_DIR=$(dirname "$KEYSTORE_FILE")
  keystore_files=("$(basename "$KEYSTORE_FILE")")
else
  [ -d "$KEYSTORE_DIR" ] || fail "staging relayer keystore directory is absent"
  mapfile -t keystore_files < <(find "$KEYSTORE_DIR" -maxdepth 1 -type f -printf '%f\n' | sort)
  [ "${#keystore_files[@]}" = 1 ] || fail "staging relayer directory must contain exactly one keystore"
fi
jq -e '.version == 3 and ((.crypto // .Crypto) | type == "object")' \
  "$KEYSTORE_DIR/${keystore_files[0]}" >/dev/null || fail "staging relayer keystore is malformed"
[ -r "$DEPLOYMENT" ] || fail "staging deployment read-back is absent"
jq -e '
  .schema == "systema.forge-v3-deployment-readback.v1" and .environment == "staging" and
  .chainId == "4801" and (.contracts.ingot | test("^0x[0-9a-f]{40}$"))
' "$DEPLOYMENT" >/dev/null || fail "staging deployment read-back is malformed"

cd "$ROOT"
declare -a contracts=() data_items=()
for event_seq in "${event_seqs[@]}"; do
  calldata_args=(--environment staging --rpc "$RPC_URL" --output-dir "$OUTPUT" --deployment "$DEPLOYMENT" --event-seq "$event_seq")
  if [ -n "$pin_seq" ]; then calldata_args+=(--pin-seq "$pin_seq"); fi
  calldata=$("$ROOT/node_modules/.bin/tsx" tools/forge-v3-calldata.ts "${calldata_args[@]}")
  expected_contract=$(jq -er '.contracts.ingot' "$DEPLOYMENT")
  jq -e --arg seq "$event_seq" --arg pin "$pin_seq" --arg contract "$expected_contract" '
    .schema == "systema.forge-v3-canary-calldata.v1" and
    .environment == "staging" and .chainId == "4801" and
    .tokenId == $seq and .value == "0" and
    ($pin == "" or .pinSeq == $pin) and
    (.pinSeq | test("^[1-9][0-9]*$") and ((tonumber) >= ($seq | tonumber))) and
    .contract == ($contract | ascii_downcase) and
    (.recipient | test("^0x[0-9a-f]{40}$")) and
    (.data | test("^0x[0-9a-f]+$"))
  ' <<<"$calldata" >/dev/null || fail "calldata builder returned an unexpected staging transaction for $event_seq"
  contracts+=("$(jq -er '.contract' <<<"$calldata")")
  data_items+=("$(jq -er '.data' <<<"$calldata")")
  jq '{chainId,contract,tokenId,recipient,sourceEventHash,pinSeq,claimRoot,estimatedGas,value}' <<<"$calldata"
done
printf 'The next password authorizes gas relay only; each proof above fixes its recipient and amount.\n'

umask 077
secret_dir=$(mktemp -d /tmp/systema-forge-v3-relay.XXXXXX)
password_file="$secret_dir/password"
cleanup() {
  if [ -e "$password_file" ]; then
    : >"$password_file"
    rm -f -- "$password_file"
  fi
  rmdir -- "$secret_dir" 2>/dev/null || true
}
trap cleanup EXIT HUP INT TERM

if [ -n "$password_source" ]; then
  cp -- "$password_source" "$password_file"
  chmod 600 "$password_file"
else
  IFS= read -r -s -p "Staging relayer (deployer keystore) password: " password
  printf '\n'
  printf '%s' "$password" >"$password_file"
  password=""
  unset password
fi

for index in "${!event_seqs[@]}"; do
  printf 'Relaying SMELT %s (%s/%s)\n' "${event_seqs[$index]}" "$((index + 1))" "${#event_seqs[@]}"
  receipt=$("$CAST_BIN" send "${contracts[$index]}" "${data_items[$index]}" --value 0 --rpc-url "$RPC_URL" \
    --keystore "$KEYSTORE_DIR/${keystore_files[0]}" --password-file "$password_file" \
    --confirmations 2 --json)
  jq -e --arg contract "${contracts[$index]}" '
    .status == "0x1" and (.transactionHash | test("^0x[0-9a-f]{64}$")) and
    ((.to // "") | ascii_downcase) == ($contract | ascii_downcase)
  ' <<<"$receipt" >/dev/null || fail "staging relay transaction did not return an exact successful receipt"
  jq '{transactionHash,status,blockNumber,to}' <<<"$receipt"
done
