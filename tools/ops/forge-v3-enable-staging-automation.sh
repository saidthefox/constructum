#!/usr/bin/env bash
# One-time staging ceremony: validate the three disposable Sepolia identities, copy each exact
# capability into root-owned systemd credential storage, and install the isolated lifecycle.
set -Eeuo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
# shellcheck source=tools/ops/lib/release-gate.sh
. "$ROOT/tools/ops/lib/release-gate.sh"
# shellcheck source=tools/ops/lib/service-identity.sh
. "$ROOT/tools/ops/lib/service-identity.sh"
systema_require_immutable_release "$ROOT"

SECRET_ROOT=${STAGING_FORGE_AUTHORITY_ROOT:-/etc/systema/authority/forge-staging}
CONFIG_FILE=${SYSTEMA_FORGE_STAGING_CONFIG_FILE:-/etc/systema/forge-staging.conf}
CREDENTIAL_DIR=${SYSTEMA_FORGE_STAGING_CREDENTIAL_DIR:-/etc/systema/credentials/forge-staging}
OUTPUT=${STAGING_WITNESS_DIR:-/var/lib/systema/witness/staging}
DEPLOYMENT=${STAGING_FORGE_DEPLOYMENT_RECEIPT:-$OUTPUT/deployment-v3.json}
REQUEST_DIR=${STAGING_MELT_REQUEST_DIR:-/var/lib/systema/containers/data/staging/melt-requests}
STATUS_DIR=${STAGING_MELT_STATUS_DIR:-/var/lib/systema/containers/status/staging/melt}
SCRATCH_DIR=${STAGING_ATTEST_SCRATCH_ROOT:-/var/lib/systema/scratch/forge-attest/staging}
ADDRESSES="$SECRET_ROOT/public-addresses.json"
LIFECYCLE_DIR=${SYSTEMA_STAGING_LIFECYCLE_DIR:-/etc/systema/credentials/staging/forge-lifecycle}
LIFECYCLE_TOKEN="$LIFECYCLE_DIR/token"

fail() { printf 'BLOCKED: %s\n' "$*" >&2; exit 1; }
systema_preflight_privileged_path "$CONFIG_FILE" /etc/systema/forge-staging.conf regular root
[ "${CONFIRM_STAGING_FORGE_AUTOMATION:-}" = enable-disposable-sepolia-automation ] \
  || fail "set CONFIRM_STAGING_FORGE_AUTOMATION=enable-disposable-sepolia-automation for this staging service change"
[ -t 0 ] || fail "run this one-time provisioning command in an interactive terminal"
command -v openssl >/dev/null || fail "openssl is required to create the private lifecycle token"
command -v setfacl >/dev/null || fail "setfacl is required to grant the staging app its two narrow bind-mount capabilities"
command -v getfacl >/dev/null || fail "getfacl is required to verify the staging app token ACL"

