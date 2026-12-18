#!/usr/bin/env bash
# Execute verifier source from its exact immutable distribution while resolving the pinned TSX
# runtime from the separately sealed Constructum release. Nothing is added to the verifier leaf.
set -Eeuo pipefail

# Do not let an invoking shell select preload code, a different TypeScript configuration, or
# shadowed checksum utilities for what is meant to be an exact-evidence execution.
unset ESBUILD_BINARY_PATH NODE_OPTIONS TSX_TSCONFIG_PATH
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
# shellcheck source=tools/ops/lib/release-gate.sh
. "$ROOT/tools/ops/lib/release-gate.sh"
systema_require_immutable_release "$ROOT"
# RELEASE.runtime.sha256 intentionally covers the common operational hot path, not the whole
# node_modules graph. This boundary executes TSX and esbuild from that graph, so verify the sealed
# release's exhaustive manifest before loading either one.
systema_verify_full_manifest "$ROOT"

VERIFY_PKG=${SYSTEMA_VERIFY_PKG_ROOT:?SYSTEMA_VERIFY_PKG_ROOT is required}
for trusted_directory in / /opt /opt/systema /opt/systema/verifiers; do
  [ -d "$trusted_directory" ] && [ ! -L "$trusted_directory" ] && \
    [ "$(realpath -e -- "$trusted_directory" 2>/dev/null || true)" = "$trusted_directory" ] && \
    [ "$(stat -c '%u' -- "$trusted_directory")" = 0 ] && \
    [ -z "$(find -P "$trusted_directory" -maxdepth 0 -perm /022 -print -quit)" ] \
    || { echo "BLOCKED: verifier ancestry is not root-owned and immutable: $trusted_directory" >&2; exit 1; }
done
[[ "$VERIFY_PKG" =~ ^/opt/systema/verifiers/[0-9a-f]{64}$ ]] && \
  [ "$(realpath -e -- "$VERIFY_PKG" 2>/dev/null || true)" = "$VERIFY_PKG" ] && \
  [ -f "$VERIFY_PKG/FILES.sha256" ] && [ ! -L "$VERIFY_PKG/FILES.sha256" ] && \
  [ "$(basename "$VERIFY_PKG")" = "$(sha256sum "$VERIFY_PKG/FILES.sha256" | awk '{print $1}')" ] \
  || { echo "BLOCKED: verifier is not the exact content-addressed /opt/systema distribution" >&2; exit 1; }
[ -z "$(find -P "$VERIFY_PKG" -mindepth 1 ! -type d ! -type f -print -quit)" ] \
  || { echo "BLOCKED: verifier distribution contains a link or special file" >&2; exit 1; }
unsafe=$(find -P "$VERIFY_PKG" -xdev \
  \( \( -type d -o -type f \) \( ! -uid 0 -o -perm /022 \) \) -print -quit)
[ -z "$unsafe" ] \
  || { echo "BLOCKED: verifier distribution is not root-owned and immutable: $unsafe" >&2; exit 1; }
systema_verify_manifest "$VERIFY_PKG" FILES.sha256 \
  || { echo "BLOCKED: verifier distribution does not match FILES.sha256" >&2; exit 1; }
actual=$(cd "$VERIFY_PKG" && find -P . -type f ! -name FILES.sha256 -printf '%P\n' | LC_ALL=C sort)
listed=$(cut -c67- "$VERIFY_PKG/FILES.sha256" | LC_ALL=C sort)
[ "$actual" = "$listed" ] \
  || { echo "BLOCKED: verifier FILES.sha256 is not exhaustive" >&2; exit 1; }

# `--check` ties the installed bytes back to this exact sealed release's generator/core before its
# verifier source is allowed to run. The exhaustive release check above covers the TSX/esbuild
# package bytes as well as the shim, and the generator enforces that this Linux/amd64 dependency
# closure is identical to the standalone verifier's package lock.
export NODE_PATH="$ROOT/node_modules"
TSX_TSCONFIG_PATH="$ROOT/tsconfig.json" \
  "$ROOT/node_modules/.bin/tsx" --no-cache "$ROOT/tools/build-verify-pkg.ts" "$VERIFY_PKG" --check >/dev/null
export TSX_TSCONFIG_PATH="$VERIFY_PKG/tsconfig.json"
exec "$ROOT/node_modules/.bin/tsx" --no-cache "$VERIFY_PKG/verify.ts" "$@"
