#!/usr/bin/env bash
set -euo pipefail

ROOT=${1:-${SYSTEMA_RELEASE_ROOT:-}}
[ -n "$ROOT" ] || { echo "usage: $0 RELEASE_ROOT [--full]" >&2; exit 64; }
shift || true
MODE=${1:---runtime}
case "$MODE" in --runtime|--full) ;; *) echo "mode must be --runtime or --full" >&2; exit 64 ;; esac

# shellcheck source=tools/ops/lib/release-gate.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/release-gate.sh"
systema_require_immutable_release "$ROOT"
if [ "$MODE" = --full ]; then
  systema_verify_full_manifest "$(realpath -e -- "$ROOT")"
fi
printf 'VERIFIED release %s (%s)\n' "$SYSTEMA_RELEASE_ID" "${MODE#--}"
