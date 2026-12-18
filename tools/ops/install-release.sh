#!/usr/bin/env bash
# Install and select a sealed release. This intentionally does not restart or enable any service.
# Running it changes which release future timer invocations use and is therefore an approval-gated
# production activation step, even though it is atomic and rollback-friendly.
set -Eeuo pipefail
umask 022

usage() {
  echo "usage: $0 SEALED_RELEASE_DIR VALIDATED_STACK_RELEASE_MANIFEST.json PRODUCTION-RULESET-EVIDENCE.json [STAGING-RULESET-EVIDENCE.json]" >&2
  exit 64
}

[ "$#" -ge 3 ] && [ "$#" -le 4 ] || usage
SOURCE=$1
STACK_MANIFEST=$2
PRODUCTION_RULESET_EVIDENCE=$3
STAGING_RULESET_EVIDENCE=${4-}
[ -d "$SOURCE" ] && [ -f "$STACK_MANIFEST" ] && [ ! -L "$STACK_MANIFEST" ] && \
  [ -f "$PRODUCTION_RULESET_EVIDENCE" ] && [ ! -L "$PRODUCTION_RULESET_EVIDENCE" ] \
  || usage
SOURCE=$(realpath -e -- "$SOURCE")
STACK_MANIFEST=$(realpath -e -- "$STACK_MANIFEST")
PRODUCTION_RULESET_EVIDENCE=$(realpath -e -- "$PRODUCTION_RULESET_EVIDENCE")
evidence_snapshot=$(mktemp -d /tmp/systema-install-evidence.XXXXXX)
trap 'rm -rf -- "$evidence_snapshot"' EXIT
cp --reflink=auto -- "$STACK_MANIFEST" "$evidence_snapshot/stack-release-manifest.json"
cp --reflink=auto -- "$PRODUCTION_RULESET_EVIDENCE" \
  "$evidence_snapshot/production-ruleset-authorization-evidence.json"
STACK_MANIFEST="$evidence_snapshot/stack-release-manifest.json"
PRODUCTION_RULESET_EVIDENCE="$evidence_snapshot/production-ruleset-authorization-evidence.json"
# shellcheck source=tools/ops/lib/release-gate.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/release-gate.sh"
# shellcheck source=tools/ops/lib/stack-release.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/stack-release.sh"
systema_validate_stack_manifest "$STACK_MANIFEST"
stack_scope=$(systema_stack_manifest_scope "$STACK_MANIFEST")
case "$stack_scope" in
  production)
    [ "$#" -eq 3 ] || { echo "BLOCKED: a production-scope stack manifest rejects staging evidence" >&2; usage; }
    ;;
  both)
    [ "$#" -eq 4 ] && [ -f "$STAGING_RULESET_EVIDENCE" ] && [ ! -L "$STAGING_RULESET_EVIDENCE" ] \
      || usage
    STAGING_RULESET_EVIDENCE=$(realpath -e -- "$STAGING_RULESET_EVIDENCE")
    cp --reflink=auto -- "$STAGING_RULESET_EVIDENCE" \
      "$evidence_snapshot/staging-ruleset-authorization-evidence.json"
    STAGING_RULESET_EVIDENCE="$evidence_snapshot/staging-ruleset-authorization-evidence.json"
    ;;
esac
for file in RELEASE.json RELEASE.runtime.sha256 RELEASE.image-source.sha256 RELEASE.sha256 .release-id; do
  [ -f "$SOURCE/$file" ] && [ ! -L "$SOURCE/$file" ] \
    || { echo "release evidence is missing or is a symlink: $file" >&2; exit 1; }
done
[ "$(wc -l <"$SOURCE/.release-id")" -eq 1 ] \
  || { echo "release id file must contain exactly one line" >&2; exit 1; }
IFS= read -r release_id <"$SOURCE/.release-id"
[[ "$release_id" =~ ^[0-9a-f]{64}$ ]] || { echo "release id is malformed" >&2; exit 1; }
[ "$(sha256sum "$SOURCE/RELEASE.sha256" | awk '{print $1}')" = "$release_id" ] \
  || { echo "release id does not bind the full manifest" >&2; exit 1; }
