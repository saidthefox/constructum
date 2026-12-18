#!/usr/bin/env bash
# One front door for Systema's non-mutating verification gates.
#
#   npm run verify          source law, tests, lint, type check, and operator-copy parity
#   npm run verify:runtime  the same, plus selected live readiness surfaces (production by default)
#   npm run verify:release  the same, plus exact immutable operational evidence
#
# None of these modes writes the record, projection, published artifacts, or containers.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$ROOT"

RUNTIME=0
STACK=0
FULL=0
RECORDS=0
RELEASE_EVIDENCE=0
TIER=production
usage() {
  cat <<'EOF'
Usage: tools/verify-systema.sh [--runtime] [--stack] [--full] [--records] [--release-evidence]
                                 [--tier production|staging|both]

  --runtime  check configured production health and Window status URLs by default
  --stack    run cross-repository contracts with no fallback paths or skipped tests
  --full     build and privacy-scan the explicitly configured record roots
  --records  fold configured record roots under the committed verifier
  --release-evidence
             require production and validate a SHA-pinned stable-interval evidence dossier,
             exact migrations, full restore proof, and the complete stack release manifest;
             select current staging runtime proof with --tier both; dossier absence stays explicit

Runtime checks require explicit SYSTEMA_PROD_APP_URL, SYSTEMA_PROD_WINDOW_URL,
SYSTEMA_STAGING_APP_URL, and SYSTEMA_STAGING_WINDOW_URL values for the selected tier,
plus the exact immutable SYSTEMA_RELEASE_ID expected from every selected application.
Record folds require runtime checks so the filesystem cut can be bound to the observed app head.
The stack suite requires absolute SYSTEMA_WINDOW_ROOT, SYSTEMA_MCP_ROOT, SYSTEMA_CHAIN_ROOT,
SYSTEMA_OPS_ROOT, SYSTEMA_LAWBOOK_DIR, SYSTEMA_VERIFY_PKG_DIR, and
SYSTEMA_PROD_RECORD_ROOT paths.
Release evidence additionally requires SYSTEMA_RELEASE_EVIDENCE_MANIFEST and its externally
pinned SYSTEMA_RELEASE_EVIDENCE_SHA256, plus the explicit stack-validator inputs documented in
tools/RELEASE-EVIDENCE.md.
EOF
}
while [ "$#" -gt 0 ]; do
  case "$1" in
    --runtime) RUNTIME=1 ;;
    --stack) STACK=1 ;;
    --full) FULL=1 ;;
    --records) RECORDS=1 ;;
    --release-evidence) RELEASE_EVIDENCE=1 ;;
    --tier)
      shift
      TIER=${1:-}
      case "$TIER" in production|staging|both) ;; *) echo "verify: --tier must be production, staging, or both" >&2; exit 64 ;; esac
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *) echo "verify: unknown option: $1" >&2; exit 64 ;;
  esac
  shift
done

if [ "$RECORDS" -eq 1 ] && [ "$RUNTIME" -ne 1 ]; then
  echo "verify: --records requires --runtime so every folded filesystem cut is bound to a live application head" >&2
  exit 64
fi
if [ "$RELEASE_EVIDENCE" -eq 1 ] &&
   { [ "$RUNTIME" -ne 1 ] || [ "$STACK" -ne 1 ] || [ "$FULL" -ne 1 ] ||
     [ "$RECORDS" -ne 1 ] || [ "$TIER" = staging ]; }; then
  echo "verify: --release-evidence requires --runtime --stack --full --records and --tier production or both" >&2
  exit 64
fi

require_runtime_origin() {
  local name=$1 value=${!1-}
  [ -n "$value" ] || { echo "verify: $name is required with --runtime" >&2; exit 64; }
  SYSTEMA_VERIFY_RUNTIME_NAME="$name" SYSTEMA_VERIFY_RUNTIME_ORIGIN="$value" node <<'NODE'
const name = process.env.SYSTEMA_VERIFY_RUNTIME_NAME
const raw = process.env.SYSTEMA_VERIFY_RUNTIME_ORIGIN || ""
const fail = message => { console.error(`verify: ${name} ${message}`); process.exit(64) }
let url
try { url = new URL(raw) } catch { fail("must be an absolute HTTP(S) origin") }
if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
    url.pathname !== '/' || url.search || url.hash || url.origin !== raw) {
  fail("must be one exact credential-free HTTP(S) origin without a path, query, fragment, or trailing slash")
}
NODE
}

