#!/usr/bin/env bash
# Install hardened unit definitions and dedicated identities. Nothing is enabled or started here.
# Enabling any timer is a separate, approval-gated production rollout step.
set -Eeuo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
# shellcheck source=tools/ops/lib/release-gate.sh
. "$ROOT/tools/ops/lib/release-gate.sh"
# shellcheck source=tools/ops/lib/service-identity.sh
. "$ROOT/tools/ops/lib/service-identity.sh"
INSTALL_TIER=production
if [ "$#" -gt 0 ]; then
  [ "$#" -eq 2 ] && [ "$1" = --tier ] \
    || { echo "BLOCKED: usage: install-ops-units.sh [--tier production|both]" >&2; exit 64; }
  INSTALL_TIER=$2
fi
case "$INSTALL_TIER" in production|both) ;; *) echo "BLOCKED: install tier must be production or both" >&2; exit 64 ;; esac
systema_require_immutable_release "$ROOT"

CONFIG=/etc/systema/ops.conf
systema_preflight_privileged_path "$CONFIG" /etc/systema/ops.conf regular root
sudo test -f "$CONFIG" && ! sudo test -L "$CONFIG" \
  || { echo "BLOCKED: create $CONFIG as a regular file from systema-ops.conf.example first" >&2; exit 1; }
[ "$(sudo stat -c '%u:%a' "$CONFIG")" = 0:644 ] \
  || { echo "BLOCKED: $CONFIG must be root-owned mode 0644" >&2; exit 1; }
if [ "$INSTALL_TIER" = both ]; then
  sudo grep -q '<' "$CONFIG" \
    && { echo "BLOCKED: $CONFIG still contains placeholders" >&2; exit 1; }
else
  # Production installation must not depend on the contents or readiness of disposable staging.
  # Ignore only staging-owned settings; every production/global placeholder remains a hard error.
  sudo awk -F= '
    /</ && $1 !~ /^SYSTEMA_STAGING_/ && $1 !~ /^SYSTEMA_BACKUP_STAGING_/ &&
      $1 !~ /^SYSTEMA_DIAGNOSTICS_STAGING_/ && $1 !~ /^SYSTEMA_RECONSTRUCTION_STAGING_/ &&
      $1 != "STAGING_WITNESS_DIR" { bad=1 }
    END { exit bad }
  ' "$CONFIG" \
    || { echo "BLOCKED: production/global $CONFIG settings still contain placeholders" >&2; exit 1; }
fi

# Provision production recovery before installation. Staging recovery is optional, but its two
# credentials must be provisioned together; when present the installer proves that filenames and
# material do not alias production. Digest values are compared in-process and never printed.
required_recovery_credentials=(
  /etc/systema/credentials/backup/backup-db-password-prod
  /etc/systema/credentials/backup/office-key-bundle-prod
  /etc/systema/credentials/restore-full/chainkey-master-prod
  /etc/systema/credentials/restore-full/office-key-password-prod
)
staging_recovery_credentials=(
  /etc/systema/credentials/backup/backup-db-password-staging
  /etc/systema/credentials/restore-full/chainkey-master-staging
)
validate_recovery_credential() {
  local credential=$1
  systema_preflight_privileged_path "$credential" "$credential" regular root
  sudo test -f "$credential" && ! sudo test -L "$credential" \
    || { echo "BLOCKED: required recovery credential is absent or linked: $credential" >&2; exit 1; }
  case "$(sudo stat -c '%u:%a' "$credential")" in
    0:400|0:600) ;;
    *) echo "BLOCKED: recovery credentials must be root-owned mode 0400 or 0600: $credential" >&2; exit 1 ;;
  esac
}
for credential in "${required_recovery_credentials[@]}"; do
  validate_recovery_credential "$credential"
