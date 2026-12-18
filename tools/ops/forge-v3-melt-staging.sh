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
# Melt one forged V3 staging ingot with its dedicated encrypted recipient key.
# This is a World Chain Sepolia ceremony only; it refuses every other chain and deployment.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
# shellcheck source=tools/ops/lib/release-gate.sh
. "$ROOT/tools/ops/lib/release-gate.sh"
systema_require_immutable_release "$ROOT"
CAST_BIN=${SYSTEMA_CAST_BIN:-/usr/local/bin/cast}
systema_require_pinned_executable "$CAST_BIN" "${SYSTEMA_CAST_SHA256:-}"
CREDENTIAL_ROOT=${CREDENTIALS_DIRECTORY:-}
KEYSTORE_ROOT=${STAGING_KEYSTORE_ROOT:-}
OWNER_KEYSTORE_DIR=${STAGING_RECIPIENT_KEYSTORE_DIR:-${KEYSTORE_ROOT:+$KEYSTORE_ROOT/recipient}}
GAS_KEYSTORE_DIR=${STAGING_RELAYER_KEYSTORE_DIR:-${KEYSTORE_ROOT:+$KEYSTORE_ROOT/deployer}}
OWNER_KEYSTORE_FILE=${STAGING_RECIPIENT_KEYSTORE_FILE:-${CREDENTIAL_ROOT:+$CREDENTIAL_ROOT/recipient-keystore}}
GAS_KEYSTORE_FILE=${STAGING_RELAYER_KEYSTORE_FILE:-${CREDENTIAL_ROOT:+$CREDENTIAL_ROOT/relayer-keystore}}
ADDRESSES=${STAGING_PUBLIC_ADDRESSES:-${CREDENTIAL_ROOT:+$CREDENTIAL_ROOT/public-addresses}}
DEPLOYMENT=${STAGING_FORGE_DEPLOYMENT_RECEIPT:-/var/lib/systema/witness/staging/deployment-v3.json}
RPC_URL=${SYSTEMA_STAGING_FORGE_RPC_URL:?SYSTEMA_STAGING_FORGE_RPC_URL is required}
[[ "$RPC_URL" =~ ^https://[^@[:space:]]+$ ]] \
  || { printf 'BLOCKED: staging Forge RPC must be an explicit credential-free HTTPS URL\n' >&2; exit 1; }
MIN_GAS_WEI=1000000000000
GAS_GRANT_WEI=10000000000000

fail() { printf 'BLOCKED: %s\n' "$*" >&2; exit 1; }
cast_cmd() { "$CAST_BIN" "$@"; }
password_file() {
  local path=$1 label=$2 mode
  [ -f "$path" ] && [ ! -L "$path" ] || fail "$label password file must be a regular, non-symlink file"
  mode=$(credential_effective_mode "$path")
  case "$mode" in 400|600) ;; *) fail "$label password file must have mode 400 or 600 (found $mode)" ;; esac
}
uint_call() {
  local output value
  output=$(cast_cmd call "$1" "$2" "$3" --rpc-url "$RPC_URL") || return 1
  value=${output%% *}
  [[ "$value" =~ ^(0|[1-9][0-9]*)$ ]] || return 1
  printf '%s\n' "$value"
}

check_only=false
if [ "${1:-}" = --check ]; then
  check_only=true
  shift
fi
[ "$#" = 1 ] || fail "usage: $0 [--check] <forged-staging-token-id>"
token_id=$1
[[ "$token_id" =~ ^[1-9][0-9]*$ ]] || fail "token id must be a positive canonical integer"
[ -r "$DEPLOYMENT" ] || fail "staging V3 deployment receipt is absent"
[ -r "$ADDRESSES" ] || fail "staging public-address registry is absent"

jq -e '
  .schema == "systema.forge-v3-deployment-readback.v1" and
  .environment == "staging" and .chainId == "4801" and
  (.contracts.ingot | test("^0x[0-9a-f]{40}$")) and
  (.contracts.molt | test("^0x[0-9a-f]{40}$"))