sudo test -f "$CONFIG_FILE" || fail "install reviewed tools/ops/forge-staging.conf.example as $CONFIG_FILE first"
[ "$(sudo stat -c '%u:%a' "$CONFIG_FILE")" = 0:644 ] || fail "$CONFIG_FILE must be root-owned mode 0644"
sudo grep -q '<' "$CONFIG_FILE" && fail "$CONFIG_FILE still contains placeholders"
config_value() {
  local key=$1 count value
  count=$(sudo awk -F= -v key="$key" '$1 == key { count++ } END { print count + 0 }' "$CONFIG_FILE")
  [ "$count" = 1 ] || fail "$CONFIG_FILE must contain exactly one $key"
  value=$(sudo awk -F= -v key="$key" '$1 == key { print substr($0, index($0, "=") + 1) }' "$CONFIG_FILE")
  printf '%s\n' "$value"
}
[ "$(config_value SYSTEMA_ENVIRONMENT)" = staging ] || fail "$CONFIG_FILE is not staging configuration"
RPC_URL=$(config_value SYSTEMA_STAGING_FORGE_RPC_URL)
APP_URL=$(config_value SYSTEMA_STAGING_APP_URL)
CAST_BIN=$(config_value SYSTEMA_CAST_BIN)
CAST_SHA256=$(config_value SYSTEMA_CAST_SHA256)
APP_UID=$(config_value SYSTEMA_STAGING_APP_UID)
[[ "$RPC_URL" =~ ^https://[^@[:space:]]+$ ]] || fail "staging Forge RPC must be an explicit credential-free HTTPS URL"
[[ "$APP_URL" =~ ^http://(127\.0\.0\.1|localhost):[1-9][0-9]*$ ]] || fail "staging app bridge must use explicit loopback HTTP"
[[ "$APP_UID" =~ ^[1-9][0-9]*$ ]] || fail "SYSTEMA_STAGING_APP_UID must be a positive numeric container uid"
systema_require_pinned_executable "$CAST_BIN" "$CAST_SHA256"
[ "$(config_value STAGING_WITNESS_DIR)" = "$OUTPUT" ] || fail "unit and staging witness directory disagree"
[ "$OUTPUT" = /var/lib/systema/witness/staging ] || fail "staging witness directory must use the fixed service topology"
[ "$(config_value SYSTEMA_STAGING_RECORD_ROOT)" = /var/lib/systema/records/staging ] || fail "unit and staging record directory disagree"
[ "$(config_value STAGING_RECORD_FILE)" = /var/lib/systema/records/staging/events.jsonl ] || fail "staging record file is not canonical"
[ "$(config_value STAGING_ATTEST_SCRATCH_ROOT)" = "$SCRATCH_DIR" ] || fail "unit and staging scratch directory disagree"
[ "$(config_value STAGING_MELT_REQUEST_DIR)" = "$REQUEST_DIR" ] || fail "unit and staging request directory disagree"
[ "$(config_value STAGING_MELT_READY_FILE)" = "$STATUS_DIR/enabled" ] || fail "unit and staging readiness path disagree"
[ "$(config_value STAGING_FORGE_AUTHORITY_ROOT)" = "$SECRET_ROOT" ] || fail "unit and staging authority root disagree"
[ "$SECRET_ROOT" = /etc/systema/authority/forge-staging ] || fail "staging authority must use the fixed /etc topology"
[ "$(config_value SYSTEMA_STAGING_LIFECYCLE_DIR)" = "$LIFECYCLE_DIR" ] || fail "unit and staging lifecycle credential directory disagree"
[ "$LIFECYCLE_DIR" = /etc/systema/credentials/staging/forge-lifecycle ] || fail "staging lifecycle credential must use the fixed /etc topology"
[ "$CREDENTIAL_DIR" = /etc/systema/credentials/forge-staging ] || fail "staging service credentials must use the fixed /etc topology"
[ "$SCRATCH_DIR" = /var/lib/systema/scratch/forge-attest/staging ] || fail "staging scratch directory must use the fixed service topology"
[ "$REQUEST_DIR" = /var/lib/systema/containers/data/staging/melt-requests ] || fail "staging request directory must use the fixed service topology"
[ "$STATUS_DIR" = /var/lib/systema/containers/status/staging/melt ] || fail "staging status directory must use the fixed service topology"

[ -r "$DEPLOYMENT" ] || fail "staging deployment read-back is absent"
jq -e '
  .schema == "systema.forge-v3-deployment-readback.v1" and .environment == "staging" and
  .chainId == "4801" and (.contracts.checkpoint | test("^0x[0-9a-f]{40}$")) and
  (.contracts.ingot | test("^0x[0-9a-f]{40}$")) and (.contracts.molt | test("^0x[0-9a-f]{40}$"))
' "$DEPLOYMENT" >/dev/null || fail "staging deployment read-back is malformed"
[ -r "$ADDRESSES" ] || fail "staging public-address registry is absent"
[ -f "$ADDRESSES" ] && [ ! -L "$ADDRESSES" ] || fail "staging public-address registry must be a regular file"
jq -e '
  .chainId == 4801 and (.verifier | test("^0x[0-9a-f]{40}$")) and
  (.deployer | test("^0x[0-9a-f]{40}$")) and (.recipient | test("^0x[0-9a-f]{40}$"))
' "$ADDRESSES" >/dev/null || fail "staging public-address registry is malformed"

# Complete the read-only path pass before group creation, credential copies, ACL changes, or unit
# installation. Source authority is inspected but never normalized by this installer.
for path in "$SECRET_ROOT" "$SECRET_ROOT/verifier" "$SECRET_ROOT/deployer" \
  "$SECRET_ROOT/recipient"; do
  systema_preflight_mutable_path "$path" "$path" directory
done
systema_preflight_mutable_path "$ADDRESSES" "$ADDRESSES" regular
systema_preflight_service_path_topology "$OUTPUT" /var/lib/systema/witness/staging systema-forge-staging
systema_preflight_service_path_topology "$STATUS_DIR" /var/lib/systema/containers/status/staging/melt systema-forge-staging
systema_preflight_service_path_topology "$REQUEST_DIR" /var/lib/systema/containers/data/staging/melt-requests systema-forge-staging
systema_preflight_service_path_topology "$SCRATCH_DIR" /var/lib/systema/scratch/forge-attest/staging systema-forge-staging
for path in /etc/systema /etc/systema/credentials /etc/systema/credentials/staging \
  "$CREDENTIAL_DIR"; do
  systema_preflight_service_path_topology "$path" "$path"
done
for file in verifier-password verifier-keystore relayer-password relayer-keystore \
  recipient-password recipient-keystore public-addresses; do
  systema_preflight_privileged_path "$CREDENTIAL_DIR/$file" "$CREDENTIAL_DIR/$file" regular root
done
systema_preflight_mutable_path "$LIFECYCLE_DIR" "$LIFECYCLE_DIR" directory
systema_preflight_mutable_path "$LIFECYCLE_TOKEN" "$LIFECYCLE_TOKEN" regular
for unit in systema-forge-lifecycle-staging.service systema-forge-lifecycle-staging.timer; do
  systema_preflight_privileged_path "/etc/systemd/system/$unit" "/etc/systemd/system/$unit" regular root
done

# Account and ancestor validation precede every credential copy. Reusing a development account—or
# trusting a replaceable ancestor—would hand that account all three staging key files.
sudo groupadd --system --force systema-forge-staging
sudo groupadd --system --force systema-record-readers
systema_assert_group_members_exact systema-forge-staging
systema_assert_existing_service_account_shape systema-forge-staging systema-forge-staging \
  systema-record-readers
systema_ensure_service_account systema-forge-staging systema-forge-staging systema-record-readers
systema_assert_group_members_exact systema-forge-staging
systema_require_service_path_topology "$OUTPUT" /var/lib/systema/witness/staging systema-forge-staging
systema_require_service_path_topology "$STATUS_DIR" /var/lib/systema/containers/status/staging/melt systema-forge-staging
systema_require_service_path_topology "$REQUEST_DIR" /var/lib/systema/containers/data/staging/melt-requests systema-forge-staging
systema_require_service_path_topology "$SCRATCH_DIR" /var/lib/systema/scratch/forge-attest/staging systema-forge-staging

sudo install -d -o root -g systema-forge-staging -m 3775 "$OUTPUT"
sudo install -d -o root -g systema-forge-staging -m 2770 "$STATUS_DIR"
sudo install -d -o root -g systema-forge-staging -m 2770 "$REQUEST_DIR"
sudo install -d -o root -g systema-forge-staging -m 2770 "$SCRATCH_DIR"
# The container may submit requests but may only observe the controller-written readiness fact.
# Clear inherited/named ACLs first so a reused directory cannot retain an undeclared identity.
sudo setfacl -b "$STATUS_DIR" "$REQUEST_DIR"
sudo setfacl -m "u:$APP_UID:r-x,m:rwx" "$STATUS_DIR"
sudo setfacl -m "u:$APP_UID:rwx,m:rwx,d:u:$APP_UID:rwx,d:m:rwx" "$REQUEST_DIR"
status_named_acl=$(sudo getfacl -cpn "$STATUS_DIR" | awk -F: '$1 == "user" && $2 != "" { print $0 }')
[ "$status_named_acl" = "user:$APP_UID:r-x" ] || fail "staging status directory app ACL is not exact"
request_named_acl=$(sudo getfacl -cpn "$REQUEST_DIR" | awk -F: '$1 == "user" && $2 != "" { print $0 }')
[ "$request_named_acl" = "user:$APP_UID:rwx" ] || fail "staging request directory app ACL is not exact"

temporary_files=()
cleanup() {
  local path
  for path in "${temporary_files[@]}"; do
    if [ -e "$path" ]; then : >"$path"; rm -f -- "$path"; fi
  done
}
trap cleanup EXIT HUP INT TERM
umask 077

sudo install -d -o root -g root -m 0755 /etc/systema
sudo install -d -o root -g root -m 0700 \
  /etc/systema/credentials /etc/systema/credentials/staging "$CREDENTIAL_DIR"

validate_and_install() {
  local role=$1 keystore_dir=$2 expected_field=$3 prompt=$4
  local expected password_file actual password
  local -a keystores=()
  mapfile -t keystores < <(find "$keystore_dir" -maxdepth 1 -type f -printf '%f\n' | LC_ALL=C sort)
  [ "${#keystores[@]}" = 1 ] || fail "$role directory must contain exactly one encrypted keystore"
  expected=$(jq -er --arg field "$expected_field" '.[$field] | ascii_downcase | select(test("^0x[0-9a-f]{40}$"))' "$ADDRESSES")
  password_file=$(mktemp "/tmp/systema-forge-staging-$role.XXXXXX")
  temporary_files+=("$password_file")
  IFS= read -r -s -p "$prompt" password
  printf '\n'
  printf '%s' "$password" >"$password_file"
  password=""; unset password
  actual=$("$CAST_BIN" wallet address --keystore "$keystore_dir/${keystores[0]}" \
    --password-file "$password_file" 2>/dev/null) || fail "$role keystore password did not decrypt"
  actual=$(printf '%s' "$actual" | tr '[:upper:]' '[:lower:]' | tr -d '\r\n')
  [ "$actual" = "$expected" ] || fail "$role keystore decrypted to the wrong public identity"
  sudo install -o root -g root -m 0400 "$password_file" "$CREDENTIAL_DIR/$role-password"
  sudo install -o root -g root -m 0400 "$keystore_dir/${keystores[0]}" "$CREDENTIAL_DIR/$role-keystore"
  : >"$password_file"; rm -f -- "$password_file"
  printf 'Validated disposable staging %s %s\n' "$role" "$expected"
}

validate_and_install verifier "$SECRET_ROOT/verifier" verifier \
  "Existing staging verifier keystore password: "
validate_and_install relayer "$SECRET_ROOT/deployer" deployer \
  "Existing staging deployer/relayer keystore password: "
validate_and_install recipient "$SECRET_ROOT/recipient" recipient \
  "Existing disposable staging recipient keystore password: "
sudo install -o root -g root -m 0400 "$ADDRESSES" "$CREDENTIAL_DIR/public-addresses"

token_file=$(mktemp /tmp/systema-forge-staging-token.XXXXXX)
temporary_files+=("$token_file")
if sudo test -s "$LIFECYCLE_TOKEN"; then
  case "$(sudo stat -c '%a' "$LIFECYCLE_TOKEN")" in 400|440|600|640) ;; *) fail "existing staging lifecycle token must have a restricted mode" ;; esac
  sudo cat -- "$LIFECYCLE_TOKEN" | tr -d '\r\n' >"$token_file"
else
  openssl rand -hex 32 >"$token_file"
fi
[[ "$(tr -d '\r\n' <"$token_file")" =~ ^[0-9a-fA-F]{64}$ ]] || fail "staging lifecycle token is malformed"
sudo install -d -o root -g root -m 0750 "$LIFECYCLE_DIR"
sudo setfacl -b "$LIFECYCLE_DIR"
sudo setfacl -m "u:$APP_UID:rx,m:rx" "$LIFECYCLE_DIR"
sudo install -o root -g root -m 0400 "$token_file" "$LIFECYCLE_TOKEN"
sudo setfacl -b "$LIFECYCLE_TOKEN"
sudo setfacl -m "u:$APP_UID:r--,m:r--" "$LIFECYCLE_TOKEN"
[ "$(sudo stat -c '%u:%a' "$LIFECYCLE_DIR")" = 0:750 ] \
  || fail "staging lifecycle directory ACL did not preserve root ownership and mode 0750"
[ "$(sudo stat -c '%u:%a' "$LIFECYCLE_TOKEN")" = 0:440 ] \
  || fail "staging lifecycle token ACL did not preserve root ownership and mode 0440"
sudo getfacl -cpn "$LIFECYCLE_DIR" | awk -F: -v uid="$APP_UID" '
  $1 == "user" && $2 != "" { named++; if ($2 == uid && $3 == "r-x") wanted++ }
  END { exit !(named == 1 && wanted == 1) }
' || fail "staging lifecycle directory has an unexpected named-user ACL"
sudo getfacl -cpn "$LIFECYCLE_TOKEN" | awk -F: -v uid="$APP_UID" '
  $1 == "user" && $2 != "" { named++; if ($2 == uid && $3 == "r--") wanted++ }
  END { exit !(named == 1 && wanted == 1) }
' || fail "staging lifecycle token has an unexpected named-user ACL"
: >"$token_file"; rm -f -- "$token_file"

sudo find "$OUTPUT" -maxdepth 1 -type f -exec chown systema-forge-staging:systema-forge-staging {} +
sudo find "$OUTPUT" -maxdepth 1 -type f -exec chmod 0644 {} +

sudo install -o root -g root -m 0644 "$ROOT/tools/ops/systemd/systema-forge-lifecycle-staging.service" /etc/systemd/system/
sudo install -o root -g root -m 0644 "$ROOT/tools/ops/systemd/systema-forge-lifecycle-staging.timer" /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now systema-forge-lifecycle-staging.timer
sudo systemctl start systema-forge-lifecycle-staging.service

printf '\nStaging automation is installed under systema-forge-staging with root-owned per-file credentials.\n'
printf 'Owner-action readiness remains disabled until the separate staging melt enable command.\n'