if [ "$RUNTIME" -eq 1 ]; then
  [[ "${SYSTEMA_RELEASE_ID:-}" =~ ^[0-9a-f]{64}$ ]] \
    || { echo "verify: SYSTEMA_RELEASE_ID must be the exact lowercase sha256 release expected with --runtime" >&2; exit 64; }
  if [ "$TIER" = production ] || [ "$TIER" = both ]; then
    require_runtime_origin SYSTEMA_PROD_APP_URL
    require_runtime_origin SYSTEMA_PROD_WINDOW_URL
    [ "$SYSTEMA_PROD_APP_URL" != "$SYSTEMA_PROD_WINDOW_URL" ] \
      || { echo "verify: production app and Window origins must be distinct" >&2; exit 64; }
  fi
  if [ "$TIER" = staging ] || [ "$TIER" = both ]; then
    require_runtime_origin SYSTEMA_STAGING_APP_URL
    require_runtime_origin SYSTEMA_STAGING_WINDOW_URL
    [ "$SYSTEMA_STAGING_APP_URL" != "$SYSTEMA_STAGING_WINDOW_URL" ] \
      || { echo "verify: staging app and Window origins must be distinct" >&2; exit 64; }
  fi
  if [ "$TIER" = both ]; then
    [ "$SYSTEMA_PROD_APP_URL" != "$SYSTEMA_STAGING_APP_URL" ] \
      || { echo "verify: production and staging app origins must be distinct" >&2; exit 64; }
    [ "$SYSTEMA_PROD_WINDOW_URL" != "$SYSTEMA_STAGING_WINDOW_URL" ] \
      || { echo "verify: production and staging Window origins must be distinct" >&2; exit 64; }
    [ "$SYSTEMA_PROD_APP_URL" != "$SYSTEMA_STAGING_WINDOW_URL" ] \
      || { echo "verify: every production and staging runtime origin must be pairwise distinct" >&2; exit 64; }
    [ "$SYSTEMA_PROD_WINDOW_URL" != "$SYSTEMA_STAGING_APP_URL" ] \
      || { echo "verify: every production and staging runtime origin must be pairwise distinct" >&2; exit 64; }
  fi
fi

STEP=0
run() {
  STEP=$((STEP + 1))
  printf '\n[%d] %s\n' "$STEP" "$1"
  shift
  "$@"
}

run "tracked diff is whitespace-clean" git diff --check
run "retained ruleset matches the active core" npm run ruleset:check
run "constitutional, boundary, and operator-copy tests" npm test
run "static analysis" npm run lint
# 2026-10-14: d36f464 passed every gate above and still failed tsc and the release build, because
# Vitest strips types without checking them and ESLint does not check them either.
run "type check" npm run typecheck

if [ "$STACK" -eq 1 ]; then
  run "explicit cross-repository stack contracts" npm run test:stack
fi

PROD_HEALTH_SEQ=
PROD_HEALTH_HASH=
PROD_DATABASE_INSTANCE=
STAGING_HEALTH_SEQ=
STAGING_HEALTH_HASH=
STAGING_DATABASE_INSTANCE=

