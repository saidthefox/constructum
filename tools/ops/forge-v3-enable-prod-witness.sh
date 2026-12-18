#!/usr/bin/env bash
# Install the keyless observer and policy-gated production lifecycle. The initial mode is observe:
# this command cannot sign, relay, admit a receipt, or execute an owner action.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
# shellcheck source=tools/ops/lib/release-gate.sh
. "$ROOT/tools/ops/lib/release-gate.sh"
# shellcheck source=tools/ops/lib/service-identity.sh
. "$ROOT/tools/ops/lib/service-identity.sh"
systema_require_immutable_release "$ROOT"
OUTPUT=${PROD_WITNESS_DIR:-/var/lib/systema/witness/prod}
DEPLOYMENT=${PROD_FORGE_DEPLOYMENT_RECEIPT:-$OUTPUT/deployment-v3.json}
CONFIG_FILE=${SYSTEMA_FORGE_PROD_CONFIG_FILE:-/etc/systema/forge-prod.conf}

fail() { printf 'BLOCKED: %s\n' "$*" >&2; exit 1; }
systema_preflight_privileged_path "$CONFIG_FILE" /etc/systema/forge-prod.conf regular root
[ "${CONFIRM_PROD_FORGE_OBSERVER_INSTALL:-}" = install-keyless-prod-observer ] \
  || fail "set CONFIRM_PROD_FORGE_OBSERVER_INSTALL=install-keyless-prod-observer for this production service change"
[ -f "$DEPLOYMENT" ] && [ ! -L "$DEPLOYMENT" ] && [ -r "$DEPLOYMENT" ] \
  || fail "production deployment read-back is absent, unreadable, or linked"
jq -e '
  .schema == "systema.forge-v3-deployment-readback.v1" and .environment == "prod" and .chainId == "480" and
  (.contracts.checkpoint | test("^0x[0-9a-f]{40}$")) and
  (.contracts.ingot | test("^0x[0-9a-f]{40}$")) and
  (.contracts.molt | test("^0x[0-9a-f]{40}$"))
' "$DEPLOYMENT" >/dev/null || fail "production deployment read-back is malformed"

