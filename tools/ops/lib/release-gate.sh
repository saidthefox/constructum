#!/usr/bin/env bash
# Shared release-boundary checks for unattended Systema jobs.
#
# Production automation must never infer authority from whichever checkout happens to be at a
# familiar path. A prepared release has five evidence files at its root:
#
#   RELEASE.json            provenance (commit/tree/lockfile hashes)
#   RELEASE.runtime.sha256  files read or executed by runtime/ops jobs
#   RELEASE.image-source.sha256  closed source roster used to build the application image
#   RELEASE.sha256          every regular file and symbolic link in the prepared release
#   .release-id             sha256(RELEASE.sha256)
#
# The activation procedure installs that tree root-owned and non-writable by its service users,
# then writes the exact root and id to /etc/systema/release.conf.  The full manifest is checked at
# install/activation time; the smaller runtime manifest is checked on every invocation.

systema_release_error() {
  printf 'BLOCKED: %s\n' "$*" >&2
  return 1
}

systema_realpath() {
  realpath -e -- "$1" 2>/dev/null
}

# With BuildKit provenance disabled, `--iidfile` can contain the config digest even though the
# local containerd image store addresses the runnable image by its platform-manifest digest.
# Consume the structured build result instead and accept only one Linux/amd64 manifest descriptor.
systema_image_id_from_metadata() {
  local metadata=${1:?build metadata path is required}
  [ -f "$metadata" ] && [ ! -L "$metadata" ] \
    || systema_release_error "build metadata is missing or is a symlink" || return
  SYSTEMA_BUILD_METADATA_PATH="$metadata" node <<'NODE'
const { readFileSync } = require("node:fs")
const fail = message => { console.error(`BLOCKED: ${message}`); process.exit(1) }
let value
try { value = JSON.parse(readFileSync(process.env.SYSTEMA_BUILD_METADATA_PATH, "utf8")) }
catch { fail("build metadata is not valid JSON") }
const digest = value?.["containerimage.digest"]
const descriptor = value?.["containerimage.descriptor"]
if (!/^sha256:[0-9a-f]{64}$/.test(digest ?? "")) fail("build metadata has no manifest digest")
const acceptedMediaTypes = new Set([
  "application/vnd.docker.distribution.manifest.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
])
if (!descriptor || descriptor.digest !== digest || !acceptedMediaTypes.has(descriptor.mediaType) ||
    descriptor.platform?.os !== "linux" || descriptor.platform?.architecture !== "amd64") {
  fail("build metadata does not describe the exact Linux/amd64 image manifest")
}
process.stdout.write(digest)
NODE
}

systema_require_clean_checkout() {
  local root=${1:?release source root is required}
  local status
  git -C "$root" rev-parse --is-inside-work-tree >/dev/null 2>&1 \
    || systema_release_error "source is not a Git worktree: $root" || return
  if ! status=$(git -C "$root" status --porcelain --untracked-files=all); then
    systema_release_error "could not inspect source worktree state: $root"
    return
  fi
  if [ -n "$status" ]; then
    systema_release_error "source worktree is dirty: $root"
    return
  fi
}

