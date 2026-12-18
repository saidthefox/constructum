#!/usr/bin/env bash
# Prepare or activate a content-addressed production witness bundle for one macOS account.
# `prepare` installs immutable candidate bytes without selecting or running them. `activate`
# selects one reviewed digest and only then replaces/restarts the stable LaunchAgent entry point.
#
# SYSTEMA_MAC_WITNESS_LAUNCH=daemon (2026-10-06): the witness runs under its own hidden macOS account
# (systema-witness) as a system LaunchDaemon with UserName, not as a LaunchAgent in an operator's GUI
# session. Then activation only installs the bundle and moves the selector; the daemon picks the new
# selection on its next scheduled run, so a release needs no Mac password. The daemon plist itself is
# rendered beside the state for review and installed by root once (or again if it ever changes): the
# activation reports whether /Library/LaunchDaemons already holds exactly the rendered plist.
set -Eeuo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
# shellcheck source=tools/ops/lib/release-gate.sh
. "$ROOT/tools/ops/lib/release-gate.sh"
systema_require_immutable_release "$ROOT"

ACTION=${1:-}
EXPECTED_BUNDLE=${2:-}
MAC_HOST=${MAC_HOST:-<operator>@<mac-mini>}
SOURCE_HOST=${SOURCE_HOST:-<operator>@<record-host>}
SIGNATURE_UPLOAD_HOST=${SYSTEMA_SIGNATURE_UPLOAD_HOST:-systema-forge-cosigner-upload@<record-host>}
LABEL=website.quartermachines.systema-prod-witness
LAUNCH_MODE=${SYSTEMA_MAC_WITNESS_LAUNCH:-agent}

fail() { printf 'BLOCKED: %s\n' "$*" >&2; exit 1; }
usage() {
  printf 'usage: %s prepare\n' "$0" >&2
  printf '       CONFIRM_MAC_PROD_WITNESS_ACTIVATION=select-reviewed-content-addressed-bundle %s activate BUNDLE_SHA256\n' "$0" >&2
  exit 1
}
simple_ssh_target() { [[ "$1" =~ ^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+$ ]]; }
case "$LAUNCH_MODE" in
  agent) ;;
  daemon) [ "${MAC_HOST%%@*}" = systema-witness ] || fail "daemon mode runs only as the dedicated systema-witness account" ;;
  *) fail "SYSTEMA_MAC_WITNESS_LAUNCH must be agent or daemon" ;;
esac

case "$ACTION" in
  prepare) [ "$#" -eq 1 ] || usage ;;
  activate)
    [ "$#" -eq 2 ] && [[ "$EXPECTED_BUNDLE" =~ ^[0-9a-f]{64}$ ]] || usage
    [ "${CONFIRM_MAC_PROD_WITNESS_ACTIVATION:-}" = select-reviewed-content-addressed-bundle ] \
      || fail "set CONFIRM_MAC_PROD_WITNESS_ACTIVATION=select-reviewed-content-addressed-bundle"
    ;;
  *) usage ;;
esac
case "$MAC_HOST" in *'<'*|'') fail "set MAC_HOST to the rendered Mac operator host" ;; esac
simple_ssh_target "$MAC_HOST" || fail "MAC_HOST must be one simple user@host target"
[ "${MAC_HOST%%@*}" != root ] || fail "Mac LaunchAgent installation must use a non-root account"

mac_home=$(ssh -o BatchMode=yes -o ConnectTimeout=10 "$MAC_HOST" 'printf %s "$HOME"') \
  || fail "Mac Mini is unavailable over key-based SSH"
mac_uid=$(ssh -o BatchMode=yes "$MAC_HOST" 'id -u') || fail "could not read the Mac user id"
[[ "$mac_home" =~ ^/Users/[A-Za-z0-9._-]+$ ]] \
  || fail "Mac account home must be one canonical /Users leaf"
[[ "$mac_uid" =~ ^[1-9][0-9]*$ ]] || fail "Mac account uid is malformed"

