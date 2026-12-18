#!/usr/bin/env bash
# Shared fail-closed service identity and filesystem-topology checks for privileged installers.
# The caller is responsible for selecting the exact account/group/path policy; this file makes the
# host observations and mutations consistent across installers.

systema_service_refuse() {
  printf 'BLOCKED: %s\n' "$*" >&2
  return 1
}

systema_sorted_unique_lines() {
  printf '%s\n' "$@" | sed '/^$/d' | LC_ALL=C sort -u
}

systema_assert_group_members_subset() {
  local group=${1:?group is required}
  shift
  local row gid members member expected
  row=$(getent group "$group") || systema_service_refuse "required group $group is absent" || return 1
  IFS=: read -r _ _ gid members <<<"$row"
  [[ "$gid" =~ ^[0-9]+$ ]] && [ "$gid" -lt 1000 ] \
    || systema_service_refuse "$group is not an isolated system group" || return 1
  expected=$(systema_sorted_unique_lines "$@")
  while IFS= read -r member; do
    [ -z "$member" ] || grep -Fqx -- "$member" <<<"$expected" \
      || systema_service_refuse "$group contains undeclared member $member" || return 1
  done < <(tr ',' '\n' <<<"$members")
}

systema_assert_group_members_exact() {
  local group=${1:?group is required}
  shift
  local row members expected actual
  systema_assert_group_members_subset "$group" "$@" || return 1
  row=$(getent group "$group") || return 1
  members=${row##*:}
  expected=$(systema_sorted_unique_lines "$@")
  actual=$(tr ',' '\n' <<<"$members" | sed '/^$/d' | LC_ALL=C sort -u)
  [ "$actual" = "$expected" ] \
    || systema_service_refuse "$group membership does not match its exact service capability" || return 1
}

# Existing accounts may be missing a group that this installer is about to add, but may not carry
# any capability outside the declared final set. Missing accounts are valid at preflight and will
# be created by systema_ensure_service_account.
systema_assert_existing_service_account_shape() {
  local user=${1:?service user is required}
  local primary=${2:?primary group is required}
  shift 2
  local -a allowed=("$primary" "$@")
  local passwd_row account uid home shell password_state group expected_groups actual_groups

  id "$user" >/dev/null 2>&1 || return 0
  [ "$(id -gn "$user")" = "$primary" ] \
    || systema_service_refuse "existing $user does not have isolated primary group $primary" || return 1
  passwd_row=$(getent passwd "$user") \
    || systema_service_refuse "existing $user has no passwd record" || return 1
  IFS=: read -r account _ uid _ _ home shell <<<"$passwd_row"
  [ "$account" = "$user" ] && [[ "$uid" =~ ^[0-9]+$ ]] && [ "$uid" -lt 1000 ] && \
    [ "$home" = /nonexistent ] && { [ "$shell" = /usr/sbin/nologin ] || [ "$shell" = /sbin/nologin ]; } \
    || systema_service_refuse "existing $user is not a system, non-home, nologin service account" || return 1
  password_state=$(sudo passwd -S "$user" | awk '{print $2}') \
    || systema_service_refuse "could not inspect $user password state" || return 1
  [ "$password_state" = L ] \
    || systema_service_refuse "existing $user password is not locked" || return 1

  expected_groups=$(systema_sorted_unique_lines "${allowed[@]}")
  actual_groups=$(id -nG "$user" | tr ' ' '\n' | LC_ALL=C sort -u)
  while IFS= read -r group; do
    [ -z "$group" ] || grep -Fqx -- "$group" <<<"$expected_groups" \
      || systema_service_refuse "existing $user has forbidden supplementary group $group" || return 1
  done <<<"$actual_groups"
}

systema_assert_service_account_exact() {
  local user=${1:?service user is required}
  local primary=${2:?primary group is required}
  shift 2
  local expected_groups actual_groups
  systema_assert_existing_service_account_shape "$user" "$primary" "$@" || return 1
  id "$user" >/dev/null 2>&1 \
    || systema_service_refuse "service account $user was not created" || return 1
  expected_groups=$(systema_sorted_unique_lines "$primary" "$@")
  actual_groups=$(id -nG "$user" | tr ' ' '\n' | LC_ALL=C sort -u)
  [ "$actual_groups" = "$expected_groups" ] \
    || systema_service_refuse "$user groups do not match its exact service capability" || return 1
}

systema_ensure_service_account() {
  local user=${1:?service user is required}
  local primary=${2:?primary group is required}
  shift 2
  local group
  systema_assert_existing_service_account_shape "$user" "$primary" "$@" || return 1
  sudo groupadd --system --force "$primary"
  for group in "$@"; do sudo groupadd --system --force "$group"; done
  if ! id "$user" >/dev/null 2>&1; then
    sudo useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin \
      --gid "$primary" "$user"
  fi
  for group in "$@"; do sudo usermod -a -G "$group" "$user"; done
  systema_assert_service_account_exact "$user" "$primary" "$@"
}

# Privileged Systema installers may write only beneath standard root-owned host roots. The
# /usr/local and systemd exceptions are the two stable root-owned dispatch/install surfaces; no
# mutable checkout, home directory, compatibility symlink, or broad /srv ancestor is accepted.
systema_path_is_supported() {
  case ${1:?path is required} in
    /opt/systema|/opt/systema/*|/var/lib/systema|/var/lib/systema/*|\
    /var/backups/systema|/var/backups/systema/*|/etc/systema|/etc/systema/*|\
    /usr/local/libexec|/usr/local/libexec/*|/etc/systemd/system/*) return 0 ;;
    *) systema_service_refuse "privileged path is outside the supported Systema topology: $1" ;;
  esac
}

# Some descendants intentionally sit below an application- or service-owned leaf (for example a
# canonical record tier). They still need a complete no-follow type check before root creates a
# child, but ownership policy starts at that already-reviewed leaf rather than at every descendant.
systema_preflight_mutable_path() {
  local path=${1:?mutable path is required}
  local expected=${2:?exact expected path is required}
  local kind=${3:?expected leaf kind is required}
  local -a parts=()
  local current= component

  [ "$path" = "$expected" ] \
    || systema_service_refuse "service path must be exactly $expected" || return 1
  [[ "$path" == /* && "$path" =~ ^/[A-Za-z0-9._@%/+:-]+$ && \
     "$path" != *'//'* && "$path" != *'/../'* && "$path" != *'/./'* && \
     "$path" != */.. && "$path" != */. ]] \
    || systema_service_refuse "service path is not canonical: $path" || return 1
  systema_path_is_supported "$path" || return 1

  IFS=/ read -r -a parts <<<"${path#/}"
  for component in "${parts[@]}"; do
    [ -n "$component" ] || continue
    current="$current/$component"
    if sudo test -L "$current"; then
      systema_service_refuse "service path component is a symlink: $current" || return 1
    fi
    if sudo test -e "$current" && [ "$current" != "$path" ]; then
      sudo test -d "$current" \
        || systema_service_refuse "service path ancestor is not a directory: $current" || return 1
    fi
  done
  if sudo test -e "$path"; then
    case "$kind" in
      directory) sudo test -d "$path" ;;
      regular) sudo test -f "$path" ;;
      *) systema_service_refuse "unsupported mutable leaf kind: $kind"; return 1 ;;
    esac || systema_service_refuse "service path leaf is not a $kind: $path" || return 1
  fi
}