done
staging_credentials_present=0
if [ "$INSTALL_TIER" = both ]; then
  for credential in "${staging_recovery_credentials[@]}"; do
    if sudo test -e "$credential" || sudo test -L "$credential"; then
      staging_credentials_present=$((staging_credentials_present + 1))
    fi
  done
  [ "$staging_credentials_present" -eq 2 ] \
    || { echo "BLOCKED: strict dual-realm installation requires both staging recovery credentials" >&2; exit 1; }
  for credential in "${staging_recovery_credentials[@]}"; do validate_recovery_credential "$credential"; done
  prod_backup_credential_sha=$(sudo sha256sum /etc/systema/credentials/backup/backup-db-password-prod | awk '{print $1}')
  staging_backup_credential_sha=$(sudo sha256sum /etc/systema/credentials/backup/backup-db-password-staging | awk '{print $1}')
  [ "$prod_backup_credential_sha" != "$staging_backup_credential_sha" ] \
    || { echo "BLOCKED: production and staging backup credential material must differ" >&2; exit 1; }
  prod_envelope_sha=$(sudo sha256sum /etc/systema/credentials/restore-full/chainkey-master-prod | awk '{print $1}')
  staging_envelope_sha=$(sudo sha256sum /etc/systema/credentials/restore-full/chainkey-master-staging | awk '{print $1}')
  [ "$prod_envelope_sha" != "$staging_envelope_sha" ] \
    || { echo "BLOCKED: production and staging database-envelope keys must differ" >&2; exit 1; }
fi
envelope_credentials=(/etc/systema/credentials/restore-full/chainkey-master-prod)
[ "$staging_credentials_present" -ne 2 ] || \
  envelope_credentials+=(/etc/systema/credentials/restore-full/chainkey-master-staging)
for credential in "${envelope_credentials[@]}"; do
  sudo awk 'BEGIN { ok=0 } /^[0-9A-Fa-f]{64}$/ { ok++ } END { exit !(ok == 1 && NR == 1) }' "$credential" \
    || { echo "BLOCKED: database-envelope recovery credential must be exactly one 64-hex line: $credential" >&2; exit 1; }
done

config_value() {
  local key=$1 count value
  count=$(sudo awk -F= -v key="$key" '$1 == key { count++ } END { print count + 0 }' "$CONFIG")
  [ "$count" = 1 ] || { echo "BLOCKED: $CONFIG must contain exactly one $key" >&2; return 1; }
  value=$(sudo awk -F= -v key="$key" '$1 == key { print substr($0, index($0, "=") + 1) }' "$CONFIG")
  [ -n "$value" ] || { echo "BLOCKED: $key is empty in $CONFIG" >&2; return 1; }
  printf '%s\n' "$value"
}
require_topology() {
  local key=$1 expected=$2 actual
  actual=$(config_value "$key") || exit 1
  [ "$actual" = "$expected" ] \
    || { echo "BLOCKED: $key must match the installed unit topology ($expected)" >&2; exit 1; }
}
require_topology SYSTEMA_PROD_RECORD_ROOT /var/lib/systema/records/prod
require_topology SYSTEMA_PUBLIC_ROOT /var/lib/systema/public
require_topology SYSTEMA_PUBLIC_RECORD_ROOT /var/lib/systema/public/prod
require_topology SYSTEMA_REPLICA_ROOT /var/lib/systema/scratch/replica
require_topology SYSTEMA_RECOVERY_SET_ROOT /var/backups/systema/recovery
require_topology SYSTEMA_RESTORE_SCRATCH_ROOT /var/lib/systema/scratch/restore
require_topology SYSTEMA_PROD_CHAIN_ARCHIVE_DIR /var/lib/systema/chain/archive
require_topology SYSTEMA_CHECKPOINT_PUBLIC_MARKER /var/lib/systema/containers/status/production/checkpoint/last-success.json
require_topology SYSTEMA_REPLAY_STATUS_ROOT /var/backups/systema/replay
require_topology SYSTEMA_SHADOW_DIFF_REPORT_ROOT /var/backups/systema/shadow-diff
require_topology SYSTEMA_ARCHIVE_ROOT /var/lib/systema/archive
require_topology SYSTEMA_ARCHIVE_CURRENT /var/lib/systema/archive/current
require_topology SYSTEMA_OFFSITE_REPOSITORY /var/lib/systema/offsite
prod_backup_listener="$(config_value SYSTEMA_BACKUP_PROD_DB_HOST):$(config_value SYSTEMA_BACKUP_PROD_DB_PORT)"
prod_chain_genesis=$(config_value SYSTEMA_PROD_CHAIN_GENESIS_HASH)
[[ "$prod_chain_genesis" =~ ^[0-9a-f]{64}$ ]] \
  || { echo "BLOCKED: SYSTEMA_PROD_CHAIN_GENESIS_HASH must be one lowercase SHA-256" >&2; exit 1; }
