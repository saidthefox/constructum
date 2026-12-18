#!/usr/bin/env bash
# systemd >= 254 hands LoadCredential= files to a unit as root-owned 0440 files (the unit's user
# reads them through an ACL) inside a root-owned, non-world-accessible per-unit credentials
# directory. Treat exactly that shape as private (0400); report every other file's literal mode.
credential_effective_mode() {
  local path=$1 mode dir
  mode=$(stat -c '%a' -- "$path" 2>/dev/null) || return 1
  if [ "$mode" = 440 ] && [ -n "${CREDENTIALS_DIRECTORY:-}" ] &&
     [ "$(stat -c '%u' -- "$path")" = 0 ] &&
     dir=$(realpath -e -- "$CREDENTIALS_DIRECTORY" 2>/dev/null) &&
     [ "$(dirname -- "$(realpath -e -- "$path")")" = "$dir" ] &&
     [ "$(stat -c '%u' -- "$dir")" = 0 ] &&
     [ $((8#$(stat -c '%a' -- "$dir") & 07)) -eq 0 ]; then
    printf '400\n'
  else
    printf '%s\n' "$mode"
  fi
}
# Export the allowlisted historical projection as one verified, atomically selected generation.
set -Eeuo pipefail
umask 077

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
# shellcheck source=tools/ops/lib/release-gate.sh
. "$ROOT/tools/ops/lib/release-gate.sh"
# shellcheck source=tools/ops/lib/status.sh
. "$ROOT/tools/ops/lib/status.sh"
systema_require_immutable_release "$ROOT"

ARCHIVE_ROOT=${SYSTEMA_ARCHIVE_ROOT:?SYSTEMA_ARCHIVE_ROOT is required}
[[ "$ARCHIVE_ROOT" == /* ]] && [[ "/$ARCHIVE_ROOT/" != *"/../"* ]] \
  || { echo "BLOCKED: archive root must be an absolute canonical path" >&2; exit 64; }
[ "$ARCHIVE_ROOT" = /var/lib/systema/archive ] \
  || { echo "BLOCKED: archive root must be the fixed service leaf" >&2; exit 64; }
CREDENTIAL_ROOT=${CREDENTIALS_DIRECTORY:-}
DATABASE_URL_FILE=${SYSTEMA_ARCHIVE_DATABASE_URL_FILE:-${CREDENTIAL_ROOT:+$CREDENTIAL_ROOT/database-url}}
PYTHON_BIN=${SYSTEMA_PYTHON3_BIN:?SYSTEMA_PYTHON3_BIN is required}
systema_require_pinned_executable "$PYTHON_BIN" "${SYSTEMA_PYTHON3_SHA256:-}"
[ -f "$DATABASE_URL_FILE" ] && [ ! -L "$DATABASE_URL_FILE" ] && [ -r "$DATABASE_URL_FILE" ] \
  || { echo "BLOCKED: dedicated archive database credential is absent or is a symlink" >&2; exit 1; }
case "$(credential_effective_mode "$DATABASE_URL_FILE")" in 400|600) ;; *) echo "BLOCKED: archive database credential must have mode 0400 or 0600" >&2; exit 1 ;; esac
DATABASE_URL=$(tr -d '\r\n' <"$DATABASE_URL_FILE")
[[ "$DATABASE_URL" == postgresql://* ]] || { DATABASE_URL=""; echo "BLOCKED: archive database credential is malformed" >&2; exit 1; }

# This export is an allowlisted public artifact. The producer retains write authority on the
# selector root, while the offsite identity must be able to traverse and verify every generation.
install -d -m 0755 "$ARCHIVE_ROOT/.generations"
exec 9>"$ARCHIVE_ROOT/.export.lock"
flock -w 60 9 || { echo "BLOCKED: another archive export holds the lock" >&2; exit 75; }
TMP=$(mktemp -d "$ARCHIVE_ROOT/.incoming.XXXXXX")
outcome=failed
detail="historical archive export failed before atomic promotion"
facts='{}'
cleanup() {
  local rc=$?
  DATABASE_URL=""
  [ ! -e "$TMP" ] || chmod -R u+w,g-s -- "$TMP" 2>/dev/null || true
  rm -rf -- "$TMP"
  systema_status_write archive-export "$outcome" "$detail" "$facts" || true
  return "$rc"
}
trap cleanup EXIT

if ! output=$(cd "$ROOT" && DATABASE_URL="$DATABASE_URL" timeout 1800 \
  "$ROOT/node_modules/.bin/tsx" tools/export-archive.ts "$TMP" 2>&1); then
  output=""
  echo "archive export refused; tool output suppressed because database clients can include credentials" >&2
  exit 1
fi
DATABASE_URL=""
output=""
[ -s "$TMP/manifest.json" ] || { echo "BLOCKED: archive export emitted no manifest" >&2; exit 1; }
find -P "$TMP" -type l -print -quit | grep -q . && { echo "BLOCKED: archive contains a symbolic link" >&2; exit 1; }
"$PYTHON_BIN" - "$TMP" <<'PY'
import hashlib, json, os, re, sys
root = sys.argv[1]
with open(os.path.join(root, "manifest.json"), encoding="utf-8") as handle:
    manifest = json.load(handle)
listed = {}
for shard in manifest.get("shards", []):
    name, digest = shard.get("file"), shard.get("sha256")
    if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9._/-]+", name) or ".." in name.split("/"):
        raise SystemExit("unsafe archive manifest path")
    if name in listed or not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest):
        raise SystemExit("duplicate or malformed archive manifest entry")
    listed[name] = digest
actual = set()
for directory, dirs, files in os.walk(root, followlinks=False):
    dirs.sort()
    for filename in files:
        rel = os.path.relpath(os.path.join(directory, filename), root)
        if rel != "manifest.json": actual.add(rel)
if actual != set(listed): raise SystemExit("archive manifest is not exhaustive")
for name, expected in listed.items():
    digest = hashlib.sha256()
    with open(os.path.join(root, name), "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""): digest.update(chunk)
    actual_digest = digest.hexdigest()
    if actual_digest != expected: raise SystemExit("archive shard checksum mismatch")
PY
(
  cd "$TMP"
  find -P . -type f ! -name FILES.sha256 -printf '%P\n' | LC_ALL=C sort | while IFS= read -r item; do sha256sum -- "$item"; done
) >"$TMP/FILES.sha256"
generation=$(sha256sum "$TMP/FILES.sha256" | awk '{print $1}')
verify_generation() {
  local directory=$1 expected=$2 actual listed
  [ -d "$directory" ] && [ ! -L "$directory" ] && [ -s "$directory/FILES.sha256" ] || return 1
  ! find -P "$directory" -type l -print -quit | grep -q . || return 1
  [ "$(sha256sum "$directory/FILES.sha256" | awk '{print $1}')" = "$expected" ] || return 1
  systema_verify_manifest "$(realpath -e -- "$directory")" FILES.sha256 || return 1
  actual=$(cd "$directory" && find -P . -type f ! -name FILES.sha256 -printf '%P\n' | LC_ALL=C sort) || return 1
  listed=$(while IFS= read -r line || [ -n "$line" ]; do printf '%s\n' "${line:66}"; done \
    <"$directory/FILES.sha256" | LC_ALL=C sort) || return 1
  [ "$actual" = "$listed" ]
}
final="$ARCHIVE_ROOT/.generations/$generation"
if [ -e "$final" ]; then
  verify_generation "$final" "$generation" && cmp -s "$TMP/FILES.sha256" "$final/FILES.sha256" \
    || { echo "BLOCKED: archive generation id already names different bytes" >&2; exit 1; }
  rm -rf -- "$TMP"
else
  # The archive root is set-group-ID, so every staged directory inherits the bit. Five-digit modes
  # clear it rather than re-assert it (sandboxed units may not set it), and the top stays writable
  # until its cross-directory rename rewrites "..".
  find "$TMP" -type f -exec chmod 00444 {} +
  find "$TMP" -mindepth 1 -type d -exec chmod 00555 {} +
  mv -- "$TMP" "$final"
  chmod 00555 "$final"
fi
verify_generation "$final" "$generation" \
  || { echo "BLOCKED: promoted archive generation is incomplete or checksum-invalid" >&2; exit 1; }
next="$ARCHIVE_ROOT/.current.next.$$"
rm -f -- "$next"
ln -s ".generations/$generation" "$next"
mv -Tf -- "$next" "$ARCHIVE_ROOT/current"
[ "$(realpath -e -- "$ARCHIVE_ROOT/current")" = "$(realpath -e -- "$final")" ] || exit 1
outcome=ok
detail="allowlisted historical archive was verified and atomically promoted"
facts=$(jq -n --arg generation "$generation" '{generation:$generation}')
printf 'archive generation %s promoted\n' "$generation"
