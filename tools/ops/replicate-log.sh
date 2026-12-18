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
# Verify one stable record cut, install it as one immutable generation, then atomically move the
# `prod`/`staging` symlink. A failed copy never mixes old and new recovery files.
set -Eeuo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
# shellcheck source=tools/ops/lib/release-gate.sh
. "$ROOT/tools/ops/lib/release-gate.sh"
# shellcheck source=tools/ops/lib/status.sh
. "$ROOT/tools/ops/lib/status.sh"
# shellcheck source=tools/ops/lib/replica-retention.sh
. "$ROOT/tools/ops/lib/replica-retention.sh"
TIER=production
if [ "$#" -gt 0 ]; then
  [ "$#" -eq 2 ] && [ "$1" = --tier ] \
    || { echo "BLOCKED: usage: replicate-log.sh [--tier production|staging|both]" >&2; exit 64; }
  TIER=$2
fi
case "$TIER" in
  production) CHECK_NAME=replication-prod; KINGDOMS=(prod) ;;
  staging) CHECK_NAME=replication-staging; KINGDOMS=(staging) ;;
  both) CHECK_NAME=replication-both; KINGDOMS=(prod staging) ;;
  *) echo "BLOCKED: replication tier must be production, staging, or both" >&2; exit 64 ;;
esac
systema_require_immutable_release "$ROOT"

# Copy a record subtree without asking the kernel for set-group-ID or other special mode bits: the
# record's directories are 2750 and the destination may itself be set-group-ID, and sandboxed units
# may not set those bits. Links and special files are refused before anything is copied.
copy_plain_tree() {
  local src=$1 dst=$2 rel
  [ -z "$(find -P "$src" -mindepth 1 ! -type d ! -type f -print -quit)" ] || return 1
  mkdir -m 0750 -- "$dst" || return 1
  while IFS= read -r -d '' rel; do
    mkdir -m 0750 -- "$dst/$rel" || return 1
  done < <(find -P "$src" -mindepth 1 -type d -printf '%P\0' | LC_ALL=C sort -z)
  while IFS= read -r -d '' rel; do
    cp --reflink=auto --preserve=timestamps -- "$src/$rel" "$dst/$rel" || return 1
  done < <(find -P "$src" -type f -printf '%P\0')
}

LEDGER=${SYSTEMA_REPLICATION_LEDGER:-/var/backups/systema/status/replication/replication.log}
# Retention (2026-09-28): keep the selected generation, the newest RECENT, and the newest of each of the
# last DAYS UTC days on both targets; delete the rest after every successful install. off = never prune.
RETENTION=${SYSTEMA_REPLICA_RETENTION:-on}
RETAIN_RECENT=${SYSTEMA_REPLICA_RETAIN_RECENT:-48}
RETAIN_DAYS=${SYSTEMA_REPLICA_RETAIN_DAYS:-14}
case "$RETENTION" in on|off) ;; *) echo "BLOCKED: SYSTEMA_REPLICA_RETENTION must be on or off" >&2; exit 64 ;; esac
case "$RETAIN_RECENT$RETAIN_DAYS" in *[!0-9]*|"") echo "BLOCKED: SYSTEMA_REPLICA_RETAIN_RECENT and _DAYS must be nonnegative integers" >&2; exit 64 ;; esac
[ "$RETAIN_RECENT" -ge 1 ] || { echo "BLOCKED: SYSTEMA_REPLICA_RETAIN_RECENT must keep at least one generation" >&2; exit 64; }
MINI=${SYSTEMA_REPLICA_HOST:?SYSTEMA_REPLICA_HOST is required}
MINI_DIR=${SYSTEMA_REPLICA_REMOTE_DIR:?SYSTEMA_REPLICA_REMOTE_DIR is required}
SCRATCH=${SYSTEMA_REPLICA_ROOT:?SYSTEMA_REPLICA_ROOT is required}
if [ "$TIER" = production ] || [ "$TIER" = both ]; then
  PROD_RECORD_ROOT=${SYSTEMA_PROD_RECORD_ROOT:?SYSTEMA_PROD_RECORD_ROOT is required}
fi
if [ "$TIER" = staging ] || [ "$TIER" = both ]; then
  STAGING_RECORD_ROOT=${SYSTEMA_STAGING_RECORD_ROOT:?SYSTEMA_STAGING_RECORD_ROOT is required}