if [ "$INSTALL_TIER" = both ]; then
  require_topology SYSTEMA_STAGING_RECORD_ROOT /var/lib/systema/records/staging
  require_topology SYSTEMA_STAGING_CHAIN_ARCHIVE_DIR /var/lib/systema/chain/staging-archive
  require_topology STAGING_WITNESS_DIR /var/lib/systema/witness/staging
  require_topology SYSTEMA_PUBLIC_STAGING_RECORD_ROOT /var/lib/systema/public/staging
  staging_backup_listener="$(config_value SYSTEMA_BACKUP_STAGING_DB_HOST):$(config_value SYSTEMA_BACKUP_STAGING_DB_PORT)"
  staging_chain_genesis=$(config_value SYSTEMA_STAGING_CHAIN_GENESIS_HASH)
  [[ "$staging_chain_genesis" =~ ^[0-9a-f]{64}$ ]] \
    || { echo "BLOCKED: SYSTEMA_STAGING_CHAIN_GENESIS_HASH must be one lowercase SHA-256" >&2; exit 1; }
  [ "$prod_backup_listener" != "$staging_backup_listener" ] \
    || { echo "BLOCKED: production and staging backup listeners must be distinct" >&2; exit 1; }
fi

VERIFY_PKG=$(config_value SYSTEMA_VERIFY_PKG_ROOT)
[[ "$VERIFY_PKG" =~ ^/opt/systema/verifiers/[0-9a-f]{64}$ ]] \
  || { echo "BLOCKED: SYSTEMA_VERIFY_PKG_ROOT must select one content-addressed verifier leaf" >&2; exit 1; }
[ -d "$VERIFY_PKG" ] && [ ! -L "$VERIFY_PKG" ] && [ -s "$VERIFY_PKG/FILES.sha256" ] && \
  [ ! -L "$VERIFY_PKG/FILES.sha256" ] \
  || { echo "BLOCKED: selected verifier distribution is absent, empty, or linked" >&2; exit 1; }
[ "$(basename "$VERIFY_PKG")" = "$(sha256sum "$VERIFY_PKG/FILES.sha256" | awk '{print $1}')" ] \
  || { echo "BLOCKED: selected verifier leaf does not match sha256(FILES.sha256)" >&2; exit 1; }
systema_verify_manifest "$VERIFY_PKG" FILES.sha256
verifier_actual=$(cd "$VERIFY_PKG" && find -P . -type f ! -name FILES.sha256 -printf '%P\n' | LC_ALL=C sort)
verifier_listed=$(while IFS= read -r line || [ -n "$line" ]; do printf '%s\n' "${line:66}"; done \
  <"$VERIFY_PKG/FILES.sha256" | LC_ALL=C sort)
[ "$verifier_actual" = "$verifier_listed" ] \
  || { echo "BLOCKED: selected verifier FILES.sha256 is not exhaustive" >&2; exit 1; }
[ -z "$(find -P "$VERIFY_PKG" -mindepth 1 ! -type d ! -type f -print -quit)" ] \
  || { echo "BLOCKED: selected verifier distribution contains a link or special file" >&2; exit 1; }
unsafe_verifier=$(find -P "$VERIFY_PKG" -xdev \
  \( \( -type d -o -type f \) \( ! -uid 0 -o -perm /022 \) \) -print -quit)
[ -z "$unsafe_verifier" ] \
  || { echo "BLOCKED: selected verifier distribution is not root-owned and immutable: $unsafe_verifier" >&2; exit 1; }