' "$DEPLOYMENT" >/dev/null || fail "deployment receipt is not the read-back-verified V3 staging realm"
ingot=$(jq -er '.contracts.ingot' "$DEPLOYMENT")
molt=$(jq -er '.contracts.molt' "$DEPLOYMENT")

if [ -n "$OWNER_KEYSTORE_FILE" ]; then
  [ -f "$OWNER_KEYSTORE_FILE" ] && [ ! -L "$OWNER_KEYSTORE_FILE" ] && [ -r "$OWNER_KEYSTORE_FILE" ] \
    || fail "staging recipient keystore is unreadable or is a symlink"
  OWNER_KEYSTORE_DIR=$(dirname "$OWNER_KEYSTORE_FILE")
  owner_files=("$(basename "$OWNER_KEYSTORE_FILE")")
else
  mapfile -t owner_files < <(find "$OWNER_KEYSTORE_DIR" -maxdepth 1 -type f -printf '%f\n' 2>/dev/null | sort)
  [ "${#owner_files[@]}" = 1 ] || fail "staging recipient directory must contain exactly one keystore"
fi
owner_file="$OWNER_KEYSTORE_DIR/${owner_files[0]}"
jq -e '.version == 3 and (.id | type == "string") and ((.crypto // .Crypto) | type == "object")' \
  "$owner_file" >/dev/null || fail "staging recipient keystore is malformed"
owner=$(jq -er 'select(.chainId == 4801) | .recipient | ascii_downcase | select(test("^0x[0-9a-f]{40}$"))' "$ADDRESSES") \
  || fail "public-address registry is not for World Chain Sepolia"

chain_id=$(cast_cmd chain-id --rpc-url "$RPC_URL")
[ "$chain_id" = 4801 ] || fail "RPC is chain $chain_id, not World Chain Sepolia (4801)"
provenance=$(cast_cmd call "$ingot" \
  'provenanceOf(uint256)((uint64,uint64,uint128,uint128,uint128,bytes32,bytes32,bytes32,bytes32,bytes32))' \
  "$token_id" --rpc-url "$RPC_URL" --json)
provenance_event=$(jq -er '.[0][0] | tostring | select(test("^[1-9][0-9]*$"))' <<<"$provenance") \
  || fail "token $token_id has no V3 provenance"
[ "$provenance_event" = "$token_id" ] || fail "token provenance names event $provenance_event, not $token_id"
yield_base=$(jq -er '.[0][3] | tostring | select(test("^[1-9][0-9]*$"))' <<<"$provenance") \
  || fail "could not read a positive canonical yield from token provenance"
poured=$(cast_cmd call "$molt" 'poured(uint256)(bool)' "$token_id" --rpc-url "$RPC_URL")
molt_before=$(uint_call "$molt" 'balanceOf(address)(uint256)' "$owner") \
  || fail "could not read the recipient's canonical MOLT balance"
if [ "$poured" = true ]; then
  printf 'V3 staging melt already complete; treating token %s as an idempotent replay.\n' "$token_id"
  jq -n \
    --arg schema systema.forge-v3-staging-melt.v1 --arg chainId 4801 --arg tokenId "$token_id" \
    --arg owner "$owner" --arg ingot "$ingot" --arg molt "$molt" --arg yieldBase "$yield_base" \
    --arg moltAfter "$molt_before" \
    '{schema:$schema,chainId:$chainId,tokenId:$tokenId,owner:$owner,contracts:{ingot:$ingot,molt:$molt},yieldBase:$yieldBase,moltAfter:$moltAfter,nftBurned:true,poured:true,replayed:true,transactionHash:null}'
  exit 0
fi
[ "$poured" = false ] || fail "MOLT returned a non-boolean poured state"

