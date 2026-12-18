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
# Minimal alert transport installed outside any application release so a broken release gate can
# still report its own failure. It sends no journal text or environment values.
set -Eeuo pipefail
umask 077

unit=${1:-}
[[ "$unit" =~ ^[A-Za-z0-9_.@:-]+$ ]] || { echo "invalid failed unit name" >&2; exit 64; }
STATUS_DIR=${SYSTEMA_OPS_STATUS_DIR:-/var/backups/systema/status}
CREDENTIAL_ROOT=${CREDENTIALS_DIRECTORY:-}
WEBHOOK_FILE=${SYSTEMA_ALERT_WEBHOOK_FILE:-${CREDENTIAL_ROOT:+$CREDENTIAL_ROOT/webhook}}
CURL_BIN=${SYSTEMA_CURL_BIN:-curl}
COOLDOWN=${SYSTEMA_ALERT_COOLDOWN_SECONDS:-900}
[[ "$COOLDOWN" =~ ^(0|[1-9][0-9]*)$ ]] || { echo "invalid alert cooldown" >&2; exit 64; }
[ -f "$WEBHOOK_FILE" ] && [ ! -L "$WEBHOOK_FILE" ] && [ -r "$WEBHOOK_FILE" ] \
  || { echo "alert webhook credential is not provisioned or is a symlink" >&2; exit 1; }
case "$(credential_effective_mode "$WEBHOOK_FILE")" in 400|600) ;; *) echo "alert webhook credential must have mode 0400 or 0600" >&2; exit 1 ;; esac
command -v "$CURL_BIN" >/dev/null 2>&1 || { echo "curl is unavailable" >&2; exit 1; }
webhook=$(tr -d '\r\n' <"$WEBHOOK_FILE")
[[ "$webhook" =~ ^https://[A-Za-z0-9._:/?\&=%+-]+$ ]] \
  || { webhook=""; echo "alert webhook credential is malformed" >&2; exit 1; }

mkdir -p "$STATUS_DIR/alert-outbox"
safe_unit=${unit//[^A-Za-z0-9_.-]/_}
last_file="$STATUS_DIR/alert-last-$safe_unit"
now=$(date +%s)
last=0
[ ! -r "$last_file" ] || read -r last <"$last_file" || true
[[ "$last" =~ ^(0|[1-9][0-9]*)$ ]] || last=0
if [ "$((now - last))" -lt "$COOLDOWN" ]; then
  printf 'alert for %s suppressed during %ss delivery cooldown\n' "$unit" "$COOLDOWN"
  exit 0
fi

result=$(systemctl show "$unit" -p Result --value 2>/dev/null || printf unknown)
active=$(systemctl show "$unit" -p ActiveState --value 2>/dev/null || printf unknown)
payload=$(mktemp "$STATUS_DIR/alert-outbox/.alert.XXXXXX")
jq -n --arg unit "$unit" --arg host "$(hostname -f 2>/dev/null || hostname)" \
  --arg result "$result" --arg active "$active" --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" '{
    schema:"systema.ops-alert.v1", severity:"critical", at:$at, host:$host, unit:$unit,
    result:$result, activeState:$active,
    text:("Systema operational unit failed: " + $unit + " (result=" + $result + ")")
  }' >"$payload"
chmod 0600 "$payload"

if printf 'url = "%s"\nrequest = "POST"\nheader = "content-type: application/json"\ndata-binary = "@%s"\n' \
    "$webhook" "$payload" | "$CURL_BIN" --fail-with-body --silent --show-error --max-time 15 --config - >/dev/null; then
  printf '%s\n' "$now" >"$last_file.tmp.$$"
  chmod 0600 "$last_file.tmp.$$"
  mv -f -- "$last_file.tmp.$$" "$last_file"
  mv -- "$payload" "$STATUS_DIR/alert-outbox/$(date -u +%Y%m%dT%H%M%SZ)-$safe_unit.delivered.json"
  webhook=""
  printf 'alert delivered for %s\n' "$unit"
else
  mv -- "$payload" "$STATUS_DIR/alert-outbox/$(date -u +%Y%m%dT%H%M%SZ)-$safe_unit.failed.json"
  webhook=""
  echo "alert delivery failed; outbox receipt retained" >&2
  exit 1
fi