# Host operations consume already-migrated canonical records; an installer must never fabricate an
# empty root-owned tier merely because a path was missing. The stopped-copy runbook establishes
# these exact bytes and their hashes first.
record_tiers=(prod)
[ "$INSTALL_TIER" != both ] || record_tiers+=(staging)
for tier in "${record_tiers[@]}"; do
  record_root="/var/lib/systema/records/$tier"
  [ -d "$record_root" ] && [ ! -L "$record_root" ] \
    || { echo "BLOCKED: canonical $tier record root is absent or linked; complete the stopped-copy migration first" >&2; exit 1; }
  for artifact in events.jsonl genesis-state.json; do
    [ -f "$record_root/$artifact" ] && [ ! -L "$record_root/$artifact" ] \
      || { echo "BLOCKED: canonical $tier $artifact is absent or linked" >&2; exit 1; }
  done
  unsafe_record=$(find -P "$record_root" -xdev -mindepth 1 ! -type d ! -type f -print -quit)
  [ -z "$unsafe_record" ] \
    || { echo "BLOCKED: canonical $tier record contains a link or special file: $unsafe_record" >&2; exit 1; }
done
[ "${CONFIRM_SYSTEMA_RECORD_PERMISSION_MIGRATION:-}" = stopped-copy-verified ] \
  || { echo "BLOCKED: set CONFIRM_SYSTEMA_RECORD_PERMISSION_MIGRATION=stopped-copy-verified only during the approved stopped-writer cut" >&2; exit 1; }

# Each retained Chain is realm evidence shared by its read-only container and backup identity. The
# production archive is mandatory. Staging is required only when its optional recovery credentials
# were provisioned. This installer never repairs a mutable or private copy.
validate_chain_archive() {
  local environment=$1 archive=$2 unsafe_chain
  [ -d "$archive" ] && [ ! -L "$archive" ] && \
    [ -f "$archive/chain.db" ] && [ ! -L "$archive/chain.db" ] \
    || { echo "BLOCKED: sealed $environment chain archive is absent, incomplete, or linked" >&2; exit 1; }
  unsafe_chain=$(find -P "$archive" -xdev \
    \( ! -type d ! -type f -o \( -type d \( ! -uid 0 -o -perm /022 -o ! -perm -0005 \) \) -o \
       \( -type f \( ! -uid 0 -o -perm /022 -o ! -perm -0004 \) \) \) -print -quit)
  [ -z "$unsafe_chain" ] \
    || { echo "BLOCKED: sealed chain archive is not root-owned, read-only, and publicly readable ($environment): $unsafe_chain" >&2; exit 1; }
}
validate_chain_archive production /var/lib/systema/chain/archive
if [ "$staging_credentials_present" -eq 2 ]; then
  validate_chain_archive staging /var/lib/systema/chain/staging-archive
fi

units=(
  systema-ops-alert@.service systema-ops-watchdog.service systema-ops-watchdog.timer
  systema-publish.service systema-publish.timer
  systema-replication.service systema-replication.timer
  systema-privacy.service systema-privacy.timer
  systema-verify-pins.service systema-verify-pins.timer
  systema-checkpoint.service systema-checkpoint.timer
  systema-replay@.service systema-replay-prod.timer
  systema-shadow-diff@.service systema-shadow-diff-prod.timer
  systema-archive-export.service systema-archive-export.timer
  systema-offsite-push.service systema-offsite-push.timer
  systema-backup-prod.service systema-backup-prod.timer
  systema-restore-data@.service systema-restore-data-prod.timer
  systema-restore-full-prod.service systema-restore-full-prod.timer
)
staging_units=(
  systema-replay-staging.timer systema-shadow-diff-staging.timer
  systema-backup-staging.service systema-backup-staging.timer
  systema-restore-data-staging.timer
  systema-restore-full-staging.service systema-restore-full-staging.timer
)
[ "$INSTALL_TIER" != both ] || units+=("${staging_units[@]}")
legacy_unscoped_units=(
  systema-backup.service systema-backup.timer
  systema-restore-data.service systema-restore-data.timer
  systema-restore-full.service systema-restore-full.timer
)

# This is a read-only, all-target pass. It precedes group/user creation and every filesystem
# mutation so a linked late target cannot leave a partially installed capability set behind.
for path in /opt/systema/releases /opt/systema/verifiers /var/lib/systema \
  /var/lib/systema/containers /var/lib/systema/records /var/lib/systema/witness \
  /var/lib/systema/chain /var/backups/systema /etc/systema /usr/local/libexec; do
  systema_preflight_service_path_topology "$path" "$path"