fi
SSH_BIN=${SYSTEMA_SSH_BIN:-/usr/bin/ssh}
RSYNC_BIN=${SYSTEMA_RSYNC_BIN:-/usr/bin/rsync}
CREDENTIAL_ROOT=${CREDENTIALS_DIRECTORY:-}
SSH_KEY=${SYSTEMA_REPLICA_SSH_KEY_FILE:-${CREDENTIAL_ROOT:+$CREDENTIAL_ROOT/replica-key}}
KNOWN_HOSTS=${SYSTEMA_REPLICA_KNOWN_HOSTS_FILE:-${CREDENTIAL_ROOT:+$CREDENTIAL_ROOT/replica-known-hosts}}
say() { echo "$(date -Is) $*" >>"$LEDGER"; echo "$*"; }

[[ "$SCRATCH" =~ ^/[A-Za-z0-9._/-]+$ ]] && [[ "/$SCRATCH/" != *"/../"* ]] && \
  [[ "/$SCRATCH/" != *"/./"* ]] && [[ "$SCRATCH" != *//* ]] \
  || { echo "BLOCKED: replica root must be an absolute canonical path" >&2; exit 64; }
case "$SCRATCH" in /|/var|/var/lib|/var/lib/systema|/var/lib/systema/scratch) echo "BLOCKED: unsafe replica root: $SCRATCH" >&2; exit 64 ;; esac
[ "$(realpath -m -- "$SCRATCH")" = "$SCRATCH" ] \
  || { echo "BLOCKED: replica root must be a canonical absolute path without aliases" >&2; exit 64; }
probe=$SCRATCH
while [ "$probe" != / ]; do
  [ ! -L "$probe" ] || { echo "BLOCKED: replica root has a symbolic-link component: $probe" >&2; exit 64; }
  probe=$(dirname "$probe")
done
[[ "$MINI" =~ ^[A-Za-z0-9._][A-Za-z0-9._-]*@[A-Za-z0-9._][A-Za-z0-9._:-]*$ ]] \
  || { echo "BLOCKED: replica host must be an explicit user@host and cannot begin with an option" >&2; exit 64; }
[[ "$MINI_DIR" =~ ^/[A-Za-z0-9._/-]+$ ]] && [[ "/$MINI_DIR/" != *"/../"* ]] && \
  [[ "/$MINI_DIR/" != *"/./"* ]] && [[ "$MINI_DIR" != *//* ]] && [[ "$MINI_DIR" != */ ]] \
  || { echo "BLOCKED: replica remote directory is not an absolute canonical path" >&2; exit 64; }
[ "$MINI_DIR" != / ] || { echo "BLOCKED: replica remote directory is too broad" >&2; exit 64; }
systema_require_pinned_executable "$SSH_BIN" "${SYSTEMA_SSH_SHA256:-}"
systema_require_pinned_executable "$RSYNC_BIN" "${SYSTEMA_RSYNC_SHA256:-}"
[ -f "$SSH_KEY" ] && [ ! -L "$SSH_KEY" ] && [ -r "$SSH_KEY" ] && \
  [ -f "$KNOWN_HOSTS" ] && [ ! -L "$KNOWN_HOSTS" ] && [ -r "$KNOWN_HOSTS" ] \
  || { echo "BLOCKED: isolated replica SSH key and known-hosts credentials are required and must not be symlinks" >&2; exit 1; }
for credential in "$SSH_KEY" "$KNOWN_HOSTS"; do
  case "$(credential_effective_mode "$credential")" in 400|600) ;; *) echo "BLOCKED: replica SSH credentials must have mode 0400 or 0600" >&2; exit 1 ;; esac
done
[[ "$SSH_KEY" =~ ^/[A-Za-z0-9._/-]+$ ]] && [[ "$KNOWN_HOSTS" =~ ^/[A-Za-z0-9._/-]+$ ]] \
  || { echo "BLOCKED: replica credential paths contain unsafe characters" >&2; exit 64; }
SSH=("$SSH_BIN" -i "$SSH_KEY" -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes \
  -o "UserKnownHostsFile=$KNOWN_HOSTS" -o ConnectTimeout=10)
RSYNC_SSH="$SSH_BIN -i $SSH_KEY -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$KNOWN_HOSTS -o ConnectTimeout=10"

outcome=failed
detail="replication exited before every requested kingdom installed"
facts='{}'
finish() {
  local rc=$?
  systema_status_write "$CHECK_NAME" "$outcome" "$detail" "$facts" || true
  return "$rc"
}
trap finish EXIT

RETENTION_FACTS='{}'
# Prune both targets after a kingdom installed on both. Housekeeping never fails the replication: a
# refusal or error is recorded in the receipt's facts and the ledger, and the generations stay.
prune_generations() {
  local K=$1 selected=$2 now root plan hub_deleted=0 hub_kept=0 hub_skipped=0 hub_error="" mac_result mac_deleted=0 mac_kept=0 mac_skipped=0 mac_error=""
  if [ "$RETENTION" != on ]; then
    RETENTION_FACTS=$(jq -n --argjson f "$RETENTION_FACTS" --arg k "$K" '$f + {($k): {policy:"off"}}')
    return 0
  fi
  now=$(date -u +%s)
  root="$SCRATCH/.generations/$K"
  # Every housekeeping step below is guarded: this script runs under set -e, and on 2026-09-29 an
  # unguarded sweep failure aborted a run whose generation had already verified on both targets (the
  # first run a day after a reboot killed a copy mid-transfer). A failure is recorded, not fatal.
  plan=$(systema_replica_prune_plan "$root" "$selected" "$RETAIN_RECENT" "$RETAIN_DAYS" "$now") \
    || { plan=""; hub_error="retention plan did not complete"; }
  while read -r verb id _reason; do
    case "$verb" in
      keep) hub_kept=$((hub_kept + 1)) ;;
      skip) hub_skipped=$((hub_skipped + 1)) ;;
      delete)
        # belt and braces: a 64-hex name inside the generation root, never the selected one
        case "$id" in *[!0-9a-f]*|"") continue ;; esac
        [ "${#id}" -eq 64 ] && [ "$id" != "$selected" ] && [ -d "$root/$id" ] && [ ! -L "$root/$id" ] || continue
        [ "$(readlink -f -- "$SCRATCH/$K" 2>/dev/null)" != "$(readlink -f -- "$root/$id")" ] || continue
        if chmod -R u+w -- "$root/$id" 2>/dev/null && rm -rf -- "$root/$id"; then hub_deleted=$((hub_deleted + 1)); fi ;;
    esac
  done <<<"$plan"
  # A copy killed mid-transfer leaves its staging directory behind; sweep those after a day.
  find "$root" -maxdepth 1 -name '.incoming.*' -type d -mmin +1440 -exec chmod -R u+w -- {} + -exec rm -rf -- {} + 2>/dev/null \
    || hub_error="${hub_error:+$hub_error; }stale staging directories could not all be removed"
  say "  $K retention (hub): kept $hub_kept, deleted $hub_deleted, skipped $hub_skipped (newest $RETAIN_RECENT + one per day for $RETAIN_DAYS days + selected)${hub_error:+ — $hub_error}"
  # The Mac runs the same plan function on its own tree (bash 3 + jq + BSD date), deletes only names the
  # plan says, never the selected one, and reports counts. The library is shipped inline.
  mac_result=$("${SSH[@]}" "$MINI" /bin/bash -s -- "$MINI_DIR" "$K" "$RETAIN_RECENT" "$RETAIN_DAYS" "$now" <<REMOTE_PRUNE 2>/dev/null
set -eu
mini_dir=\$1; K=\$2; recent=\$3; days=\$4; now=\$5
$(cat "$ROOT/tools/ops/lib/replica-retention.sh")
root="\$mini_dir/.generations/\$K"
sel=\$(readlink "\$mini_dir/\$K" 2>/dev/null || true); sel=\${sel##*/}
deleted=0; kept=0; skipped=0
systema_replica_prune_plan "\$root" "\$sel" "\$recent" "\$days" "\$now" | while read -r verb id _r; do
  case "\$verb" in
    keep) kept=\$((kept + 1)) ;;
    skip) skipped=\$((skipped + 1)) ;;
    delete)
      case "\$id" in *[!0-9a-f]*|"") continue ;; esac
      [ "\${#id}" -eq 64 ] && [ "\$id" != "\$sel" ] && [ -d "\$root/\$id" ] && [ ! -L "\$root/\$id" ] || continue
      if chmod -R u+w "\$root/\$id" 2>/dev/null && rm -rf "\$root/\$id"; then deleted=\$((deleted + 1)); fi ;;
  esac
  printf 'counts %s %s %s\n' "\$kept" "\$deleted" "\$skipped"
