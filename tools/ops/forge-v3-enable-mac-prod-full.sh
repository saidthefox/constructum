#!/usr/bin/env bash
# Enable the Mac's signature role only after the live contract proves it is one member of the
# intended two-of-two verifier roster and the two separately replaying witnesses currently agree.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
# shellcheck source=tools/ops/lib/release-gate.sh
. "$ROOT/tools/ops/lib/release-gate.sh"
systema_require_immutable_release "$ROOT"
MAC_HOST=${MAC_HOST:-<operator>@<mac-mini>}
OUTPUT=${PROD_WITNESS_DIR:-/var/lib/systema/witness/prod}
RPC_URL=${SYSTEMA_PROD_FORGE_RPC_URL:-https://worldchain-mainnet.g.alchemy.com/public}

fail() { printf 'BLOCKED: %s\n' "$*" >&2; exit 1; }
case "$MAC_HOST" in *'<'*) fail "set MAC_HOST to the rendered Mac operator host" ;; esac
[[ "$MAC_HOST" =~ ^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+$ ]] && [ "${MAC_HOST%%@*}" != root ] \
  || fail "MAC_HOST must name one non-root user@host target"
mac_home=$(ssh -o BatchMode=yes -o ConnectTimeout=10 "$MAC_HOST" 'printf %s "$HOME"') \
  || fail "Mac Mini is unavailable"
[[ "$mac_home" =~ ^/Users/[A-Za-z0-9._-]+$ ]] || fail "Mac home is not one canonical /Users leaf"
mac_upload_host=$(ssh -o BatchMode=yes "$MAC_HOST" \
  '/usr/libexec/PlistBuddy -c "Print :EnvironmentVariables:SYSTEMA_SIGNATURE_UPLOAD_HOST" "$HOME/Library/LaunchAgents/website.quartermachines.systema-prod-witness.plist" 2>/dev/null' | tr -d '\r\n') \
  || fail "Mac LaunchAgent has no signature upload capability target"
[[ "$mac_upload_host" =~ ^systema-forge-cosigner-upload@[A-Za-z0-9._-]+$ ]] \
  || fail "Mac signature upload does not use the fixed dedicated principal"
ssh -o BatchMode=yes "$MAC_HOST" /bin/bash -s -- "$mac_upload_host" <<'REMOTE_UPLOAD_PREFLIGHT' \
  || fail "Mac signature upload key is not bound to the fixed forced-command receiver"
set -Eeuo pipefail
upload_host=${1:?upload host is required}
if output=$(ssh -o BatchMode=yes -o ConnectTimeout=10 "$upload_host" systema-forge-cosignature-upload-probe </dev/null 2>&1); then
  printf 'upload principal unexpectedly accepted a non-canonical command\n' >&2
  exit 1
fi
case "$output" in
  *'original SSH command is not one canonical cosignature upload'*) ;;
  *) printf 'upload principal did not expose the expected forced-command receiver\n' >&2; exit 1 ;;
esac
REMOTE_UPLOAD_PREFLIGHT
mac_address=$(ssh -o BatchMode=yes "$MAC_HOST" \
  'cat "$HOME/Library/Application Support/SystemaWitness/secrets/verifier-address" 2>/dev/null' | tr -d '\r\n')
[[ "$mac_address" =~ ^0x[0-9a-f]{40}$ ]] || fail "Mac verifier identity is not provisioned"
mac_bundle=$(ssh -o BatchMode=yes "$MAC_HOST" \
  'selector="$HOME/Library/Application Support/SystemaWitness/selected-release"; test -f "$selector" -a ! -L "$selector" && cat "$selector"' | tr -d '\r\n') \
  || fail "Mac content-addressed release selector is absent"
[[ "$mac_bundle" =~ ^[0-9a-f]{64}$ ]] || fail "Mac content-addressed release selector is malformed"
mac_status=$(ssh -o BatchMode=yes "$MAC_HOST" \
  'cat "$HOME/Library/Application Support/SystemaWitness/status.json" 2>/dev/null') \
  || fail "Mac witness status is absent"
jq -e --arg bundle "$mac_bundle" '.bundleId == $bundle and .phase == "healthy" and .comparison == "agrees" and
  .local.recordHeadSeq == .primary.recordHeadSeq and .local.recordHeadHash == .primary.recordHeadHash' \
  <<<"$mac_status" >/dev/null || fail "Mac and primary witnesses do not currently agree at one head"

last_block=$(jq -r '.receipts.lastAdmittedFinalizedBlock // .receipts.lastObservedFinalizedBlock // "0"' \
  "$OUTPUT/lifecycle.json" 2>/dev/null || printf 0)
[[ "$last_block" =~ ^(0|[1-9][0-9]*)$ ]] || last_block=0
inspection=$(cd "$ROOT" && "$ROOT/node_modules/.bin/tsx" tools/forge-v3-lifecycle-inspect.ts \
  --environment prod --output-dir "$OUTPUT" --rpc "$RPC_URL" --last-scanned-block "$last_block")
jq -e --arg address "$mac_address" '
  .checkpoint.verifierThreshold == 2 and (.checkpoint.verifierRoster | length) == 2 and
  (.checkpoint.verifierRoster | index($address)) != null
' <<<"$inspection" >/dev/null || fail "live checkpoint contract is not the intended two-of-two roster containing the Mac verifier"

remote_mode="/tmp/systema-prod-witness-mode.$$.new"
printf 'full\n' | ssh -o BatchMode=yes "$MAC_HOST" "umask 077; tee '$remote_mode' >/dev/null"
ssh -o BatchMode=yes "$MAC_HOST" "
  set -e
  install -m 600 '$remote_mode' '$mac_home/Library/Application Support/SystemaWitness/mode'
  rm -f '$remote_mode'
  launchctl kickstart -k \"gui/\$(id -u)/website.quartermachines.systema-prod-witness\"
"
printf 'Mac production witness enabled as one verifier in the live two-of-two policy.\n'