systema_verify_full_manifest "$SOURCE"
release_commit=$(jq -er '.gitCommit | select(test("^[0-9a-f]{40}$"))' "$SOURCE/RELEASE.json")
image_source_sha256=$(sha256sum "$SOURCE/RELEASE.image-source.sha256" | awk '{print $1}')
systema_validate_stack_constructum_release "$STACK_MANIFEST" "$release_id" \
  "$image_source_sha256" "$release_commit"
systema_validate_stack_ruleset_evidence "$STACK_MANIFEST" production "$PRODUCTION_RULESET_EVIDENCE"
if [ "$stack_scope" = both ]; then
  systema_validate_stack_ruleset_evidence "$STACK_MANIFEST" staging "$STAGING_RULESET_EVIDENCE"
fi

while IFS= read -r ruleset; do
  [ -d "$SOURCE/rulesets/$ruleset" ] && [ ! -L "$SOURCE/rulesets/$ruleset" ] && \
    [ -f "$SOURCE/rulesets/$ruleset/manifest.json" ] && [ ! -L "$SOURCE/rulesets/$ruleset/manifest.json" ] && \
    [ "$(jq -er '.rulesetHash' "$SOURCE/rulesets/$ruleset/manifest.json")" = "$ruleset" ] && \
    jq -e --arg hash "$ruleset" --arg path "rulesets/$ruleset" '
      [.artifacts[] | select(.rulesetHash == $hash and .path == $path)] | length == 1
    ' "$SOURCE/rulesets/index.json" >/dev/null \
    || { echo "stack release manifest selects absent or internally inconsistent retained ruleset $ruleset" >&2; exit 1; }
done < <(jq -er '.rulesets.requiredRetainedSha256[]' "$STACK_MANIFEST")

verify_distribution() {
  local label=$1 path=$2 digest=$3 actual listed unsafe
  [ "$path" = "/opt/systema/${label}s/$digest" ] && [ "$(realpath -e -- "$path" 2>/dev/null || true)" = "$path" ] && \
    [ -f "$path/FILES.sha256" ] && [ ! -L "$path/FILES.sha256" ] && \
    [ "$(sha256sum "$path/FILES.sha256" | awk '{print $1}')" = "$digest" ] \
    || { echo "$label distribution is not installed at its exact manifest digest" >&2; return 1; }
  [ -z "$(find -P "$path" -mindepth 1 ! -type d ! -type f -print -quit)" ] \
    || { echo "$label distribution contains a link or special file" >&2; return 1; }
  unsafe=$(find -P "$path" -xdev \( \( -type d -o -type f \) \( ! -uid 0 -o -perm /022 \) \) -print -quit)
  [ -z "$unsafe" ] || { echo "$label distribution is not root-owned and immutable: $unsafe" >&2; return 1; }
  systema_verify_manifest "$path" FILES.sha256 || return 1
  actual=$(cd "$path" && find -P . -type f ! -name FILES.sha256 -printf '%P\n' | LC_ALL=C sort)
  listed=$(while IFS= read -r line || [ -n "$line" ]; do printf '%s\n' "${line:66}"; done \
    <"$path/FILES.sha256" | LC_ALL=C sort)
  [ "$actual" = "$listed" ] || { echo "$label FILES.sha256 is not exhaustive" >&2; return 1; }
}
verifier_digest=$(jq -er '.verifier.distributionManifestSha256' "$STACK_MANIFEST")
verifier_root=$(jq -er '.verifier.installPath' "$STACK_MANIFEST")
lawbook_digest=$(jq -er '.lawbook.filesManifestSha256' "$STACK_MANIFEST")
lawbook_root=$(jq -er '.lawbook.installPath' "$STACK_MANIFEST")
verify_distribution verifier "$verifier_root" "$verifier_digest"
verify_distribution lawbook "$lawbook_root" "$lawbook_digest"

base=/opt/systema/releases/constructum
destination="$base/$release_id"
stack_id=$(sha256sum "$STACK_MANIFEST" | awk '{print $1}')
stack_base=/opt/systema/releases/stack
stack_destination="$stack_base/$stack_id"
stack_destination_manifest="$stack_destination/stack-release-manifest.json"
stack_destination_production_evidence="$stack_destination/production-ruleset-authorization-evidence.json"
if [ "$stack_scope" = both ]; then
  stack_destination_staging_evidence="$stack_destination/staging-ruleset-authorization-evidence.json"