done | tail -n 1
find "\$mini_dir" -maxdepth 1 -name ".incoming-\$K-*" -type d -mmin +1440 -exec chmod -R u+w {} + -exec rm -rf {} + 2>/dev/null || true
REMOTE_PRUNE
) || mac_error="remote prune did not complete"
  if [ -z "$mac_error" ]; then
    read -r _c mac_kept mac_deleted mac_skipped <<<"${mac_result:-counts 0 0 0}"
    say "  $K retention (Mac Mini): kept ${mac_kept:-0}, deleted ${mac_deleted:-0}, skipped ${mac_skipped:-0}"
  else
    say "  $K retention (Mac Mini): $mac_error — generations retained"
  fi
  RETENTION_FACTS=$(jq -n --argjson f "$RETENTION_FACTS" --arg k "$K" \
    --argjson recent "$RETAIN_RECENT" --argjson days "$RETAIN_DAYS" \
    --argjson hk "$hub_kept" --argjson hd "$hub_deleted" --argjson hs "$hub_skipped" --arg he "$hub_error" \
    --argjson mk "${mac_kept:-0}" --argjson md "${mac_deleted:-0}" --argjson ms "${mac_skipped:-0}" --arg me "$mac_error" \
    '$f + {($k): {policy:{recent:$recent,days:$days}, hub:({kept:$hk,deleted:$hd,skipped:$hs} + (if $he == "" then {} else {error:$he} end)), mac:({kept:$mk,deleted:$md,skipped:$ms} + (if $me == "" then {} else {error:$me} end))}}')
}

