#!/usr/bin/env bash
# Promote or revoke production lifecycle authority after validating every credential and the
# instance-bound receipt bridge. Modes: observe < receipts < relay < full.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
# shellcheck source=tools/ops/lib/release-gate.sh
. "$ROOT/tools/ops/lib/release-gate.sh"
# shellcheck source=tools/ops/lib/service-identity.sh
. "$ROOT/tools/ops/lib/service-identity.sh"
systema_require_immutable_release "$ROOT"
mode=${1:-}
OUTPUT=${PROD_WITNESS_DIR:-/var/lib/systema/witness/prod}
DEPLOYMENT=${PROD_FORGE_DEPLOYMENT_RECEIPT:-$OUTPUT/deployment-v3.json}
PLAN=${PROD_FORGE_MAINNET_PLAN:-$OUTPUT/mainnet-plan.env}
SECRET_ROOT=${PROD_FORGE_AUTHORITY_ROOT:-/etc/systema/authority/forge-prod}
LIFECYCLE_DIR=${SYSTEMA_PROD_LIFECYCLE_DIR:-/etc/systema/credentials/production/forge-lifecycle}
CONFIG_FILE=${SYSTEMA_FORGE_PROD_CONFIG_FILE:-/etc/systema/forge-prod.conf}
CREDENTIAL_DIR=${SYSTEMA_FORGE_PROD_CREDENTIAL_DIR:-/etc/systema/credentials/forge-prod}

fail() { printf 'BLOCKED: %s\n' "$*" >&2; exit 1; }
case "$mode" in observe|receipts|relay|full) ;; *) fail "usage: $0 observe|receipts|relay|full" ;; esac
[ "${CONFIRM_PROD_LIFECYCLE_CHANGE:-}" = "configure-$mode" ] \
  || fail "set CONFIRM_PROD_LIFECYCLE_CHANGE=configure-$mode for this production authority change"