render=$(mktemp -d /tmp/systema-mac-witness.XXXXXX)
remote_archive=
cleanup() {
  rm -rf -- "$render"
  if [ -n "$remote_archive" ] && [[ "$remote_archive" =~ ^/tmp/systema-mac-witness\.[A-Za-z0-9]+$ ]]; then
    ssh -o BatchMode=yes "$MAC_HOST" "test ! -L '$remote_archive' && rm -f -- '$remote_archive'" \
      >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT HUP INT TERM

new_remote_archive() {
  remote_archive=$(ssh -o BatchMode=yes "$MAC_HOST" \
    'umask 077; mktemp /tmp/systema-mac-witness.XXXXXXXX') \
    || fail "could not allocate a remote candidate archive"
  [[ "$remote_archive" =~ ^/tmp/systema-mac-witness\.[A-Za-z0-9]+$ ]] \
    || fail "remote candidate archive path is malformed"
  ssh -o BatchMode=yes "$MAC_HOST" \
    "test -f '$remote_archive' && test ! -L '$remote_archive'" \
    || fail "remote candidate archive is not a fresh regular file"
}

upload_tree() {
  local directory=${1:?directory is required}
  new_remote_archive
  tar -C "$directory" -cf - . | ssh -o BatchMode=yes "$MAC_HOST" \
    "test -f '$remote_archive' && test ! -L '$remote_archive' && cat >'$remote_archive'" \
    || fail "could not transfer the Mac witness candidate"
}

if [ "$ACTION" = prepare ]; then
  payload="$render/payload"
  mkdir -p "$payload/bin" "$payload/code"
  cp "$ROOT/tools/ops/mac/forge-v3-witness-prod" "$payload/bin/systema-prod-witness"
  cp "$ROOT/tools/ops/mac/forge-v3-sign-prod" "$payload/bin/systema-prod-witness-sign"
  cp "$ROOT/tools/ops/mac/forge-v3-provision-prod-verifier" \
    "$payload/bin/systema-prod-witness-provision-verifier"
  cp "$ROOT/.release-id" "$payload/code/.release-id"
  (
    cd "$ROOT"
    rsync -aR \
      ./tools/forge-v3-witness.ts \
      ./tools/forge-v3-attest.ts \
      ./src/core \
      ./src/projector/coin-assay.ts \
      ./src/projector/ingot-manifest-profiles.ts \
      ./src/record/codec.ts \
      ./src/record/store.ts \
      ./src/verifier/mixed-record.ts \
      ./src/verifier/ruleset-resolver.ts \
      ./src/verifier/transition-compatibility.ts \
      ./src/verifier/v1-compatibility.ts \
      ./src/verifier/witness-continuity.ts \
      ./contracts/tools/forge-v3-proof.mjs \
      ./records/systema-bedrock-provenance-v1.json \
      ./rulesets \
      ./tsconfig.json \
      "$payload/code/"
  )
  cp "$ROOT/tools/ops/mac/witness-runtime/package.json" "$payload/code/package.json"
  cp "$ROOT/tools/ops/mac/witness-runtime/package-lock.json" "$payload/code/package-lock.json"
  cp "$ROOT/LICENSE" "$payload/code/LICENSE"
  [ -z "$(find -P "$payload" -type l -print -quit)" ] \
    || fail "Mac witness source payload contains a symbolic link"
  [ -z "$(find -P "$payload" ! -type f ! -type d -print -quit)" ] \
    || fail "Mac witness source payload contains an unsupported file type"
  while IFS= read -r -d '' path; do
    relative=${path#"$payload"/}
    [[ "$relative" != *$'\r'* && "$relative" != *$'\n'* && "$relative" != *'\\'* ]] \
      || fail "Mac witness source payload contains an unsupported filename"
  done < <(find -P "$payload" -mindepth 1 -print0)

  upload_tree "$payload"
  token=${remote_archive#/tmp/}
  bundle_id=$(ssh -o BatchMode=yes "$MAC_HOST" /bin/bash -s -- "$token" <<'REMOTE_PREPARE'
set -Eeuo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
token=${1:?archive token is required}
[[ "$token" =~ ^systema-mac-witness\.[A-Za-z0-9]+$ ]] || { printf 'malformed archive token\n' >&2; exit 1; }
archive="/tmp/$token"
state="$HOME/Library/Application Support/SystemaWitness"
releases="$state/releases"
incoming="$releases/.incoming-$token"
work=$(mktemp -d /tmp/systema-mac-bundle.XXXXXX)
cleanup() {
  rm -f -- "$archive" "$work/paths" "$work/actual" "$work/listed"
  rmdir -- "$work" 2>/dev/null || true
  if [ -n "${incoming:-}" ] && [ -d "$incoming" ] && [ ! -L "$incoming" ]; then
    chmod -R u+w "$incoming" 2>/dev/null || true
    rm -rf -- "$incoming"
  fi
}
trap cleanup EXIT HUP INT TERM
[ -f "$archive" ] && [ ! -L "$archive" ] || { printf 'candidate archive is absent or linked\n' >&2; exit 1; }
for path in "$HOME/Library" "$HOME/Library/Application Support" "$state" "$releases"; do
  [ ! -L "$path" ] || { printf 'Mac witness state path contains a symbolic link: %s\n' "$path" >&2; exit 1; }
  [ ! -e "$path" ] || [ -d "$path" ] || { printf 'Mac witness state path is not a directory: %s\n' "$path" >&2; exit 1; }
done
mkdir -p "$releases"
chmod 0700 "$state" "$releases"
[ ! -e "$incoming" ] && [ ! -L "$incoming" ] || { printf 'candidate staging leaf already exists\n' >&2; exit 1; }
mkdir -m 0700 "$incoming"
tar -xf "$archive" -C "$incoming"
rm -f -- "$archive"
[ -z "$(find -P "$incoming" -type l -print -quit)" ] \
  || { printf 'candidate archive contains a symbolic link\n' >&2; exit 1; }
[ -z "$(find -P "$incoming" ! -type f ! -type d -print -quit)" ] \
  || { printf 'candidate archive contains an unsupported file type\n' >&2; exit 1; }

node_path=$(command -v node)
npm_path=$(command -v npm)
case "$node_path" in /opt/homebrew/bin/node|/usr/local/bin/node) ;; *) printf 'unsupported Node interpreter: %s\n' "$node_path" >&2; exit 1 ;; esac
case "$npm_path" in /opt/homebrew/bin/npm|/usr/local/bin/npm) ;; *) printf 'unsupported npm executable: %s\n' "$npm_path" >&2; exit 1 ;; esac
(cd "$incoming/code" && "$npm_path" ci --omit=dev --ignore-scripts --no-audit --no-fund >&2)
rm -rf -- "$incoming/code/node_modules/.bin"
[ -x "$node_path" ] || { printf 'Node interpreter is not executable\n' >&2; exit 1; }
printf '%s\n' "$node_path" >"$incoming/HOST-NODE.path"
shasum -a 256 "$node_path" | awk '{print $1}' >"$incoming/HOST-NODE.sha256"

