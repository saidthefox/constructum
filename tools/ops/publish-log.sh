#!/usr/bin/env bash
# Re-cut the published record — STAGE, CHECK, THEN SWAP.
#
# This used to build straight into the directory the window serves and run the privacy scan
# AFTERWARDS, appending to a log file on failure and exiting 0 regardless. That is not a gate.
# A public log is permanent and unretractable — the whole reason the scanner exists is that
# there is no cleanup path — and the old order meant a leak went live first and was noticed
# second, by nobody, in a file no one reads.
#
# So: build and verify one immutable generation, then atomically replace a `prod`/`staging`
# symlink. Window mounts the parent root and resolves that link for each request; mounting the
# kingdom directory itself would pin Docker to the old inode and is explicitly unsupported.
set -Eeuo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
# shellcheck source=tools/ops/lib/release-gate.sh
. "$ROOT/tools/ops/lib/release-gate.sh"
# shellcheck source=tools/ops/lib/status.sh
. "$ROOT/tools/ops/lib/status.sh"
TIER=production
if [ "$#" -gt 0 ]; then
  [ "$#" -eq 2 ] && [ "$1" = --tier ] \
    || { echo "BLOCKED: usage: publish-log.sh [--tier production|staging|both]" >&2; exit 64; }
  TIER=$2
fi
case "$TIER" in
  production) CHECK_NAME=publish-prod; KINGDOMS=(prod) ;;
  staging) CHECK_NAME=publish-staging; KINGDOMS=(staging) ;;
  both) CHECK_NAME=publish-both; KINGDOMS=(prod staging) ;;
  *) echo "BLOCKED: publish tier must be production, staging, or both" >&2; exit 64 ;;
esac
systema_require_immutable_release "$ROOT"
cd "$ROOT"

PUB=${SYSTEMA_PUBLIC_ROOT:?SYSTEMA_PUBLIC_ROOT is required}
STAGE=$PUB/.staging
GENERATIONS=$PUB/.generations
KEEP=${SYSTEMA_PUBLIC_GENERATIONS_KEEP:-5}
LEDGER=${SYSTEMA_PUBLISH_LEDGER:-/var/backups/systema/status/publish/publish.log}
case "$PUB" in /|/var|/var/lib|/var/lib/systema|/var/lib/systema/public/) echo "BLOCKED: unsafe public root: $PUB" >&2; exit 64 ;; esac
[[ "$PUB" =~ ^/[A-Za-z0-9._/-]+$ ]] && [ "$(realpath -m -- "$PUB" 2>/dev/null || true)" = "$PUB" ] \
  || { echo "BLOCKED: public root must be an absolute canonical portable path: $PUB" >&2; exit 64; }
for path in "$PUB" "$STAGE" "$GENERATIONS"; do
  [ ! -L "$path" ] || { echo "BLOCKED: public topology contains a symbolic link: $path" >&2; exit 1; }
done
[[ "$KEEP" =~ ^[1-9][0-9]*$ ]] || { echo "BLOCKED: SYSTEMA_PUBLIC_GENERATIONS_KEEP must be positive" >&2; exit 64; }
say() { echo "$(date -Is) $*" >> "$LEDGER"; }
status_outcome=failed
status_detail="publisher exited before completing every requested kingdom"
status_facts='{}'
finish() {
  local rc=$?
  systema_status_write "$CHECK_NAME" "$status_outcome" "$status_detail" "$status_facts" || true
  return "$rc"
}
trap finish EXIT
mkdir -p "$PUB" "$STAGE" "$GENERATIONS"
for path in "$PUB" "$STAGE" "$GENERATIONS"; do
  [ "$(realpath -e -- "$path" 2>/dev/null || true)" = "$path" ] \
    || { echo "BLOCKED: public topology changed identity during initialization: $path" >&2; exit 1; }
done
exec 9>"$PUB/.publish.lock"
if ! flock -w 60 9; then
  status_outcome=incomplete
  status_detail="another publisher retained the single-writer lock for more than 60 seconds"
  exit 75
fi

