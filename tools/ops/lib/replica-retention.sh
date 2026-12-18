#!/usr/bin/env bash
# Replica generation retention — one rule for both recovery targets, in bash 3.2-compatible shell
# (macOS /bin/bash) with only date, sort, grep, sed and awk.
#
# Every replication run installs a full, immutable, content-addressed copy of the record as a
# generation (about 100 MB), hourly, and until 2026-09-28 nothing ever removed one: the Mac Mini
# filled its disk at 507 generations / 49 GB. The record is append-only, so every older generation is
# a strict prefix of a newer one; old copies guard only against a corrupt newest copy.
#
# Keep: the selected generation; the newest RECENT (default 48) by MANIFEST.json takenAt; and the
# newest generation of each of the last DAYS (default 14) UTC days. Delete the rest. Never touch a
# directory that is not a 64-hex generation name, has no readable MANIFEST.json with a takenAt, or is
# the selected one; if the selected generation cannot be identified, prune nothing.
#
# systema_replica_prune_plan ROOT SELECTED RECENT DAYS NOW_EPOCH
#   ROOT is the .generations/<kingdom> directory; SELECTED the selected generation id (or empty).
#   Prints one line per directory: "keep <id> <reason>", "delete <id>", or "skip <id> <reason>".
#   Pure: reads only; deterministic given NOW_EPOCH.
systema_replica_epoch() {  # ISO-8601 Z timestamp -> epoch seconds, GNU or BSD date
  date -u -d "$1" +%s 2>/dev/null || date -u -j -f '%Y-%m-%dT%H:%M:%SZ' "$1" +%s 2>/dev/null
}
systema_replica_prune_plan() {
  local root=$1 selected=$2 recent=$3 days=$4 now=$5
  [ -d "$root" ] || { echo "skip - root-missing"; return 0; }
  case "$recent$days$now" in *[!0-9]*|"") echo "skip - malformed-policy"; return 0 ;; esac
  local dir id manifest at epoch rows="" n=0
  for dir in "$root"/*/; do
    [ -d "$dir" ] || continue
    id=$(basename -- "$dir")
    case "$id" in
      *[!0-9a-f]*|"") echo "skip $id not-a-generation"; continue ;;
    esac
    [ "${#id}" -eq 64 ] || { echo "skip $id not-a-generation"; continue; }
    manifest="$dir/MANIFEST.json"
    if [ ! -f "$manifest" ] || [ -L "$manifest" ]; then echo "skip $id no-manifest"; continue; fi
    # MANIFEST.json is this tool's own jq output; read its two fields with grep so the rule needs no jq
    # on either host (macOS has jq, the test toolchain does not).
    grep -q '"schema": *"systema.replica-generation.v1"' "$manifest" 2>/dev/null || { echo "skip $id unreadable-manifest"; continue; }
    at=$(sed -n 's/.*"takenAt": *"\([0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]Z\)".*/\1/p' "$manifest" | head -n 1)
    [ -n "$at" ] || { echo "skip $id unreadable-manifest"; continue; }
    epoch=$(systema_replica_epoch "$at") || { echo "skip $id unreadable-takenAt"; continue; }
    rows="$rows$epoch $id
"
    n=$((n + 1))
  done
  [ "$n" -gt 0 ] || return 0
  if [ -z "$selected" ]; then printf '%s' "$rows" | awk '{print "skip", $2, "no-selection"}'; return 0; fi
  if [ "${#selected}" -ne 64 ] || printf '%s' "$selected" | grep -q '[^0-9a-f]'; then
    printf '%s' "$rows" | awk '{print "skip", $2, "selected-malformed"}'; return 0
  fi
  if ! printf '%s' "$rows" | grep -q " $selected\$"; then
    printf '%s' "$rows" | awk '{print "skip", $2, "selected-not-found"}'; return 0
  fi
  local cutoff=$((now - days * 86400))
  # newest first; awk assigns each id its first applicable reason in priority order.
  printf '%s' "$rows" | LC_ALL=C sort -k1,1nr -k2,2 | awk -v selected="$selected" -v recent="$recent" -v cutoff="$cutoff" '
    {
      epoch = $1; id = $2; reason = ""
      if (id == selected) reason = "selected"
      else if (NR <= recent) reason = "recent"
      if (epoch >= cutoff) { day = int(epoch / 86400); if (!(day in seen)) { seen[day] = 1; if (reason == "") reason = "daily" } }
      if (reason == "") print "delete", id; else print "keep", id, reason
    }'
}