: >"$work/paths"
while IFS= read -r -d '' relative; do
  path=${relative#./}
  case "$path" in /*|.|..|./*|../*|*//*|*/./*|*/.|*/../*|*/..) printf 'unsafe candidate path: %s\n' "$path" >&2; exit 1 ;; esac
  [[ "$path" != *$'\r'* && "$path" != *$'\n'* && "$path" != *'\\'* ]] \
    || { printf 'unsupported candidate filename\n' >&2; exit 1; }
  printf '%s\n' "$path" >>"$work/paths"
done < <(cd "$incoming" && find -P . -type f ! -path './FILES.sha256' -print0)
[ -s "$work/paths" ] || { printf 'candidate payload is empty\n' >&2; exit 1; }
LC_ALL=C sort -o "$work/paths" "$work/paths"
: >"$incoming/FILES.sha256"
while IFS= read -r path; do
  hash=$(cd "$incoming" && shasum -a 256 "$path" | awk '{print $1}')
  printf '%s  %s\n' "$hash" "$path" >>"$incoming/FILES.sha256"
done <"$work/paths"
bundle_id=$(shasum -a 256 "$incoming/FILES.sha256" | awk '{print $1}')
[[ "$bundle_id" =~ ^[0-9a-f]{64}$ ]] || { printf 'candidate manifest digest is malformed\n' >&2; exit 1; }