# Read-only preflight for one future privileged mutation. Every existing ancestor must be a real,
# root-owned directory with no unsafe write bit. Missing components are allowed but never created
# here. The leaf must be absent or have the requested type and one explicitly allowed owner.
systema_preflight_privileged_path() {
  local path=${1:?privileged path is required}
  local expected=${2:?exact expected path is required}
  local kind=${3:?expected leaf kind is required}
  shift 3
  local -a allowed_leaf_owners=("${@:-root}") parts=()
  local current= component parent stat_row owner mode numeric allowed

  [ "$path" = "$expected" ] \
    || systema_service_refuse "service path must be exactly $expected" || return 1
  [[ "$path" == /* && "$path" =~ ^/[A-Za-z0-9._@%/+:-]+$ && \
     "$path" != *'//'* && "$path" != *'/../'* && "$path" != *'/./'* && \
     "$path" != */.. && "$path" != */. ]] \
    || systema_service_refuse "service path is not canonical: $path" || return 1
  systema_path_is_supported "$path" || return 1

  parent=${path%/*}
  IFS=/ read -r -a parts <<<"${parent#/}"
  for component in "${parts[@]}"; do
    [ -n "$component" ] || continue
    current="$current/$component"
    if sudo test -L "$current"; then
      systema_service_refuse "service path ancestor is a symlink: $current" || return 1
    elif sudo test -e "$current"; then
      sudo test -d "$current" \
        || systema_service_refuse "service path ancestor is not a directory: $current" || return 1
      stat_row=$(sudo stat -c '%U:%a' "$current") \
        || systema_service_refuse "cannot inspect service path ancestor: $current" || return 1
      owner=${stat_row%%:*}; mode=${stat_row#*:}; numeric=$((8#$mode))
      [ "$owner" = root ] && [ $((numeric & 0002)) -eq 0 ] && \
        { [ $((numeric & 0020)) -eq 0 ] || [ $((numeric & 01000)) -ne 0 ]; } \
        || systema_service_refuse "service path ancestor must be root-owned and either non-writable or sticky group-writable: $current" || return 1
    fi
  done

  if sudo test -L "$path"; then
    systema_service_refuse "service path leaf is a symlink: $path" || return 1
  elif sudo test -e "$path"; then
    case "$kind" in
      directory) sudo test -d "$path" ;;
      regular) sudo test -f "$path" ;;
      *) systema_service_refuse "unsupported privileged leaf kind: $kind"; return 1 ;;
    esac || systema_service_refuse "service path leaf is not a $kind: $path" || return 1
    if [[ " ${allowed_leaf_owners[*]} " != *" any "* ]]; then
      owner=$(sudo stat -c '%U' "$path") \
        || systema_service_refuse "cannot inspect service path leaf: $path" || return 1
      allowed=0
      for component in "${allowed_leaf_owners[@]}"; do [ "$owner" != "$component" ] || allowed=1; done
      [ "$allowed" -eq 1 ] \
        || systema_service_refuse "service path leaf has unexpected owner $owner: $path" || return 1
    fi
  fi
}

systema_preflight_service_path_topology() {
  local path=${1:?service path is required}
  local expected=${2:?exact expected path is required}
  shift 2
  systema_preflight_privileged_path "$path" "$expected" directory root "$@"
}

# After the caller has completed a read-only preflight for its whole mutation set, create only
# missing ancestors root-owned, then let the caller install the narrow service leaf explicitly.
systema_require_service_path_topology() {
  local path=${1:?service path is required}
  local expected=${2:?exact expected path is required}
  shift 2
  local -a parts=()
  local current= component parent

  systema_preflight_service_path_topology "$path" "$expected" "$@" || return 1
  parent=${path%/*}
  IFS=/ read -r -a parts <<<"${parent#/}"
  for component in "${parts[@]}"; do
    [ -n "$component" ] || continue
    current="$current/$component"
    sudo test -e "$current" || sudo install -d -o root -g root -m 0755 "$current"
  done
}
