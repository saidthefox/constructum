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
# Copy only verified public/research generations into the dedicated offsite repository and push
# through one pinned SSH identity. Activation remains an explicit production-authority decision.
set -Eeuo pipefail
umask 077

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
# shellcheck source=tools/ops/lib/release-gate.sh
. "$ROOT/tools/ops/lib/release-gate.sh"
# shellcheck source=tools/ops/lib/status.sh
. "$ROOT/tools/ops/lib/status.sh"
systema_require_immutable_release "$ROOT"
[ "${SYSTEMA_OFFSITE_PUSH_ENABLED:-}" = approved ] \
  || { echo "BLOCKED: offsite publication is disabled until SYSTEMA_OFFSITE_PUSH_ENABLED=approved" >&2; exit 1; }

D=${SYSTEMA_OFFSITE_REPOSITORY:?SYSTEMA_OFFSITE_REPOSITORY is required}
PUBLIC=${SYSTEMA_PUBLIC_RECORD_ROOT:?SYSTEMA_PUBLIC_RECORD_ROOT is required}
ARCHIVE=${SYSTEMA_ARCHIVE_CURRENT:?SYSTEMA_ARCHIVE_CURRENT is required}
REMOTE=${SYSTEMA_OFFSITE_REMOTE_NAME:-offsite}
EXPECTED_REMOTE=${SYSTEMA_OFFSITE_EXPECTED_REMOTE:-}
GIT_BIN=${SYSTEMA_GIT_BIN:-/usr/bin/git}
SSH_BIN=${SYSTEMA_SSH_BIN:-/usr/bin/ssh}
RSYNC_BIN=${SYSTEMA_RSYNC_BIN:-/usr/bin/rsync}
CREDENTIAL_ROOT=${CREDENTIALS_DIRECTORY:-}
SSH_KEY=${SYSTEMA_OFFSITE_SSH_KEY_FILE:-${CREDENTIAL_ROOT:+$CREDENTIAL_ROOT/offsite-key}}
KNOWN_HOSTS=${SYSTEMA_OFFSITE_KNOWN_HOSTS_FILE:-${CREDENTIAL_ROOT:+$CREDENTIAL_ROOT/offsite-known-hosts}}
[[ "$D" == /* ]] && [[ "/$D/" != *"/../"* ]] \
  || { echo "BLOCKED: offsite repository must be an absolute canonical path" >&2; exit 64; }
[ "$D" = /var/lib/systema/offsite ] && [ "$PUBLIC" = /var/lib/systema/public/prod ] && \
  [ "$ARCHIVE" = /var/lib/systema/archive/current ] \
  || { echo "BLOCKED: offsite inputs must match the fixed service topology" >&2; exit 64; }
[[ "$REMOTE" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] \
  || { echo "BLOCKED: invalid offsite remote name or option-like value" >&2; exit 64; }
[ -n "$EXPECTED_REMOTE" ] || { echo "BLOCKED: exact offsite remote URL is not configured" >&2; exit 1; }
systema_require_pinned_executable "$GIT_BIN" "${SYSTEMA_GIT_SHA256:-}"
systema_require_pinned_executable "$SSH_BIN" "${SYSTEMA_SSH_SHA256:-}"
systema_require_pinned_executable "$RSYNC_BIN" "${SYSTEMA_RSYNC_SHA256:-}"
[ -f "$SSH_KEY" ] && [ ! -L "$SSH_KEY" ] && [ -r "$SSH_KEY" ] && \
  [ -f "$KNOWN_HOSTS" ] && [ ! -L "$KNOWN_HOSTS" ] && [ -r "$KNOWN_HOSTS" ] \
  || { echo "BLOCKED: isolated offsite SSH credentials are absent or are symlinks" >&2; exit 1; }
for credential in "$SSH_KEY" "$KNOWN_HOSTS"; do
  case "$(credential_effective_mode "$credential")" in 400|600) ;; *) echo "BLOCKED: offsite SSH credentials must have mode 0400 or 0600" >&2; exit 1 ;; esac
done
[[ "$SSH_KEY" =~ ^/[A-Za-z0-9._/-]+$ ]] && [[ "$KNOWN_HOSTS" =~ ^/[A-Za-z0-9._/-]+$ ]] \
  || { echo "BLOCKED: offsite credential paths are not canonical" >&2; exit 64; }
[ -d "$D" ] && [ ! -L "$D" ] || { echo "BLOCKED: offsite repository is absent or is a symlink" >&2; exit 1; }
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
git_safe() { "$GIT_BIN" -c core.hooksPath=/dev/null -c credential.helper= "$@"; }
git_safe -C "$D" rev-parse --is-inside-work-tree >/dev/null 2>&1 || { echo "BLOCKED: offsite target is not a Git worktree" >&2; exit 1; }
[ "$(git_safe -C "$D" branch --show-current)" = main ] || { echo "BLOCKED: offsite worktree is not on main" >&2; exit 1; }
[ "$(git_safe -C "$D" remote get-url "$REMOTE" 2>/dev/null || true)" = "$EXPECTED_REMOTE" ] \
  || { echo "BLOCKED: configured offsite remote does not match the approved URL" >&2; exit 1; }

outcome=failed
detail="offsite publication failed before the remote acknowledged the verified generation"
facts='{}'
finish() { local rc=$?; systema_status_write offsite-push "$outcome" "$detail" "$facts" || true; return "$rc"; }
trap finish EXIT

for changed in $(
  { git_safe -C "$D" diff --name-only; git_safe -C "$D" diff --cached --name-only; git_safe -C "$D" ls-files --others --exclude-standard; } |
    LC_ALL=C sort -u
); do
  case "$changed" in prod/*|archive/*) ;; *) echo "BLOCKED: unrelated offsite worktree change: $changed" >&2; exit 1 ;; esac
done

verify_generation() {
  local pointer=$1 generation_root=$2 resolved generation actual listed
  resolved=$(realpath -e -- "$pointer") || return 1
  [[ "$resolved/" == "$generation_root/"* ]] || return 1
  generation=$(basename "$resolved")
  [[ "$generation" =~ ^[0-9a-f]{64}$ ]] || return 1
  [ -s "$resolved/FILES.sha256" ] && \
    [ "$(sha256sum "$resolved/FILES.sha256" | awk '{print $1}')" = "$generation" ] || return 1
  ! find -P "$resolved" -type l -print -quit | grep -q . || return 1
  systema_verify_manifest "$resolved" FILES.sha256 || return 1
  actual=$(cd "$resolved" && find -P . -type f ! -name FILES.sha256 -printf '%P\n' | LC_ALL=C sort) || return 1
  listed=$(while IFS= read -r line || [ -n "$line" ]; do printf '%s\n' "${line:66}"; done \
    <"$resolved/FILES.sha256" | LC_ALL=C sort) || return 1
  [ "$actual" = "$listed" ] || return 1
  printf '%s\n' "$resolved"
}
PUBLIC=$(verify_generation "$PUBLIC" /var/lib/systema/public/.generations/prod) \
  || { echo "BLOCKED: current public generation is incomplete, escapes its root, or has unlisted bytes" >&2; exit 1; }
if privacy_receipt=$(cd "$ROOT" && "$ROOT/node_modules/.bin/tsx" tools/privacy-scan.ts --json "$PUBLIC" 2>/dev/null); then
  privacy_rc=0
else
  privacy_rc=$?
fi
if [ "$privacy_rc" -ne 0 ] || ! jq -e --arg root "$PUBLIC" '
    .schema == "systema.privacy-scan.v1" and .clean == true and .findings == 0 and
    (.targets | type == "array" and length == 1) and .targets[0].root == $root and
    .targets[0].shape == "publication" and .targets[0].sidecar == true and .targets[0].events > 0
  ' >/dev/null <<<"$privacy_receipt"; then
  privacy_receipt=""
  echo "BLOCKED: privacy scanner emitted no clean target-bound verdict for the public generation" >&2
  exit 1
fi
privacy_receipt_sha256=$(printf '%s' "$privacy_receipt" | sha256sum | awk '{print $1}')
privacy_receipt=""
(cd "$ROOT" && "$ROOT/node_modules/.bin/tsx" tools/systema-verify.ts "$PUBLIC" --no-chain >/dev/null 2>&1) \
  || { echo "BLOCKED: verifier refused the public generation" >&2; exit 1; }
ARCHIVE=$(verify_generation "$ARCHIVE" /var/lib/systema/archive/.generations) \
  || { echo "BLOCKED: current historical archive is incomplete, escapes its root, or has unlisted bytes" >&2; exit 1; }
[ -s "$PUBLIC/manifest.json" ] && [ -s "$ARCHIVE/manifest.json" ] \
  || { echo "BLOCKED: verified publication inputs omit their semantic manifests" >&2; exit 1; }

install_tree() {
  local source=$1 name=$2 incoming="$D/.$2.incoming.$$" previous="$D/.$2.previous.$$"
  for stale in "$incoming" "$previous"; do [ ! -e "$stale" ] || chmod -R u+w,g-s -- "$stale"; done
  rm -rf -- "$incoming" "$previous"
  mkdir -p "$incoming"
  "$RSYNC_BIN" -a --chmod=u+w --delete "$source/" "$incoming/"
  (cd "$incoming" && sha256sum --quiet --strict -c FILES.sha256)
  if [ -e "$D/$name" ]; then
    [ -d "$D/$name" ] && [ ! -L "$D/$name" ] || { rm -rf -- "$incoming"; return 1; }
    mv -- "$D/$name" "$previous"
  fi
  if ! mv -- "$incoming" "$D/$name"; then
    [ ! -e "$previous" ] || mv -- "$previous" "$D/$name"
    return 1
  fi
  chmod -R u+w,g-s -- "$previous" 2>/dev/null || true
  rm -rf -- "$previous"
}
install_tree "$PUBLIC" prod
install_tree "$ARCHIVE" archive

git_safe -C "$D" add -A -- prod archive
seq=$(jq -er '.head.seq | select(type == "number" and . >= 0 and floor == .)' "$D/prod/manifest.json")
if ! git_safe -C "$D" diff --cached --quiet; then
  # The service has no home or global config, so name the committer explicitly.
  git_safe -C "$D" -c user.name="systema offsite" -c user.email=offsite@systema \
    commit -q -m "verified Systema public data at record seq $seq"
fi
GIT_SSH_COMMAND="$SSH_BIN -i $SSH_KEY -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$KNOWN_HOSTS" \
  git_safe -C "$D" push -q "$REMOTE" HEAD:main
remote_head=$(GIT_SSH_COMMAND="$SSH_BIN -i $SSH_KEY -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$KNOWN_HOSTS" \
  git_safe -C "$D" ls-remote "$REMOTE" refs/heads/main | awk '{print $1}')
local_head=$(git_safe -C "$D" rev-parse HEAD)
[ "$remote_head" = "$local_head" ] || { echo "BLOCKED: offsite remote did not acknowledge the local commit" >&2; exit 1; }
outcome=ok
detail="verified public and historical generations were acknowledged by the offsite remote"
facts=$(jq -n --argjson seq "$seq" --arg commit "$local_head" --arg privacy "$privacy_receipt_sha256" \
  '{recordSeq:$seq,gitCommit:$commit,privacyReceiptSha256:$privacy}')
printf 'offsite remote acknowledged record seq %s at commit %s\n' "$seq" "$local_head"
