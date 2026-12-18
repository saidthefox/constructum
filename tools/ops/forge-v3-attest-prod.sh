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
# Publish one explicitly selected, independently derived production witness candidate.
# This signs only a checkpoint commitment. It cannot mint, melt, open a dial, or write Systema.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
CAST_BIN=${SYSTEMA_CAST_BIN:-/usr/local/bin/cast}
CREDENTIAL_ROOT=${CREDENTIALS_DIRECTORY:-}
KEYSTORE_DIR=${PROD_VERIFIER_KEYSTORE_DIR:-}
KEYSTORE_FILE=${PROD_VERIFIER_KEYSTORE_FILE:-${CREDENTIAL_ROOT:+$CREDENTIAL_ROOT/verifier-keystore}}
signature_only=false
signature_files=()

fail() { printf 'BLOCKED: %s\n' "$*" >&2; exit 1; }
candidate_seq=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --signature-only)
      signature_only=true
      shift
      ;;
    --signature-file)
      [ "$#" -ge 2 ] || fail "--signature-file requires a path"
      [ -r "$2" ] || fail "signature receipt is unreadable: $2"
      signature_files+=("$2")
      shift 2
      ;;
    --*) fail "unknown option: $1" ;;
    *)
      [ -z "$candidate_seq" ] || fail "supply exactly one candidate sequence"
      candidate_seq=$1
      shift
      ;;
  esac
done
[ -n "$candidate_seq" ] || fail "usage: $0 [--signature-only | --signature-file PATH ...] <immutable-candidate-sequence>"
if $signature_only && [ "${#signature_files[@]}" -ne 0 ]; then
  fail "--signature-only cannot aggregate signature receipts"
fi
[[ "$candidate_seq" =~ ^[1-9][0-9]*$ ]] || fail "candidate sequence must be a positive canonical integer"
RPC_URL=${SYSTEMA_PROD_FORGE_RPC_URL:?SYSTEMA_PROD_FORGE_RPC_URL is required}
[[ "$RPC_URL" =~ ^https://[^@[:space:]]+$ ]] \
  || fail "production Forge RPC must be an explicit credential-free HTTPS URL"
OUTPUT=${PROD_WITNESS_DIR:?PROD_WITNESS_DIR is required}
DEPLOYMENT=${PROD_FORGE_DEPLOYMENT_RECEIPT:-$OUTPUT/deployment-v3.json}
RECORD_DIR=${SYSTEMA_PROD_RECORD_ROOT:?SYSTEMA_PROD_RECORD_ROOT is required}
ATTEST_SCRATCH_ROOT=${PROD_ATTEST_SCRATCH_ROOT:-/var/lib/systema/scratch/forge-attest/prod}
if $signature_only; then
  [ "${CONFIRM_PROD_V3_CHECKPOINT:-}" = sign-derived-candidate ] \
    || fail "set CONFIRM_PROD_V3_CHECKPOINT=sign-derived-candidate for this exact production signature"
else
  [ "${CONFIRM_PROD_V3_CHECKPOINT:-}" = publish-derived-candidate ] \
    || fail "set CONFIRM_PROD_V3_CHECKPOINT=publish-derived-candidate for this exact production checkpoint"
fi
# shellcheck source=tools/ops/lib/release-gate.sh
. "$ROOT/tools/ops/lib/release-gate.sh"
systema_require_immutable_release "$ROOT"
# tsx resolves the application's "@/" import alias from the working directory's tsconfig.json, and
# systemd starts every unit in /. Run from the sealed release root.
cd "$ROOT"
systema_require_pinned_executable "$CAST_BIN" "${SYSTEMA_CAST_SHA256:-}"
[ -r "$DEPLOYMENT" ] || fail "production deployment read-back is absent"
[ -r "$OUTPUT/$candidate_seq.json" ] || fail "the requested immutable production candidate is absent"
jq -e --argjson seq "$candidate_seq" --slurpfile deployment "$DEPLOYMENT" '
  .environment == "prod" and .phase == "candidate" and .recordHeadSeq == $seq and
  .verification.constitutionalRecord == true and .verification.stateReplay == true and
  .verification.coinLotAssay == true and .verification.deploymentBindings == true and
  (.tree.entries | length) > 0 and .deployment.chainId == "480" and
  (.deployment.checkpointContract | ascii_downcase) == ($deployment[0].contracts.checkpoint | ascii_downcase)
' "$OUTPUT/$candidate_seq.json" >/dev/null || fail "the requested production candidate is incomplete or bound to another deployment"

# The signer derives the candidate again in its own private workspace. Boolean fields written by
# the keyless public witness are evidence for observers, not authority to sign: a filesystem
# compromise of that producer must not be able to choose a checkpoint commitment.
[ -d "$ATTEST_SCRATCH_ROOT" ] && [ -w "$ATTEST_SCRATCH_ROOT" ] \
  || fail "isolated attestor scratch directory is absent or not writable"
derived=$(mktemp -d "$ATTEST_SCRATCH_ROOT/candidate.XXXXXX")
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
checkpoint=$(jq -er '.contracts.checkpoint' "$DEPLOYMENT")
ingot=$(jq -er '.contracts.ingot' "$DEPLOYMENT")
# --through-seq: the record keeps moving while candidates wait for signatures; replay exactly the
# prefix the candidate saw, so a busy record cannot keep a checkpoint from being signed.
"$ROOT/node_modules/.bin/tsx" "$ROOT/tools/forge-v3-witness.ts" \
  --environment prod --record-dir "$RECORD_DIR" --output-dir "$derived" --through-seq "$candidate_seq" \
  --bedrock-manifest "$ROOT/records/systema-bedrock-provenance-v1.json" \
  --rulesets-dir "$ROOT/rulesets" --rpc "$RPC_URL" --chain-id 480 \
  --checkpoint "$checkpoint" --ingot "$ingot" >/dev/null
[ -r "$derived/$candidate_seq.json" ] \
  || fail "independent attestor replay did not derive the selected candidate sequence"
selection='{
  environment,phase,recordGenesisHash,recordHeadSeq,recordHeadHash,stateDigest,rulesetHash,
  bedrockManifestHash,claimRoot,checkpointDigest,deployment,tree,manifests,verification
}'
jq -S "$selection" "$OUTPUT/$candidate_seq.json" >"$derived/shared-selection.json"
jq -S "$selection" "$derived/$candidate_seq.json" >"$derived/derived-selection.json"
cmp -s "$derived/shared-selection.json" "$derived/derived-selection.json" \
  || fail "public witness candidate disagrees with the attestor's independent replay"

password_source=${PROD_VERIFIER_PASSWORD_FILE:-${CREDENTIAL_ROOT:+$CREDENTIAL_ROOT/verifier-password}}
if [ -z "$password_source" ]; then
  [ -t 0 ] || fail "run interactively or provide the restricted PROD_VERIFIER_PASSWORD_FILE"
else
  [ -f "$password_source" ] && [ ! -L "$password_source" ] && [ -r "$password_source" ] || fail "production verifier password file is unreadable or is a symlink"
  case "$(credential_effective_mode "$password_source")" in 400|600) ;; *) fail "production verifier password file must have mode 400 or 600" ;; esac