onchain_owner=$(cast_cmd call "$ingot" 'ownerOf(uint256)(address)' "$token_id" --rpc-url "$RPC_URL" 2>/dev/null) \
  || fail "token $token_id is not a live forged ingot"
[ "${onchain_owner,,}" = "$owner" ] || fail "token $token_id belongs to $onchain_owner, not the dedicated staging recipient"
gas_before=$(cast_cmd balance "$owner" --rpc-url "$RPC_URL")
estimated_gas=$(cast_cmd estimate "$ingot" 'melt(uint256)' "$token_id" --from "$owner" --rpc-url "$RPC_URL")

printf 'V3 staging melt (irreversible on Sepolia)\n'
printf '  token: %s\n  owner: %s\n  ingot: %s\n  MOLT: %s\n' "$token_id" "$owner" "$ingot" "$molt"
printf '  yield base units: %s\n  estimated gas: %s\n  owner gas balance: %s wei\n' "$yield_base" "$estimated_gas" "$gas_before"
if $check_only; then
  printf 'Preflight passed; no gas was funded and no melt was submitted.\n'
  exit 0
fi

umask 077
secret_dir=""
owner_password_file=${STAGING_RECIPIENT_PASSWORD_FILE:-}
gas_password_file=${STAGING_RELAYER_PASSWORD_FILE:-}
cleanup() {
  if [ -n "$secret_dir" ] && [ -d "$secret_dir" ]; then
    for secret_file in "$secret_dir/owner-password" "$secret_dir/gas-password"; do
      if [ -e "$secret_file" ]; then
        : >"$secret_file"
        rm -f -- "$secret_file"
      fi
    done
    rmdir -- "$secret_dir" 2>/dev/null || true
  fi
}
trap cleanup EXIT HUP INT TERM

if [ -n "$owner_password_file" ]; then
  password_file "$owner_password_file" "staging recipient"
else
  [ -t 0 ] || fail "a noninteractive melt requires STAGING_RECIPIENT_PASSWORD_FILE"
  secret_dir=$(mktemp -d /tmp/systema-forge-v3-melt.XXXXXX)
  owner_password_file="$secret_dir/owner-password"
  printf 'The first password unlocks the staging recipient only long enough to confirm it controls %s.\n' "$owner"
  IFS= read -r -s -p "Staging recipient keystore password: " password
  printf '\n'
  printf '%s' "$password" >"$owner_password_file"
  password=""
  unset password
fi
derived_owner=$("$CAST_BIN" wallet address \
  --keystore "$owner_file" --password-file "$owner_password_file")
[ "${derived_owner,,}" = "$owner" ] || fail "unlocked recipient key does not match the registered owner"

if [ "$gas_before" -lt "$MIN_GAS_WEI" ]; then
  if [ -n "$GAS_KEYSTORE_FILE" ]; then
    [ -f "$GAS_KEYSTORE_FILE" ] && [ ! -L "$GAS_KEYSTORE_FILE" ] && [ -r "$GAS_KEYSTORE_FILE" ] \
      || fail "staging relayer keystore is unreadable or is a symlink"
    GAS_KEYSTORE_DIR=$(dirname "$GAS_KEYSTORE_FILE")
    gas_files=("$(basename "$GAS_KEYSTORE_FILE")")
  else
    mapfile -t gas_files < <(find "$GAS_KEYSTORE_DIR" -maxdepth 1 -type f -printf '%f\n' 2>/dev/null | sort)
    [ "${#gas_files[@]}" = 1 ] || fail "staging deployer directory must contain exactly one gas-funding keystore"
  fi
  gas_file="$GAS_KEYSTORE_DIR/${gas_files[0]}"
  jq -e '.version == 3 and ((.crypto // .Crypto) | type == "object")' "$gas_file" >/dev/null \
    || fail "staging gas-funding keystore is malformed"
  if [ -n "$gas_password_file" ]; then
    password_file "$gas_password_file" "staging relayer"
  else
    [ -t 0 ] || fail "automatic gas funding requires STAGING_RELAYER_PASSWORD_FILE"
    if [ -z "$secret_dir" ]; then secret_dir=$(mktemp -d /tmp/systema-forge-v3-melt.XXXXXX); fi
    gas_password_file="$secret_dir/gas-password"
    printf 'The recipient needs Sepolia gas. The next password authorizes a fixed %s wei testnet transfer only.\n' "$GAS_GRANT_WEI"
    IFS= read -r -s -p "Staging deployer keystore password: " password
    printf '\n'
    printf '%s' "$password" >"$gas_password_file"
    password=""
    unset password
  fi
  funding_receipt=$("$CAST_BIN" send "$owner" --value "$GAS_GRANT_WEI" \
    --rpc-url "$RPC_URL" --keystore "$gas_file" --password-file "$gas_password_file" \
    --confirmations 2 --json)
  [ "$(jq -er '.status' <<<"$funding_receipt")" = 0x1 ] || fail "recipient gas transfer did not succeed"
  if [[ "$gas_password_file" == "$secret_dir/"* ]]; then : >"$gas_password_file"; fi
  printf '  gas funding transaction: %s\n' "$(jq -er '.transactionHash' <<<"$funding_receipt")"