check_health() {
  local name=$1 base=$2 body fields seq hash database release
  body=$(curl --fail --silent --show-error --max-time 10 "$base/api/health")
  fields=$(SYSTEMA_HEALTH_NAME="$name" SYSTEMA_HEALTH_BODY="$body" \
    SYSTEMA_HEALTH_EXPECTED_RELEASE="$SYSTEMA_RELEASE_ID" \
    SYSTEMA_HEALTH_EXPECTED_ENVIRONMENT="$name" node <<'NODE'
const name = process.env.SYSTEMA_HEALTH_NAME
const expectedRelease = process.env.SYSTEMA_HEALTH_EXPECTED_RELEASE
const expectedEnvironment = process.env.SYSTEMA_HEALTH_EXPECTED_ENVIRONMENT
const fail = message => { console.error(`verify: ${name}: ${message}`); process.exit(1) }
const object = value => value !== null && typeof value === "object" && !Array.isArray(value)
const position = value => object(value) && Number.isSafeInteger(value.seq) && value.seq >= 0 &&
  typeof value.hash === "string" && /^[0-9a-f]{64}$/.test(value.hash)
let h
try { h = JSON.parse(process.env.SYSTEMA_HEALTH_BODY || "") }
catch { fail("/api/health did not return JSON") }
if (!object(h) || h.ready !== true) fail("writer is not ready")
if (!position(h.record) || h.record.halted !== null || !position(h.projection)) {
  fail("record/projection positions are absent, malformed, or halted")
}
if (h.record.seq !== h.projection.seq || h.record.hash !== h.projection.hash || h.lag !== 0) {
  fail("projection does not name the record head")
}
if (h.applicationReleaseId !== expectedRelease) {
  fail(`application release is ${String(h.applicationReleaseId)}, expected ${expectedRelease}`)
}
if (!object(h.runtimePolicy) || h.runtimePolicy.environment !== expectedEnvironment) {
  fail(`runtime environment is ${String(h.runtimePolicy?.environment)}, expected ${expectedEnvironment}`)
}
if (!object(h.runtimePolicy.authority) || h.runtimePolicy.authority.shadowLog !== true ||
    h.runtimePolicy.authority.flipWrites !== true) {
  fail("runtime is not the canonical shadow-log and flip-writes authority")
}
if (!object(h.runtimePolicy.dials)) fail("runtime dials are absent or malformed")
if (typeof h.databaseInstance !== "string" || !/^[0-9a-f]{64}$/.test(h.databaseInstance)) {
  fail("database instance identity is absent or malformed")
}
process.stdout.write(`${h.record.seq}\t${h.record.hash}\t${h.databaseInstance}\t${h.applicationReleaseId}`)
NODE
  )
  IFS=$'\t' read -r seq hash database release <<<"$fields"
  [ -n "$seq" ] && [ -n "$hash" ] && [ -n "$database" ] && [ "$release" = "$SYSTEMA_RELEASE_ID" ] \
    || { echo "verify: $name: validated health identity could not be captured" >&2; return 1; }
  case "$name" in
    production)
      PROD_HEALTH_SEQ=$seq
      PROD_HEALTH_HASH=$hash
      PROD_DATABASE_INSTANCE=$database
      ;;
    staging)
      STAGING_HEALTH_SEQ=$seq
      STAGING_HEALTH_HASH=$hash
      STAGING_DATABASE_INSTANCE=$database
      ;;
    *) echo "verify: unsupported runtime tier: $name" >&2; return 64 ;;
  esac
  printf '%s: READY release=%s database=%s seq=%s lag=0 hash=%s\n' \
    "$name" "$release" "$database" "$seq" "$hash"
}

check_window() {
  local name=$1 base=$2 expected_seq=$3 expected_hash=$4 body
  body=$(curl --fail --silent --show-error --max-time 10 "$base/api/window-status")
  SYSTEMA_WINDOW_NAME="$name" SYSTEMA_WINDOW_BODY="$body" \
    SYSTEMA_WINDOW_EXPECTED_SEQ="$expected_seq" SYSTEMA_WINDOW_EXPECTED_HASH="$expected_hash" node <<'NODE'
const name = process.env.SYSTEMA_WINDOW_NAME
const expectedSeq = Number(process.env.SYSTEMA_WINDOW_EXPECTED_SEQ)
const expectedHash = process.env.SYSTEMA_WINDOW_EXPECTED_HASH
const fail = message => { console.error(`verify: ${name}: ${message}`); process.exit(1) }
const object = value => value !== null && typeof value === "object" && !Array.isArray(value)
const position = value => object(value) && Number.isSafeInteger(value.seq) && value.seq >= 0 &&
  typeof value.hash === "string" && /^[0-9a-f]{64}$/.test(value.hash)
let s
try { s = JSON.parse(process.env.SYSTEMA_WINDOW_BODY || "") }
catch { fail("/api/window-status did not return JSON") }
if (!object(s) || !object(s.institution) || s.institution.status !== "ready") {
  fail(`institution is ${s?.institution?.status || "unknown"}`)
}
if (s.status !== "ready") {
  fail(`status is ${String(s.status)}, expected ready`)
}
if (!position(s.institution.record) || s.institution.record.halted !== null ||
    !position(s.institution.projection) || s.institution.lag !== 0 ||
    s.institution.record.seq !== s.institution.projection.seq ||
    s.institution.record.hash !== s.institution.projection.hash) {
  fail("institution does not name one unhalted record/projection head")
}
if (s.institution.record.seq !== expectedSeq || s.institution.record.hash !== expectedHash) {
  fail(`institution head ${s.institution.record.seq}/${s.institution.record.hash} does not match application head ${expectedSeq}/${expectedHash}`)
}
if (!object(s.dependencies)) fail("dependencies are absent or malformed")
for (const dependency of ["application", "archive", "mcp"]) {
  if (!object(s.dependencies[dependency]) || s.dependencies[dependency].status !== "available") {
    fail(`${dependency} dependency is not available`)
  }
}
if (!object(s.dependencies.localInference) ||
    !["available", "not_configured"].includes(s.dependencies.localInference.status)) {
  fail("localInference dependency must be available or explicitly not_configured")
}
console.log(`${name}: READY institution=ready dependencies=available inference=${s.dependencies.localInference.status}`)
NODE
}