# ── IS THE PUBLISHED VERIFIER STILL CARRYING THIS KINGDOM'S LAW? ───────────────────────────
# The verifier ships a copy of src/core, and a copy that falls behind does not fail quietly: it
# reports a healthy record INVALID, to the one audience that cannot tell the instrument from the
# subject. There IS a test for this — and a test only runs when someone runs it, which is the same
# mistake this script used to make with the privacy scan: a check positioned after the damage.
#
# So it runs here, hourly, beside the publish. A package drift now blocks the cut and returns
# non-zero: serving a newer record beside a verifier known to reject it is not a coherent release.
VERIFY_PKG=${SYSTEMA_VERIFY_PKG_ROOT:?SYSTEMA_VERIFY_PKG_ROOT is required}
[[ "$VERIFY_PKG" =~ ^/opt/systema/verifiers/[0-9a-f]{64}$ ]] && \
  [ "$(realpath -e -- "$VERIFY_PKG" 2>/dev/null || true)" = "$VERIFY_PKG" ] && \
  [ -f "$VERIFY_PKG/FILES.sha256" ] && [ ! -L "$VERIFY_PKG/FILES.sha256" ] && \
  [ "$(basename "$VERIFY_PKG")" = "$(sha256sum "$VERIFY_PKG/FILES.sha256" | awk '{print $1}')" ] \
  || { say "publish REFUSED: verifier is not an exact content-addressed /opt/systema distribution"; exit 1; }
[ -z "$(find -P "$VERIFY_PKG" -mindepth 1 ! -type d ! -type f -print -quit)" ] \
  || { say "publish REFUSED: verifier distribution contains a link or special file"; exit 1; }
unsafe_verifier=$(find -P "$VERIFY_PKG" -xdev \
  \( \( -type d -o -type f \) \( ! -uid 0 -o -perm /022 \) \) -print -quit)
[ -z "$unsafe_verifier" ] \
  || { say "publish REFUSED: verifier distribution is not root-owned and immutable"; exit 1; }
systema_verify_manifest "$VERIFY_PKG" FILES.sha256 \
  || { say "publish REFUSED: verifier distribution does not match FILES.sha256"; exit 1; }
verifier_actual=$(cd "$VERIFY_PKG" && find -P . -type f ! -name FILES.sha256 -printf '%P\n' | LC_ALL=C sort)
verifier_listed=$(while IFS= read -r line || [ -n "$line" ]; do printf '%s\n' "${line:66}"; done \
  <"$VERIFY_PKG/FILES.sha256" | LC_ALL=C sort)
[ "$verifier_actual" = "$verifier_listed" ] \
  || { say "publish REFUSED: verifier FILES.sha256 is not exhaustive"; exit 1; }
if ! "$ROOT/node_modules/.bin/tsx" tools/build-verify-pkg.ts "$VERIFY_PKG" --check >/dev/null 2>&1; then
  say "STALE VERIFIER — the published systema-verify no longer carries this core. Nothing was published. Regenerate it once from the clean release source, review and test the exact generated tree, then publish it through the separately approved repository release process."
  status_detail="published verifier package is stale; nothing published"
  exit 1
fi

# Production is the unattended default. Staging and strict all-realm publication are deliberate,
# separately labelled invocations; a broken disposable staging realm cannot block a production cut.

verify_generation() {
  local directory=$1 expected_generation=$2 resolved expected_prefix actual listed
  [ -d "$directory" ] && [ ! -L "$directory" ] && [ -s "$directory/FILES.sha256" ] || return 1
  resolved=$(realpath -e -- "$directory") || return 1
  expected_prefix=$(realpath -e -- "$(dirname "$directory")")/
  [[ "$resolved/" == "$expected_prefix"* ]] || return 1
  [ "$(basename "$resolved")" = "$expected_generation" ] || return 1
  [ "$(sha256sum "$directory/FILES.sha256" | awk '{print $1}')" = "$expected_generation" ] || return 1
  ! find -P "$directory" -type l -print -quit | grep -q . || return 1
  actual=$(cd "$directory" && find -P . -type f ! -name FILES.sha256 -printf '%P\n' | LC_ALL=C sort) || return 1
  listed=$(while IFS= read -r line || [ -n "$line" ]; do
    [[ "$line" =~ ^[0-9a-f]{64}[[:space:]][[:space:]][^/].*$ ]] || return 1
    printf '%s\n' "${line:66}"
  done <"$directory/FILES.sha256" | LC_ALL=C sort) || return 1
  [ "$actual" = "$listed" ] || return 1
  (cd "$directory" && sha256sum --quiet --strict -c FILES.sha256)
}

