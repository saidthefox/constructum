#!/usr/bin/env bash
# Provision one locked, forced-command SSH principal for Mac verifier signature receipts.
# This installs no private key, starts no service, and changes no onchain policy.
set -Eeuo pipefail
umask 077

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
# shellcheck source=tools/ops/lib/release-gate.sh
. "$ROOT/tools/ops/lib/release-gate.sh"
# shellcheck source=tools/ops/lib/service-identity.sh
. "$ROOT/tools/ops/lib/service-identity.sh"
systema_require_immutable_release "$ROOT"

PUBLIC_KEY=${1:-}
EXPECTED_SIGNER=${2:-}
UPLOAD_USER=systema-forge-cosigner-upload
GROUP=systema-forge-cosigner-upload
CAPABILITY_GROUP=systema-forge-cosignatures
HOME_DIR=/var/lib/systema/cosigner-upload
SSH_DIR="$HOME_DIR/.ssh"
AUTHORIZED_KEYS="$SSH_DIR/authorized_keys"
RECEIVER=/usr/local/libexec/systema-forge-cosignature-upload
SIGNATURE_DIR=/var/lib/systema/witness/prod/signatures
fail() { printf 'BLOCKED: %s\n' "$*" >&2; exit 1; }

[ "${CONFIRM_PROD_COSIGNER_UPLOAD_INSTALL:-}" = install-forced-command-cosigner-upload ] \
  || fail "set CONFIRM_PROD_COSIGNER_UPLOAD_INSTALL=install-forced-command-cosigner-upload for this SSH capability change"
[ "$#" -eq 2 ] && [ -n "$PUBLIC_KEY" ] && [ -f "$PUBLIC_KEY" ] && \
  [ ! -L "$PUBLIC_KEY" ] && [ -r "$PUBLIC_KEY" ] \
  || fail "usage: $0 REVIEWED_MAC_SSH_PUBLIC_KEY EXPECTED_LOWERCASE_VERIFIER_ADDRESS"
[[ "$EXPECTED_SIGNER" =~ ^0x[0-9a-f]{40}$ ]] \
  || fail "expected Mac verifier address must be one lowercase EVM address"
key=$(awk 'NF { if (seen++) exit 2; if ($1 == "ssh-ed25519" && $2 ~ /^[A-Za-z0-9+\/=]+$/) print $1 " " $2; else exit 3 }' "$PUBLIC_KEY") \
  || fail "public key must contain exactly one canonical ssh-ed25519 key"
[ -n "$key" ] || fail "public key is empty"

# Inspect every privileged target and any reused identity before the first group/user/filesystem
# mutation. The login shell exists only so sshd can invoke the root-owned ForcedCommand; the home
# and authorized_keys remain root-owned and non-writable by the principal.
for path in "$HOME_DIR" "$SSH_DIR"; do
  systema_preflight_service_path_topology "$path" "$path"
done
systema_preflight_privileged_path "$AUTHORIZED_KEYS" "$AUTHORIZED_KEYS" regular root
systema_preflight_privileged_path "$RECEIVER" "$RECEIVER" regular root
systema_preflight_mutable_path "$SIGNATURE_DIR" "$SIGNATURE_DIR" directory
for leaf in "$AUTHORIZED_KEYS" "$RECEIVER"; do
  if sudo test -e "$leaf"; then
    [ "$(sudo stat -c '%h' "$leaf")" = 1 ] \
      || fail "privileged upload leaf must not be multiply linked: $leaf"
  fi
done
[ -d "$SIGNATURE_DIR" ] && [ ! -L "$SIGNATURE_DIR" ] && \
  [ "$(stat -c '%U:%G:%a' "$SIGNATURE_DIR")" = systema-forge-verifier:systema-forge-cosignatures:3770 ] \
  || fail "install the production witness signature dropbox before its upload principal"