done
systema_preflight_service_path_topology "$VERIFY_PKG" "$VERIFY_PKG"
strict_directories=(
  /etc/systema/credentials /etc/systema/credentials/alert /etc/systema/credentials/archive
  /etc/systema/credentials/backup /etc/systema/credentials/checkpoint
  /etc/systema/credentials/diagnostics /etc/systema/credentials/offsite
  /etc/systema/credentials/replay /etc/systema/credentials/replication
  /etc/systema/credentials/restore-full /etc/systema/reconstruction-reviewers
)
for path in "${strict_directories[@]}"; do
  systema_preflight_service_path_topology "$path" "$path"
done
mutable_directories=(
  /var/backups/systema/reconstruction /var/backups/systema/reconstruction/prod
  /var/backups/systema/status
  /var/backups/systema/status/publish /var/backups/systema/status/replication
  /var/backups/systema/status/backup /var/backups/systema/status/restore-data
  /var/backups/systema/status/restore-full /var/backups/systema/status/checkpoint
  /var/backups/systema/status/privacy /var/backups/systema/status/verify-pins
  /var/backups/systema/status/watchdog /var/backups/systema/status/shadow-diff
  /var/backups/systema/status/shadow-diff/prod
  /var/backups/systema/shadow-diff /var/backups/systema/shadow-diff/prod
  /var/backups/systema/status/archive-export
  /var/backups/systema/status/offsite-push /var/backups/systema/status/metrics
  /var/backups/systema/status/alerts /var/backups/systema/recovery /var/backups/systema/replay
  /var/lib/systema/records/prod
  /var/lib/systema/archive /var/lib/systema/archive/.generations /var/lib/systema/offsite /var/lib/systema/restore
  /var/lib/systema/scratch/restore /var/lib/systema/scratch/replay
  /var/lib/systema/scratch/replica /var/lib/systema/records/prod/checkpoints
  /var/lib/systema/containers/status /var/lib/systema/containers/status/production
  /var/lib/systema/containers/status/production/checkpoint
  /var/lib/systema/public /var/lib/systema/public/.generations /var/lib/systema/public/.staging
  /var/lib/systema/public/.generations/prod
)
if [ "$INSTALL_TIER" = both ]; then
  mutable_directories+=(
    /var/backups/systema/reconstruction/staging
    /var/backups/systema/status/shadow-diff/staging
    /var/backups/systema/shadow-diff/staging
    /var/lib/systema/records/staging
    /var/lib/systema/public/.generations/staging
  )
fi
for path in "${mutable_directories[@]}"; do
  systema_preflight_mutable_path "$path" "$path" directory
done
systema_preflight_mutable_path /var/lib/systema/containers/status/production/checkpoint/last-success.json \
  /var/lib/systema/containers/status/production/checkpoint/last-success.json regular
for path in /usr/local/libexec/systema-release-exec /usr/local/libexec/systema-ops-alert; do
  systema_preflight_privileged_path "$path" "$path" regular root
done
for unit in "${units[@]}"; do
  destination="/etc/systemd/system/$unit"
  systema_preflight_privileged_path "$destination" "$destination" regular root
done
for unit in "${legacy_unscoped_units[@]}"; do
  destination="/etc/systemd/system/$unit"
  systema_preflight_privileged_path "$destination" "$destination" regular root
  if systemctl is-active --quiet "$unit" || systemctl is-enabled --quiet "$unit" 2>/dev/null; then
    echo "BLOCKED: disable and stop legacy unscoped recovery unit $unit before installing realm-scoped units" >&2
    exit 1
  fi
done