verify_generation() {
  local directory=$1 kingdom=$2 generation=$3 actual listed payload_actual payload_listed head seq hash
  [ -d "$directory" ] && [ ! -L "$directory" ] && \
    [ -s "$directory/FILES.sha256" ] && [ -s "$directory/SHA256SUMS" ] && [ -s "$directory/MANIFEST.json" ] || return 1
  find -P "$directory" -type l -print -quit | grep -q . && return 1
  [ "$(sha256sum "$directory/FILES.sha256" | awk '{print $1}')" = "$generation" ] || return 1
  systema_verify_manifest "$(realpath -e -- "$directory")" FILES.sha256 || return 1
  systema_verify_manifest "$(realpath -e -- "$directory")" SHA256SUMS || return 1
  actual=$(cd "$directory" && find -P . -type f ! -name SHA256SUMS -printf '%P\n' | LC_ALL=C sort) || return 1
  listed=$(while IFS= read -r line || [ -n "$line" ]; do
    [[ "$line" =~ ^[0-9a-f]{64}[[:space:]][[:space:]][A-Za-z0-9._/-]+$ ]] || return 1
    printf '%s\n' "${line:66}"
  done <"$directory/SHA256SUMS" | LC_ALL=C sort) || return 1
  [ "$actual" = "$listed" ] || return 1
  payload_actual=$(cd "$directory" && find -P . -type f ! -name FILES.sha256 ! -name MANIFEST.json ! -name SHA256SUMS -printf '%P\n' | LC_ALL=C sort) || return 1
  payload_listed=$(while IFS= read -r line || [ -n "$line" ]; do
    [[ "$line" =~ ^[0-9a-f]{64}[[:space:]][[:space:]][A-Za-z0-9._/-]+$ ]] || return 1
    printf '%s\n' "${line:66}"
  done <"$directory/FILES.sha256" | LC_ALL=C sort) || return 1
  [ "$payload_actual" = "$payload_listed" ] || return 1
  head=$(tail -n 1 "$directory/events.jsonl") || return 1
  seq=$(jq -Rer 'fromjson | .seq' <<<"$head") || return 1
  hash=$(jq -Rer 'fromjson | .hash' <<<"$head") || return 1
  jq -e --arg kingdom "$kingdom" --arg generation "$generation" --argjson seq "$seq" --arg hash "$hash" '
    .schema == "systema.replica-generation.v1" and .kingdom == $kingdom and
    .generation == $generation and .head.seq == $seq and .head.hash == $hash
  ' "$directory/MANIFEST.json" >/dev/null
}

