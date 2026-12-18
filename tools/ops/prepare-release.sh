#!/usr/bin/env bash
# Build and seal one exact Linux/amd64 operational release. Does not install, select, or deploy it.
set -Eeuo pipefail
umask 077

(($# == 2)) || { echo "usage: $0 CLEAN_SOURCE_WORKTREE EMPTY_PREPARED_DIRECTORY" >&2; exit 64; }
SOURCE_INPUT=$1
PREPARED_INPUT=$2
[ -d "$SOURCE_INPUT" ] && [ ! -L "$SOURCE_INPUT" ] && \
  [ -d "$PREPARED_INPUT" ] && [ ! -L "$PREPARED_INPUT" ] \
  || { echo "source and prepared target must be real directories" >&2; exit 66; }
SOURCE=$(realpath -e -- "$SOURCE_INPUT")
PREPARED=$(realpath -e -- "$PREPARED_INPUT")
[ "$SOURCE" != "$PREPARED" ] || { echo "prepared target must differ from source" >&2; exit 64; }
case "$PREPARED" in
  /tmp/*|/var/tmp/*) ;;
  *) echo "prepared target must be a dedicated leaf under /tmp or /var/tmp" >&2; exit 64 ;;
esac
[ -z "$(find -P "$PREPARED" -mindepth 1 -print -quit)" ] \
  || { echo "prepared target must be empty" >&2; exit 64; }

SCRIPT_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
[ "$SCRIPT_ROOT" = "$SOURCE" ] \
  || { echo "prepare-release.sh must execute from the source worktree being packaged" >&2; exit 64; }
# shellcheck source=tools/ops/lib/release-gate.sh
. "$SOURCE/tools/ops/lib/release-gate.sh"
systema_require_clean_checkout "$SOURCE"

COMMIT=$(git -C "$SOURCE" rev-parse --verify HEAD)
TREE=$(git -C "$SOURCE" rev-parse --verify 'HEAD^{tree}')
EPOCH=$(git -C "$SOURCE" show -s --format=%ct "$COMMIT")
[[ "$COMMIT" =~ ^[0-9a-f]{40}$ && "$TREE" =~ ^[0-9a-f]{40}$ && "$EPOCH" =~ ^(0|[1-9][0-9]*)$ ]] \
  || { echo "source has an unsupported Git identity or timestamp" >&2; exit 1; }

git -C "$SOURCE" archive --format=tar "$COMMIT" | tar -x -C "$PREPARED"
# `umask 077` protects temporary credentials and evidence created by this script, but applying it
# to the Git archive also strips every source file's group/other read bits.  The installed release
# is root-owned and is executed by dedicated unprivileged services, so normalize the archive to
# conventional read/traverse modes while preserving the committed executable bit.
normalize_release_modes() {
  find -P "$PREPARED" -xdev -type d -exec chmod 0755 {} +
  find -P "$PREPARED" -xdev -type f -perm /111 -exec chmod 0755 {} +
  find -P "$PREPARED" -xdev -type f ! -perm /111 -exec chmod 0644 {} +
}
normalize_release_modes
[ -z "$(find -P "$PREPARED" -xdev ! -type d ! -type f ! -type l -print -quit)" ] \
  || { echo "committed source contains a special file" >&2; exit 1; }
if find "$PREPARED" -xdev \( -name .env -o -name '.env.local' -o -name '.env.production' \
  -o -name '.env.staging' -o -name '*.pem' -o -name '*.key' \) -print -quit | grep -q .; then
  echo "committed source contains a forbidden environment or private-key file" >&2
  exit 1
fi
while IFS= read -r -d '' link; do
  target=$(readlink -- "$link") || exit 1
  [[ "$target" != /* && "$target" != *$'\r'* && "$target" != *$'\n'* && "$target" != *'\\'* ]] \
    || { echo "committed source contains a non-portable symlink: $link" >&2; exit 1; }
  resolved=$(realpath -e -- "$link") \
    || { echo "committed source contains a broken symlink: $link" >&2; exit 1; }
  [[ "$resolved" == "$PREPARED/"* ]] \
    || { echo "committed source symlink escapes the archive: $link" >&2; exit 1; }
done < <(find -P "$PREPARED" -xdev -type l -print0)

BUILD_METADATA=$(mktemp /tmp/systema-release-toolchain-metadata.XXXXXX)
cleanup() { rm -f -- "$BUILD_METADATA"; }
trap cleanup EXIT INT TERM HUP
docker build --pull=false --provenance=false --platform linux/amd64 --target release-toolchain \
  --metadata-file "$BUILD_METADATA" -f "$PREPARED/Dockerfile" "$PREPARED" >&2
TOOLCHAIN_IMAGE_ID=$(systema_image_id_from_metadata "$BUILD_METADATA")
[ "$(docker image inspect --format '{{.Id}}' "$TOOLCHAIN_IMAGE_ID")" = "$TOOLCHAIN_IMAGE_ID" ] \
  || { echo "local toolchain image does not match the build manifest digest" >&2; exit 1; }

container=(
  docker run --rm --read-only --network bridge --platform linux/amd64
  --user "$(id -u):$(id -g)"
  --mount "type=bind,src=$PREPARED,dst=/app"
  --tmpfs /tmp:rw,nosuid,nodev,size=2g,mode=1777
  --workdir /app
  --env HOME=/tmp
  --env npm_config_cache=/tmp/npm-cache
  --env CI=1
  --env TZ=UTC
  --env LC_ALL=C.UTF-8
  --env NEXT_TELEMETRY_DISABLED=1
  --env "SYSTEMA_BUILD_ID=$COMMIT"
  --env "SOURCE_DATE_EPOCH=$EPOCH"
)

# Dependency retrieval is the only networked preparation phase. Integrity comes from the exact
# lockfile and strict install-script allowlist.
"${container[@]}" "$TOOLCHAIN_IMAGE_ID" npm ci --include=dev

# Generation and application build must be reproducible from the fetched dependency tree and must
# not quietly consult a database or network service.
container[4]="--network"
container[5]="none"
"${container[@]}" "$TOOLCHAIN_IMAGE_ID" sh -ceu '
  test "$(node --version)" = v24.21.0
  test "$(npm --version)" = 11.19.0
  ./node_modules/.bin/prisma generate
  ./tools/ops/verify-prisma-engine.sh
  ./tools/ops/release-build.sh
'

# npm and the sealing process create files under different internal umasks.  A release must have
# one portable permission surface and must remain readable by the service identities after the
# installer changes its owner to root.
normalize_release_modes
(umask 022; SOURCE_DATE_EPOCH=$EPOCH "$PREPARED/tools/ops/seal-release.sh" "$PREPARED" "$SOURCE" >/dev/null)
normalize_release_modes
RELEASE_ID=$(<"$PREPARED/.release-id")
cleanup
trap - EXIT INT TERM HUP
jq -cn \
  --arg releaseId "$RELEASE_ID" --arg commit "$COMMIT" --arg tree "$TREE" \
  --arg toolchainImageId "$TOOLCHAIN_IMAGE_ID" --argjson sourceDateEpoch "$EPOCH" \
  '{schema:"systema.prepared-release.v1",releaseId:$releaseId,gitCommit:$commit,gitTree:$tree,
    sourceDateEpoch:$sourceDateEpoch,toolchainImageId:$toolchainImageId}'
