#!/usr/bin/env bash
# One-time, threshold-governed upgrade from the initial one-of-one production verifier to the
# independently operated DL380 + Mac two-of-two roster.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
# shellcheck source=tools/ops/lib/release-gate.sh
. "$ROOT/tools/ops/lib/release-gate.sh"
systema_require_immutable_release "$ROOT"
FOUNDRY_IMAGE="ghcr.io/foundry-rs/foundry@sha256:043752653d5be351c71709091b3db97c4421c907eb40ea294195e7f532aadf46"
KEYSTORE_DIR=${PROD_VERIFIER_KEYSTORE_DIR:-/etc/systema/authority/forge-prod/verifier}
RPC_URL=${SYSTEMA_PROD_FORGE_RPC_URL:-https://worldchain-mainnet.g.alchemy.com/public}
DEPLOYMENT=${PROD_FORGE_DEPLOYMENT_RECEIPT:-/var/lib/systema/witness/prod/deployment-v3.json}
OUTPUT=${PROD_WITNESS_DIR:-/var/lib/systema/witness/prod}
mac_verifier=${1:-}

fail() { printf 'BLOCKED: %s\n' "$*" >&2; exit 1; }
[ "$#" = 1 ] || fail "usage: $0 <new-mac-verifier-address>"
mac_verifier=$(printf '%s' "$mac_verifier" | tr '[:upper:]' '[:lower:]')
[[ "$mac_verifier" =~ ^0x[0-9a-f]{40}$ ]] && ! [[ "$mac_verifier" =~ ^0x0+$ ]] || fail "Mac verifier must be a nonzero lowercase EVM address"
[ "${CONFIRM_PROD_V3_VERIFIER_ROTATION:-}" = install-two-of-two ] \
  || fail "set CONFIRM_PROD_V3_VERIFIER_ROTATION=install-two-of-two for this irreversible policy transaction"
[ -r "$DEPLOYMENT" ] || fail "production deployment read-back is absent"
checkpoint=$(jq -er '.contracts.checkpoint | ascii_downcase' "$DEPLOYMENT")
current=$(jq -er '.verifierPolicy.verifiers[0] | ascii_downcase' "$DEPLOYMENT")
[ "$current" != "$mac_verifier" ] || fail "Mac verifier must be distinct from the current verifier"
verifiers=$(printf '%s\n%s\n' "$current" "$mac_verifier" | sort | paste -sd, -)

mapfile -t keystore_files < <(find "$KEYSTORE_DIR" -maxdepth 1 -type f -printf '%f\n' | sort)
[ "${#keystore_files[@]}" = 1 ] || fail "production verifier directory must contain exactly one encrypted keystore"
jq -e '.version == 3 and ((.crypto // .Crypto) | type == "object")' "$KEYSTORE_DIR/${keystore_files[0]}" >/dev/null \
  || fail "production verifier keystore is malformed"

printf 'Production verifier rotation (irreversible until the new 2-of-2 roster cooperates):\n'
printf '  current: %s\n  Mac:     %s\n  policy:  2 of 2\n' "$current" "$mac_verifier"
IFS= read -r -s -p 'Current production verifier keystore password: ' password
printf '\n'
umask 077
secret_dir=$(mktemp -d /tmp/systema-forge-v3-rotate-prod.XXXXXX)
password_file="$secret_dir/password"
cleanup() {
  private_key=""
  if [ -e "$password_file" ]; then : >"$password_file"; rm -f -- "$password_file"; fi
  rmdir -- "$secret_dir" 2>/dev/null || true
}
trap cleanup EXIT HUP INT TERM
printf '%s' "$password" >"$password_file"
password=""; unset password
private_key=$(docker run --rm -u "$(id -u):$(id -g)" \
  -v "$KEYSTORE_DIR:/keystore:ro" -v "$password_file:/run/keystore-password:ro" \
  --entrypoint cast "$FOUNDRY_IMAGE" wallet private-key \
  --keystore "/keystore/${keystore_files[0]}" --password-file /run/keystore-password)
: >"$password_file"; rm -f -- "$password_file"
[[ "$private_key" =~ ^0x[0-9a-fA-F]{64}$ ]] || fail "keystore did not decrypt to one private key"

cd "$ROOT"
WITNESS_PRIVATE_KEY="$private_key" "$ROOT/node_modules/.bin/tsx" tools/forge-v3-rotate-verifiers.ts \
  --rpc "$RPC_URL" --checkpoint "$checkpoint" \
  --new-verifiers "$verifiers" --threshold 2 \
  --output "$OUTPUT/verifier-policy-1.json"
private_key=""; unset private_key