chmod 0555 "$incoming/bin/systema-prod-witness" "$incoming/bin/systema-prod-witness-sign" \
  "$incoming/bin/systema-prod-witness-provision-verifier"
# Preserve only executable bits already installed by the reviewed payload/npm package (notably
# esbuild's platform binary); remove every write bit without breaking the locked runtime.
find -P "$incoming" -type f ! -perm -100 -exec chmod 0444 {} +
find -P "$incoming" -type f -perm -100 -exec chmod 0555 {} +
find -P "$incoming" -type d -exec chmod 0555 {} +
[ -z "$(find -P "$incoming" -type l -print -quit)" ] \
  || { printf 'installed candidate contains a symbolic link\n' >&2; exit 1; }
[ -z "$(find -P "$incoming" -type f -links +1 -print -quit)" ] \
  || { printf 'installed candidate contains a multiply linked file\n' >&2; exit 1; }
(cd "$incoming" && shasum -a 256 -c FILES.sha256 >/dev/null) \
  || { printf 'installed candidate bytes do not match its manifest\n' >&2; exit 1; }
(cd "$incoming" && find -P . -type f ! -path './FILES.sha256' -print | sed 's#^\./##' | LC_ALL=C sort) >"$work/actual"
cut -c67- "$incoming/FILES.sha256" >"$work/listed"
cmp -s -- "$work/actual" "$work/listed" \
  || { printf 'installed candidate manifest is not exhaustive\n' >&2; exit 1; }

final="$releases/$bundle_id"
[ ! -L "$final" ] || { printf 'content-addressed destination is a symbolic link\n' >&2; exit 1; }
  if [ -e "$final" ]; then
  [ -d "$final" ] || { printf 'content-addressed destination is not a directory\n' >&2; exit 1; }
  [ "$(shasum -a 256 "$final/FILES.sha256" | awk '{print $1}')" = "$bundle_id" ] \
    || { printf 'existing content-addressed bundle has different evidence\n' >&2; exit 1; }
  [ -z "$(find -P "$final" -type l -print -quit)" ] && \
    [ -z "$(find -P "$final" -type f -links +1 -print -quit)" ] && \
    [ -z "$(find -P "$final" \( -type f -o -type d \) \( -perm -200 -o -perm -020 -o -perm -002 \) -print -quit)" ] \
    || { printf 'existing content-addressed bundle is linked or writable\n' >&2; exit 1; }
  (cd "$final" && shasum -a 256 -c FILES.sha256 >/dev/null) \
    || { printf 'existing content-addressed bundle does not match its manifest\n' >&2; exit 1; }
  (cd "$final" && find -P . -type f ! -path './FILES.sha256' -print | sed 's#^\./##' | LC_ALL=C sort) >"$work/actual"
  cut -c67- "$final/FILES.sha256" >"$work/listed"
  cmp -s -- "$work/actual" "$work/listed" \
    || { printf 'existing content-addressed bundle manifest is not exhaustive\n' >&2; exit 1; }
  chmod -R u+w "$incoming"
  rm -rf -- "$incoming"
  incoming=
else
  mv -- "$incoming" "$final"
  incoming=
fi
printf '%s\n' "$bundle_id"
REMOTE_PREPARE
  ) || fail "Mac witness candidate preparation failed"
  [[ "$bundle_id" =~ ^[0-9a-f]{64}$ ]] || fail "Mac witness candidate returned a malformed digest"
  remote_archive=
  printf 'Prepared Mac witness bundle %s without selecting or starting it.\n' "$bundle_id"
  printf 'Review and record that digest before running the explicit activate step.\n'
  exit 0