if id "$UPLOAD_USER" >/dev/null 2>&1; then
  passwd_row=$(getent passwd "$UPLOAD_USER") || fail "upload principal has no passwd entry"
  IFS=: read -r account _ uid _ _ home shell <<<"$passwd_row"
  [ "$account" = "$UPLOAD_USER" ] && [[ "$uid" =~ ^[0-9]+$ ]] && [ "$uid" -lt 1000 ] && \
    [ "$(id -gn "$UPLOAD_USER")" = "$GROUP" ] && [ "$home" = "$HOME_DIR" ] && [ "$shell" = /bin/sh ] \
    || fail "existing upload principal is not the exact isolated system account"
  [ "$(sudo passwd -S "$UPLOAD_USER" | awk '{print $2}')" = L ] \
    || fail "upload principal password is not locked"
  unexpected=$(id -nG "$UPLOAD_USER" | tr ' ' '\n' | grep -Fvx -e "$GROUP" -e "$CAPABILITY_GROUP" || true)
  [ -z "$unexpected" ] || fail "upload principal has an undeclared supplementary group: $unexpected"
fi
if getent group "$CAPABILITY_GROUP" >/dev/null 2>&1; then
  systema_assert_group_members_subset "$CAPABILITY_GROUP" systema-forge-verifier "$UPLOAD_USER"
fi
if group_row=$(getent group "$GROUP" 2>/dev/null); then
  IFS=: read -r group_name _ group_gid group_members <<<"$group_row"
  [ "$group_name" = "$GROUP" ] && [[ "$group_gid" =~ ^[0-9]+$ ]] && \
    [ "$group_gid" -lt 1000 ] && [ -z "$group_members" ] \
    || fail "existing upload primary group is not an isolated empty system group"
fi

sudo groupadd --system --force "$GROUP"
sudo groupadd --system --force "$CAPABILITY_GROUP"
if ! id "$UPLOAD_USER" >/dev/null 2>&1; then
  sudo useradd --system --no-create-home --home-dir "$HOME_DIR" --shell /bin/sh --gid "$GROUP" "$UPLOAD_USER"
fi
sudo usermod -a -G "$CAPABILITY_GROUP" "$UPLOAD_USER"
[ "$(sudo passwd -S "$UPLOAD_USER" | awk '{print $2}')" = L ] \
  || fail "upload principal password is not locked"
systema_assert_group_members_exact "$CAPABILITY_GROUP" systema-forge-verifier "$UPLOAD_USER"
[ "$(id -nG "$UPLOAD_USER" | tr ' ' '\n' | LC_ALL=C sort)" = \
  "$(printf '%s\n%s\n' "$CAPABILITY_GROUP" "$GROUP" | LC_ALL=C sort)" ] \
  || fail "upload principal groups do not match its one write capability"
group_row=$(getent group "$GROUP") || fail "upload principal primary group is absent"
IFS=: read -r group_name _ group_gid group_members <<<"$group_row"
[ "$group_name" = "$GROUP" ] && [ "$group_gid" -lt 1000 ] && [ -z "$group_members" ] \
  || fail "upload principal primary group is not isolated"

sudo install -d -o root -g root -m 0755 "$HOME_DIR" "$SSH_DIR" /usr/local/libexec
auth=$(mktemp /tmp/systema-cosigner-authorized-key.XXXXXX)
trap 'rm -f -- "$auth"' EXIT HUP INT TERM
printf 'restrict,command="%s %s" %s\n' "$RECEIVER" "$EXPECTED_SIGNER" "$key" >"$auth"
sudo install -o root -g root -m 0644 "$auth" "$AUTHORIZED_KEYS"
sudo install -o root -g root -m 0755 "$ROOT/tools/ops/forge-v3-accept-cosignature.sh" "$RECEIVER"
[ "$(sudo cat "$AUTHORIZED_KEYS")" = "restrict,command=\"$RECEIVER $EXPECTED_SIGNER\" $key" ] \
  || fail "installed authorized key does not name the exact forced command"
sudo cmp -s -- "$ROOT/tools/ops/forge-v3-accept-cosignature.sh" "$RECEIVER" \
  || fail "installed forced-command receiver differs from the reviewed release"
rm -f -- "$auth"
trap - EXIT HUP INT TERM

printf 'Installed locked forced-command cosignature principal %s. No service was restarted.\n' "$UPLOAD_USER"
printf 'Rehearse a malformed and a valid bounded upload before enabling the Mac full witness.\n'