fi
# shellcheck source=tools/ops/lib/service-identity.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/service-identity.sh"
incoming="$base/.incoming-$release_id-$$"
stack_incoming="$stack_base/.incoming-$stack_id-$$"
launcher_temp="/usr/local/libexec/.systema-release-exec.$$"
config_temp="/etc/systema/.release.conf.$$"

# Inspect the entire privileged mutation set before the first mkdir/copy/install. In particular,
# refuse compatibility symlinks at any ancestor or leaf instead of following them with sudo.
systema_preflight_service_path_topology "$base" /opt/systema/releases/constructum
systema_preflight_service_path_topology "$destination" "$destination"
systema_preflight_service_path_topology "$stack_base" /opt/systema/releases/stack
systema_preflight_service_path_topology "$stack_destination" "$stack_destination"
systema_preflight_privileged_path "$stack_destination_manifest" "$stack_destination_manifest" regular root
systema_preflight_privileged_path "$stack_destination_production_evidence" "$stack_destination_production_evidence" regular root
if [ "$stack_scope" = both ]; then
  systema_preflight_privileged_path "$stack_destination_staging_evidence" "$stack_destination_staging_evidence" regular root
fi
systema_preflight_service_path_topology /etc/systema /etc/systema
systema_preflight_service_path_topology /usr/local/libexec /usr/local/libexec
for path in /etc/systema/release.conf /etc/systema/release.conf.previous "$config_temp" \
  /usr/local/libexec/systema-release-exec "$launcher_temp"; do
  systema_preflight_privileged_path "$path" "$path" regular root
done
sudo test ! -e "$incoming" && ! sudo test -L "$incoming" \
  || { echo "BLOCKED: stale incoming release path exists: $incoming" >&2; exit 1; }
systema_preflight_service_path_topology "$incoming" "$incoming"
sudo test ! -e "$stack_incoming" && ! sudo test -L "$stack_incoming" \
  || { echo "BLOCKED: stale incoming stack release path exists: $stack_incoming" >&2; exit 1; }
systema_preflight_service_path_topology "$stack_incoming" "$stack_incoming"

systema_require_service_path_topology "$base" /opt/systema/releases/constructum
systema_require_service_path_topology "$stack_base" /opt/systema/releases/stack
sudo install -d -o root -g root -m 0755 "$base" "$stack_base" /etc/systema /usr/local/libexec
if sudo test -e "$stack_destination"; then
  expected_stack_roster=$(systema_stack_expected_install_roster "$STACK_MANIFEST")
  staging_evidence_matches=1
  if [ "$stack_scope" = both ]; then
    [ "$(sudo stat -c '%u:%a' "$stack_destination_staging_evidence")" = 0:444 ] && \
      [ "$(sudo sha256sum "$stack_destination_staging_evidence" | awk '{print $1}')" = \
        "$(jq -er '.tiers.staging.rulesetAuthorization.evidenceSha256' "$STACK_MANIFEST")" ] \
      || staging_evidence_matches=0
  fi
  [ "$(sudo find -P "$stack_destination" -mindepth 1 -maxdepth 1 -printf '%f\n' | LC_ALL=C sort)" = "$expected_stack_roster" ] && \
    [ "$(sudo stat -c '%u:%a' "$stack_destination")" = 0:555 ] && \
    [ "$(sudo stat -c '%u:%a' "$stack_destination_manifest")" = 0:444 ] && \
    [ "$(sudo stat -c '%u:%a' "$stack_destination_production_evidence")" = 0:444 ] && \
    [ "$(sudo sha256sum "$stack_destination_manifest" | awk '{print $1}')" = "$stack_id" ] && \
    [ "$(sudo sha256sum "$stack_destination_production_evidence" | awk '{print $1}')" = \
      "$(jq -er '.tiers.production.rulesetAuthorization.evidenceSha256' "$STACK_MANIFEST")" ] && \
    [ "$staging_evidence_matches" -eq 1 ] \
    || { echo "BLOCKED: existing stack release leaf does not match the selected manifest" >&2; exit 1; }