fi

case "$SOURCE_HOST:$SIGNATURE_UPLOAD_HOST" in *'<'*|'') fail "render SOURCE_HOST and SYSTEMA_SIGNATURE_UPLOAD_HOST" ;; esac
simple_ssh_target "$SOURCE_HOST" || fail "SOURCE_HOST must be one simple user@host target"
[ "${SOURCE_HOST%%@*}" != root ] || fail "production record sync must use a narrow non-root reader"
simple_ssh_target "$SIGNATURE_UPLOAD_HOST" || fail "SYSTEMA_SIGNATURE_UPLOAD_HOST must be one simple user@host target"
[[ "$SIGNATURE_UPLOAD_HOST" =~ ^systema-forge-cosigner-upload@ ]] \
  || fail "signature upload must use the fixed systema-forge-cosigner-upload principal"

ssh -o BatchMode=yes "$MAC_HOST" /bin/bash -s -- "$SOURCE_HOST" <<'REMOTE_PREFLIGHT' \
  || fail "Mac production record read capability is not provisioned"
set -Eeuo pipefail
source_host=${1:?source host is required}
ssh -o BatchMode=yes -o ConnectTimeout=10 "$source_host" \
  'test -r /var/lib/systema/records/prod/events.jsonl -a -r /var/lib/systema/records/prod/genesis-state.json -a -r /var/lib/systema/witness/prod/deployment-v3.json' \
  || { printf 'Mac cannot read the exact production witness inputs\n' >&2; exit 1; }
REMOTE_PREFLIGHT

activation="$render/activation"
mkdir -p "$activation"
cp "$ROOT/tools/ops/mac/systema-prod-witness-launcher" "$activation/systema-prod-witness-launcher"
sed \
  -e "s|__MAC_HOME__|$mac_home|g" \
  -e "s|__SOURCE_HOST__|$SOURCE_HOST|g" \
  -e "s|__SIGNATURE_UPLOAD_HOST__|$SIGNATURE_UPLOAD_HOST|g" \
  "$ROOT/tools/ops/mac/$LABEL.plist" >"$activation/$LABEL.plist"
if [ "$LAUNCH_MODE" = daemon ]; then
  # A system daemon names the account it runs as; everything else is the same rendered job.
  sed -i "s|^  <string>$LABEL</string>\$|  <string>$LABEL</string>\n  <key>UserName</key>\n  <string>${MAC_HOST%%@*}</string>|" "$activation/$LABEL.plist"
  grep -q '<key>UserName</key>' "$activation/$LABEL.plist" || fail "daemon plist did not gain its UserName"
fi
(cd "$activation" && sha256sum systema-prod-witness-launcher "$LABEL.plist" >ACTIVATION.sha256)
activation_digest=$(sha256sum "$activation/ACTIVATION.sha256" | awk '{print $1}')
upload_tree "$activation"
token=${remote_archive#/tmp/}
activation_result=$(ssh -o BatchMode=yes "$MAC_HOST" /bin/bash -s -- \
  "$token" "$EXPECTED_BUNDLE" "$mac_uid" "$LABEL" "$activation_digest" "$LAUNCH_MODE" <<'REMOTE_ACTIVATE'
set -Eeuo pipefail
token=${1:?archive token is required}
expected=${2:?reviewed bundle id is required}
expected_uid=${3:?Mac uid is required}
label=${4:?LaunchAgent label is required}
activation_digest=${5:?activation manifest digest is required}
launch_mode=${6:?launch mode is required}
case "$launch_mode" in agent|daemon) ;; *) printf 'unexpected launch mode\n' >&2; exit 1 ;; esac
[[ "$token" =~ ^systema-mac-witness\.[A-Za-z0-9]+$ ]] || { printf 'malformed archive token\n' >&2; exit 1; }
[[ "$expected" =~ ^[0-9a-f]{64}$ ]] || { printf 'malformed reviewed bundle id\n' >&2; exit 1; }
[[ "$expected_uid" =~ ^[1-9][0-9]*$ ]] && [ "$(id -u)" = "$expected_uid" ] \
  || { printf 'Mac activation account changed after preflight\n' >&2; exit 1; }
