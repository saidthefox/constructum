#!/usr/bin/env bash
# Run one immutable parity proof and publish a schema-, realm-, and cut-bound liveness receipt.
set -Eeuo pipefail
umask 077

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
# shellcheck source=tools/ops/lib/release-gate.sh
. "$ROOT/tools/ops/lib/release-gate.sh"
systema_require_immutable_release "$ROOT"

K=${1:?usage: replay-test-nightly.sh prod|staging}
[ "$#" -eq 1 ] || { echo "BLOCKED: nightly replay accepts exactly one kingdom" >&2; exit 64; }
case "$K" in prod|staging) ;; *) echo "BLOCKED: kingdom must be prod or staging" >&2; exit 64 ;; esac
RESULT_ROOT=${SYSTEMA_REPLAY_STATUS_ROOT:-/var/backups/systema/replay}
case "$RESULT_ROOT" in /|/var|/var/backups|/var/backups/systema|/tmp) echo "BLOCKED: unsafe replay result root" >&2; exit 64 ;; esac
mkdir -p "$RESULT_ROOT"
LATEST="$RESULT_ROOT/replay-$K-latest.json"
OUT=$(mktemp "$RESULT_ROOT/.replay-$K.XXXXXX")
cleanup() { rm -f -- "$OUT"; }
trap cleanup EXIT HUP INT TERM

ts=$(date -u +%Y-%m-%dT%H:%M:%SZ)
if "$ROOT/tools/replay-test.sh" "$K" >"$OUT"; then
  # A pipeline that accidentally emits a successful preflight object before a red verdict must
  # not be accepted. Slurp first and require exactly one complete proof document.
  if ! jq -s -e --arg release "$SYSTEMA_RELEASE_ID" 'length == 1 and (.[0] |
      .clean == true and .cut.stable == true and
      (.cut.seq | type == "number" and . >= 0 and floor == .) and
      (.cut.hash | type == "string" and test("^[0-9a-f]{64}$")) and
      (.evidence.baselineStatementSha256 | test("^[0-9a-f]{64}$")) and
      (.evidence.referenceStatementSha256 | test("^[0-9a-f]{64}$")) and
      .evidence.releaseId == $release and
      (.evidence.referenceDumpSha256 | test("^[0-9a-f]{64}$")) and
      (.evidence.scratchDatabaseIdentity | test("^[0-9a-f]{64}$")) and
      (.evidence.reviewMode == "independent" or .evidence.reviewMode == "single-keeper") and
      (.tables | keys) == ["agentAdmission","agentRep","aspect","chainIdentity","challenge","coherenceFlag","contribution","correction","definition","edge","entry","entryFacet","facet","galleryVote","holdback","house","houseCredential","ingot","judgeVote","judgeVoteRevision","label","labelRecordedId","legacyVote","lineage","nudge","prediction","raid","roll","round","stake","untanglingResult","userIdentity","userRep"] and
      all(.tables[];
        (keys | sort) == ["compared","mismatchCount","mismatches","onlyInProjected","onlyInReal"] and
        (.compared | type == "number" and . >= 0 and floor == .) and
        .mismatches == [] and .mismatchCount == 0 and
        .onlyInReal == 0 and .onlyInProjected == 0))' \
      "$OUT" >/dev/null; then
    kind=invalid-or-red-verdict
  else
    temp="$LATEST.tmp.$$"
    jq --arg schema systema.replay-parity.v1 --arg kingdom "$K" --arg at "$ts" \
      '. + {schema:$schema,kingdom:$kingdom,completedAt:$at}' "$OUT" >"$temp"
    chmod 0644 "$temp"
    mv -f -- "$temp" "$LATEST"
    printf '%s replay is clean at seq %s\n' "$K" "$(jq -r .cut.seq "$LATEST")"
    exit 0
  fi
else
  run_rc=$?
  kind=runner-failure
fi

run_rc=${run_rc:-1}
temp="$LATEST.tmp.$$"
jq -n --arg kingdom "$K" --arg at "$ts" --arg kind "$kind" --argjson exitCode "$run_rc" '{
  schema:"systema.replay-parity.v1",kingdom:$kingdom,completedAt:$at,clean:false,
  failure:{kind:$kind,exitCode:$exitCode,detail:"replay failed; diagnostic stderr was intentionally not persisted because database clients can include credentials"}
}' >"$temp"
chmod 0644 "$temp"
mv -f -- "$temp" "$LATEST"
logger -p daemon.err -t systema-replay "$K replay failed: $kind (exit $run_rc)"
exit 1