fi

printf 'Submitting melt(%s) with the validated recipient key. This burns the NFT and pours its fixed yield as MOLT.\n' "$token_id"

melt_receipt=$("$CAST_BIN" send "$ingot" 'melt(uint256)' "$token_id" \
  --rpc-url "$RPC_URL" --keystore "$owner_file" --password-file "$owner_password_file" \
  --confirmations 2 --json)
[ "$(jq -er '.status' <<<"$melt_receipt")" = 0x1 ] || fail "melt transaction did not succeed"
melt_tx=$(jq -er '.transactionHash | ascii_downcase | select(test("^0x[0-9a-f]{64}$"))' <<<"$melt_receipt") \
  || fail "successful melt receipt did not contain a canonical transaction hash"
printf '  melt transaction: %s\n' "$melt_tx"

if cast_cmd call "$ingot" 'ownerOf(uint256)(address)' "$token_id" --rpc-url "$RPC_URL" >/dev/null 2>&1; then
  fail "melt transaction succeeded but token $token_id still has an owner"
fi
poured=$(cast_cmd call "$molt" 'poured(uint256)(bool)' "$token_id" --rpc-url "$RPC_URL")
[ "$poured" = true ] || fail "MOLT contract does not mark token $token_id as poured"
molt_after=$(uint_call "$molt" 'balanceOf(address)(uint256)' "$owner") \
  || fail "could not read the recipient's canonical post-melt MOLT balance"
expected_after=$(node -e 'const [before,yieldBase]=process.argv.slice(1).map(BigInt); process.stdout.write(String(before + yieldBase * 10000000000n))' "$molt_before" "$yield_base")
[ "$molt_after" = "$expected_after" ] || fail "MOLT balance is $molt_after; expected $expected_after"

jq -n \
  --arg schema systema.forge-v3-staging-melt.v1 \
  --arg chainId 4801 \
  --arg tokenId "$token_id" \
  --arg owner "$owner" \
  --arg ingot "$ingot" \
  --arg molt "$molt" \
  --arg yieldBase "$yield_base" \
  --arg moltBefore "$molt_before" \
  --arg moltAfter "$molt_after" \
  --arg transactionHash "$melt_tx" \
  --arg blockNumber "$(jq -er '.blockNumber' <<<"$melt_receipt")" \
  '{schema:$schema, chainId:$chainId, tokenId:$tokenId, owner:$owner, contracts:{ingot:$ingot,molt:$molt}, yieldBase:$yieldBase, moltBefore:$moltBefore, moltAfter:$moltAfter, nftBurned:true, poured:true, transactionHash:$transactionHash, blockNumber:$blockNumber}'
