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
# Relay exactly one already-checkpointed production claim with the former deployer account.
# The relayer has no mint authority; the contract accepts only the published Merkle proof.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
CAST_BIN=${SYSTEMA_CAST_BIN:-/usr/local/bin/cast}
CREDENTIAL_ROOT=${CREDENTIALS_DIRECTORY:-}
KEYSTORE_DIR=${PROD_RELAYER_KEYSTORE_DIR:-}
KEYSTORE_FILE=${PROD_RELAYER_KEYSTORE_FILE:-${CREDENTIAL_ROOT:+$CREDENTIAL_ROOT/relayer-keystore}}
pin_seq=""

fail() { printf 'BLOCKED: %s\n' "$*" >&2; exit 1; }
if [ "${1:-}" = "--pin-seq" ]; then
  [ "$#" = 3 ] || fail "usage: $0 [--pin-seq checkpoint] <canonical-smelt-sequence>"
  pin_seq=$2
  shift 2
fi
[ "$#" = 1 ] || fail "usage: $0 [--pin-seq checkpoint] <canonical-smelt-sequence>"
event_seq=$1
[[ "$event_seq" =~ ^[1-9][0-9]*$ ]] || fail "SMELT sequence must be a positive canonical integer"
if [ -n "$pin_seq" ]; then
  [[ "$pin_seq" =~ ^[1-9][0-9]*$ ]] || fail "checkpoint sequence must be a positive canonical integer"
fi
RPC_URL=${SYSTEMA_PROD_FORGE_RPC_URL:?SYSTEMA_PROD_FORGE_RPC_URL is required}
[[ "$RPC_URL" =~ ^https://[^@[:space:]]+$ ]] \
  || fail "production Forge RPC must be an explicit credential-free HTTPS URL"
OUTPUT=${PROD_WITNESS_DIR:?PROD_WITNESS_DIR is required}
DEPLOYMENT=${PROD_FORGE_DEPLOYMENT_RECEIPT:-$OUTPUT/deployment-v3.json}
[ "${CONFIRM_PROD_V3_RELAY:-}" = relay-checkpointed-claim ] \
  || fail "set CONFIRM_PROD_V3_RELAY=relay-checkpointed-claim for this exact production claim"
# shellcheck source=tools/ops/lib/release-gate.sh
. "$ROOT/tools/ops/lib/release-gate.sh"
systema_require_immutable_release "$ROOT"
systema_require_pinned_executable "$CAST_BIN" "${SYSTEMA_CAST_SHA256:-}"
[ -r "$DEPLOYMENT" ] || fail "production deployment read-back is absent"

password_source=${PROD_RELAYER_PASSWORD_FILE:-${CREDENTIAL_ROOT:+$CREDENTIAL_ROOT/relayer-password}}
if [ -z "$password_source" ]; then
  [ -t 0 ] || fail "run interactively or provide the restricted PROD_RELAYER_PASSWORD_FILE"
else
  [ -f "$password_source" ] && [ ! -L "$password_source" ] && [ -r "$password_source" ] || fail "production relayer password file is unreadable or is a symlink"
  case "$(credential_effective_mode "$password_source")" in 400|600) ;; *) fail "production relayer password file must have mode 400 or 600" ;; esac
fi
if [ -n "$KEYSTORE_FILE" ]; then
  [ -f "$KEYSTORE_FILE" ] && [ ! -L "$KEYSTORE_FILE" ] && [ -r "$KEYSTORE_FILE" ] || fail "production relayer keystore file is unreadable or is a symlink"
  case "$(credential_effective_mode "$KEYSTORE_FILE")" in 400|600) ;; *) fail "production relayer keystore file must have mode 400 or 600" ;; esac
  KEYSTORE_DIR=$(dirname "$KEYSTORE_FILE")
  keystore_files=("$(basename "$KEYSTORE_FILE")")
else
  [ -d "$KEYSTORE_DIR" ] || fail "production relayer keystore directory is absent"
  mapfile -t keystore_files < <(find "$KEYSTORE_DIR" -maxdepth 1 -type f -printf '%f\n' | sort)
  [ "${#keystore_files[@]}" = 1 ] || fail "production relayer directory must contain exactly one keystore"
fi
jq -e '.version == 3 and ((.crypto // .Crypto) | type == "object")' \
  "$KEYSTORE_DIR/${keystore_files[0]}" >/dev/null || fail "production relayer keystore is malformed"

cd "$ROOT"
calldata_args=(--environment prod --rpc "$RPC_URL" --output-dir "$OUTPUT" --deployment "$DEPLOYMENT" --event-seq "$event_seq")
if [ -n "$pin_seq" ]; then calldata_args+=(--pin-seq "$pin_seq"); fi
calldata=$("$ROOT/node_modules/.bin/tsx" tools/forge-v3-calldata.ts "${calldata_args[@]}")
expected_contract=$(jq -er '.contracts.ingot' "$DEPLOYMENT")
jq -e --arg seq "$event_seq" --arg pin "$pin_seq" --arg contract "$expected_contract" '
  .schema == "systema.forge-v3-canary-calldata.v1" and
  .environment == "prod" and .chainId == "480" and
  .tokenId == $seq and .value == "0" and
  ($pin == "" or .pinSeq == $pin) and
  (.pinSeq | test("^[1-9][0-9]*$") and ((tonumber) >= ($seq | tonumber))) and
  .contract == ($contract | ascii_downcase) and
  (.recipient | test("^0x[0-9a-f]{40}$")) and
  (.data | test("^0x[0-9a-f]+$"))
' <<<"$calldata" >/dev/null || fail "calldata builder returned an unexpected production transaction"
contract=$(jq -er '.contract' <<<"$calldata")
data=$(jq -er '.data' <<<"$calldata")

printf 'Production relay transaction (mint is irreversible; recipient and amounts are proof-bound):\n'
jq '{chainId,contract,tokenId,recipient,sourceEventHash,pinSeq,claimRoot,estimatedGas,value}' <<<"$calldata"
printf 'The next password authorizes gas relay only. It cannot alter the recipient, amount, or provenance above.\n'

umask 077
secret_dir=$(mktemp -d /tmp/systema-forge-v3-relay-prod.XXXXXX)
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
  IFS= read -r -s -p "Production relayer (former deployer keystore) password: " password
  printf '\n'
  printf '%s' "$password" >"$password_file"
  password=""
  unset password
fi

"$CAST_BIN" send "$contract" "$data" --value 0 --rpc-url "$RPC_URL" \
  --keystore "$KEYSTORE_DIR/${keystore_files[0]}" --password-file "$password_file" \
  --confirmations 2 --json