sudo test -f "$CONFIG_FILE" || fail "install reviewed tools/ops/forge-prod.conf.example as $CONFIG_FILE first"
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
policy=$(config_value SYSTEMA_PROD_LIFECYCLE_MODE)
[ "$policy" = observe ] || fail "initial install requires root-owned production lifecycle mode observe"
rpc=$(config_value SYSTEMA_PROD_FORGE_RPC_URL)
[[ "$rpc" =~ ^https://[^@[:space:]]+$ ]] || fail "production Forge RPC must be an explicit credential-free HTTPS URL"
app=$(config_value SYSTEMA_PROD_APP_URL)
[[ "$app" =~ ^http://(127\.0\.0\.1|localhost):[1-9][0-9]*$ ]] || fail "production app bridge must be an explicit loopback HTTP URL"
app_uid=$(config_value SYSTEMA_PROD_APP_UID)
[[ "$app_uid" =~ ^[1-9][0-9]*$ ]] || fail "SYSTEMA_PROD_APP_UID must be a positive numeric container uid"
cast_bin=$(config_value SYSTEMA_CAST_BIN)
cast_hash=$(config_value SYSTEMA_CAST_SHA256)
systema_require_pinned_executable "$cast_bin" "$cast_hash"
[ "$(config_value PROD_WITNESS_DIR)" = "$OUTPUT" ] || fail "unit and production witness directory disagree"
[ "$OUTPUT" = /var/lib/systema/witness/prod ] || fail "production witness directory must use the fixed service topology"
[ "$(config_value SYSTEMA_PROD_RECORD_ROOT)" = /var/lib/systema/records/prod ] || fail "unit and production record directory disagree"
[ "$(config_value PROD_ATTEST_SCRATCH_ROOT)" = /var/lib/systema/scratch/forge-attest/prod ] || fail "unit and attestor scratch directory disagree"
[ "$(config_value PROD_FORGE_AUTHORITY_ROOT)" = /etc/systema/authority/forge-prod ] || fail "production authority root is outside /etc/systema"
[ "$(config_value SYSTEMA_PROD_LIFECYCLE_DIR)" = /etc/systema/credentials/production/forge-lifecycle ] || fail "production lifecycle credential is outside /etc/systema"

# Preflight every root-installed directory and file before creating groups or changing membership.
# Nested witness leaves are checked without following links; the witness root itself has the
# stricter root/service-owner boundary check.
systema_preflight_service_path_topology "$OUTPUT" /var/lib/systema/witness/prod systema-witness
systema_preflight_service_path_topology /var/lib/systema/scratch/forge-attest/prod \
  /var/lib/systema/scratch/forge-attest/prod systema-forge-verifier
for path in "$OUTPUT/roles" "$OUTPUT/roles/observe" "$OUTPUT/roles/bridge" \
  "$OUTPUT/roles/attest" "$OUTPUT/roles/relay" "$OUTPUT/signatures"; do
  systema_preflight_mutable_path "$path" "$path" directory
done
for path in /etc/systema /etc/systema/credentials /etc/systema/credentials/forge-prod \
  /usr/local/libexec; do
  systema_preflight_service_path_topology "$path" "$path"
done
systema_preflight_privileged_path /usr/local/libexec/systema-release-exec \
  /usr/local/libexec/systema-release-exec regular root
for unit in systema-forge-witness-prod.service systema-forge-witness-prod.timer \
  systema-forge-lifecycle-prod.service systema-forge-lifecycle-prod.timer \
  systema-forge-receipts-prod.service systema-forge-receipts-prod.timer \
  systema-forge-attest-prod.service systema-forge-attest-prod.timer \
  systema-forge-relay-prod.service systema-forge-relay-prod.timer; do
  systema_preflight_privileged_path "/etc/systemd/system/$unit" "/etc/systemd/system/$unit" regular root
done

for group in systema-record-readers systema-forge-readers systema-forge-publishers systema-forge-cosignatures; do
  sudo groupadd --system --force "$group"
done
for group in systema-witness systema-forge-bridge systema-forge-verifier systema-forge-relayer; do
  sudo groupadd --system --force "$group"
  systema_assert_group_members_exact "$group"
done
systema_assert_group_members_subset systema-forge-readers \
  systema-witness systema-forge-bridge systema-forge-verifier systema-forge-relayer
systema_assert_group_members_subset systema-forge-publishers systema-witness systema-forge-verifier
systema_assert_group_members_subset systema-forge-cosignatures \
  systema-forge-verifier systema-forge-cosigner-upload
if id systema-forge-cosigner-upload >/dev/null 2>&1; then
  upload_row=$(getent passwd systema-forge-cosigner-upload) || fail "cosigner upload principal has no passwd entry"
  IFS=: read -r upload_account _ upload_uid _ _ upload_home upload_shell <<<"$upload_row"
  [ "$upload_account" = systema-forge-cosigner-upload ] && [[ "$upload_uid" =~ ^[0-9]+$ ]] && \
    [ "$upload_uid" -lt 1000 ] && [ "$(id -gn systema-forge-cosigner-upload)" = systema-forge-cosigner-upload ] && \
    [ "$upload_home" = /var/lib/systema/cosigner-upload ] && [ "$upload_shell" = /bin/sh ] && \
    [ "$(sudo passwd -S systema-forge-cosigner-upload | awk '{print $2}')" = L ] \
    || fail "existing cosigner upload principal is not the locked isolated system account"
  [ "$(id -nG systema-forge-cosigner-upload | tr ' ' '\n' | LC_ALL=C sort)" = \
    "$(printf '%s\n%s\n' systema-forge-cosigner-upload systema-forge-cosignatures | LC_ALL=C sort)" ] \
    || fail "existing cosigner upload principal has an undeclared host capability"
  upload_group_row=$(getent group systema-forge-cosigner-upload) || fail "cosigner upload primary group is absent"
  IFS=: read -r _ _ upload_gid upload_group_members <<<"$upload_group_row"
  [[ "$upload_gid" =~ ^[0-9]+$ ]] && [ "$upload_gid" -lt 1000 ] && [ -z "$upload_group_members" ] \
    || fail "cosigner upload primary group is not an isolated system group"
  for path in /var/lib/systema/cosigner-upload /var/lib/systema/cosigner-upload/.ssh; do
    systema_preflight_service_path_topology "$path" "$path"
    [ "$(sudo stat -c '%U:%G:%a' "$path")" = root:root:755 ] \
      || fail "cosigner upload account path is not root-owned mode 0755: $path"
  done
  systema_preflight_privileged_path /var/lib/systema/cosigner-upload/.ssh/authorized_keys \
    /var/lib/systema/cosigner-upload/.ssh/authorized_keys regular root
  systema_preflight_privileged_path /usr/local/libexec/systema-forge-cosignature-upload \
    /usr/local/libexec/systema-forge-cosignature-upload regular root
  [ "$(sudo stat -c '%U:%G:%a:%h' /var/lib/systema/cosigner-upload/.ssh/authorized_keys)" = root:root:644:1 ] && \
    [ "$(sudo stat -c '%U:%G:%a:%h' /usr/local/libexec/systema-forge-cosignature-upload)" = root:root:755:1 ] && \
    [ "$(sudo wc -l </var/lib/systema/cosigner-upload/.ssh/authorized_keys | tr -d '[:space:]')" = 1 ] && \
    sudo grep -Eq '^restrict,command="/usr/local/libexec/systema-forge-cosignature-upload 0x[0-9a-f]{40}" ssh-ed25519 [A-Za-z0-9+/=]+$' \
      /var/lib/systema/cosigner-upload/.ssh/authorized_keys && \
    sudo cmp -s -- "$ROOT/tools/ops/forge-v3-accept-cosignature.sh" \
      /usr/local/libexec/systema-forge-cosignature-upload \
    || fail "existing cosigner upload capability is not the reviewed fixed-command installation"
fi
# Inspect every reused identity before adding a group or touching credentials/output. An account
# that inherited docker/sudo (or any other undeclared host capability) is never repaired in place.
systema_assert_existing_service_account_shape systema-witness systema-witness \
  systema-record-readers systema-forge-readers systema-forge-publishers
systema_assert_existing_service_account_shape systema-forge-bridge systema-forge-bridge \
  systema-record-readers systema-forge-readers
systema_assert_existing_service_account_shape systema-forge-verifier systema-forge-verifier \
  systema-record-readers systema-forge-readers systema-forge-publishers systema-forge-cosignatures
systema_assert_existing_service_account_shape systema-forge-relayer systema-forge-relayer \
  systema-record-readers systema-forge-readers
systema_ensure_service_account systema-witness systema-witness \
  systema-record-readers systema-forge-readers systema-forge-publishers
systema_ensure_service_account systema-forge-bridge systema-forge-bridge \
  systema-record-readers systema-forge-readers
systema_ensure_service_account systema-forge-verifier systema-forge-verifier \
  systema-record-readers systema-forge-readers systema-forge-publishers systema-forge-cosignatures
systema_ensure_service_account systema-forge-relayer systema-forge-relayer \
  systema-record-readers systema-forge-readers
systema_assert_group_members_exact systema-forge-readers \
  systema-witness systema-forge-bridge systema-forge-verifier systema-forge-relayer
systema_assert_group_members_exact systema-forge-publishers systema-witness systema-forge-verifier
cosignature_members=(systema-forge-verifier)
if id systema-forge-cosigner-upload >/dev/null 2>&1 && \
   id -nG systema-forge-cosigner-upload | tr ' ' '\n' | grep -Fqx systema-forge-cosignatures; then
  cosignature_members+=(systema-forge-cosigner-upload)
fi
systema_assert_group_members_exact systema-forge-cosignatures "${cosignature_members[@]}"

# A replaceable ancestor can substitute a whole service tree after it passes inspection. Require
# the complete standard ancestor chain to be root-owned and reject pre-planted links before privileged
# install/find/chown operations. The public root itself is root-owned: its sticky group-write mode
# lets publishers replace their own files without letting the witness replace root-owned role dirs.
systema_require_service_path_topology "$OUTPUT" /var/lib/systema/witness/prod systema-witness
systema_require_service_path_topology /var/lib/systema/scratch/forge-attest/prod \
  /var/lib/systema/scratch/forge-attest/prod systema-forge-verifier
sudo install -d -o root -g root -m 0755 /etc/systema /etc/systema/credentials /usr/local/libexec
sudo install -d -o root -g systema-forge-publishers -m 3775 "$OUTPUT"
systema_require_service_path_topology "$OUTPUT/roles" /var/lib/systema/witness/prod/roles
sudo install -d -o root -g systema-forge-readers -m 0750 "$OUTPUT/roles"
for pair in observe:systema-witness bridge:systema-forge-bridge attest:systema-forge-verifier relay:systema-forge-relayer; do
  role=${pair%%:*}; owner=${pair#*:}
  systema_require_service_path_topology "$OUTPUT/roles/$role" "/var/lib/systema/witness/prod/roles/$role" "$owner"
  sudo install -d -o "$owner" -g systema-forge-readers -m 2750 "$OUTPUT/roles/$role"
done
systema_require_service_path_topology "$OUTPUT/signatures" /var/lib/systema/witness/prod/signatures systema-forge-verifier
sudo install -d -o systema-forge-verifier -g systema-forge-cosignatures -m 3770 "$OUTPUT/signatures"
sudo install -d -o systema-forge-verifier -g systema-forge-readers -m 0700 /var/lib/systema/scratch/forge-attest/prod
sudo install -d -o root -g root -m 0700 /etc/systema/credentials/forge-prod

# One-time, recoverable ownership normalization for already-public evidence. No file is removed.
sudo find "$OUTPUT" -maxdepth 1 -type f -exec chown systema-witness:systema-forge-publishers {} +
sudo find "$OUTPUT" -maxdepth 1 -type f -exec chmod 0644 {} +
sudo find "$OUTPUT/signatures" -maxdepth 1 -type f -exec chown systema-forge-verifier:systema-forge-cosignatures {} +
sudo find "$OUTPUT/signatures" -maxdepth 1 -type f -exec chmod 0640 {} +
sudo install -o root -g root -m 0755 "$ROOT/tools/ops/systema-release-exec.sh" \
  /usr/local/libexec/systema-release-exec

sudo install -m 644 "$ROOT/tools/ops/systemd/systema-forge-witness-prod.service" /etc/systemd/system/
sudo install -m 644 "$ROOT/tools/ops/systemd/systema-forge-witness-prod.timer" /etc/systemd/system/
sudo install -m 644 "$ROOT/tools/ops/systemd/systema-forge-lifecycle-prod.service" /etc/systemd/system/
sudo install -m 644 "$ROOT/tools/ops/systemd/systema-forge-lifecycle-prod.timer" /etc/systemd/system/
sudo install -m 644 "$ROOT/tools/ops/systemd/systema-forge-receipts-prod.service" /etc/systemd/system/
sudo install -m 644 "$ROOT/tools/ops/systemd/systema-forge-receipts-prod.timer" /etc/systemd/system/
sudo install -m 644 "$ROOT/tools/ops/systemd/systema-forge-attest-prod.service" /etc/systemd/system/
sudo install -m 644 "$ROOT/tools/ops/systemd/systema-forge-attest-prod.timer" /etc/systemd/system/
sudo install -m 644 "$ROOT/tools/ops/systemd/systema-forge-relay-prod.service" /etc/systemd/system/
sudo install -m 644 "$ROOT/tools/ops/systemd/systema-forge-relay-prod.timer" /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now systema-forge-witness-prod.timer systema-forge-lifecycle-prod.timer
sudo systemctl start systema-forge-witness-prod.service systema-forge-lifecycle-prod.service

printf '\nProduction witness installed in %s mode.\n' "$policy"
printf 'Only the keyless witness and observer are enabled; receipt, signer, and relayer timers remain disabled.\n'
