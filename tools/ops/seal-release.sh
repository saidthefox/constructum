#!/usr/bin/env bash
# Seal an already-built release directory. This does not install or activate it.
set -euo pipefail

ROOT=${1:-}
SOURCE=${2:-}
[ -n "$ROOT" ] && [ -d "$ROOT" ] && [ -n "$SOURCE" ] && [ -d "$SOURCE" ] \
  || { echo "usage: $0 PREPARED_RELEASE_DIR CLEAN_SOURCE_WORKTREE" >&2; exit 64; }
ROOT=$(realpath -e -- "$ROOT")
SOURCE=$(realpath -e -- "$SOURCE")
case "$ROOT" in
  /|/opt|/opt/systema|/opt/systema/*|/var|/var/lib|/var/lib/systema|/var/lib/systema/*|\
  /var/backups|/var/backups/systema|/var/backups/systema/*|/etc|/etc/systema|\
  /etc/systema/*|/srv|/srv/*|/home|/home/*)
    echo "refusing broad, live, or mutable-source release target: $ROOT" >&2
    exit 64
    ;;
esac
[ "$ROOT" != "$SOURCE" ] || { echo "prepared release must not be the source worktree" >&2; exit 64; }

# shellcheck source=tools/ops/lib/release-gate.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/release-gate.sh"
systema_require_clean_checkout "$SOURCE"
COMMIT=$(git -C "$SOURCE" rev-parse --verify HEAD)
TREE=$(git -C "$SOURCE" rev-parse --verify 'HEAD^{tree}')
[[ "$COMMIT" =~ ^[0-9a-f]{40}$ ]] && [[ "$TREE" =~ ^[0-9a-f]{40}$ ]] \
  || { echo "source repository does not use expected SHA-1 object identifiers" >&2; exit 1; }
{ [ ! -e "$ROOT/.git" ] && [ ! -L "$ROOT/.git" ]; } \
  || { echo "prepared release must not contain Git control data" >&2; exit 1; }

for f in RELEASE.json RELEASE.runtime.sha256 RELEASE.image-source.sha256 RELEASE.sha256 .release-id; do
  { [ ! -e "$ROOT/$f" ] && [ ! -L "$ROOT/$f" ]; } \
    || { echo "release evidence already exists: $ROOT/$f" >&2; exit 1; }
done
[ -f "$ROOT/package-lock.json" ] || { echo "prepared release has no package-lock.json" >&2; exit 1; }
for path in tools src rulesets prisma records .next/server .next/BUILD_ID node_modules/.bin/tsx node_modules/.bin/prisma; do
  [ -e "$ROOT/$path" ] || { echo "prepared release is missing runtime path: $path" >&2; exit 1; }
done
[ "$(cat "$ROOT/.next/BUILD_ID")" = "$COMMIT" ] \
  || { echo "prepared application build id is not the exact source commit" >&2; exit 1; }
"$ROOT/tools/ops/verify-prisma-engine.sh" >/dev/null \
  || { echo "prepared release has an invalid Prisma engine boundary" >&2; exit 1; }
[ -d "$ROOT/.next" ] && [ ! -L "$ROOT/.next" ] && [ -d "$ROOT/node_modules" ] && [ ! -L "$ROOT/node_modules" ] \
  || { echo "prepared build-output roots must be real directories" >&2; exit 1; }
if find "$ROOT" -xdev \( -name .env -o -name '.env.local' -o -name '.env.production' \
  -o -name '.env.staging' -o -name '*.pem' -o -name '*.key' \) -print -quit | grep -q .; then
  echo "prepared release contains a forbidden environment or private-key file" >&2
  exit 1
fi
while IFS= read -r -d '' entry; do
  [[ "$entry" != *$'\r'* && "$entry" != *$'\n'* && "$entry" != *'\\'* ]] \
    || { echo "prepared release contains a filename unsupported by its checksum manifest" >&2; exit 1; }
done < <(find -P "$ROOT" -xdev -print0)
while IFS= read -r -d '' link; do
  link_text=$(readlink -- "$link") \
    || { echo "prepared release has an unreadable symlink: $link" >&2; exit 1; }
  [[ "$link_text" != /* && "$link_text" != *$'\r'* && "$link_text" != *$'\n'* && "$link_text" != *'\\'* ]] \
    || { echo "prepared release has a non-portable symlink: $link" >&2; exit 1; }
  target=$(realpath -e -- "$link") || { echo "prepared release has a broken symlink: $link" >&2; exit 1; }
  [[ "$target" == "$ROOT/"* ]] \
    || { echo "prepared release symlink escapes its root: $link -> $target" >&2; exit 1; }
done < <(find -P "$ROOT" -xdev -type l -print0)

# The claimed commit is derived, never caller-supplied. Every tracked source byte must also be in
# the prepared tree, so a build directory cannot borrow the provenance of some other checkout.
while IFS= read -r -d '' tracked; do
  if [ -L "$SOURCE/$tracked" ]; then
    [ -L "$ROOT/$tracked" ] && [ "$(readlink -- "$SOURCE/$tracked")" = "$(readlink -- "$ROOT/$tracked")" ] \
      || { echo "prepared release differs from committed source: $tracked" >&2; exit 1; }
  elif [ -f "$SOURCE/$tracked" ] && [ ! -L "$ROOT/$tracked" ] && \
       [ -f "$ROOT/$tracked" ] && cmp -s "$SOURCE/$tracked" "$ROOT/$tracked"; then
    :
  else
    echo "prepared release differs from committed source: $tracked" >&2
    exit 1
  fi
done < <(git -C "$SOURCE" ls-files -z)

# A commit claim is meaningful only if the prepared source surface is exactly that commit. Build
# outputs have their own exhaustive release hashes below; every other file or link must be tracked.
# Without this inverse check, an untracked src/tool/config file could ride in the release while
# RELEASE.json attributed the resulting bytes to a Git tree that never contained it.
declare -A committed_source=()
while IFS= read -r -d '' tracked; do committed_source["$tracked"]=1; done \
  < <(git -C "$SOURCE" ls-files -z)
while IFS= read -r -d '' prepared; do
  relative_path=${prepared#"$ROOT/"}
  [ -n "${committed_source[$relative_path]+x}" ] \
    || { echo "prepared release contains source not present in claimed commit: $relative_path" >&2; exit 1; }
done < <(find -P "$ROOT" -xdev \
  \( -path "$ROOT/.next" -o -path "$ROOT/node_modules" \) -prune -o \
  \( -type f -o -type l \) -print0)

lock_sha=$(sha256sum "$ROOT/package-lock.json" | awk '{print $1}')
source_epoch=$(git -C "$SOURCE" show -s --format=%ct "$COMMIT")
[[ "$source_epoch" =~ ^(0|[1-9][0-9]*)$ ]] || { echo "source commit timestamp is not canonical" >&2; exit 1; }
jq -n --arg commit "$COMMIT" --arg tree "$TREE" --arg lock "$lock_sha" --argjson epoch "$source_epoch" '{
  schema:"systema.release.v2",
  gitCommit:$commit,
  gitTree:$tree,
  packageLockSha256:$lock,
  sourceDateEpoch:$epoch
}' >"$ROOT/RELEASE.json"

(
  cd "$ROOT"
  find -P tools src rulesets prisma records .next/server .next/BUILD_ID -type f -print0 \
    | LC_ALL=C sort -z | xargs -0 -r sha256sum --
  find -P tools src rulesets prisma records .next/server .next/BUILD_ID -type l -print0 \
    | LC_ALL=C sort -z \
    | while IFS= read -r -d '' file; do systema_emit_manifest_entry . "$file"; done
  for file in package.json package-lock.json RELEASE.json node_modules/.bin/tsx node_modules/.bin/prisma; do
    systema_emit_manifest_entry . "$file"
  done
) >"$ROOT/RELEASE.runtime.sha256"

# Exact Docker build inputs. The app image uses only this closed source roster plus the release
# evidence below; prepared node_modules/.next bytes are intentionally rebuilt inside the image.
image_inputs=(
  .dockerignore .npmrc Dockerfile LICENSE package.json package-lock.json next-env.d.ts next.config.ts postcss.config.mjs tsconfig.json
  src prisma rulesets records third_party/application-image tools/ops/verify-prisma-engine.sh tools/ops/release-build.sh
  tools/ops/build-runtime-compliance.mjs tools/catch-up-restored-projection.ts contracts/tools/forge-v3-proof.mjs
)
for path in "${image_inputs[@]}"; do
  [ -e "$ROOT/$path" ] || { echo "prepared release is missing image source input: $path" >&2; exit 1; }
done
(
  cd "$ROOT"
  find -P "${image_inputs[@]}" -type f -print0 | LC_ALL=C sort -z | xargs -0 -r sha256sum --
  find -P "${image_inputs[@]}" -type l -print0 | LC_ALL=C sort -z |
    while IFS= read -r -d '' file; do systema_emit_manifest_entry . "$file"; done
) >"$ROOT/RELEASE.image-source.sha256"

(
  cd "$ROOT"
  find -P . -xdev -type f \
    ! -path './RELEASE.sha256' ! -path './.release-id' \
    -printf '%P\0' | LC_ALL=C sort -z | xargs -0 -r sha256sum --
  find -P . -xdev -type l \
    ! -path './RELEASE.sha256' ! -path './.release-id' \
    -printf '%P\0' | LC_ALL=C sort -z \
    | while IFS= read -r -d '' file; do systema_emit_manifest_entry . "$file"; done
) >"$ROOT/RELEASE.sha256"

release_id=$(sha256sum "$ROOT/RELEASE.sha256" | awk '{print $1}')
printf '%s\n' "$release_id" >"$ROOT/.release-id"
systema_verify_full_manifest "$ROOT"
printf '%s\n' "$release_id"