fi
if [ -n "$KEYSTORE_FILE" ]; then
  [ -f "$KEYSTORE_FILE" ] && [ ! -L "$KEYSTORE_FILE" ] && [ -r "$KEYSTORE_FILE" ] || fail "production verifier keystore file is unreadable or is a symlink"
  case "$(credential_effective_mode "$KEYSTORE_FILE")" in 400|600) ;; *) fail "production verifier keystore file must have mode 400 or 600" ;; esac
  KEYSTORE_DIR=$(dirname "$KEYSTORE_FILE")
  keystore_files=("$(basename "$KEYSTORE_FILE")")
else
  [ -d "$KEYSTORE_DIR" ] || fail "production verifier keystore directory is absent"
  mapfile -t keystore_files < <(find "$KEYSTORE_DIR" -maxdepth 1 -type f -printf '%f\n' | sort)
  [ "${#keystore_files[@]}" = 1 ] || fail "production verifier directory must contain exactly one keystore"
fi
jq -e '.version == 3 and ((.crypto // .Crypto) | type == "object")' \
  "$KEYSTORE_DIR/${keystore_files[0]}" >/dev/null || fail "production verifier keystore is malformed"

if $signature_only; then
  printf 'Production checkpoint candidate (this signature authorizes the exact commitment):\n'
else
  printf 'Production checkpoint candidate (this publication is irreversible):\n'
fi
jq '{recordHeadSeq,recordHeadHash,claimRoot,stateDigest,rulesetHash,checkpointDigest,eligibleClaims:(.tree.entries|length),claims:[.tree.entries[].claim|{eventSeq,to,consumedBase,yieldBase,drossBase}]}' \
  "$OUTPUT/$candidate_seq.json"

umask 077
secret_dir=$(mktemp -d /tmp/systema-forge-v3-attest-prod.XXXXXX)
password_file="$secret_dir/password"

if [ -n "$password_source" ]; then
  cp -- "$password_source" "$password_file"
  chmod 600 "$password_file"
else
  IFS= read -r -s -p "Production verifier keystore password: " password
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
attest_args=(--environment prod --rpc "$RPC_URL" --candidate-seq "$candidate_seq")
if $signature_only; then
  attest_args+=(--signature-only)
else
  attest_args+=(--no-update-latest)
  for signature_file in "${signature_files[@]}"; do attest_args+=(--signature-file "$signature_file"); done
fi
WITNESS_PRIVATE_KEY="$private_key" "$ROOT/node_modules/.bin/tsx" tools/forge-v3-attest.ts \
  --output-dir "$derived" \
  "${attest_args[@]}"
private_key=""
unset private_key

if $signature_only; then
  mapfile -t created < <(find "$derived/signatures" -maxdepth 1 -type f -name "$candidate_seq-0x*.json" -print)
  [ "${#created[@]}" -eq 1 ] || fail "independent attestor emitted an unexpected signature set"
  [ -d "$OUTPUT/signatures" ] && [ -w "$OUTPUT/signatures" ] \
    || fail "pre-provisioned cosignature dropbox is absent or not writable"
  destination="$OUTPUT/signatures/$(basename "${created[0]}")"
  if [ -e "$destination" ]; then
    cmp -s "${created[0]}" "$destination" || fail "signature destination already contains different bytes"
  else
    install -m 0640 "${created[0]}" "$destination.tmp.$$"
    mv -- "$destination.tmp.$$" "$destination"
  fi
else
  attestation="$derived/$candidate_seq-attestation.json"
  [ -s "$attestation" ] || fail "checkpoint published without a durable attestation receipt"
  destination="$OUTPUT/$candidate_seq-attestation.json"
  if [ -e "$destination" ]; then
    cmp -s "$attestation" "$destination" || fail "public attestation path already contains different bytes"
  else
    install -m 0644 "$attestation" "$destination.tmp.$$"
    mv -- "$destination.tmp.$$" "$destination"
  fi
fi