# Generation publication requires Window to mount the parent root. Refuse a half-migration before
# creating users or changing any directory ownership.
for kingdom in "${record_tiers[@]}"; do
  if sudo test -L "/var/lib/systema/public/$kingdom"; then
    resolved=$(sudo realpath -e -- "/var/lib/systema/public/$kingdom" 2>/dev/null || true)
    [[ "$resolved/" == /var/lib/systema/public/.generations/"$kingdom"/*/ ]] \
      || { echo "BLOCKED: public $kingdom pointer is broken or escapes its generation root" >&2; exit 1; }
  elif sudo test -e "/var/lib/systema/public/$kingdom"; then
    echo "BLOCKED: /var/lib/systema/public/$kingdom is an in-place directory; perform the documented stopped-Window generation migration first" >&2
    exit 1
  fi
  if sudo test -L "/var/lib/systema/scratch/replica/$kingdom"; then
    resolved=$(sudo realpath -e -- "/var/lib/systema/scratch/replica/$kingdom" 2>/dev/null || true)
    [[ "$resolved/" == /var/lib/systema/scratch/replica/.generations/"$kingdom"/*/ ]] \
      || { echo "BLOCKED: replica $kingdom pointer is broken or escapes its generation root" >&2; exit 1; }
  elif sudo test -e "/var/lib/systema/scratch/replica/$kingdom"; then
    echo "BLOCKED: /var/lib/systema/scratch/replica/$kingdom is an in-place directory; migrate it before enabling replication" >&2
    exit 1
  fi
done

if id systema-diagnostics >/dev/null 2>&1; then
  echo "BLOCKED: remove the legacy shared systema-diagnostics account after transferring its two tier directories; prod and staging now require isolated users" >&2
  exit 1
fi
users=(systema-ops-alert systema-publisher systema-replicator systema-backup systema-checkpoint systema-privacy systema-pin-verifier systema-watchdog systema-replay systema-diagnostics-prod systema-archive systema-offsite)
record_readers=(systema-publisher systema-replicator systema-backup systema-checkpoint systema-privacy systema-pin-verifier systema-watchdog systema-replay systema-diagnostics-prod)
if [ "$INSTALL_TIER" = both ]; then
  users+=(systema-diagnostics-staging)
  record_readers+=(systema-diagnostics-staging)
fi
# The Forge installers own their own record readers. Accept exactly those declared identities when
# they already exist, so installing ops units after Forge neither refuses nor strips their access.
forge_record_readers=()
for user in systema-witness systema-forge-bridge systema-forge-verifier systema-forge-relayer systema-forge-staging; do
  if id "$user" >/dev/null 2>&1; then forge_record_readers+=("$user"); fi
done
if getent group systema-record-readers >/dev/null 2>&1; then
  systema_assert_group_members_subset systema-record-readers "${record_readers[@]}" "${forge_record_readers[@]}"
fi
for user in "${users[@]}"; do
  if getent group "$user" >/dev/null 2>&1; then systema_assert_group_members_exact "$user"; fi
  case " ${record_readers[*]} " in
    *" $user "*) systema_assert_existing_service_account_shape "$user" "$user" systema-record-readers ;;
    *) systema_assert_existing_service_account_shape "$user" "$user" ;;
  esac
done

sudo groupadd --system --force systema-record-readers
for user in "${users[@]}"; do
  sudo groupadd --system --force "$user"
  if ! id "$user" >/dev/null 2>&1; then
    sudo useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin --gid "$user" "$user"
  fi
  [ "$(id -gn "$user")" = "$user" ] \
    || { echo "BLOCKED: existing $user does not have its isolated primary group $user" >&2; exit 1; }
  passwd_row=$(getent passwd "$user")
  IFS=: read -r account _ uid _ _ home shell <<<"$passwd_row"
  [ "$account" = "$user" ] && [[ "$uid" =~ ^[0-9]+$ ]] && [ "$uid" -lt 1000 ] && \
    [ "$home" = /nonexistent ] && { [ "$shell" = /usr/sbin/nologin ] || [ "$shell" = /sbin/nologin ]; } \
    || { echo "BLOCKED: existing $user is not a system, non-home, nologin service account" >&2; exit 1; }
  [ "$(sudo passwd -S "$user" | awk '{print $2}')" = L ] \
    || { echo "BLOCKED: existing $user password is not locked" >&2; exit 1; }
done
for user in "${record_readers[@]}"; do
  unexpected=$(id -nG "$user" | tr ' ' '\n' | grep -Fvx -e "$user" -e systema-record-readers || true)
  [ -z "$unexpected" ] \
    || { echo "BLOCKED: existing $user has forbidden supplementary group(s): $unexpected" >&2; exit 1; }
  sudo usermod -a -G systema-record-readers "$user"