systema_preflight_privileged_path "$CONFIG_FILE" /etc/systema/forge-prod.conf regular root
sudo test -f "$CONFIG_FILE" || fail "production Forge configuration is absent"
[ "$(sudo stat -c '%u:%a' "$CONFIG_FILE")" = 0:644 ] || fail "$CONFIG_FILE must be root-owned mode 0644"
sudo grep -q '<' "$CONFIG_FILE" && fail "$CONFIG_FILE still contains placeholders"
config_value() {
  local key=$1 count value
  count=$(sudo awk -F= -v key="$key" '$1 == key { count++ } END { print count + 0 }' "$CONFIG_FILE")
  [ "$count" = 1 ] || fail "$CONFIG_FILE must contain exactly one $key"
  value=$(sudo awk -F= -v key="$key" '$1 == key { print substr($0, index($0, "=") + 1) }' "$CONFIG_FILE")
  printf '%s\n' "$value"
}
[ "$(config_value SYSTEMA_ENVIRONMENT)" = production ] || fail "$CONFIG_FILE is not production configuration"
RPC_URL=$(config_value SYSTEMA_PROD_FORGE_RPC_URL)
APP_URL=$(config_value SYSTEMA_PROD_APP_URL)
APP_UID=$(config_value SYSTEMA_PROD_APP_UID)
CAST_BIN=$(config_value SYSTEMA_CAST_BIN)
CAST_SHA256=$(config_value SYSTEMA_CAST_SHA256)
[[ "$RPC_URL" =~ ^https://[^@[:space:]]+$ ]] || fail "production Forge RPC must be an explicit credential-free HTTPS URL"
[[ "$APP_URL" =~ ^http://(127\.0\.0\.1|localhost):[1-9][0-9]*$ ]] || fail "production app bridge must use explicit loopback HTTP"
[[ "$APP_UID" =~ ^[1-9][0-9]*$ ]] || fail "SYSTEMA_PROD_APP_UID must be a positive numeric container uid"
[ "$(config_value PROD_WITNESS_DIR)" = "$OUTPUT" ] && [ "$OUTPUT" = /var/lib/systema/witness/prod ] \
  || fail "production witness directory is outside the fixed topology"
[ "$(config_value PROD_FORGE_AUTHORITY_ROOT)" = "$SECRET_ROOT" ] && [ "$SECRET_ROOT" = /etc/systema/authority/forge-prod ] \
  || fail "production authority root is outside the fixed /etc topology"
[ "$(config_value SYSTEMA_PROD_LIFECYCLE_DIR)" = "$LIFECYCLE_DIR" ] && \
  [ "$LIFECYCLE_DIR" = /etc/systema/credentials/production/forge-lifecycle ] \
  || fail "production lifecycle credential is outside the fixed /etc topology"
[ "$CREDENTIAL_DIR" = /etc/systema/credentials/forge-prod ] \
  || fail "production service credentials are outside the fixed /etc topology"

# No privileged write or systemd change occurs until every configured destination has passed a
# no-follow check. Authority input is never normalized in place.
systema_preflight_mutable_path "$OUTPUT" "$OUTPUT" directory
systema_preflight_mutable_path "$SECRET_ROOT" "$SECRET_ROOT" directory
for path in /etc/systema /etc/systema/credentials /etc/systema/credentials/production \
  "$CREDENTIAL_DIR"; do
  systema_preflight_service_path_topology "$path" "$path"
done
systema_preflight_mutable_path "$LIFECYCLE_DIR" "$LIFECYCLE_DIR" directory
systema_preflight_mutable_path "$LIFECYCLE_DIR/token" "$LIFECYCLE_DIR/token" regular
for file in relayer-password relayer-keystore verifier-password verifier-keystore; do
  systema_preflight_privileged_path "$CREDENTIAL_DIR/$file" "$CREDENTIAL_DIR/$file" regular root
done

write_policy() {
  local next=$1 temp
  temp=$(mktemp /tmp/systema-forge-prod-config.XXXXXX)
  if sudo test -r "$CONFIG_FILE"; then
    sudo awk -F= '$1 != "SYSTEMA_PROD_LIFECYCLE_MODE"' "$CONFIG_FILE" >"$temp"
  fi
  printf 'SYSTEMA_PROD_LIFECYCLE_MODE=%s\n' "$next" >>"$temp"
  sudo install -o root -g root -m 0644 "$temp" "$CONFIG_FILE"
  : >"$temp"; rm -f "$temp"
}

if [ "$mode" = "observe" ]; then
  write_policy observe
  sudo systemctl disable --now systema-forge-receipts-prod.timer \
    systema-forge-attest-prod.timer systema-forge-relay-prod.timer
  sudo systemctl enable --now systema-forge-lifecycle-prod.timer
  sudo systemctl try-restart systema-forge-lifecycle-prod.service
  printf 'Production lifecycle is now keyless observation only. Retained encrypted keys and password files were not deleted.\n'
  exit 0
fi

[ -t 0 ] || fail "run production authority provisioning in an interactive terminal"
systema_require_pinned_executable "$CAST_BIN" "$CAST_SHA256"
command -v openssl >/dev/null || fail "openssl is required to generate the private bridge token"
[ -f "$DEPLOYMENT" ] && [ ! -L "$DEPLOYMENT" ] && [ -r "$DEPLOYMENT" ] \
  || fail "production deployment read-back is absent, unreadable, or linked"
jq -e '.environment == "prod" and .chainId == "480"' "$DEPLOYMENT" >/dev/null || fail "deployment read-back is not production"

command -v setfacl >/dev/null || fail "setfacl is required to expose only the token to the production app uid"
command -v getfacl >/dev/null || fail "getfacl is required to verify the production app token ACL"
sudo install -d -m 0700 -o root -g root \
  /etc/systema/credentials /etc/systema/credentials/production "$CREDENTIAL_DIR"

ensure_token() {
  local temp
  temp=$(mktemp /tmp/systema-forge-prod-token.XXXXXX)
  if sudo test -s "$LIFECYCLE_DIR/token"; then
    sudo cat -- "$LIFECYCLE_DIR/token" | tr -d '\r\n' >"$temp"
  else
    openssl rand -hex 32 >"$temp"
  fi
  [[ "$(tr -d '\r\n' <"$temp")" =~ ^[0-9a-fA-F]{64}$ ]] \
    || { : >"$temp"; rm -f "$temp"; fail "production lifecycle token is malformed"; }
  sudo install -d -o root -g root -m 0750 "$LIFECYCLE_DIR"
  sudo setfacl -b "$LIFECYCLE_DIR"
  sudo setfacl -m "u:$APP_UID:rx,m:rx" "$LIFECYCLE_DIR"
  sudo install -o root -g root -m 0400 "$temp" "$LIFECYCLE_DIR/token"
  sudo setfacl -b "$LIFECYCLE_DIR/token"
  sudo setfacl -m "u:$APP_UID:r--,m:r--" "$LIFECYCLE_DIR/token"
  [ "$(sudo stat -c '%u:%a' "$LIFECYCLE_DIR")" = 0:750 ] \
    || { : >"$temp"; rm -f "$temp"; fail "production lifecycle directory ACL did not preserve root:0750"; }
  [ "$(sudo stat -c '%u:%a' "$LIFECYCLE_DIR/token")" = 0:440 ] \
    || { : >"$temp"; rm -f "$temp"; fail "production lifecycle token ACL did not preserve root:0440"; }
  sudo getfacl -cpn "$LIFECYCLE_DIR" | awk -F: -v uid="$APP_UID" '
    $1 == "user" && $2 != "" { named++; if ($2 == uid && $3 == "r-x") wanted++ }
    END { exit !(named == 1 && wanted == 1) }
  ' || { : >"$temp"; rm -f "$temp"; fail "production lifecycle directory has an unexpected named-user ACL"; }
  sudo getfacl -cpn "$LIFECYCLE_DIR/token" | awk -F: -v uid="$APP_UID" '
    $1 == "user" && $2 != "" { named++; if ($2 == uid && $3 == "r--") wanted++ }
    END { exit !(named == 1 && wanted == 1) }
  ' || { : >"$temp"; rm -f "$temp"; fail "production lifecycle token has an unexpected named-user ACL"; }
  : >"$temp"
  rm -f "$temp"
}

validate_and_store() {
  local role=$1 keystore_dir=$2 expected=$3 destination=$4 prompt=$5
  mapfile -t keystores < <(find "$keystore_dir" -maxdepth 1 -type f -printf '%f\n' | sort)
  [ "${#keystores[@]}" = 1 ] || fail "$role directory must contain exactly one encrypted keystore"
  local password temp actual
  temp=$(mktemp "/tmp/systema-forge-prod-${role}-password.XXXXXX")
  IFS= read -r -s -p "$prompt" password
  printf '\n'
  printf '%s' "$password" >"$temp"
  password=""; unset password
  actual=$("$CAST_BIN" wallet address \
    --keystore "$keystore_dir/${keystores[0]}" --password-file "$temp" 2>/dev/null) || {
      : >"$temp"; rm -f "$temp"; fail "$role keystore password did not decrypt"
    }
  actual=$(printf '%s' "$actual" | tr '[:upper:]' '[:lower:]' | tr -d '\r\n')
  [ "$actual" = "$expected" ] || { : >"$temp"; rm -f "$temp"; fail "$role keystore decrypted to the wrong public address"; }
  sudo install -o root -g root -m 0400 "$temp" "$destination"
  sudo install -o root -g root -m 0400 "$keystore_dir/${keystores[0]}" "$CREDENTIAL_DIR/$role-keystore"
  : >"$temp"; rm -f "$temp"
  printf 'Validated production %s %s\n' "$role" "$expected"
}

ensure_token
verifier=$(jq -er '.verifierPolicy.verifier | ascii_downcase | select(test("^0x[0-9a-f]{40}$"))' "$DEPLOYMENT")
[ -f "$PLAN" ] && [ ! -L "$PLAN" ] && [ -r "$PLAN" ] || fail "production mainnet plan is absent or linked"
relayer=$(awk -F= '$1 == "DEPLOYER_ADDRESS" { print tolower($2) }' "$PLAN")
[[ "$relayer" =~ ^0x[0-9a-f]{40}$ ]] || fail "mainnet plan has no canonical relayer address"

if [ "$mode" = "full" ]; then
  status_files=()
  for status_file in "$OUTPUT/roles/bridge/status.json" "$OUTPUT/roles/observe/status.json"; do
    [ ! -e "$status_file" ] || status_files+=("$status_file")
  done
  last_block=0
  if [ "${#status_files[@]}" -gt 0 ]; then
    last_block=$(jq -ser --arg release "$SYSTEMA_RELEASE_ID" '
      if all(.[];
        .schema == "systema.forge-v3-lifecycle.v1" and .environment == "prod" and
        .releaseId == $release and
        (.role == "bridge" or .role == "observe") and
        (.receipts.lastAdmittedFinalizedBlock | test("^(0|[1-9][0-9]*)$")) and
        (.receipts.lastObservedFinalizedBlock | test("^(0|[1-9][0-9]*)$")))
      then [ .[] | .receipts | .lastAdmittedFinalizedBlock, .lastObservedFinalizedBlock ] |
        map(tonumber) | max | tostring
      else error("malformed isolated lifecycle status") end
    ' "${status_files[@]}") || fail "isolated production lifecycle status is malformed"
  fi
  inspection=$(cd "$ROOT" && "$ROOT/node_modules/.bin/tsx" tools/forge-v3-lifecycle-inspect.ts \
    --environment prod --output-dir "$OUTPUT" \
    --rpc "$RPC_URL" \
    --last-scanned-block "$last_block")
  jq -e --arg verifier "$verifier" '
    .checkpoint.verifierThreshold == 2 and (.checkpoint.verifierRoster | length) == 2 and
    (.checkpoint.verifierRoster | index($verifier)) != null
  ' <<<"$inspection" >/dev/null || fail "full mode requires the live two-of-two DL380 + Mac verifier policy"
fi

if [ "$mode" = "relay" ] || [ "$mode" = "full" ]; then
  validate_and_store relayer "$SECRET_ROOT/deployer" "$relayer" "$CREDENTIAL_DIR/relayer-password" \
    "Production relayer keystore password (gas relay only): "
fi
if [ "$mode" = "full" ]; then
  printf 'The local verifier will sign only a replay-derived candidate; the live contract threshold still governs publication.\n'
  validate_and_store verifier "$SECRET_ROOT/verifier" "$verifier" "$CREDENTIAL_DIR/verifier-password" \
    "Production verifier keystore password (checkpoint authority): "
fi

# Prove that this exact app instance has the token mounted and the production-only bridge active.
token=$(sudo cat -- "$LIFECYCLE_DIR/token" | tr -d '\r\n')
probe_file=$(mktemp /tmp/systema-forge-prod-bridge.XXXXXX)
trap ': >"$probe_file"; rm -f -- "$probe_file"' EXIT
probe_status=$(printf 'url = "%s/api/internal/forge-receipt"\nrequest = "POST"\nheader = "content-type: application/json"\nheader = "Authorization: Bearer %s"\ndata = "{\\"txHash\\":\\"invalid-probe\\"}"\n' \
  "$APP_URL" "$token" | curl --silent --show-error --config - --output "$probe_file" --write-out '%{http_code}')
token=""; unset token
[ "$probe_status" = 400 ] && jq -e '.error == "txHash must be a 0x-prefixed 32-byte transaction hash"' "$probe_file" >/dev/null \
  || fail "production app has not exposed the correctly authenticated receipt bridge"
: >"$probe_file"; rm -f "$probe_file"; trap - EXIT

write_policy "$mode"
# The keyless observer stays on in every mode: it alone publishes the public lifecycle.json, and the
# watchdog requires its role status beside each promoted role.
sudo systemctl enable --now systema-forge-lifecycle-prod.timer
units=(systema-forge-receipts-prod.timer)
case "$mode" in
  receipts) sudo systemctl disable --now systema-forge-attest-prod.timer systema-forge-relay-prod.timer ;;
  relay)
    units+=(systema-forge-relay-prod.timer)
    sudo systemctl disable --now systema-forge-attest-prod.timer
    ;;
  full) units+=(systema-forge-attest-prod.timer systema-forge-relay-prod.timer) ;;
esac
sudo systemctl enable "${units[@]}"
# Until the bridge writes roles/bridge/receipt-cursor.json, every role scans World Chain from the
# deployment block. Run the bridge alone first; started together, those scans exhaust a public RPC
# rate limit and every role fails closed.
sudo systemctl start systema-forge-receipts-prod.service \
  || fail "the receipt bridge failed its first run; promoted timers are enabled but not started (see roles/bridge/lifecycle.log)"
sudo systemctl start "${units[@]}"
printf 'Production lifecycle promoted to %s. Owner actions remain wallet-signed and outside the service.\n' "$mode"
