#!/usr/bin/env bash
# ForcedCommand for the dedicated Mac cosigner SSH key. Its root-owned argument binds the one
# expected verifier address; it accepts one bounded, candidate-named
# JSON receipt on stdin and has no command, filesystem, forwarding, or interactive-shell surface.
set -Eeuo pipefail
umask 027

fail() { printf 'BLOCKED: %s\n' "$*" >&2; exit 1; }
[ "$#" -eq 1 ] && [[ "$1" =~ ^0x[0-9a-f]{40}$ ]] \
  || fail "forced cosignature receiver requires one configured verifier address"
expected_signer=$1
[ "$(id -un)" = systema-forge-cosigner-upload ] \
  || fail "cosignature receiver must run as its dedicated upload principal"
original=${SSH_ORIGINAL_COMMAND:-}
read -r verb seq address extra <<<"$original"
[ "$verb" = systema-forge-cosignature-upload ] && [[ "$seq" =~ ^[1-9][0-9]*$ ]] && \
  [ "$address" = "$expected_signer" ] && [ -z "${extra:-}" ] && \
  [ "$original" = "systema-forge-cosignature-upload $seq $address" ] \
  || fail "original SSH command is not one canonical cosignature upload"

directory=/var/lib/systema/witness/prod/signatures
[ "$(realpath -e -- "$directory" 2>/dev/null || true)" = "$directory" ] && \
  [ -d "$directory" ] && [ ! -L "$directory" ] && [ -w "$directory" ] && \
  [ "$(stat -c '%U:%G:%a' "$directory")" = systema-forge-verifier:systema-forge-cosignatures:3770 ] \
  || fail "cosignature dropbox is absent, linked, or not writable by the upload capability"
destination="$directory/$seq-$address.json"
[ ! -L "$destination" ] || fail "cosignature destination is a symlink"
incoming=$(mktemp "$directory/.cosignature.XXXXXX")
temp=
cleanup() { rm -f -- "$incoming"; [ -z "$temp" ] || rm -f -- "$temp"; }
trap cleanup EXIT HUP INT TERM

# `head` deliberately reads one byte beyond the limit so oversized input cannot be truncated into
# a valid receipt. Nothing supplied by the remote peer becomes a shell argument or path segment.
head -c 65537 >"$incoming"
size=$(wc -c <"$incoming" | tr -d '[:space:]')
[[ "$size" =~ ^[1-9][0-9]*$ ]] && [ "$size" -le 65536 ] \
  || fail "cosignature receipt is empty or exceeds 64 KiB"
jq -e --argjson seq "$seq" --arg address "$address" '
  (keys | sort) == ([
    "chainId", "checkpointContract", "checkpointDigest", "claimRoot", "environment",
    "recordHeadHash", "recordHeadSeq", "rulesetHash", "schema", "signature", "signer",
    "stateDigest"
  ] | sort) and
  .schema == "systema.mechanical-witness-signature.v1" and .environment == "prod" and
  .chainId == "480" and .recordHeadSeq == $seq and .signer == $address and
  (.checkpointContract | test("^0x[0-9a-f]{40}$")) and
  (.recordHeadHash | test("^0x[0-9a-f]{64}$")) and
  (.checkpointDigest | test("^0x[0-9a-f]{64}$")) and
  (.claimRoot | test("^0x[0-9a-f]{64}$")) and
  (.stateDigest | test("^0x[0-9a-f]{64}$")) and
  (.rulesetHash | test("^0x[0-9a-f]{64}$")) and
  (.signature | test("^0x[0-9a-f]{130}$"))
' "$incoming" >/dev/null || fail "cosignature receipt is malformed or disagrees with its command"

if [ -e "$destination" ]; then
  [ -f "$destination" ] && [ ! -L "$destination" ] && \
    [ "$(stat -c '%U:%G:%a' "$destination")" = systema-forge-cosigner-upload:systema-forge-cosignatures:640 ] && \
    cmp -s -- "$incoming" "$destination" \
    || fail "cosignature destination already contains different bytes"
else
  temp="$destination.tmp.$$"
  [ ! -e "$temp" ] && [ ! -L "$temp" ] || fail "cosignature temporary leaf already exists"
  install -m 0640 "$incoming" "$temp"
  chgrp systema-forge-cosignatures "$temp"
  chmod 0640 "$temp"
  [ "$(stat -c '%U:%G:%a' "$temp")" = systema-forge-cosigner-upload:systema-forge-cosignatures:640 ] \
    || fail "cosignature temporary leaf did not retain the narrow capability group"
  mv -- "$temp" "$destination"
  temp=
fi
printf 'Accepted production cosignature for candidate %s.\n' "$seq"