[ "$label" = website.quartermachines.systema-prod-witness ] \
  || { printf 'unexpected LaunchAgent label\n' >&2; exit 1; }
[[ "$activation_digest" =~ ^[0-9a-f]{64}$ ]] \
  || { printf 'malformed activation manifest digest\n' >&2; exit 1; }
archive="/tmp/$token"
state="$HOME/Library/Application Support/SystemaWitness"
releases="$state/releases"
selector="$state/selected-release"
bin="$HOME/.local/bin"
agents="$HOME/Library/LaunchAgents"
plist="$agents/$label.plist"
work=$(mktemp -d /tmp/systema-mac-activation.XXXXXX)
cleanup() { rm -f -- "$archive"; rm -rf -- "$work"; }
trap cleanup EXIT HUP INT TERM
[ -f "$archive" ] && [ ! -L "$archive" ] || { printf 'activation archive is absent or linked\n' >&2; exit 1; }
for path in "$HOME/Library" "$HOME/Library/Application Support" "$state" "$releases" "$HOME/.local" "$bin" "$agents"; do
  [ ! -L "$path" ] || { printf 'activation path contains a symbolic link: %s\n' "$path" >&2; exit 1; }
  [ ! -e "$path" ] || [ -d "$path" ] || { printf 'activation path is not a directory: %s\n' "$path" >&2; exit 1; }
done
for leaf in "$selector" "$plist" "$bin/systema-prod-witness" "$bin/systema-prod-witness-sign" \
  "$bin/systema-prod-witness-provision-verifier"; do
  [ ! -L "$leaf" ] || { printf 'activation leaf is a symbolic link: %s\n' "$leaf" >&2; exit 1; }
  [ ! -e "$leaf" ] || [ -f "$leaf" ] || { printf 'activation leaf is not regular: %s\n' "$leaf" >&2; exit 1; }
done
mkdir -p "$bin" "$agents"
chmod 0700 "$state" "$releases"
tar -xf "$archive" -C "$work"
rm -f -- "$archive"
[ -f "$work/systema-prod-witness-launcher" ] && [ ! -L "$work/systema-prod-witness-launcher" ] && \
  [ -f "$work/$label.plist" ] && [ ! -L "$work/$label.plist" ] && \
  [ -f "$work/ACTIVATION.sha256" ] && [ ! -L "$work/ACTIVATION.sha256" ] \
  || { printf 'activation payload is incomplete or linked\n' >&2; exit 1; }
[ -z "$(find -P "$work" ! -type f ! -type d -print -quit)" ] \
  || { printf 'activation payload contains an unsupported file type\n' >&2; exit 1; }
[ "$(cd "$work" && find -P . -mindepth 1 -print | sed 's#^\./##' | LC_ALL=C sort | tr '\n' ' ')" = \
  "ACTIVATION.sha256 systema-prod-witness-launcher $label.plist " ] \
  || { printf 'activation payload inventory is not exact\n' >&2; exit 1; }
[ "$(shasum -a 256 "$work/ACTIVATION.sha256" | awk '{print $1}')" = "$activation_digest" ] && \
  (cd "$work" && shasum -a 256 -c ACTIVATION.sha256 >/dev/null) \
  || { printf 'activation payload differs from the reviewed immutable release\n' >&2; exit 1; }
chmod 0555 "$work/systema-prod-witness-launcher"
chmod 0444 "$work/$label.plist"
verified=$(SYSTEMA_MAC_WITNESS_ROOT="$state" SYSTEMA_MAC_VERIFY_ONLY=1 \
  SYSTEMA_MAC_VERIFY_BUNDLE_ID="$expected" "$work/systema-prod-witness-launcher") \
  || { printf 'reviewed Mac witness bundle did not pass exhaustive verification\n' >&2; exit 1; }