else
  sudo install -d -o root -g root -m 0755 "$stack_incoming"
  sudo install -o root -g root -m 0444 "$STACK_MANIFEST" "$stack_incoming/stack-release-manifest.json"
  sudo install -o root -g root -m 0444 "$PRODUCTION_RULESET_EVIDENCE" \
    "$stack_incoming/production-ruleset-authorization-evidence.json"
  if [ "$stack_scope" = both ]; then
    sudo install -o root -g root -m 0444 "$STAGING_RULESET_EVIDENCE" \
      "$stack_incoming/staging-ruleset-authorization-evidence.json"
  fi
  [ "$(sudo sha256sum "$stack_incoming/stack-release-manifest.json" | awk '{print $1}')" = "$stack_id" ] \
    || { echo "BLOCKED: installed stack manifest digest changed" >&2; exit 1; }
  [ "$(sudo sha256sum "$stack_incoming/production-ruleset-authorization-evidence.json" | awk '{print $1}')" = \
    "$(jq -er '.tiers.production.rulesetAuthorization.evidenceSha256' "$STACK_MANIFEST")" ] \
    || { echo "BLOCKED: installed production ruleset evidence digest changed" >&2; exit 1; }
  if [ "$stack_scope" = both ]; then
    [ "$(sudo sha256sum "$stack_incoming/staging-ruleset-authorization-evidence.json" | awk '{print $1}')" = \
      "$(jq -er '.tiers.staging.rulesetAuthorization.evidenceSha256' "$STACK_MANIFEST")" ] \
      || { echo "BLOCKED: installed staging ruleset evidence digest changed" >&2; exit 1; }
  fi
  sudo chmod 0555 "$stack_incoming"
  sudo mv -- "$stack_incoming" "$stack_destination"
fi
if sudo test -e "$destination"; then
  SYSTEMA_RELEASE_ROOT="$destination" SYSTEMA_RELEASE_ID="$release_id" \
    sudo --preserve-env=SYSTEMA_RELEASE_ROOT,SYSTEMA_RELEASE_ID \
      "$destination/tools/ops/verify-release.sh" "$destination" --full
else
  sudo install -d -o root -g root -m 0755 "$incoming"
  sudo cp -a --no-preserve=ownership -- "$SOURCE/." "$incoming/"
  sudo chown -R root:root "$incoming"
  sudo find "$incoming" -xdev -type d -exec chmod go-w {} +
  sudo find "$incoming" -xdev -type f -exec chmod go-w {} +
  SYSTEMA_RELEASE_ROOT="$incoming" SYSTEMA_RELEASE_ID="$release_id" \
    sudo --preserve-env=SYSTEMA_RELEASE_ROOT,SYSTEMA_RELEASE_ID \
      "$incoming/tools/ops/verify-release.sh" "$incoming" --full
  sudo mv -- "$incoming" "$destination"
fi

config=$(mktemp /tmp/systema-release-conf.XXXXXX)
printf 'SYSTEMA_RELEASE_ROOT=%s\nSYSTEMA_RELEASE_ID=%s\nSYSTEMA_STACK_RELEASE_ROOT=%s\nSYSTEMA_STACK_RELEASE_ID=%s\n' \
  "$destination" "$release_id" "$stack_destination" "$stack_id" >"$config"
if sudo test -f /etc/systema/release.conf; then
  sudo cp -p /etc/systema/release.conf /etc/systema/release.conf.previous
fi
# Install the stable launcher first, then atomically switch the four-line data file.
# A crash can therefore leave the old selection or the new one, never a truncated hybrid.
sudo install -o root -g root -m 0755 "$destination/tools/ops/systema-release-exec.sh" "$launcher_temp"
sudo mv -f -- "$launcher_temp" /usr/local/libexec/systema-release-exec
sudo install -o root -g root -m 0644 "$config" "$config_temp"
sudo mv -f -- "$config_temp" /etc/systema/release.conf
rm -f -- "$config"
printf 'Selected Constructum release %s under stack manifest %s. No service was restarted or enabled.\n' \
  "$release_id" "$stack_id"