done
record_group_members=("${record_readers[@]}")
for user in "${forge_record_readers[@]}"; do
  if id -nG "$user" | tr ' ' '\n' | grep -Fqx systema-record-readers; then record_group_members+=("$user"); fi
done
systema_assert_group_members_exact systema-record-readers "${record_group_members[@]}"
for user in "${users[@]}"; do
  expected="$user"
  case " ${record_readers[*]} " in *" $user "*) expected=$(printf '%s\n%s\n' "$user" systema-record-readers | sort) ;; esac
  actual=$(id -nG "$user" | tr ' ' '\n' | sort)
  [ "$actual" = "$expected" ] \
    || { echo "BLOCKED: $user supplementary groups do not match its exact service capability" >&2; exit 1; }
done

# Preserve the application owner while giving only the declared read group access. This operation
# is why the installer requires the explicit stopped-copy acknowledgement above.
for tier in "${record_tiers[@]}"; do
  record_root="/var/lib/systema/records/$tier"
  sudo find -P "$record_root" -xdev -type d -exec chgrp systema-record-readers {} + \
    -exec chmod 2750 {} +
  sudo find -P "$record_root" -xdev -type f -exec chgrp systema-record-readers {} + \
    -exec chmod 0640 {} +
done

# Rootless Podman's user namespace requires a distro-managed, non-overlapping subordinate-id
# allocation. Do not guess or append a host-global range from this installer.
for map in /etc/subuid /etc/subgid; do
  sudo test -r "$map" && \
    sudo awk -F: '$1 == "systema-backup" && $2 ~ /^[0-9]+$/ && $3 ~ /^[0-9]+$/ && $3 >= 65536 { found=1 } END { exit !found }' "$map" \
    || { echo "BLOCKED: provision a non-overlapping >=65536-id systema-backup range in $map before installing restore units" >&2; exit 1; }
done

sudo install -d -o root -g root -m 0755 /etc/systema /usr/local/libexec
sudo install -d -o root -g root -m 0755 \
  /var/lib/systema /var/lib/systema/records /var/lib/systema/scratch /var/backups/systema
sudo install -d -o root -g root -m 0700 \
  /etc/systema/credentials \
  /etc/systema/credentials/alert \
  /etc/systema/credentials/archive \
  /etc/systema/credentials/backup \
  /etc/systema/credentials/checkpoint \
  /etc/systema/credentials/diagnostics \
  /etc/systema/credentials/offsite \
  /etc/systema/credentials/replay \
  /etc/systema/credentials/replication \
  /etc/systema/credentials/restore-full
sudo install -d -o root -g root -m 0755 /etc/systema/reconstruction-reviewers
sudo install -d -o root -g systema-replay -m 0750 /var/backups/systema/reconstruction \
  /var/backups/systema/reconstruction/prod
if [ "$INSTALL_TIER" = both ]; then
  sudo install -d -o root -g systema-replay -m 0750 /var/backups/systema/reconstruction/staging