if [ "$RUNTIME" -eq 1 ]; then
  if [ "$TIER" = production ] || [ "$TIER" = both ]; then
    run "production record and projection agree" check_health production "$SYSTEMA_PROD_APP_URL"
    run "production gateway names the same application head" check_window production-window \
      "$SYSTEMA_PROD_WINDOW_URL" "$PROD_HEALTH_SEQ" "$PROD_HEALTH_HASH"
  fi
  if [ "$TIER" = staging ] || [ "$TIER" = both ]; then
    run "staging record and projection agree" check_health staging "$SYSTEMA_STAGING_APP_URL"
    run "staging gateway names the same application head" check_window staging-window \
      "$SYSTEMA_STAGING_WINDOW_URL" "$STAGING_HEALTH_SEQ" "$STAGING_HEALTH_HASH"
  fi
  if [ "$TIER" = both ]; then
    [ "$PROD_DATABASE_INSTANCE" != "$STAGING_DATABASE_INSTANCE" ] \
      || { echo "verify: production and staging applications report the same database instance" >&2; exit 1; }
  fi
fi

PROD_INITIAL_SEQ=$PROD_HEALTH_SEQ
PROD_INITIAL_HASH=$PROD_HEALTH_HASH
PROD_INITIAL_DATABASE_INSTANCE=$PROD_DATABASE_INSTANCE
STAGING_INITIAL_SEQ=$STAGING_HEALTH_SEQ
STAGING_INITIAL_HASH=$STAGING_HEALTH_HASH
STAGING_INITIAL_DATABASE_INSTANCE=$STAGING_DATABASE_INSTANCE

assert_record_head() {
  local name=$1 root=$2 expected_seq=$3 expected_hash=$4 phase=$5
  [ -d "$root" ] && [ ! -L "$root" ] \
    || { echo "verify: $name record root is absent, not a directory, or a symlink: $root" >&2; return 1; }
  SYSTEMA_RECORD_NAME="$name" SYSTEMA_RECORD_PATH="$root/events.jsonl" \
    SYSTEMA_RECORD_EXPECTED_SEQ="$expected_seq" SYSTEMA_RECORD_EXPECTED_HASH="$expected_hash" \
    SYSTEMA_RECORD_PHASE="$phase" node <<'NODE'
const { closeSync, constants, fstatSync, openSync, readSync } = require("node:fs")
const name = process.env.SYSTEMA_RECORD_NAME
const path = process.env.SYSTEMA_RECORD_PATH
const expectedSeq = Number(process.env.SYSTEMA_RECORD_EXPECTED_SEQ)
const expectedHash = process.env.SYSTEMA_RECORD_EXPECTED_HASH
const phase = process.env.SYSTEMA_RECORD_PHASE
const fail = message => { console.error(`verify: ${name}: ${message}`); process.exit(1) }
let fd
try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW) }
catch { fail(`canonical events.jsonl is unavailable or unsafe ${phase} fold`) }
try {
  const stat = fstatSync(fd)
  if (!stat.isFile() || stat.size === 0) fail(`canonical events.jsonl is not a non-empty regular file ${phase} fold`)
  let end = stat.size
  const finalByte = Buffer.allocUnsafe(1)
  readSync(fd, finalByte, 0, 1, end - 1)
  if (finalByte[0] === 0x0a) end--
  if (end === 0) fail(`canonical events.jsonl has no final event ${phase} fold`)
  const chunks = []
  let cursor = end
  let bytes = 0
  while (cursor > 0) {
    const length = Math.min(64 * 1024, cursor)
    const start = cursor - length
    const chunk = Buffer.allocUnsafe(length)
    readSync(fd, chunk, 0, length, start)
    const newline = chunk.lastIndexOf(0x0a)
    if (newline !== -1) {
      chunks.unshift(chunk.subarray(newline + 1))
      break
    }
    chunks.unshift(chunk)
    bytes += chunk.length
    if (bytes > 4 * 1024 * 1024) fail("final canonical event exceeds the verification bound")
    cursor = start
  }
  let head
  try { head = JSON.parse(Buffer.concat(chunks).toString("utf8")) }
  catch { fail(`canonical events.jsonl has a malformed final event ${phase} fold`) }
  if (!head || head.seq !== expectedSeq || head.hash !== expectedHash) {
    fail(`canonical filesystem head ${String(head?.seq)}/${String(head?.hash)} does not match observed application head ${expectedSeq}/${expectedHash} ${phase} fold`)
  }
} finally {
  if (fd !== undefined) closeSync(fd)
}
NODE
}