# Validate the deliberately simple sha256sum manifest format before asking sha256sum to consume
# it. Release filenames containing backslashes or line breaks are rejected at seal time, so the
# path always begins at byte 67 (64 hex characters, one space, and a file/link marker).
systema_validate_manifest() {
  local root=${1:?release root is required}
  local manifest_name=${2:?manifest name is required}
  root=$(realpath -e -- "$root") \
    || systema_release_error "release root is unreadable" || return
  local manifest="$root/$manifest_name"
  [ -f "$manifest" ] && [ ! -L "$manifest" ] \
    || systema_release_error "release manifest is missing or is a symlink: $manifest" || return

  local line path target link_text marker parent prefix current component
  local -a components=()
  local -A seen=()
  local -A safe_directories=()
  while IFS= read -r line || [ -n "$line" ]; do
    [[ "$line" =~ ^[0-9a-f]{64}\ [\ \*].+ ]] \
      || systema_release_error "malformed entry in $manifest_name" || return
    path=${line:66}
    marker=${line:65:1}
    case "$path" in
      /*|.|..|./*|../*|*/../*|*/..)
        systema_release_error "unsafe path in $manifest_name: $path"
        return
        ;;
    esac
    [[ "$path" != *$'\r'* && "$path" != *$'\n'* && "$path" != *'\\'* ]] \
      || systema_release_error "unsupported filename in $manifest_name" || return
    [ -z "${seen[$path]+x}" ] \
      || systema_release_error "duplicate path in $manifest_name: $path" || return
    seen[$path]=1
    parent=""
    [[ "$path" == */* ]] && parent=${path%/*}
    prefix=""
    components=()
    IFS=/ read -r -a components <<<"$parent"
    for component in "${components[@]}"; do
      [ -n "$component" ] || continue
      prefix=${prefix:+$prefix/}$component
      [ -n "${safe_directories[$prefix]+x}" ] && continue
      current="$root/$prefix"
      [ -d "$current" ] && [ ! -L "$current" ] \
        || systema_release_error "manifest path has a missing or linked parent: $path" || return
      safe_directories[$prefix]=1
    done
    if [ "$marker" = "*" ]; then
      [ -L "$root/$path" ] \
        || systema_release_error "manifest expects a symbolic link at $path" || return
      link_text=$(readlink -- "$root/$path") \
        || systema_release_error "manifest link is unreadable: $path" || return
      [[ "$link_text" != /* && "$link_text" != *$'\r'* && "$link_text" != *$'\n'* && "$link_text" != *'\\'* ]] \
        || systema_release_error "manifest link is not portable: $path" || return
      target=$(realpath -e -- "$root/$path") \
        || systema_release_error "manifest link is missing or broken: $path" || return
      [[ "$target" == "$root"/* ]] \
        || systema_release_error "manifest link escapes release root: $path" || return
    elif [ -L "$root/$path" ] || [ ! -f "$root/$path" ]; then
      systema_release_error "manifest expects a regular file at $path"
      return
    fi
  done <"$manifest"
  [ "${#seen[@]}" -gt 0 ] \
    || systema_release_error "release manifest is empty: $manifest_name" || return
}

# Regular files use `HASH  path`. Links use Systema's explicit `HASH *path` marker and bind their
# literal relative target—not whatever bytes happen to be reachable through it—so directory links
# emitted by Next.js are representable,
# relocatable, and cannot be silently retargeted. The target itself must resolve inside the release
# and all referenced payload bytes remain independently covered by the exhaustive full manifest.
systema_manifest_digest() {
  local root=${1:?release root is required}
  local path=${2:?manifest path is required}
  local target
  if [ -L "$root/$path" ]; then
    target=$(readlink -- "$root/$path") || return 1
    printf '%s\0%s' 'systema.release.symlink.v1' "$target" | sha256sum | awk '{print $1}'
  elif [ -f "$root/$path" ]; then
    sha256sum -- "$root/$path" | awk '{print $1}'
  else
    return 1
  fi
}

systema_emit_manifest_entry() {
  local root=${1:?release root is required}
  local path=${2:?manifest path is required}
  local digest
  digest=$(systema_manifest_digest "$root" "$path") || return 1
  if [ -L "$root/$path" ]; then
    printf '%s *%s\n' "$digest" "$path"
  else
    printf '%s  %s\n' "$digest" "$path"
  fi
}

systema_verify_manifest() {
  local root=${1:?release root is required}
  local manifest_name=${2:?manifest name is required}
  systema_validate_manifest "$root" "$manifest_name" || return
  local line path expected actual regular_manifest
  regular_manifest=$(mktemp) \
    || systema_release_error "could not create manifest verification workspace" || return
  while IFS= read -r line || [ -n "$line" ]; do
    path=${line:66}
    if [ "${line:65:1}" = "*" ]; then
      expected=${line:0:64}
      actual=$(systema_manifest_digest "$root" "$path") || {
        rm -f -- "$regular_manifest"
        systema_release_error "could not hash release link from $manifest_name: $path"
        return
      }
      if [ "$actual" != "$expected" ]; then
        rm -f -- "$regular_manifest"
        systema_release_error "release link does not match $manifest_name: $path"
        return
      fi
    else
      printf '%s\n' "$line" >>"$regular_manifest"
    fi
  done <"$root/$manifest_name"
  if [ -s "$regular_manifest" ] && \
     ! (cd "$root" && sha256sum --quiet --strict -c "$regular_manifest"); then
    rm -f -- "$regular_manifest"
    systema_release_error "release files do not match $manifest_name"
    return
  fi
  rm -f -- "$regular_manifest"
}

# RELEASE.sha256 is exhaustive: an added executable must not become trusted merely because all
# listed files still hash correctly. RELEASE.sha256 and .release-id are the only self-evidencing
# files omitted from the manifest.
systema_verify_full_manifest() (
  local root=${1:?release root is required}
  systema_verify_manifest "$root" RELEASE.sha256 || return

  local inventory_dir actual listed
  inventory_dir=$(mktemp -d) \
    || systema_release_error "could not create manifest inventory workspace" || return
  actual="$inventory_dir/actual"
  listed="$inventory_dir/listed"
  trap 'rm -f -- "$actual" "$listed"; rmdir -- "$inventory_dir" 2>/dev/null || true' EXIT
  (
    cd "$root"
    find -P . -xdev \( -type f -o -type l \) \
      ! -path './RELEASE.sha256' ! -path './.release-id' -printf '%P\n' | LC_ALL=C sort
  ) >"$actual" || systema_release_error "could not enumerate release payload" || return
  while IFS= read -r line || [ -n "$line" ]; do
    printf '%s\n' "${line:66}"
  done <"$root/RELEASE.sha256" | LC_ALL=C sort >"$listed"
  if ! cmp -s -- "$actual" "$listed"; then
    systema_release_error "RELEASE.sha256 is not an exhaustive inventory of the release"
    return
  fi
)

systema_release_test_fixture() {
  [ "${NODE_ENV:-}" = test ] && [ "${SYSTEMA_RELEASE_TEST_MODE:-}" = 1 ] && \
    case "${SYSTEMA_RELEASE_ROOT:-}" in /tmp/*) return 0 ;; *) return 1 ;; esac
}

systema_require_immutable_release() {
  local actual_root=${1:?actual release root is required}
  local configured_root=${SYSTEMA_RELEASE_ROOT:-}
  local configured_id=${SYSTEMA_RELEASE_ID:-}
  [ -n "$configured_root" ] || systema_release_error "SYSTEMA_RELEASE_ROOT is required" || return
  [[ "$configured_id" =~ ^[0-9a-f]{64}$ ]] \
    || systema_release_error "SYSTEMA_RELEASE_ID must be one lowercase sha256" || return

  local actual_real configured_real
  actual_real=$(systema_realpath "$actual_root") \
    || systema_release_error "release root is unreadable: $actual_root" || return
  configured_real=$(systema_realpath "$configured_root") \
    || systema_release_error "configured release root is unreadable: $configured_root" || return
  [ "$actual_real" = "$configured_real" ] \
    || systema_release_error "running source is not the configured release ($actual_real != $configured_real)" || return

  # Establish immutability before trusting or hashing any evidence inside the tree. A service user
  # must not be able to race the verifier by changing a manifest or payload between checks.
  if ! systema_release_test_fixture; then
    [ "$(stat -c '%u' "$actual_real")" = 0 ] \
      || systema_release_error "release root must be owned by root" || return
    local unsafe
    unsafe=$(find -P "$actual_real" -xdev \
      \( \( \( -type f -o -type d \) \( ! -uid 0 -o -perm /022 \) \) -o \
         \( -type l ! -uid 0 \) \) -print -quit)
    [ -z "$unsafe" ] \
      || systema_release_error "release payload is not root-owned/read-only: $unsafe" || return
  fi

  local metadata="$actual_real/RELEASE.json"
  local runtime_manifest="$actual_real/RELEASE.runtime.sha256"
  local image_manifest="$actual_real/RELEASE.image-source.sha256"
  local full_manifest="$actual_real/RELEASE.sha256"
  local id_file="$actual_real/.release-id"
  for required in "$metadata" "$runtime_manifest" "$image_manifest" "$full_manifest" "$id_file"; do
    [ -f "$required" ] && [ ! -L "$required" ] \
      || systema_release_error "release evidence is missing or is a symlink: $required" || return
  done

  [ "$(wc -l <"$id_file")" -eq 1 ] \
    || systema_release_error "release id file must contain exactly one line" || return
  local recorded_id manifest_id declared_lock actual_lock runtime_sha
  local -a runtime_bindings=()
  IFS= read -r recorded_id <"$id_file" || true
  manifest_id=$(sha256sum "$full_manifest" | awk '{print $1}')
  [ "$recorded_id" = "$configured_id" ] && [ "$manifest_id" = "$configured_id" ] \
    || systema_release_error "release id does not bind the installed full manifest" || return
  jq -e '.schema == "systema.release.v2" and
         (.gitCommit | test("^[0-9a-f]{40}$")) and
         (.gitTree | test("^[0-9a-f]{40}$")) and
         (.packageLockSha256 | test("^[0-9a-f]{64}$")) and
         (.sourceDateEpoch | type == "number" and . >= 0 and floor == .)' \
    "$metadata" >/dev/null \
    || systema_release_error "release provenance is malformed" || return
  [ -f "$actual_real/package-lock.json" ] && [ ! -L "$actual_real/package-lock.json" ] \
    || systema_release_error "release package lock is missing or is a symlink" || return
  declared_lock=$(jq -er '.packageLockSha256' "$metadata") \
    || systema_release_error "release provenance has no package-lock hash" || return
  actual_lock=$(sha256sum "$actual_real/package-lock.json" | awk '{print $1}')
  [ "$declared_lock" = "$actual_lock" ] \
    || systema_release_error "release provenance does not bind package-lock.json" || return

  # Runtime verification must remain chained to the selected full-manifest id. Checking only the
  # paths named by a replaceable runtime manifest would let that manifest bless replacement code.
  mapfile -t runtime_bindings < <(grep -E '^[0-9a-f]{64}  RELEASE\.runtime\.sha256$' "$full_manifest" || true)
  [ "${#runtime_bindings[@]}" -eq 1 ] \
    || systema_release_error "full manifest does not uniquely bind RELEASE.runtime.sha256" || return
  runtime_sha=$(sha256sum "$runtime_manifest" | awk '{print $1}')
  [ "$runtime_sha" = "${runtime_bindings[0]:0:64}" ] \
    || systema_release_error "runtime manifest is not bound by the selected release id" || return

  systema_verify_manifest "$actual_real" RELEASE.runtime.sha256 || return
}

systema_require_pinned_executable() {
  local executable=${1:?executable path is required}
  local expected=${2:-}
  [ -x "$executable" ] || systema_release_error "required executable is unavailable: $executable" || return
  [[ "$expected" =~ ^[0-9a-f]{64}$ ]] \
    || systema_release_error "expected executable sha256 is not configured: $executable" || return
  local actual
  actual=$(sha256sum "$executable" | awk '{print $1}')
  [ "$actual" = "$expected" ] \
    || systema_release_error "executable does not match its approved sha256: $executable" || return
}
