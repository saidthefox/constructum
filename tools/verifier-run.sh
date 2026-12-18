#!/usr/bin/env bash
# Run verification with the dependency graph locked to the checked-out Systema commit.
# The host's node_modules is deliberately never consulted.
set -euo pipefail

REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$REPO"
# shellcheck source=tools/ops/lib/release-gate.sh
. "$REPO/tools/ops/lib/release-gate.sh"

# Untracked files cannot enter the archived context. Tracked worktree or index changes still mean
# the script being executed is not the exact source it would claim, so those remain a refusal.
if ! git diff --quiet --ignore-submodules -- || ! git diff --cached --quiet --ignore-submodules --; then
  echo "[verifier] refusing tracked or staged source changes; commit them first" >&2
  exit 70
fi

REV=$(git rev-parse --verify HEAD)
TREE=$(git rev-parse --verify 'HEAD^{tree}')
[[ "$REV" =~ ^[0-9a-f]{40}$ && "$TREE" =~ ^[0-9a-f]{40}$ ]] \
  || { echo "[verifier] unexpected Git object identifier shape" >&2; exit 70; }
IMAGE="systema-verifier:${REV}"
if [ -n "${XDG_RUNTIME_DIR:-}" ]; then
  LOCK_BASE=$(realpath -e -- "$XDG_RUNTIME_DIR") \
    || { echo "[verifier] XDG_RUNTIME_DIR is unreadable" >&2; exit 70; }
  [ -d "$LOCK_BASE" ] && [ ! -L "$XDG_RUNTIME_DIR" ] && \
    [ "$(stat -c '%u' "$LOCK_BASE")" = "$(id -u)" ] && \
    [ $((8#$(stat -c '%a' "$LOCK_BASE") & 077)) -eq 0 ] \
    || { echo "[verifier] XDG_RUNTIME_DIR is not a private caller-owned directory" >&2; exit 70; }
else
  LOCK_BASE=/run/lock
  [ -d "$LOCK_BASE" ] && [ ! -L "$LOCK_BASE" ] && [ "$(stat -c '%u' "$LOCK_BASE")" = 0 ] \
    || { echo "[verifier] system lock directory is unsafe" >&2; exit 70; }
fi
LOCK_DIR="$LOCK_BASE/systema-verifier-$(id -u)"
if ! mkdir -m 0700 -- "$LOCK_DIR" 2>/dev/null; then
  [ -d "$LOCK_DIR" ] && [ ! -L "$LOCK_DIR" ] && \
    [ "$(stat -c '%u:%a' "$LOCK_DIR")" = "$(id -u):700" ] \
    || { echo "[verifier] verifier lock directory is unsafe" >&2; exit 70; }
fi

# Lock the directory descriptor itself: no predictable file is opened or truncated through a link.
exec 9<"$LOCK_DIR"
flock 9
echo "[verifier] building dependency-locked image for ${REV:0:12} ..." >&2
CONTEXT=$(mktemp -d /tmp/systema-verifier-context.XXXXXX)
BUILD_METADATA=$(mktemp /tmp/systema-verifier-build-metadata.XXXXXX)
cleanup_context() { rm -rf -- "$CONTEXT"; rm -f -- "$BUILD_METADATA"; }
trap cleanup_context EXIT INT TERM HUP
git archive --format=tar "$REV" | tar -x -C "$CONTEXT"
[ -z "$(find -P "$CONTEXT" -xdev ! -type d ! -type f -print -quit)" ] \
  || { echo "[verifier] committed source contains a link or special file" >&2; exit 70; }
printf '%s\n' "$REV" >"$CONTEXT/.verifier-source-commit"
printf '%s\n' "$TREE" >"$CONTEXT/.verifier-source-tree"
(
  cd "$CONTEXT"
  find -P . -xdev -type f ! -name .verifier-source.sha256 -print | LC_ALL=C sort |
    while IFS= read -r file; do
      [[ "$file" != *$'\r'* && "$file" != *$'\n'* && "$file" != *'\\'* ]] \
        || { echo "[verifier] unsupported committed filename: $file" >&2; exit 70; }
      sha256sum -- "$file"
    done
) >"$CONTEXT/.verifier-source.sha256"
# A revision-shaped tag is only a local cache/GC convenience. It is never accepted as evidence:
# every invocation rebuilds the exact archive, validates the resulting labels, and runs by the
# content-addressed image id written by this build.
docker build --pull=false --provenance=false \
  --build-arg "VCS_REF=$REV" \
  --build-arg "VCS_TREE=$TREE" \
  --metadata-file "$BUILD_METADATA" \
  -f "$CONTEXT/Dockerfile.verifier" -t "$IMAGE" "$CONTEXT" >&2
IMAGE_ID=$(systema_image_id_from_metadata "$BUILD_METADATA") \
  || { echo "[verifier] builder did not return an immutable image manifest" >&2; exit 70; }
[ "$(docker image inspect --format '{{.Id}}' "$IMAGE_ID")" = "$IMAGE_ID" ] \
  || { echo "[verifier] local image does not match the build manifest digest" >&2; exit 70; }
image_revision=$(docker image inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "$IMAGE_ID")
image_tree=$(docker image inspect --format '{{ index .Config.Labels "org.opencontainers.image.source-tree" }}' "$IMAGE_ID")
image_labels=$(docker image inspect --format '{{ json .Config.Labels }}' "$IMAGE_ID")
[ "$image_revision" = "$REV" ] && [ "$image_tree" = "$TREE" ] && \
  printf '%s\n' "$image_labels" | jq -e '
    .["org.systema.first-party-license.expression"] == "MIT" and
    .["org.systema.first-party-license.scope"] == "/app/LICENSE" and
    (has("org.opencontainers.image.licenses") | not)
  ' >/dev/null \
  || { echo "[verifier] built image provenance does not match the committed archive" >&2; exit 70; }
cleanup_context
trap - EXIT INT TERM HUP
flock -u 9

network_mode=none
if [ -n "${DATABASE_URL:-}" ]; then
  database_host=$(node -e '
    try { process.stdout.write(new URL(process.env.DATABASE_URL).hostname) }
    catch { process.exit(1) }
  ') || { echo "[verifier] DATABASE_URL is not an absolute URL" >&2; exit 64; }
  case "$database_host" in 127.0.0.1|localhost|'[::1]'|::1) ;; \
    *) echo "[verifier] host networking requires a loopback DATABASE_URL" >&2; exit 64 ;; esac
  network_mode=host
fi
run=(
  docker run --rm --network "$network_mode" --read-only
  --tmpfs /tmp:rw,nosuid,nodev,size=256m
  --tmpfs /app/node_modules/.vite:rw,nosuid,nodev,size=64m
  --workdir /app
)

# Only explicitly configured record-bearing roots are exposed, and only for reading. Mounting
# broad, conventional parent paths made a caller's target look configurable while quietly giving
# the verifier access to adjacent tiers and stale generations. Database access used by replay-cli
# is through loopback and the explicitly forwarded DATABASE_URL below.
declare -A mounted=()
for variable in \
  SYSTEMA_PROD_RECORD_ROOT SYSTEMA_STAGING_RECORD_ROOT SYSTEMA_PUBLIC_RECORD_ROOT \
  SYSTEMA_REPLICA_ROOT SYSTEMA_ARCHIVE_CURRENT; do
  path=${!variable:-}
  [ -n "$path" ] || continue
  [[ "$path" == /* && "$path" =~ ^/[A-Za-z0-9._/-]+$ && "/$path/" != *"/../"* ]] \
    || { echo "[verifier] $variable must be an absolute canonical path" >&2; exit 64; }
  case "$variable:$path" in
    SYSTEMA_PROD_RECORD_ROOT:/var/lib/systema/records/prod|\
    SYSTEMA_STAGING_RECORD_ROOT:/var/lib/systema/records/staging|\
    SYSTEMA_PUBLIC_RECORD_ROOT:/var/lib/systema/public/prod|\
    SYSTEMA_REPLICA_ROOT:/var/lib/systema/scratch/replica|\
    SYSTEMA_ARCHIVE_CURRENT:/var/lib/systema/archive/current) ;;
    *) echo "[verifier] $variable does not match the fixed service topology: $path" >&2; exit 64 ;;
  esac
  [ -d "$path" ] || { echo "[verifier] $variable is not an existing directory: $path" >&2; exit 66; }
  [ -n "${mounted[$path]+x}" ] && continue
  mounted[$path]=1
  source_path=$(realpath -e -- "$path")
  run+=(--mount "type=bind,src=$source_path,dst=$path,readonly")
done
[ "${#mounted[@]}" -gt 0 ] \
  || { echo "[verifier] no explicit record-bearing root is configured" >&2; exit 64; }
if [ -n "${DATABASE_URL:-}" ]; then run+=(--env DATABASE_URL); fi

exec "${run[@]}" "$IMAGE_ID" "$@"