validate_record_tree() {
  local directory=$1 unsafe item relative
  [ -d "$directory" ] && [ ! -L "$directory" ] || return 1
  unsafe=$(find -P "$directory" -mindepth 1 ! -type d ! -type f -print -quit) || return 1
  [ -z "$unsafe" ] || return 1
  while IFS= read -r -d '' item; do
    relative=${item#"$directory"/}
    [[ "$relative" =~ ^[A-Za-z0-9._/-]+$ ]] && [[ "/$relative/" != *"/../"* ]] && \
      [[ "/$relative/" != *"/./"* ]] && [[ "$relative" != */ ]] || return 1
  done < <(find -P "$directory" -mindepth 1 -print0)
}

# The root is setgid to systema-backup by the installer. Preserve that narrow read capability on
# selector ancestors so restore drills can traverse complete generations without joining the
# replicator's write-capability group.
# Inherit set-group-ID from the 2750 replica root rather than request it (sandboxed units may not).
mkdir -p -m 0750 "$SCRATCH/.generations"
[ -g "$SCRATCH/.generations" ] || { echo "BLOCKED: replica generations root did not inherit its reader group" >&2; exit 1; }
[ "$(realpath -e -- "$SCRATCH")" = "$SCRATCH" ] && [ ! -L "$SCRATCH/.generations" ] \
  || { echo "BLOCKED: replica root changed identity while it was prepared" >&2; exit 64; }
exec 9>"$SCRATCH/.replication.lock"
if ! flock -w 60 9; then
  detail="another replication retained the single-writer lock for more than 60 seconds"
  exit 75
fi
ok=1
installed=0
declare -A seen_sources=()

for K in "${KINGDOMS[@]}"; do
  case "$K" in
    prod) SRC=$PROD_RECORD_ROOT ;;
    staging) SRC=$STAGING_RECORD_ROOT ;;
  esac
  [[ "$SRC" =~ ^/[A-Za-z0-9._/-]+$ ]] && [ "$(realpath -e -- "$SRC" 2>/dev/null || true)" = "$SRC" ] && \
    [ -z "${seen_sources[$SRC]+x}" ] \
    || { say "  $K: record root is not an exact canonical directory — existing generation retained"; ok=0; continue; }
  seen_sources[$SRC]=1
  if [ ! -s "$SRC/events.jsonl" ] || [ ! -s "$SRC/genesis-state.json" ]; then
    say "  $K: required record or genesis is absent — existing generation retained"
    ok=0
    continue
  fi
  if ! validate_record_tree "$SRC"; then
    say "  $K: record contains a link, special file, or unsafe filename — existing generation retained"
    ok=0
    continue
  fi
  if grep -q '"protocol":2' "$SRC/events.jsonl" && [ ! -s "$SRC/v2-decisions.jsonl" ]; then
    say "  $K: v2 facts exist without the writable recovery journal — existing generation retained"
    ok=0
    continue
  fi

  generation_root="$SCRATCH/.generations/$K"
  mkdir -p -m 0750 "$generation_root"
  [ -g "$generation_root" ] || { say "  $K: generation root did not inherit its reader group"; ok=0; continue; }
  staged=""
  stable=0
  for attempt in 1 2 3; do
    [ -z "$staged" ] || rm -rf -- "$staged"
    staged=$(mktemp -d "$generation_root/.incoming.XXXXXX")
    before=$(tail -n 1 "$SRC/events.jsonl")
    before_seq=$(jq -Rer 'fromjson | .seq' <<<"$before")
    before_hash=$(jq -Rer 'fromjson | .hash' <<<"$before")
    before_decisions=$(if [ -f "$SRC/v2-decisions.jsonl" ]; then sha256sum "$SRC/v2-decisions.jsonl" | awk '{print $1}'; else printf absent; fi)

    cp --reflink=auto "$SRC/events.jsonl" "$SRC/genesis-state.json" "$staged/"
    for f in v2-decisions.jsonl v1-handoff-checkpoint.json v2-recovery-checkpoint.json coin-assay-checkpoint.json; do
      [ ! -f "$SRC/$f" ] || cp --reflink=auto "$SRC/$f" "$staged/$f"
    done
    [ ! -d "$SRC/checkpoints" ] || copy_plain_tree "$SRC/checkpoints" "$staged/checkpoints"
    if ! validate_record_tree "$staged"; then
      say "  $K: staged source contains a link, special file, or unsafe filename — existing generation retained"
      stable=0
      break
    fi

    after=$(tail -n 1 "$SRC/events.jsonl")
    after_seq=$(jq -Rer 'fromjson | .seq' <<<"$after")
    after_hash=$(jq -Rer 'fromjson | .hash' <<<"$after")
    after_decisions=$(if [ -f "$SRC/v2-decisions.jsonl" ]; then sha256sum "$SRC/v2-decisions.jsonl" | awk '{print $1}'; else printf absent; fi)
    if [ "$before_seq" != "$after_seq" ] || [ "$before_hash" != "$after_hash" ] || \
       [ "$before_decisions" != "$after_decisions" ]; then
      say "  $K: source advanced during snapshot attempt $attempt; retrying"
      continue
    fi
    if ! (cd "$ROOT" && "$ROOT/node_modules/.bin/tsx" tools/systema-verify.ts "$staged" --no-chain >/dev/null 2>&1); then
      say "  $K: staged source did not verify on attempt $attempt; retrying without replacing recovery state"
      continue
    fi
    stable=1
    break
  done

  if [ "$stable" != 1 ]; then
    [ -z "$staged" ] || rm -rf -- "$staged"
    say "  $K: no stable verified cut after three attempts — existing generation retained"
    ok=0
    continue
  fi

  head_line=$(tail -n 1 "$staged/events.jsonl")
  head_seq=$(jq -Rer 'fromjson | .seq' <<<"$head_line")
  head_hash=$(jq -Rer 'fromjson | .hash' <<<"$head_line")
  events_sha=$(sha256sum "$staged/events.jsonl" | awk '{print $1}')
  decisions_sha=$(if [ -f "$staged/v2-decisions.jsonl" ]; then sha256sum "$staged/v2-decisions.jsonl" | awk '{print $1}'; else printf absent; fi)
  # The generation identity commits to every recovery byte, including genesis and checkpoints.
  # MANIFEST.json is added afterwards because it names that identity; SHA256SUMS then binds both.
  (
    cd "$staged"
    find -P . -type f ! -name FILES.sha256 ! -name MANIFEST.json ! -name SHA256SUMS -printf '%P\n' |
      LC_ALL=C sort | while IFS= read -r file; do sha256sum -- "$file"; done
  ) >"$staged/FILES.sha256"
  generation=$(sha256sum "$staged/FILES.sha256" | awk '{print $1}')

  jq -n --arg kingdom "$K" --argjson seq "$head_seq" --arg hash "$head_hash" \
    --arg generation "$generation" --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    --arg events "$events_sha" --arg decisions "$decisions_sha" '{
      schema:"systema.replica-generation.v1", kingdom:$kingdom, generation:$generation,
      head:{seq:$seq,hash:$hash}, takenAt:$at, eventsSha256:$events,
      v2DecisionsSha256:(if $decisions == "absent" then null else $decisions end)
    }' >"$staged/MANIFEST.json"
  (
    cd "$staged"
    find . -type f ! -name SHA256SUMS -print \
      | sed 's#^\./##' | LC_ALL=C sort | while IFS= read -r file; do sha256sum -- "$file"; done
  ) >"$staged/SHA256SUMS"
  verify_generation "$staged" "$K" "$generation" \
    || { say "  $K: staged generation identity or inventory is invalid"; ok=0; rm -rf -- "$staged"; continue; }

  final="$generation_root/$generation"
  if [ -e "$final" ]; then
    if ! verify_generation "$final" "$K" "$generation" || \
       ! cmp -s "$staged/FILES.sha256" "$final/FILES.sha256"; then
      say "  $K: existing generation id has invalid bytes"
      ok=0
      rm -rf -- "$staged"
      continue
    fi
    rm -rf -- "$staged"
  else
    mv -- "$staged" "$final"
  fi
  find "$final" -type f -exec chmod 00444 {} +
  find "$final" -type d -exec chmod 00555 {} +

  current="$SCRATCH/$K"
  if [ -e "$current" ] && [ ! -L "$current" ]; then
    say "  $K: $current is a legacy in-place directory; migrate it once before enabling generation replication"
    ok=0
    continue
  fi

  remote_incoming="$MINI_DIR/.incoming-$K-$generation"
  remote_generation="$MINI_DIR/.generations/$K/$generation"
  if "${SSH[@]}" "$MINI" "set -eu; mkdir -p '$MINI_DIR/.generations/$K'; if [ -L '$remote_incoming' ]; then rm -f '$remote_incoming'; elif [ -e '$remote_incoming' ]; then test -d '$remote_incoming'; chmod -R u+w '$remote_incoming'; rm -rf '$remote_incoming'; fi; mkdir '$remote_incoming'; if [ -e '$MINI_DIR/$K' ] && [ ! -L '$MINI_DIR/$K' ]; then echo 'legacy replica target requires one-time migration' >&2; exit 73; fi" 2>/dev/null && \
     "$RSYNC_BIN" -a --delete -e "$RSYNC_SSH" "$final/" "$MINI:$remote_incoming/" >/dev/null 2>&1 && \
     "${SSH[@]}" "$MINI" "set -eu; verify_dir() { cd \"\$1\"; test -z \"\$(find . -type l -print -quit)\"; shasum -a 256 -c FILES.sha256 >/dev/null; shasum -a 256 -c SHA256SUMS >/dev/null; test \"\$(shasum -a 256 FILES.sha256 | awk '{print \$1}')\" = '$generation'; actual=\"\$(find . -type f ! -name SHA256SUMS -print | sed 's#^./##' | LC_ALL=C sort)\"; listed=\"\$(cut -c67- SHA256SUMS | LC_ALL=C sort)\"; test \"\$actual\" = \"\$listed\"; payload_actual=\"\$(find . -type f ! -name FILES.sha256 ! -name MANIFEST.json ! -name SHA256SUMS -print | sed 's#^./##' | LC_ALL=C sort)\"; payload_listed=\"\$(cut -c67- FILES.sha256 | LC_ALL=C sort)\"; test \"\$payload_actual\" = \"\$payload_listed\"; }; verify_dir '$remote_incoming'; if [ -L '$remote_generation' ]; then exit 74; elif [ -d '$remote_generation' ]; then verify_dir '$remote_generation'; cmp '$remote_incoming/FILES.sha256' '$remote_generation/FILES.sha256' >/dev/null; chmod -R u+w '$remote_incoming'; rm -rf '$remote_incoming'; else chmod u+w '$remote_incoming'; mv '$remote_incoming' '$remote_generation'; verify_dir '$remote_generation'; fi; find '$remote_generation' -type f -exec chmod 0444 {} +; find '$remote_generation' -type d -exec chmod 0555 {} +; ln -sfn '.generations/$K/$generation' '$MINI_DIR/$K'; test \"\$(readlink '$MINI_DIR/$K')\" = '.generations/$K/$generation'; rm -f '$MINI_DIR/.$K.next'" 2>/dev/null; then
    next_link="$SCRATCH/.$K.next.$$"
    rm -f -- "$next_link"
    ln -s ".generations/$K/$generation" "$next_link"
    mv -Tf -- "$next_link" "$current"
    say "  $K → scratch disk: seq $head_seq generation $generation VERIFIED"
    say "  $K → Mac Mini: seq $head_seq generation $generation VERIFIED"
    installed=$((installed + 1))
    prune_generations "$K" "$generation"
  else
    say "  $K → Mac Mini: copy, verification, or atomic promotion FAILED"
    ok=0
  fi
done

facts=$(jq -n --arg tier "$TIER" --argjson installed "$installed" \
  --argjson requested "${#KINGDOMS[@]}" --argjson retention "$RETENTION_FACTS" \
  '{tier:$tier,installedKingdoms:$installed,requestedKingdoms:$requested,retention:$retention}')
if [ "$ok" != 1 ]; then
  detail="one or more verified replica generations were not installed everywhere"
  logger -p daemon.err -t systema-replication "$detail"
  exit 1
fi
outcome=ok
detail="$TIER kingdom set installed as verified immutable generations on both recovery targets"