if [ "$FULL" -eq 1 ]; then
  run "optimized application build" tools/ops/release-build.sh
  privacy_records=()
  if [ "$TIER" = production ] || [ "$TIER" = both ]; then
    privacy_records+=("${SYSTEMA_PROD_RECORD_ROOT:?SYSTEMA_PROD_RECORD_ROOT is required for full verification}")
  fi
  if [ "$TIER" = staging ] || [ "$TIER" = both ]; then
    privacy_records+=("${SYSTEMA_STAGING_RECORD_ROOT:?SYSTEMA_STAGING_RECORD_ROOT is required for full verification}")
  fi
  run "explicit record privacy gate" npx tsx tools/privacy-scan.ts --json "${privacy_records[@]}"
fi

if [ "$RECORDS" -eq 1 ]; then
  if [ -n "$(git status --porcelain --untracked-files=all)" ]; then
    echo "verify:release record folds require a clean commit so verifier-run can lock dependencies" >&2
    exit 70
  fi
  if [ "$TIER" = both ]; then
    prod_record=$(realpath -e -- "${SYSTEMA_PROD_RECORD_ROOT:?SYSTEMA_PROD_RECORD_ROOT is required for record verification}") \
      || { echo "verify: production record root is unavailable" >&2; exit 66; }
    staging_record=$(realpath -e -- "${SYSTEMA_STAGING_RECORD_ROOT:?SYSTEMA_STAGING_RECORD_ROOT is required for record verification}") \
      || { echo "verify: staging record root is unavailable" >&2; exit 66; }
    [ "$prod_record" != "$staging_record" ] \
      || { echo "verify: production and staging record roots resolve to the same directory" >&2; exit 64; }
  fi
  if [ "$TIER" = production ] || [ "$TIER" = both ]; then
    assert_record_head production "$SYSTEMA_PROD_RECORD_ROOT" "$PROD_HEALTH_SEQ" "$PROD_HEALTH_HASH" before
    run "production record folds under the committed verifier" tools/verifier-run.sh npx tsx tools/systema-verify.ts \
      "${SYSTEMA_PROD_RECORD_ROOT:?SYSTEMA_PROD_RECORD_ROOT is required for record verification}"
    assert_record_head production "$SYSTEMA_PROD_RECORD_ROOT" "$PROD_HEALTH_SEQ" "$PROD_HEALTH_HASH" after
  fi
  if [ "$TIER" = staging ] || [ "$TIER" = both ]; then
    assert_record_head staging "$SYSTEMA_STAGING_RECORD_ROOT" "$STAGING_HEALTH_SEQ" "$STAGING_HEALTH_HASH" before
    run "staging record folds under the committed verifier" tools/verifier-run.sh npx tsx tools/systema-verify.ts \
      "${SYSTEMA_STAGING_RECORD_ROOT:?SYSTEMA_STAGING_RECORD_ROOT is required for record verification}"
    assert_record_head staging "$SYSTEMA_STAGING_RECORD_ROOT" "$STAGING_HEALTH_SEQ" "$STAGING_HEALTH_HASH" after
  fi
fi