validate_public_tree() {
  local directory=$1 unsafe item relative
  unsafe=$(find -P "$directory" -mindepth 1 ! -type d ! -type f -print -quit) || return 1
  [ -z "$unsafe" ] || return 1
  while IFS= read -r -d '' item; do
    relative=${item#"$directory"/}
    [[ "$relative" =~ ^[A-Za-z0-9._/-]+$ ]] && [[ "/$relative/" != *"/../"* ]] && \
      [[ "/$relative/" != *"/./"* ]] || return 1
  done < <(find -P "$directory" -mindepth 1 -print0)
}

failed=0
published=0
privacy_receipt_facts='{}'
declare -A seen_sources=()
for K in "${KINGDOMS[@]}"; do
  case "$K" in
    prod) SRC=${SYSTEMA_PROD_RECORD_ROOT:?SYSTEMA_PROD_RECORD_ROOT is required} ;;
    staging) SRC=${SYSTEMA_STAGING_RECORD_ROOT:?SYSTEMA_STAGING_RECORD_ROOT is required} ;;
  esac
  if ! [[ "$SRC" =~ ^/[A-Za-z0-9._/-]+$ ]] || \
     [ "$(realpath -e -- "$SRC" 2>/dev/null || true)" != "$SRC" ] || \
     [ ! -d "$SRC" ] || [ -L "$SRC" ] || [ -n "${seen_sources[$SRC]+x}" ]; then
    say "publish FAILED for $K: realm record root is non-canonical, linked, absent, or reused"
    failed=$((failed + 1))
    continue
  fi
  seen_sources[$SRC]=1
  DST=$PUB/$K
  TMP=$STAGE/$K
  # A failed earlier run can leave a partly sealed staging tree; make it removable first. g-s keeps
  # the mode argument free of set-group-ID bits, which sandboxed units may not set.
  [ ! -e "$TMP" ] || chmod -R u+w,g-s -- "$TMP"
  rm -rf "$TMP" && mkdir -p "$TMP" "$GENERATIONS/$K"

  BEDROCK_ARGS=()
  [ "$K" = prod ] && BEDROCK_ARGS=(--bedrock records/systema-bedrock-provenance-v1.json)
  RESEARCH_ARGS=()
  if [ "$K" = staging ]; then
    # The research snapshot is deliberately staging-only until its schema and privacy surface have
    # been reviewed. Export performs its own retained-law replay before the independently verified
    # public package is built below. The repeated proof is intentional: package verification does
    # not recompute the derived snapshot contents.
    if ! "$ROOT/node_modules/.bin/tsx" tools/export-research-snapshot.ts "$SRC" "$TMP/research-v1.json" --realm staging >/dev/null 2>&1; then
      say "publish FAILED for staging: research export errored — nothing swapped"
      failed=$((failed + 1))
      continue
    fi
    RESEARCH_ARGS=(--research "$TMP/research-v1.json")
  fi
  if ! "$ROOT/node_modules/.bin/tsx" tools/segment-log.ts "$SRC" "$TMP" "${BEDROCK_ARGS[@]}" "${RESEARCH_ARGS[@]}" >/dev/null 2>&1; then
    say "publish FAILED for $K: segment-log errored — nothing swapped"
    failed=$((failed + 1))
    continue
  fi

  # THE GATE. Not a report: a refusal. Anything the scanner flags stops this kingdom's publish
  # with the artifacts still sitting in staging for a human to look at.
  if privacy_receipt=$("$ROOT/node_modules/.bin/tsx" tools/privacy-scan.ts --json "$TMP" 2>/dev/null); then
    privacy_rc=0
  else
    privacy_rc=$?
  fi
  privacy_root=$(realpath -e -- "$TMP" 2>/dev/null || true)
  if [ "$privacy_rc" -ne 0 ] || ! jq -e --arg root "$privacy_root" '
      .schema == "systema.privacy-scan.v1" and .clean == true and .findings == 0 and
      (.targets | type == "array" and length == 1) and
      .targets[0].root == $root and .targets[0].shape == "publication" and
      .targets[0].sidecar == true and .targets[0].events > 0
    ' >/dev/null <<<"$privacy_receipt"; then
    privacy_receipt=""
    say "PRIVACY GATE REFUSED $K — artifacts held in $TMP, NOTHING was published"
    failed=$((failed + 1))
    continue
  fi
  privacy_receipt_sha256=$(printf '%s' "$privacy_receipt" | sha256sum | awk '{print $1}')
  privacy_receipt=""
  privacy_receipt_facts=$(jq -c --arg tier "$K" --arg digest "$privacy_receipt_sha256" \
    '. + {($tier):$digest}' <<<"$privacy_receipt_facts")

  # The verifier is the second gate, and it is the one that catches a broken build rather than
  # a leaky one: if the record we are about to serve does not verify HERE, it will not verify
  # for a stranger either, and publishing it would put a self-refuting artifact on the internet.
  # --no-chain because this runs hourly and the anchor moves once a day; the pin is checked by
  # verify-pins.sh at 05:50 against the live log and the replica.
  if ! "$ROOT/node_modules/.bin/tsx" tools/systema-verify.ts "$TMP" --no-chain >/dev/null 2>&1; then
    say "VERIFIER REFUSED the staged $K record — held in $TMP, NOTHING was published"
    failed=$((failed + 1))
    continue
  fi

  if ! validate_public_tree "$TMP"; then
    say "publish FAILED for $K: staged public generation contains a link, special file, or unsafe filename"
    failed=$((failed + 1))
    continue
  fi

  # Commit to every served byte. FILES.sha256 itself is the generation identity and becomes a
  # public audit aid; no mutable manifest can bless replacement bytes under the same directory.
  (
    cd "$TMP"
    find -P . -type f ! -name FILES.sha256 -printf '%P\n' | LC_ALL=C sort |
      while IFS= read -r item; do sha256sum -- "$item"; done
  ) >"$TMP/FILES.sha256"
  generation=$(sha256sum "$TMP/FILES.sha256" | awk '{print $1}')
  final="$GENERATIONS/$K/$generation"
  if [ -e "$final" ]; then
    if ! verify_generation "$final" "$generation" || ! cmp -s "$TMP/FILES.sha256" "$final/FILES.sha256"; then
      say "publish FAILED for $K: existing generation identity contains different or invalid bytes"
      failed=$((failed + 1))
      continue
    fi
    rm -rf -- "$TMP"
  else
    # Renaming a directory into another parent rewrites its "..", so the top stays writable until
    # the rename. Five-digit modes clear any inherited set-group-ID bit instead of re-asserting it.
    find "$TMP" -type f -exec chmod 00444 {} +
    find "$TMP" -mindepth 1 -type d -exec chmod 00555 {} +
    mv -- "$TMP" "$final"
    chmod 00555 "$final"
  fi
  if ! verify_generation "$final" "$generation"; then
    say "publish FAILED for $K: promoted generation is incomplete, mutable, or checksum-invalid"
    failed=$((failed + 1))
    continue
  fi
  if [ -e "$DST" ] && [ ! -L "$DST" ]; then
    say "publish REFUSED for $K: legacy in-place public directory requires the documented one-time migration"
    failed=$((failed + 1))
    continue
  fi
  next_link="$PUB/.$K.next.$$"
  ln -s ".generations/$K/$generation" "$next_link"
  mv -Tf -- "$next_link" "$DST"
  [ "$(realpath -e -- "$DST")" = "$(realpath -e -- "$final")" ] || {
    say "publish FAILED for $K: installed pointer did not resolve to the verified generation"
    failed=$((failed + 1))
    continue
  }
  say "published $K generation $generation atomically after privacy receipt $privacy_receipt_sha256"
  published=$((published + 1))

  mapfile -t old_generations < <(find "$GENERATIONS/$K" -mindepth 1 -maxdepth 1 -type d \
    -printf '%T@ %p\n' | LC_ALL=C sort -nr | sed 's/^[^ ]* //')
  for ((i=KEEP; i<${#old_generations[@]}; i++)); do
    if [ "$(realpath -e -- "${old_generations[$i]}")" != "$(realpath -e -- "$DST")" ]; then
      chmod -R u+w -- "${old_generations[$i]}"
      rm -rf -- "${old_generations[$i]}"
    fi
  done
done
rmdir "$STAGE" 2>/dev/null || true
status_facts=$(jq -n --argjson requested "${#KINGDOMS[@]}" --argjson published "$published" --argjson failed "$failed" \
  --argjson privacyReceipts "$privacy_receipt_facts" \
  '{requestedKingdoms:$requested,publishedKingdoms:$published,failedKingdoms:$failed,privacyReceiptSha256:$privacyReceipts}')
if [ "$failed" -ne 0 ] || [ "$published" -ne "${#KINGDOMS[@]}" ]; then
  status_detail="$failed requested kingdom publication(s) failed"
  exit 1
fi
status_outcome=ok
status_detail="every requested kingdom passed export, privacy, verification, and swap"
