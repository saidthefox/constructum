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
# Publish the already-derived staging witness candidate with the dedicated encrypted verifier.
# The password is read without echo and the decrypted key exists only in this process's memory.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
# shellcheck source=tools/ops/lib/release-gate.sh
. "$ROOT/tools/ops/lib/release-gate.sh"
systema_require_immutable_release "$ROOT"
# tsx resolves the application's "@/" import alias from the working directory's tsconfig.json, and
# systemd starts every unit in /. Run from the sealed release root.
cd "$ROOT"
CAST_BIN=${SYSTEMA_CAST_BIN:-/usr/local/bin/cast}
systema_require_pinned_executable "$CAST_BIN" "${SYSTEMA_CAST_SHA256:-}"
KEYSTORE_DIR=${STAGING_VERIFIER_KEYSTORE_DIR:-}
CREDENTIAL_ROOT=${CREDENTIALS_DIRECTORY:-}
KEYSTORE_FILE=${STAGING_VERIFIER_KEYSTORE_FILE:-${CREDENTIAL_ROOT:+$CREDENTIAL_ROOT/verifier-keystore}}
RPC_URL=${SYSTEMA_STAGING_FORGE_RPC_URL:?SYSTEMA_STAGING_FORGE_RPC_URL is required}
[[ "$RPC_URL" =~ ^https://[^@[:space:]]+$ ]] \
  || { printf 'BLOCKED: staging Forge RPC must be an explicit credential-free HTTPS URL\n' >&2; exit 1; }
OUTPUT=${STAGING_WITNESS_DIR:?STAGING_WITNESS_DIR is required}
DEPLOYMENT=${STAGING_FORGE_DEPLOYMENT_RECEIPT:-$OUTPUT/deployment-v3.json}
RECORD_DIR=${SYSTEMA_STAGING_RECORD_ROOT:?SYSTEMA_STAGING_RECORD_ROOT is required}
ATTEST_SCRATCH_ROOT=${STAGING_ATTEST_SCRATCH_ROOT:-/var/lib/systema/scratch/forge-attest/staging}
candidate_seq=${1:-}

fail() { printf 'BLOCKED: %s\n' "$*" >&2; exit 1; }
derived=""
secret_dir=""
password_file=""
private_key=""
cleanup() {
  private_key=""
  if [ -n "$password_file" ] && [ -e "$password_file" ]; then
    : >"$password_file"
    rm -f -- "$password_file"
  fi
  if [ -n "$secret_dir" ] && [ -d "$secret_dir" ]; then rmdir -- "$secret_dir" 2>/dev/null || true; fi
  if [ -n "$derived" ] && [ -d "$derived" ]; then rm -rf -- "$derived"; fi
}
trap cleanup EXIT HUP INT TERM

password_source=${STAGING_VERIFIER_PASSWORD_FILE:-}
if [ -z "$password_source" ]; then
  [ -t 0 ] || fail "run interactively or provide the restricted STAGING_VERIFIER_PASSWORD_FILE"
else
  [ -f "$password_source" ] && [ ! -L "$password_source" ] && [ -r "$password_source" ] || fail "staging verifier password file is unreadable or is a symlink"
  case "$(credential_effective_mode "$password_source")" in 400|600) ;; *) fail "staging verifier password file must have mode 400 or 600" ;; esac
fi
if [ -n "$KEYSTORE_FILE" ]; then
  [ -f "$KEYSTORE_FILE" ] && [ ! -L "$KEYSTORE_FILE" ] && [ -r "$KEYSTORE_FILE" ] \
    || fail "staging verifier keystore file is unreadable or is a symlink"
  case "$(credential_effective_mode "$KEYSTORE_FILE")" in 400|600) ;; *) fail "staging verifier keystore file must have mode 400 or 600" ;; esac
  KEYSTORE_DIR=$(dirname "$KEYSTORE_FILE")
  keystore_files=("$(basename "$KEYSTORE_FILE")")
else
  [ -d "$KEYSTORE_DIR" ] || fail "staging verifier keystore directory is absent"
  mapfile -t keystore_files < <(find "$KEYSTORE_DIR" -maxdepth 1 -type f -printf '%f\n' | sort)
  [ "${#keystore_files[@]}" = 1 ] || fail "staging verifier directory must contain exactly one keystore"
fi
jq -e '.version == 3 and ((.crypto // .Crypto) | type == "object")' \
  "$KEYSTORE_DIR/${keystore_files[0]}" >/dev/null || fail "staging verifier keystore is malformed"