check_stack_release_manifest() {
  local name value
  local -a stack_validation_args
  for name in SYSTEMA_STACK_RELEASE_MANIFEST SYSTEMA_STACK_ENV_FILE \
    SYSTEMA_CONSTRUCTUM_RELEASE_ROOT SYSTEMA_WINDOW_ROOT SYSTEMA_MCP_ROOT SYSTEMA_CHAIN_ROOT \
    SYSTEMA_LAWBOOK_DIR SYSTEMA_VERIFY_PKG_DIR SYSTEMA_PROD_RULESET_EVIDENCE SYSTEMA_OPS_ROOT; do
    value=${!name-}
    [ -n "$value" ] || { echo "verify: $name is required with --release-evidence" >&2; return 64; }
    [[ "$value" == /* ]] || { echo "verify: $name must be absolute" >&2; return 64; }
  done
  if [ "$TIER" = both ]; then
    value=${SYSTEMA_STAGING_RULESET_EVIDENCE-}
    [ -n "$value" ] || { echo "verify: SYSTEMA_STAGING_RULESET_EVIDENCE is required with --tier both" >&2; return 64; }
    [[ "$value" == /* ]] \
      || { echo "verify: SYSTEMA_STAGING_RULESET_EVIDENCE must be absolute" >&2; return 64; }
  fi
  local validator="$SYSTEMA_OPS_ROOT/systema/validate-stack-release-manifest.sh"
  [ -f "$validator" ] && [ ! -L "$validator" ] && [ -x "$validator" ] \
    || { echo "verify: the configured stack manifest validator is unavailable or unsafe" >&2; return 1; }
  stack_validation_args=(
    --tier "$TIER" \
    "$SYSTEMA_STACK_RELEASE_MANIFEST" \
    "$SYSTEMA_STACK_ENV_FILE" \
    "$ROOT" \
    "$SYSTEMA_CONSTRUCTUM_RELEASE_ROOT" \
    "$SYSTEMA_WINDOW_ROOT" \
    "$SYSTEMA_MCP_ROOT" \
    "$SYSTEMA_CHAIN_ROOT" \
    "$SYSTEMA_LAWBOOK_DIR" \
    "$SYSTEMA_VERIFY_PKG_DIR" \
    "$SYSTEMA_PROD_RULESET_EVIDENCE"
  )
  [ "$TIER" != both ] || stack_validation_args+=("$SYSTEMA_STAGING_RULESET_EVIDENCE")
  stack_validation_args+=("$SYSTEMA_OPS_ROOT")
  "$validator" "${stack_validation_args[@]}"
}

assert_root_protected_tree() {
  local input=$1 label=$2 resolved cursor owner mode unsafe
  if [ "${NODE_ENV:-}" = test ] && [ "${SYSTEMA_RELEASE_TEST_MODE:-}" = 1 ] && [[ "$input" == /tmp/* ]]; then
    return 0
  fi
  resolved=$(realpath -e -- "$input" 2>/dev/null) \
    || { echo "verify: $label is unavailable" >&2; return 1; }
  [ "$resolved" = "$input" ] && [ -d "$resolved" ] && [ ! -L "$resolved" ] \
    || { echo "verify: $label must be one canonical non-symlink directory" >&2; return 1; }
  cursor=$resolved
  while [ "$cursor" != / ]; do
    owner=$(stat -c %u "$cursor" 2>/dev/null) || return 1
    mode=$(stat -c %a "$cursor" 2>/dev/null) || return 1
    [ "$owner" = 0 ] && [ $((8#$mode & 8#22)) -eq 0 ] \
      || { echo "verify: $label or one ancestor is not root-owned and write-protected" >&2; return 1; }
    cursor=$(dirname "$cursor")
  done
  unsafe=$(find -P "$resolved" -xdev \( ! -uid 0 -o \( ! -type l -perm /022 \) \) -print -quit) \
    || { echo "verify: could not inspect $label ownership and modes" >&2; return 1; }
  [ -z "$unsafe" ] \
    || { echo "verify: $label contains caller-writable or non-root-owned bytes: $unsafe" >&2; return 1; }
}

assert_root_protected_file() {
  local input=$1 label=$2 resolved cursor owner mode
  if [ "${NODE_ENV:-}" = test ] && [ "${SYSTEMA_RELEASE_TEST_MODE:-}" = 1 ] && [[ "$input" == /tmp/* ]]; then
    return 0
  fi
  resolved=$(realpath -e -- "$input" 2>/dev/null) \
    || { echo "verify: $label is unavailable" >&2; return 1; }
  [ "$resolved" = "$input" ] && [ -f "$resolved" ] && [ ! -L "$resolved" ] \
    || { echo "verify: $label must be one canonical non-symlink file" >&2; return 1; }
  cursor=$resolved
  while [ "$cursor" != / ]; do
    owner=$(stat -c %u "$cursor" 2>/dev/null) || return 1
    mode=$(stat -c %a "$cursor" 2>/dev/null) || return 1
    [ "$owner" = 0 ] && [ $((8#$mode & 8#22)) -eq 0 ] \
      || { echo "verify: $label or one ancestor is not root-owned and write-protected" >&2; return 1; }
    cursor=$(dirname "$cursor")
  done
}

same_sha256() {
  local path=$1 expected=$2 label=$3
  [ "$(sha256sum "$path" | awk '{print $1}')" = "$expected" ] \
    || { echo "verify: $label changed during release verification" >&2; return 1; }
}

if [ "$RELEASE_EVIDENCE" -eq 1 ]; then
  release_tsx="$SYSTEMA_CONSTRUCTUM_RELEASE_ROOT/node_modules/.bin/tsx"
  release_evidence_tool="$SYSTEMA_CONSTRUCTUM_RELEASE_ROOT/tools/release-evidence.ts"
  release_id_file="$SYSTEMA_CONSTRUCTUM_RELEASE_ROOT/.release-id"
  stack_validator="$SYSTEMA_OPS_ROOT/systema/validate-stack-release-manifest.sh"
  release_tsx_resolved=$(realpath -e -- "$release_tsx" 2>/dev/null || true)
  release_root_resolved=$(realpath -e -- "$SYSTEMA_CONSTRUCTUM_RELEASE_ROOT" 2>/dev/null || true)
  [ -n "$release_tsx_resolved" ] && [ -n "$release_root_resolved" ] &&
    [[ "$release_tsx_resolved" == "$release_root_resolved/"* ]] && [ -f "$release_tsx_resolved" ] &&
    [ -x "$release_tsx_resolved" ] && [ -f "$release_evidence_tool" ] && [ ! -L "$release_evidence_tool" ] \
    || { echo "verify: sealed release evidence tool or its local tsx runtime is unavailable or unsafe" >&2; exit 1; }
  [ -f "$release_id_file" ] && [ ! -L "$release_id_file" ] &&
    [ "$(wc -l <"$release_id_file")" -eq 1 ] && [ "$(cat "$release_id_file")" = "$SYSTEMA_RELEASE_ID" ] \
    || { echo "verify: selected sealed Constructum release id differs from SYSTEMA_RELEASE_ID" >&2; exit 1; }
  assert_root_protected_tree "$release_root_resolved" "sealed Constructum release" || exit 1
  assert_root_protected_tree "$SYSTEMA_OPS_ROOT" "installed stack validator release" || exit 1
  assert_root_protected_file "$SYSTEMA_STACK_RELEASE_MANIFEST" "selected stack release manifest" || exit 1
  validator_sha=$(sha256sum "$stack_validator" | awk '{print $1}')
  release_tsx_sha=$(sha256sum "$release_tsx_resolved" | awk '{print $1}')
  release_evidence_tool_sha=$(sha256sum "$release_evidence_tool" | awk '{print $1}')
  stack_manifest_sha=$(sha256sum "$SYSTEMA_STACK_RELEASE_MANIFEST" | awk '{print $1}')
  run "exact stack release manifest and immutable inputs" check_stack_release_manifest
  same_sha256 "$stack_validator" "$validator_sha" "stack release validator" || exit 1
  same_sha256 "$SYSTEMA_STACK_RELEASE_MANIFEST" "$stack_manifest_sha" "stack release manifest" || exit 1
  same_sha256 "$release_tsx_resolved" "$release_tsx_sha" "sealed tsx runtime" || exit 1
  same_sha256 "$release_evidence_tool" "$release_evidence_tool_sha" "sealed release evidence tool" || exit 1

  # Bracket the expensive gate. A cut that advances while tests/build/folds run is not the exact
  # stable sampled candidate proved by the dossier and must be collected and checked again.
  run "production release cut remains stable and ready" check_health production "$SYSTEMA_PROD_APP_URL"
  run "production Window remains completely ready" check_window production-window \
    "$SYSTEMA_PROD_WINDOW_URL" "$PROD_HEALTH_SEQ" "$PROD_HEALTH_HASH"
  [ "$PROD_HEALTH_SEQ/$PROD_HEALTH_HASH/$PROD_DATABASE_INSTANCE" = \
      "$PROD_INITIAL_SEQ/$PROD_INITIAL_HASH/$PROD_INITIAL_DATABASE_INSTANCE" ] \
    || { echo "verify: production record or database instance moved during release verification" >&2; exit 1; }
  assert_record_head production "$SYSTEMA_PROD_RECORD_ROOT" "$PROD_HEALTH_SEQ" "$PROD_HEALTH_HASH" at-final-evidence
  if [ "$TIER" = both ]; then
    run "staging release cut remains stable and ready" check_health staging "$SYSTEMA_STAGING_APP_URL"
    run "staging Window remains completely ready" check_window staging-window \
      "$SYSTEMA_STAGING_WINDOW_URL" "$STAGING_HEALTH_SEQ" "$STAGING_HEALTH_HASH"
    [ "$STAGING_HEALTH_SEQ/$STAGING_HEALTH_HASH/$STAGING_DATABASE_INSTANCE" = \
        "$STAGING_INITIAL_SEQ/$STAGING_INITIAL_HASH/$STAGING_INITIAL_DATABASE_INSTANCE" ] \
      || { echo "verify: staging record or database instance moved during release verification" >&2; exit 1; }
    [ "$PROD_DATABASE_INSTANCE" != "$STAGING_DATABASE_INSTANCE" ] \
      || { echo "verify: production and staging applications report the same database instance" >&2; exit 1; }
    assert_record_head staging "$SYSTEMA_STAGING_RECORD_ROOT" "$STAGING_HEALTH_SEQ" "$STAGING_HEALTH_HASH" at-final-evidence
  fi

  release_evidence_environment=(
    SYSTEMA_RELEASE_SOURCE_ROOT="$release_root_resolved"
    SYSTEMA_OBSERVED_PROD_SEQ="$PROD_HEALTH_SEQ"
    SYSTEMA_OBSERVED_PROD_HASH="$PROD_HEALTH_HASH"
    SYSTEMA_OBSERVED_PROD_DATABASE_INSTANCE="$PROD_DATABASE_INSTANCE"
  )
  release_evidence_env=(env)
  if [ "$TIER" = both ]; then
    release_evidence_environment+=(
      SYSTEMA_OBSERVED_STAGING_SEQ="$STAGING_HEALTH_SEQ"
      SYSTEMA_OBSERVED_STAGING_HASH="$STAGING_HEALTH_HASH"
      SYSTEMA_OBSERVED_STAGING_DATABASE_INSTANCE="$STAGING_DATABASE_INSTANCE"
    )
  else
    # Production proof is deliberately independent of ambient/stale staging configuration.
    release_evidence_env+=(
      -u SYSTEMA_OBSERVED_STAGING_SEQ
      -u SYSTEMA_OBSERVED_STAGING_HASH
      -u SYSTEMA_OBSERVED_STAGING_DATABASE_INSTANCE
      -u SYSTEMA_STAGING_RECORD_ROOT
    )
  fi
  run "SHA-pinned reconstruction, projection, migration, and restore evidence" "${release_evidence_env[@]}" \
    "${release_evidence_environment[@]}" "$release_tsx_resolved" "$release_evidence_tool"
  same_sha256 "$stack_validator" "$validator_sha" "stack release validator" || exit 1
  same_sha256 "$SYSTEMA_STACK_RELEASE_MANIFEST" "$stack_manifest_sha" "stack release manifest" || exit 1
  same_sha256 "$release_tsx_resolved" "$release_tsx_sha" "sealed tsx runtime" || exit 1
  same_sha256 "$release_evidence_tool" "$release_evidence_tool_sha" "sealed release evidence tool" || exit 1
  # Close the sampled interval after dossier parsing. This detects ordinary concurrent movement;
  # it is still a preflight, not a write barrier. Rollout must hold external mutation ingress and
  # background writers closed through the final evidence capture, verification, and cutover.
  run "production release cut remained stable across evidence validation" check_health production "$SYSTEMA_PROD_APP_URL"
  run "production Window remained ready across evidence validation" check_window production-window \
    "$SYSTEMA_PROD_WINDOW_URL" "$PROD_HEALTH_SEQ" "$PROD_HEALTH_HASH"
  [ "$PROD_HEALTH_SEQ/$PROD_HEALTH_HASH/$PROD_DATABASE_INSTANCE" = \
      "$PROD_INITIAL_SEQ/$PROD_INITIAL_HASH/$PROD_INITIAL_DATABASE_INSTANCE" ] \
    || { echo "verify: production record or database instance moved across release evidence validation" >&2; exit 1; }
  assert_record_head production "$SYSTEMA_PROD_RECORD_ROOT" "$PROD_HEALTH_SEQ" "$PROD_HEALTH_HASH" after-final-evidence
  if [ "$TIER" = both ]; then
    run "staging release cut remained stable across evidence validation" check_health staging "$SYSTEMA_STAGING_APP_URL"
    run "staging Window remained ready across evidence validation" check_window staging-window \
      "$SYSTEMA_STAGING_WINDOW_URL" "$STAGING_HEALTH_SEQ" "$STAGING_HEALTH_HASH"
    [ "$STAGING_HEALTH_SEQ/$STAGING_HEALTH_HASH/$STAGING_DATABASE_INSTANCE" = \
        "$STAGING_INITIAL_SEQ/$STAGING_INITIAL_HASH/$STAGING_INITIAL_DATABASE_INSTANCE" ] \
      || { echo "verify: staging record or database instance moved across release evidence validation" >&2; exit 1; }
    assert_record_head staging "$SYSTEMA_STAGING_RECORD_ROOT" "$STAGING_HEALTH_SEQ" "$STAGING_HEALTH_HASH" after-final-evidence
  fi
fi

printf '\nSYSTEMA VERIFY: PASS (%d gates)\n' "$STEP"
