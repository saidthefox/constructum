#!/usr/bin/env bash
# Run Next's optimized build and make caught Prisma/toolchain failures fatal.
set -Eeuo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
cd "$ROOT"
export NEXT_TELEMETRY_DISABLED=1

expected_build_id=${SYSTEMA_BUILD_ID:-development}
[[ "$expected_build_id" =~ ^(development|[0-9a-f]{40})$ ]] \
  || { echo "SYSTEMA_BUILD_ID must be development or one lowercase Git commit" >&2; exit 64; }

# Next emits fresh preview and Server Action secrets into otherwise identical builds.  Systema
# currently exposes neither capability; keeping random, unused secrets would make the release seal
# irreproducible without buying a security property.  Refuse to derive public per-commit build keys
# if either capability is introduced. The unused values are made stable below with domain-separated
# per-commit derivations so they remain unique across releases without pretending to be secrets.
if grep -R -n -E \
  --include='*.js' --include='*.jsx' --include='*.ts' --include='*.tsx' \
  "(^|[^[:alnum:]_])(draftMode|setPreviewData|clearPreviewData)[[:space:]]*\\(|^[[:space:]]*['\"]use server['\"];?[[:space:]]*$" \
  src; then
  echo "reproducible public build keys require preview mode and Server Actions to remain disabled" >&2
  exit 1
fi
NEXT_SERVER_ACTIONS_ENCRYPTION_KEY=$(node - "$expected_build_id" <<'NODE'
const { createHash } = require("node:crypto")
const buildId = process.argv[2]
process.stdout.write(createHash("sha256")
  .update("systema.next.server-actions-key.v1").update("\0").update(buildId).digest("base64"))
NODE
)
export NEXT_SERVER_ACTIONS_ENCRYPTION_KEY

log=$(mktemp /tmp/systema-release-build.XXXXXX)
cleanup() { rm -f -- "$log"; }
trap cleanup EXIT INT TERM HUP

set +e
npm run build >"$log" 2>&1
status=$?
set -e
cat "$log"
[ "$status" -eq 0 ] || { echo "optimized application build failed" >&2; exit "$status"; }

# Next can catch route-analysis failures and still exit zero. These messages identify a build whose
# generated application was never evaluated under its claimed Prisma/OpenSSL runtime.
if grep -Eiq \
  'PrismaClient[A-Za-z]*Error|prisma:(warn|error)|failed to detect.*(libssl|openssl)|libssl\.so\.1\.1' \
  "$log"; then
  echo "optimized application build emitted a Prisma/OpenSSL failure despite exiting zero" >&2
  exit 1
fi

[ -f .next/BUILD_ID ] && [ ! -L .next/BUILD_ID ] && \
  [ "$(cat .next/BUILD_ID)" = "$expected_build_id" ] \
  || { echo "optimized application build has the wrong deterministic build id" >&2; exit 1; }

# Next deliberately ignores its persistent preview-key cache when it detects Docker. Because the
# guarded application has no preview capability, canonicalize only the expected inert manifest
# fields after compilation. Any shape change fails instead of silently rewriting new semantics.
node - "$expected_build_id" <<'NODE'
const { createHash } = require("node:crypto")
const { readFileSync, writeFileSync } = require("node:fs")
const buildId = process.argv[2]
const path = ".next/prerender-manifest.json"
const manifest = JSON.parse(readFileSync(path, "utf8"))
const expectedKeys = ["previewModeEncryptionKey", "previewModeId", "previewModeSigningKey"]
if (!manifest.preview || JSON.stringify(Object.keys(manifest.preview).sort()) !== JSON.stringify(expectedKeys)) {
  throw new Error("Next preview manifest has an unsupported shape")
}
const derive = domain => createHash("sha256")
  .update(domain).update("\0").update(buildId).digest("hex")
manifest.preview = {
  previewModeId: derive("systema.next.preview-id.v1").slice(0, 32),
  previewModeSigningKey: derive("systema.next.preview-signing-key.v1"),
  previewModeEncryptionKey: derive("systema.next.preview-encryption-key.v1"),
}
writeFileSync(path, JSON.stringify(manifest))
NODE

# A nonempty reference manifest means a Server Action entered the compiled output despite the
# source guard above.  In that case the deterministic public key is not an acceptable boundary.
if ! node - <<'NODE'
const { readFileSync } = require("node:fs")
const manifest = JSON.parse(readFileSync(".next/server/server-reference-manifest.json", "utf8"))
if (Object.keys(manifest.node ?? {}).length || Object.keys(manifest.edge ?? {}).length) process.exit(1)
NODE
then
  echo "compiled output contains Server Actions and cannot use a public deterministic build key" >&2
  exit 1
fi

# Turbopack caches and traces are build diagnostics, not runtime inputs, and contain scheduling
# and timing drift.  The deployment already mounts a fresh, bounded .next/cache tmpfs.
rm -rf -- .next/cache .next/trace .next/trace-build
printf 'VERIFIED optimized application build %s\n' "$expected_build_id"