[ "$verified" = "$expected" ] || { printf 'bundle verifier returned a different digest\n' >&2; exit 1; }
plutil -lint "$work/$label.plist" >/dev/null \
  || { printf 'rendered LaunchAgent plist is invalid\n' >&2; exit 1; }

previous=none
if [ -f "$selector" ]; then
  IFS= read -r previous <"$selector" || true
  [[ "$previous" =~ ^[0-9a-f]{64}$ ]] || { printf 'existing release selector is malformed\n' >&2; exit 1; }
fi
for name in systema-prod-witness systema-prod-witness-sign systema-prod-witness-provision-verifier; do
  temp="$bin/.$name.$token"
  [ ! -e "$temp" ] && [ ! -L "$temp" ] || { printf 'launcher temporary leaf exists\n' >&2; exit 1; }
  install -m 0555 "$work/systema-prod-witness-launcher" "$temp"
  mv -f -- "$temp" "$bin/$name"
done
plist_temp="$agents/.$label.$token.plist"
[ ! -e "$plist_temp" ] && [ ! -L "$plist_temp" ] || { printf 'plist temporary leaf exists\n' >&2; exit 1; }
if [ "$launch_mode" = agent ]; then
  install -m 0444 "$work/$label.plist" "$plist_temp"
  mv -f -- "$plist_temp" "$plist"
else
  # Rendered for root's one-time install; never loaded from here.
  install -m 0444 "$work/$label.plist" "$state/.$label.daemon.plist.$token"
  mv -f -- "$state/.$label.daemon.plist.$token" "$state/$label.daemon.plist"
fi
selector_temp="$state/.selected-release.$token"
[ ! -e "$selector_temp" ] && [ ! -L "$selector_temp" ] || { printf 'selector temporary leaf exists\n' >&2; exit 1; }
printf '%s\n' "$expected" >"$selector_temp"
chmod 0444 "$selector_temp"
mv -f -- "$selector_temp" "$selector"

if [ "$launch_mode" = agent ]; then
  launchctl bootout "gui/$expected_uid" "$plist" >/dev/null 2>&1 || true
  launchctl bootstrap "gui/$expected_uid" "$plist"
  launchctl enable "gui/$expected_uid/$label"
  launchctl kickstart -k "gui/$expected_uid/$label"
  daemon=n/a
elif cmp -s "$state/$label.daemon.plist" "/Library/LaunchDaemons/$label.plist"; then
  daemon=current   # the installed daemon runs the new selection on its next scheduled run
else
  daemon=needs-root-install
fi
printf '%s %s %s\n' "$expected" "$previous" "$daemon"
REMOTE_ACTIVATE
) || fail "reviewed Mac witness activation failed"
remote_archive=
read -r activated previous daemon <<<"$activation_result"
[ "$activated" = "$EXPECTED_BUNDLE" ] || fail "Mac activation returned a different bundle id"
printf 'Activated reviewed Mac witness bundle %s for %s.\n' "$activated" "$MAC_HOST"
case "$daemon" in
  current) printf 'The system daemon is current; it runs this bundle at its next scheduled run (within 15 minutes).\n' ;;
  needs-root-install)
    printf 'The system daemon is absent or differs from the reviewed plist. On the Mac, as an administrator:\n' >&2
    printf '  sudo install -m 0644 -o root -g wheel "%s/Library/Application Support/SystemaWitness/%s.daemon.plist" /Library/LaunchDaemons/%s.plist\n' "$mac_home" "$LABEL" "$LABEL" >&2
    printf '  sudo launchctl bootout system/%s 2>/dev/null; sudo launchctl bootstrap system /Library/LaunchDaemons/%s.plist\n' "$LABEL" "$LABEL" >&2 ;;
esac
printf 'Previous selector: %s. Roll back by reviewing and activating that exact digest.\n' "$previous"
printf 'Status: %s/Library/Application Support/SystemaWitness/status.json\n' "$mac_home"