fi
sudo install -d -o root -g root -m 0755 /var/backups/systema /var/backups/systema/status
for pair in \
  publish:systema-publisher replication:systema-replicator backup:systema-backup \
  restore-data:systema-backup restore-full:systema-backup checkpoint:systema-checkpoint \
  privacy:systema-privacy verify-pins:systema-pin-verifier watchdog:systema-watchdog; do
  directory=${pair%%:*}; owner=${pair#*:}
  sudo install -d -o "$owner" -g "$owner" -m 0755 "/var/backups/systema/status/$directory"
done
shadow_paths=(
  /var/backups/systema/status/shadow-diff /var/backups/systema/shadow-diff
  /var/backups/systema/status/shadow-diff/prod /var/backups/systema/shadow-diff/prod
)
if [ "$INSTALL_TIER" = both ]; then
  shadow_paths+=(
    /var/backups/systema/status/shadow-diff/staging
    /var/backups/systema/shadow-diff/staging
  )
fi
for path in "${shadow_paths[@]}"; do
  if sudo test -L "$path" || { sudo test -e "$path" && ! sudo test -d "$path"; }; then
    echo "BLOCKED: diagnostics path is a symlink or non-directory: $path" >&2
    exit 1
  fi
done
sudo install -d -o root -g root -m 0755 \
  /var/backups/systema/status/shadow-diff /var/backups/systema/shadow-diff
for tier in "${record_tiers[@]}"; do
  owner="systema-diagnostics-$tier"
  sudo install -d -o "$owner" -g "$owner" -m 0755 "/var/backups/systema/status/shadow-diff/$tier"
  sudo install -d -o "$owner" -g "$owner" -m 0750 "/var/backups/systema/shadow-diff/$tier"
done
sudo install -d -o systema-archive -g systema-archive -m 0755 /var/backups/systema/status/archive-export
sudo install -d -o systema-offsite -g systema-offsite -m 0755 /var/backups/systema/status/offsite-push
sudo install -d -o root -g systema-archive -m 2775 /var/lib/systema/archive
sudo install -d -o systema-archive -g systema-archive -m 0755 /var/lib/systema/archive/.generations
sudo install -d -o systema-offsite -g systema-offsite -m 0700 /var/lib/systema/offsite
sudo install -d -o systema-watchdog -g systema-watchdog -m 0755 /var/backups/systema/status/metrics
sudo install -d -o systema-ops-alert -g systema-ops-alert -m 0700 /var/backups/systema/status/alerts
sudo install -d -o systema-backup -g systema-backup -m 0700 /var/lib/systema/scratch/restore /var/lib/systema/restore
# The watchdog (systema-backup as a unit-scoped supplementary group) re-hashes the current recovery set.
sudo install -d -o systema-backup -g systema-backup -m 0750 /var/backups/systema/recovery
sudo install -d -o systema-replay -g systema-replay -m 0700 /var/lib/systema/scratch/replay
sudo install -d -o systema-replay -g systema-replay -m 0755 /var/backups/systema/replay
sudo install -d -o systema-replicator -g systema-backup -m 2750 /var/lib/systema/scratch/replica
sudo install -d -o systema-checkpoint -g systema-record-readers -m 2750 /var/lib/systema/records/prod/checkpoints
sudo install -d -o root -g root -m 0755 \
  /var/lib/systema/containers /var/lib/systema/containers/status \
  /var/lib/systema/containers/status/production
sudo install -d -o systema-checkpoint -g systema-checkpoint -m 0755 \
  /var/lib/systema/containers/status/production/checkpoint
if ! sudo test -e /var/lib/systema/containers/status/production/checkpoint/last-success.json; then
  checkpoint_marker=$(mktemp /tmp/systema-checkpoint-marker.XXXXXX)
  printf '{"schema":"systema.checkpoint-success.v1","outcome":"never"}\n' >"$checkpoint_marker"
  sudo install -o systema-checkpoint -g systema-checkpoint -m 0644 "$checkpoint_marker" \
    /var/lib/systema/containers/status/production/checkpoint/last-success.json
  sudo touch -d @0 /var/lib/systema/containers/status/production/checkpoint/last-success.json
  rm -f -- "$checkpoint_marker"
fi
sudo install -d -o systema-publisher -g systema-publisher -m 0755 \
  /var/lib/systema/public /var/lib/systema/public/.generations /var/lib/systema/public/.staging
for kingdom in "${record_tiers[@]}"; do
  sudo install -d -o systema-publisher -g systema-publisher -m 0755 "/var/lib/systema/public/.generations/$kingdom"
done
sudo install -o root -g root -m 0755 "$ROOT/tools/ops/systema-release-exec.sh" \
  /usr/local/libexec/systema-release-exec
sudo install -o root -g root -m 0755 "$ROOT/tools/ops/systema-ops-alert.sh" \
  /usr/local/libexec/systema-ops-alert

for unit in "${units[@]}"; do
  sudo install -o root -g root -m 0644 "$ROOT/tools/ops/systemd/$unit" "/etc/systemd/system/$unit"
done
for unit in "${legacy_unscoped_units[@]}"; do
  sudo rm -f -- "/etc/systemd/system/$unit"
done
sudo systemctl daemon-reload

printf 'Installed %s hardened unit definitions; none was enabled or started.\n' "${#units[@]}"
printf 'Before enabling, provision alert/replica/restore credentials and grant only the documented data-directory access.\n'
