#!/usr/bin/env bash
# Atomic, machine-readable status receipts for unattended jobs.

systema_status_write() {
  local name=${1:?status name is required}
  local outcome=${2:?status outcome is required}
  local detail=${3:-}
  local facts=${4:-'{}'}
  [[ "$name" =~ ^[a-z0-9][a-z0-9-]*$ ]] || return 64
  case "$outcome" in ok|failed|incomplete) ;; *) return 64 ;; esac
  jq -e 'type == "object"' <<<"$facts" >/dev/null || return 64
  local release_id=${SYSTEMA_RELEASE_ID:-}
  [[ "$release_id" =~ ^[0-9a-f]{64}$ ]] || return 64

  local status_dir=${SYSTEMA_OPS_STATUS_DIR:-/var/backups/systema/status}
  [[ "$status_dir" == /* ]] || return 64
  case "$status_dir" in /|/var|/var/backups|/var/backups/systema|/tmp) return 64 ;; esac
  mkdir -p "$status_dir" || return 1
  local temp
  temp=$(mktemp "$status_dir/.${name}.XXXXXX") || return 1
  jq -n --arg name "$name" --arg outcome "$outcome" --arg detail "$detail" \
    --arg release "$release_id" \
    --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --argjson facts "$facts" '{
      schema:"systema.ops-status.v1", check:$name, outcome:$outcome, at:$at,
      releaseId:$release, detail:$detail, facts:$facts
    }' >"$temp" || { rm -f -- "$temp"; return 1; }
  chmod 0644 "$temp" || { rm -f -- "$temp"; return 1; }
  mv -f -- "$temp" "$status_dir/$name.json"
}
