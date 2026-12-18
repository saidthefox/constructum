#!/usr/bin/env bash
# Stable, root-installed launcher. It reads data, never shell code, from the activation file.
set -euo pipefail

CONFIG=${SYSTEMA_RELEASE_CONFIG:-/etc/systema/release.conf}
[ "${NODE_ENV:-}" = test ] && [ "${SYSTEMA_RELEASE_TEST_MODE:-}" = 1 ] && [[ "$CONFIG" == /tmp/* ]] \
  && test_config=1 || test_config=0
if [ "$test_config" -ne 1 ]; then
  [ "$CONFIG" = /etc/systema/release.conf ] \
    || { echo "BLOCKED: release activation path must be /etc/systema/release.conf" >&2; exit 1; }
  [ -f "$CONFIG" ] && [ ! -L "$CONFIG" ] \
    || { echo "BLOCKED: release activation file is absent, linked, or not regular" >&2; exit 1; }
  [ "$(stat -c '%u:%a' "$CONFIG")" = 0:644 ] \
    || { echo "BLOCKED: release activation file must be root-owned mode 0644" >&2; exit 1; }
fi
[ -r "$CONFIG" ] || { echo "BLOCKED: release activation file is unreadable: $CONFIG" >&2; exit 1; }

read_value() {
  local key=$1
  awk -F= -v key="$key" '$1 == key { if (seen++) exit 2; print substr($0, index($0, "=") + 1) }' "$CONFIG"
}
SYSTEMA_RELEASE_ROOT=$(read_value SYSTEMA_RELEASE_ROOT)
SYSTEMA_RELEASE_ID=$(read_value SYSTEMA_RELEASE_ID)
SYSTEMA_STACK_RELEASE_ROOT=$(read_value SYSTEMA_STACK_RELEASE_ROOT)
SYSTEMA_STACK_RELEASE_ID=$(read_value SYSTEMA_STACK_RELEASE_ID)
export SYSTEMA_RELEASE_ROOT SYSTEMA_RELEASE_ID SYSTEMA_STACK_RELEASE_ROOT SYSTEMA_STACK_RELEASE_ID
[[ "$SYSTEMA_RELEASE_ID" =~ ^[0-9a-f]{64}$ ]] || { echo "BLOCKED: invalid release id" >&2; exit 1; }
[[ "$SYSTEMA_STACK_RELEASE_ID" =~ ^[0-9a-f]{64}$ ]] \
  || { echo "BLOCKED: invalid stack release id" >&2; exit 1; }

[ "$(wc -l <"$CONFIG")" -eq 4 ] &&
  [ "$(grep -Ec '^(SYSTEMA_RELEASE_ROOT|SYSTEMA_RELEASE_ID|SYSTEMA_STACK_RELEASE_ROOT|SYSTEMA_STACK_RELEASE_ID)=' "$CONFIG")" -eq 4 ] \
  || { echo "BLOCKED: activation file must contain exactly the four release selection fields" >&2; exit 1; }

resolved=$(realpath -e -- "$SYSTEMA_RELEASE_ROOT" 2>/dev/null) \
  || { echo "BLOCKED: configured release root is unreadable" >&2; exit 1; }
if ! { [ "${NODE_ENV:-}" = test ] && [ "${SYSTEMA_RELEASE_TEST_MODE:-}" = 1 ] && [[ "$resolved" == /tmp/* ]]; }; then
  expected="/opt/systema/releases/constructum/$SYSTEMA_RELEASE_ID"
  [ "$SYSTEMA_RELEASE_ROOT" = "$expected" ] && [ "$resolved" = "$expected" ] \
    || { echo "BLOCKED: release root is not the exact content-addressed Constructum leaf" >&2; exit 1; }
fi

stack_resolved=$(realpath -e -- "$SYSTEMA_STACK_RELEASE_ROOT" 2>/dev/null) \
  || { echo "BLOCKED: configured stack release root is unreadable" >&2; exit 1; }
if ! { [ "${NODE_ENV:-}" = test ] && [ "${SYSTEMA_RELEASE_TEST_MODE:-}" = 1 ] && [[ "$stack_resolved" == /tmp/* ]]; }; then
  stack_expected="/opt/systema/releases/stack/$SYSTEMA_STACK_RELEASE_ID"
  [ "$SYSTEMA_STACK_RELEASE_ROOT" = "$stack_expected" ] && [ "$stack_resolved" = "$stack_expected" ] \
    || { echo "BLOCKED: stack root is not the exact content-addressed stack leaf" >&2; exit 1; }
  [ "$(stat -c '%u:%a' "$stack_resolved")" = 0:555 ] \
    || { echo "BLOCKED: stack release leaf must be root-owned mode 0555" >&2; exit 1; }
fi
stack_manifest="$stack_resolved/stack-release-manifest.json"
[ -f "$stack_manifest" ] && [ ! -L "$stack_manifest" ] \
  || { echo "BLOCKED: selected stack manifest is absent, linked, or not regular" >&2; exit 1; }
if [ "$test_config" -ne 1 ]; then
  [ "$(stat -c '%u:%a' "$stack_manifest")" = 0:444 ] \
    || { echo "BLOCKED: selected stack manifest must be root-owned mode 0444" >&2; exit 1; }
fi
[ "$(sha256sum "$stack_manifest" | awk '{print $1}')" = "$SYSTEMA_STACK_RELEASE_ID" ] \
  || { echo "BLOCKED: stack release id does not bind the selected manifest bytes" >&2; exit 1; }
STACK_SCOPE=$(jq -er '
  if .schema == "systema.stack-release.v2" and (.scope == "production" or .scope == "both")
  then .scope else error("invalid stack scope") end
' "$stack_manifest" 2>/dev/null) \
  || { echo "BLOCKED: selected stack manifest has no valid v2 production/both scope" >&2; exit 1; }
SYSTEMA_STACK_RELEASE_MANIFEST=$stack_manifest
export SYSTEMA_STACK_RELEASE_MANIFEST
[ "$(jq -er '.components.constructum.gitCommit' "$stack_manifest")" = \
  "$(jq -er '.gitCommit' "$resolved/RELEASE.json")" ] \
  || { echo "BLOCKED: stack manifest does not select the running Constructum commit" >&2; exit 1; }

tool=${1:-}
shift || true
case "$tool" in
  forge-v3-lifecycle-prod.sh|forge-v3-witness-run.sh|publish-log.sh|replicate-log.sh|\
  forge-v3-lifecycle-staging.sh|\
  privacy-gate.sh|verify-pins.sh|backup-systema.sh|restore-drill-systema.sh|\
  systema-checkpoint.sh|systema-ops-watchdog.sh|replay-test-nightly.sh|shadow-diff.sh|\
  export-archive.sh|offsite-push.sh|run-installed-verifier.sh) ;;
  *) echo "BLOCKED: unapproved release tool: ${tool:-<empty>}" >&2; exit 64 ;;
esac

# Keep the generic immutable launcher from becoming a way to blur realm-labelled recovery proof.
# The restore tool itself validates again, but the privileged allowlist names the only four
# supported invocations so a unit typo cannot silently write a differently scoped receipt.
case "$tool" in
  forge-v3-lifecycle-prod.sh|verify-pins.sh|systema-checkpoint.sh|export-archive.sh|offsite-push.sh)
    [ "$#" -eq 0 ] || { echo "BLOCKED: unapproved arguments for $tool" >&2; exit 64; }
    ;;
  forge-v3-lifecycle-staging.sh)
    [ "$STACK_SCOPE" = both ] && [ "$#" -eq 0 ] \
      || { echo "BLOCKED: staging lifecycle requires a both-scope stack and no arguments" >&2; exit 64; }
    ;;
  forge-v3-witness-run.sh)
    case "$STACK_SCOPE:$*" in
      production:"prod"|production:"prod --if-changed"|\
      both:"prod"|both:"prod --if-changed"|both:"staging"|both:"staging --if-changed") ;;
      *) echo "BLOCKED: unapproved scope-bound witness invocation" >&2; exit 64 ;;
    esac
    ;;
  replay-test-nightly.sh|shadow-diff.sh)
    case "$STACK_SCOPE:$*" in
      production:"prod"|both:"prod"|both:"staging") ;;
      *) echo "BLOCKED: unapproved scope-bound $tool invocation" >&2; exit 64 ;;
    esac
    ;;
  restore-drill-systema.sh)
    case "$STACK_SCOPE:$*" in
      production:"--environment production"|production:"--environment production --data-only"|\
      both:"--environment production"|both:"--environment production --data-only"|\
      both:"--environment staging"|both:"--environment staging --data-only") ;;
      *) echo "BLOCKED: unapproved scope-bound restore invocation" >&2; exit 64 ;;
    esac
    ;;
  backup-systema.sh)
    case "$STACK_SCOPE:$*" in
      production:"--environment production"|both:"--environment production"|\
      both:"--environment staging") ;;
      *) echo "BLOCKED: unapproved scope-bound backup invocation" >&2; exit 64 ;;
    esac
    ;;
  publish-log.sh|privacy-gate.sh|replicate-log.sh|systema-ops-watchdog.sh)
    case "$STACK_SCOPE:$*" in
      production:"--tier production"|both:"--tier production"|\
      both:"--tier staging"|both:"--tier both") ;;
      *) echo "BLOCKED: unapproved scope-bound tier invocation for $tool" >&2; exit 64 ;;
    esac
    ;;
  run-installed-verifier.sh) ;;
esac

"$resolved/tools/ops/verify-release.sh" "$resolved" --runtime >/dev/null
exec "$resolved/tools/ops/$tool" "$@"
