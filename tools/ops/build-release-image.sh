#!/usr/bin/env bash
# Build the application image only after independently proving the complete sealed release.
# Prints deterministic local build evidence; it does not tag, push, sign, or deploy the image.
set -Eeuo pipefail
umask 077

(($# == 2)) || { echo "usage: $0 SEALED_RELEASE_DIR CLEAN_SOURCE_WORKTREE" >&2; exit 64; }
RELEASE_INPUT=$1
SOURCE_INPUT=$2
[ -d "$RELEASE_INPUT" ] && [ ! -L "$RELEASE_INPUT" ] && \
  [ -d "$SOURCE_INPUT" ] && [ ! -L "$SOURCE_INPUT" ] \
  || { echo "release and source must be real directories" >&2; exit 66; }
RELEASE=$(realpath -e -- "$RELEASE_INPUT")
SOURCE=$(realpath -e -- "$SOURCE_INPUT")
SCRIPT_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
[ "$SCRIPT_ROOT" = "$SOURCE" ] \
  || { echo "build-release-image.sh must execute from the source worktree being packaged" >&2; exit 64; }

# shellcheck source=tools/ops/lib/release-gate.sh
. "$SOURCE/tools/ops/lib/release-gate.sh"
systema_require_clean_checkout "$SOURCE"
[ -f "$RELEASE/.release-id" ] && [ ! -L "$RELEASE/.release-id" ] \
  || { echo "sealed release has no regular release-id file" >&2; exit 1; }
IFS= read -r RELEASE_ID <"$RELEASE/.release-id"
[[ "$RELEASE_ID" =~ ^[0-9a-f]{64}$ ]] && \
  [ "$(sha256sum "$RELEASE/RELEASE.sha256" | awk '{print $1}')" = "$RELEASE_ID" ] \
  || { echo "sealed release id is malformed or does not bind its full manifest" >&2; exit 1; }
systema_verify_full_manifest "$RELEASE"

VCS_REF=$(jq -er '.gitCommit | select(test("^[0-9a-f]{40}$"))' "$RELEASE/RELEASE.json")
SOURCE_DATE_EPOCH=$(jq -er '.sourceDateEpoch | select(type == "number" and floor == . and . >= 0)' "$RELEASE/RELEASE.json")
[ "$VCS_REF" = "$(git -C "$SOURCE" rev-parse --verify HEAD)" ] \
  || { echo "sealed release does not identify the clean source commit" >&2; exit 1; }
IMAGE_SOURCE_ID=$(sha256sum "$RELEASE/RELEASE.image-source.sha256" | awk '{print $1}')
[[ "$IMAGE_SOURCE_ID" =~ ^[0-9a-f]{64}$ ]] || { echo "image-source manifest digest is malformed" >&2; exit 1; }

BUILD_METADATA=$(mktemp /tmp/systema-application-image-metadata.XXXXXX)
cleanup() { rm -f -- "$BUILD_METADATA"; }
trap cleanup EXIT INT TERM HUP
docker build --pull=false --provenance=false --platform linux/amd64 --metadata-file "$BUILD_METADATA" \
  --build-arg "SYSTEMA_RELEASE_ID=$RELEASE_ID" \
  --build-arg "SYSTEMA_IMAGE_SOURCE_ID=$IMAGE_SOURCE_ID" \
  --build-arg "SYSTEMA_VCS_REF=$VCS_REF" \
  --build-arg "SYSTEMA_SOURCE_DATE_EPOCH=$SOURCE_DATE_EPOCH" \
  -f "$RELEASE/Dockerfile" "$RELEASE" >&2
IMAGE_ID=$(systema_image_id_from_metadata "$BUILD_METADATA")
[ "$(docker image inspect --format '{{.Id}}' "$IMAGE_ID")" = "$IMAGE_ID" ] \
  || { echo "local application image does not match the build manifest digest" >&2; exit 1; }

inspect_label() {
  docker image inspect --format "{{ index .Config.Labels \"$1\" }}" "$IMAGE_ID"
}
IMAGE_LABELS=$(docker image inspect --format '{{ json .Config.Labels }}' "$IMAGE_ID")
printf '%s\n' "$IMAGE_LABELS" | jq -e 'has("org.opencontainers.image.licenses") | not' >/dev/null \
  || { echo "built image carries a misleading whole-image license label" >&2; exit 1; }
[ "$(inspect_label org.opencontainers.image.revision)" = "$VCS_REF" ] && \
  [ "$(inspect_label org.systema.release.id)" = "$RELEASE_ID" ] && \
  [ "$(inspect_label org.systema.image-source-manifest)" = "$IMAGE_SOURCE_ID" ] && \
  [ "$(inspect_label org.systema.first-party-license.expression)" = "MIT" ] && \
  [ "$(inspect_label org.systema.first-party-license.scope)" = "/app/LICENSE" ] && \
  [ "$(inspect_label org.systema.third-party-compliance.path)" = "/app/THIRD_PARTY_COMPLIANCE" ] \
  || { echo "built image labels do not match the independently verified release" >&2; exit 1; }
docker run --rm --read-only --network none --entrypoint sh "$IMAGE_ID" -ceu '
  cd /app/THIRD_PARTY_COMPLIANCE
  sha256sum --quiet --strict -c FILES.sha256
  node -e '\''
    const inventory = require("./npm-packages.json")
    const policy = require("/app/third_party/application-image/runtime-policy.json")
    const expected = {
      schema: "systema.runtime-compliance.v2",
      packageCount: policy.expectedPackageCount,
      rosterSha256: policy.expectedRosterSha256,
      legalFileCount: policy.expectedLegalFileCount,
      legalFileRosterSha256: policy.expectedLegalFileRosterSha256,
      embeddedManifestCount: policy.expectedEmbeddedManifestCount,
      embeddedManifestRosterSha256: policy.expectedEmbeddedManifestRosterSha256,
      generatedArtifactCount: policy.expectedGeneratedArtifactCount,
      generatedArtifactRosterSha256: policy.expectedGeneratedArtifactRosterSha256,
    }
    for (const [key, value] of Object.entries(expected)) if (inventory[key] !== value) process.exit(1)
  '\''
  test ! -e /app/node_modules/next/dist/compiled/@vercel/og
  test -z "$(find -P /app/.next -type f -name '\''*.nft.json'\'' -exec grep -lF '\''@vercel/og'\'' {} +)"
  test -z "$(find -P /app/.next /app/node_modules -type f \( -name sharp.node -o -name '\''libvips*'\'' \) -print -quit)"
' >&2

cleanup
trap - EXIT INT TERM HUP
jq -cn \
  --arg releaseId "$RELEASE_ID" --arg imageSourceManifestSha256 "$IMAGE_SOURCE_ID" \
  --arg gitCommit "$VCS_REF" --arg imageId "$IMAGE_ID" \
  --argjson sourceDateEpoch "$SOURCE_DATE_EPOCH" \
  '{schema:"systema.application-image-build.v1",releaseId:$releaseId,
    imageSourceManifestSha256:$imageSourceManifestSha256,gitCommit:$gitCommit,
    sourceDateEpoch:$sourceDateEpoch,imageId:$imageId}'
