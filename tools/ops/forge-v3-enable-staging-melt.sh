#!/usr/bin/env bash
# Explicitly expose staging owner-action readiness after isolated disposable credentials and the
# lifecycle unit have already been installed. No private key or password is read here.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
# shellcheck source=tools/ops/lib/release-gate.sh
. "$ROOT/tools/ops/lib/release-gate.sh"
# shellcheck source=tools/ops/lib/service-identity.sh
. "$ROOT/tools/ops/lib/service-identity.sh"
systema_require_immutable_release "$ROOT"

CREDENTIAL_DIR=${SYSTEMA_FORGE_STAGING_CREDENTIAL_DIR:-/etc/systema/credentials/forge-staging}
CONFIG_FILE=${SYSTEMA_FORGE_STAGING_CONFIG_FILE:-/etc/systema/forge-staging.conf}
STATUS_DIR=${STAGING_MELT_STATUS_DIR:-/var/lib/systema/containers/status/staging/melt}
READY_FILE=${STAGING_MELT_READY_FILE:-$STATUS_DIR/enabled}
fail() { printf 'BLOCKED: %s\n' "$*" >&2; exit 1; }

[ "${CONFIRM_STAGING_FORGE_MELT:-}" = enable-disposable-sepolia-melt ] \
  || fail "set CONFIRM_STAGING_FORGE_MELT=enable-disposable-sepolia-melt for this staging owner-action change"
[ "$CREDENTIAL_DIR" = /etc/systema/credentials/forge-staging ] \
  || fail "staging service credentials must use the fixed /etc topology"
command -v setfacl >/dev/null || fail "setfacl is required to preserve the app's read-only readiness capability"
command -v getfacl >/dev/null || fail "getfacl is required to verify the app's readiness capability"
systema_preflight_privileged_path "$CONFIG_FILE" /etc/systema/forge-staging.conf regular root
sudo test -f "$CONFIG_FILE" && ! sudo test -L "$CONFIG_FILE" \
  || fail "staging configuration is absent or linked"
[ "$(sudo stat -c '%u:%a' "$CONFIG_FILE")" = 0:644 ] \
  || fail "staging configuration must be root-owned mode 0644"
app_uid_count=$(sudo awk -F= '$1 == "SYSTEMA_STAGING_APP_UID" { count++ } END { print count + 0 }' "$CONFIG_FILE")
[ "$app_uid_count" = 1 ] || fail "staging configuration must contain exactly one SYSTEMA_STAGING_APP_UID"
APP_UID=$(sudo awk -F= '$1 == "SYSTEMA_STAGING_APP_UID" { print substr($0, index($0, "=") + 1) }' "$CONFIG_FILE")
[[ "$APP_UID" =~ ^[1-9][0-9]*$ ]] || fail "SYSTEMA_STAGING_APP_UID must be a positive numeric container uid"
for name in recipient-password recipient-keystore public-addresses; do
  sudo test -f "$CREDENTIAL_DIR/$name" && ! sudo test -L "$CREDENTIAL_DIR/$name" \
    || fail "staging $name credential is absent or linked"
  [ "$(sudo stat -c '%u:%a' "$CREDENTIAL_DIR/$name")" = 0:400 ] \
    || fail "staging $name credential must be root-owned mode 0400"
done
sudo systemctl is-enabled --quiet systema-forge-lifecycle-staging.timer \
  || fail "staging lifecycle timer is not enabled"
[ "$STATUS_DIR" = /var/lib/systema/containers/status/staging/melt ] && [ "$READY_FILE" = "$STATUS_DIR/enabled" ] \
  || fail "staging readiness must use the fixed service topology"
systema_preflight_service_path_topology "$STATUS_DIR" /var/lib/systema/containers/status/staging/melt systema-forge-staging
systema_preflight_mutable_path "$READY_FILE" "$STATUS_DIR/enabled" regular
systema_require_service_path_topology "$STATUS_DIR" /var/lib/systema/containers/status/staging/melt systema-forge-staging
sudo install -d -o root -g systema-forge-staging -m 2770 "$STATUS_DIR"
sudo setfacl -b "$STATUS_DIR"
sudo setfacl -m "u:$APP_UID:r-x,m:rwx" "$STATUS_DIR"
status_named_acl=$(sudo getfacl -cpn "$STATUS_DIR" | awk -F: '$1 == "user" && $2 != "" { print $0 }')
[ "$status_named_acl" = "user:$APP_UID:r-x" ] || fail "staging status directory app ACL is not exact"
temp=$(mktemp /tmp/systema-forge-staging-ready.XXXXXX)
trap 'rm -f -- "$temp"' EXIT HUP INT TERM
printf 'systema.forge-v3-staging-melt-ready.v1\n' >"$temp"
sudo install -o systema-forge-staging -g systema-forge-staging -m 0644 "$temp" "$READY_FILE"
rm -f -- "$temp"
trap - EXIT HUP INT TERM
sudo systemctl start systema-forge-lifecycle-staging.service

printf 'House-authorized disposable Sepolia melts are enabled; production owner actions remain unavailable.\n'