[ -r "$DEPLOYMENT" ] || fail "staging deployment read-back is absent"
jq -e '
  .schema == "systema.forge-v3-deployment-readback.v1" and .environment == "staging" and
  .chainId == "4801" and (.contracts.checkpoint | test("^0x[0-9a-f]{40}$")) and
  (.contracts.ingot | test("^0x[0-9a-f]{40}$"))
' "$DEPLOYMENT" >/dev/null || fail "staging deployment read-back is malformed"
if [ -z "$candidate_seq" ]; then
  candidate_seq=$(jq -er 'select(.environment == "staging" and .phase == "candidate" and .eligibleClaims > 0) | .recordHeadSeq' \
    "$OUTPUT/latest.json") || fail "latest is not a completed candidate; pass an immutable candidate sequence explicitly"
fi
[[ "$candidate_seq" =~ ^[1-9][0-9]*$ ]] || fail "candidate sequence must be a positive canonical integer"
jq -e --argjson seq "$candidate_seq" \
  '.environment == "staging" and .phase == "candidate" and .recordHeadSeq == $seq and (.tree.entries | length) > 0' \
  "$OUTPUT/${candidate_seq}.json" >/dev/null || fail "the requested immutable staging candidate is incomplete"

[ -d "$ATTEST_SCRATCH_ROOT" ] && [ -w "$ATTEST_SCRATCH_ROOT" ] || fail "isolated staging attestor scratch is absent or not writable"
derived=$(mktemp -d "$ATTEST_SCRATCH_ROOT/candidate.XXXXXX")
checkpoint=$(jq -er '.contracts.checkpoint' "$DEPLOYMENT")
ingot=$(jq -er '.contracts.ingot' "$DEPLOYMENT")
"$ROOT/node_modules/.bin/tsx" "$ROOT/tools/forge-v3-witness.ts" \
  --environment staging --record-dir "$RECORD_DIR" --output-dir "$derived" \
  --bedrock-manifest "$ROOT/records/systema-staging-bedrock-provenance-v1.json" --rulesets-dir "$ROOT/rulesets" \
  --rpc "$RPC_URL" --chain-id 4801 --checkpoint "$checkpoint" --ingot "$ingot" >/dev/null
[ -r "$derived/$candidate_seq.json" ] || fail "independent staging attestor did not derive the selected candidate"
selection='{environment,phase,recordGenesisHash,recordHeadSeq,recordHeadHash,stateDigest,rulesetHash,bedrockManifestHash,claimRoot,checkpointDigest,deployment,tree,manifests,verification}'
jq -S "$selection" "$OUTPUT/$candidate_seq.json" >"$derived/shared-selection.json"
jq -S "$selection" "$derived/$candidate_seq.json" >"$derived/derived-selection.json"
cmp -s "$derived/shared-selection.json" "$derived/derived-selection.json" || fail "staging witness candidate disagrees with independent attestor replay"

umask 077
secret_dir=$(mktemp -d /tmp/systema-forge-v3-attest.XXXXXX)
password_file="$secret_dir/password"

if [ -n "$password_source" ]; then
  cp -- "$password_source" "$password_file"
  chmod 600 "$password_file"
else
  IFS= read -r -s -p "Staging verifier keystore password: " password
  printf '\n'
  printf '%s' "$password" >"$password_file"
  password=""
  unset password
fi

private_key=$("$CAST_BIN" wallet private-key \
  --keystore "$KEYSTORE_DIR/${keystore_files[0]}" \
  --password-file "$password_file")
: >"$password_file"
rm -f -- "$password_file"
[[ "$private_key" =~ ^0x[0-9a-fA-F]{64}$ ]] || fail "keystore did not decrypt to one private key"

cd "$ROOT"
WITNESS_PRIVATE_KEY="$private_key" "$ROOT/node_modules/.bin/tsx" tools/forge-v3-attest.ts \
  --environment staging --rpc "$RPC_URL" --candidate-seq "$candidate_seq" \
  --output-dir "$derived" --no-update-latest
private_key=""
unset private_key
attestation="$derived/$candidate_seq-attestation.json"
[ -s "$attestation" ] || fail "staging checkpoint published without a durable attestation receipt"
destination="$OUTPUT/$candidate_seq-attestation.json"
if [ -e "$destination" ]; then
  cmp -s "$attestation" "$destination" || fail "staging attestation destination contains different bytes"
else
  install -m 0644 "$attestation" "$destination.tmp.$$"
  mv -- "$destination.tmp.$$" "$destination"
fi
